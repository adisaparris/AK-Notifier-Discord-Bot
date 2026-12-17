// scripts/backup.sh and scripts/restore.sh run on the owner's server next to
// Jellyfin. These tests run them against a fake docker that records every
// call, to prove they only touch their own project, and that a restore only
// restarts the bot once the backup passed its check.

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NIGHTLY = 'ak-notifier-2026-12-17.sqlite';

const FAKE_DOCKER = String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >>"$CALLS"
case "$*" in
  *" ps -q --status running bot") [[ -n $FAKE_RUNNING ]] && echo c0ffee ;;
  *" ps -q bot") echo c0ffee ;;
  "inspect --format {{.State.Health.Status}} c0ffee") echo "$FAKE_HEALTH" ;;
  *" logs "*) echo "log line: started" ;;
  *"dist/cli/restore.js /data/.restore-upload.sqlite")
    [[ -f $REPO/data/.restore-upload.sqlite ]] && echo "upload in place" >>"$CALLS"
    exit "$FAKE_RESTORE_EXIT" ;;
  *"dist/cli/restore.js"*) exit "$FAKE_RESTORE_EXIT" ;;
esac
exit 0
`;

let dir: string;
let repo: string;
let bin: string;
let calls: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ak-backup-sh-'));
  repo = join(dir, 'repo');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  for (const name of ['backup.sh', 'restore.sh'])
    copyFileSync(join(ROOT, 'scripts', name), join(repo, 'scripts', name));
  mkdirSync(join(repo, 'data', 'backups'), { recursive: true });
  writeFileSync(join(repo, 'data', 'backups', NIGHTLY), 'SQLite format 3\0');
  bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), FAKE_DOCKER);
  chmodSync(join(bin, 'docker'), 0o755);
  writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'sleep'), 0o755);
  calls = join(dir, 'calls.log');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(
  script: 'backup.sh' | 'restore.sh',
  args: string[],
  options: {
    running?: boolean;
    restoreExit?: number;
    health?: string;
    cwd?: string;
  } = {},
) {
  rmSync(calls, { force: true });
  const result = spawnSync(
    '/bin/bash',
    [join(repo, 'scripts', script), ...args],
    {
      cwd: options.cwd ?? dir,
      encoding: 'utf8',
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: dir,
        CALLS: calls,
        REPO: repo,
        FAKE_RUNNING: options.running === false ? '' : '1',
        FAKE_RESTORE_EXIT: String(options.restoreExit ?? 0),
        FAKE_HEALTH: options.health ?? 'healthy',
        AK_HEALTH_WAIT_SECONDS: '9',
      },
    },
  );
  const log = existsSync(calls) ? readFileSync(calls, 'utf8') : '';
  const lines = log.trim().split('\n').filter(Boolean);
  // Every docker call names this project, and nothing else is touched.
  for (const call of lines) {
    if (call === 'upload in place' || call.startsWith('inspect ')) continue;
    expect(call).toMatch(/^compose --project-name ak-notifier /);
    // "run --rm" removes only the one-off container it starts.
    expect(call.replace(' run --rm --no-deps -T bot ', ' run ')).not.toMatch(
      /\b(prune|rm|rmi|stop|kill|down|jellyfin|update|network|volume|build|up)\b/,
    );
  }
  return {
    code: result.status,
    output: `${result.stdout}${result.stderr}`,
    calls: lines,
  };
}

describe('scripts/backup.sh', () => {
  it('backs up inside the running bot, or in a one-off container when it is off', () => {
    const on = run('backup.sh', []);
    expect(on.code, on.output).toBe(0);
    expect(on.calls).toEqual([
      'compose --project-name ak-notifier ps -q --status running bot',
      'compose --project-name ak-notifier exec -T bot node dist/cli/backup.js',
    ]);

    const off = run('backup.sh', ['--list'], { running: false });
    expect(off.code, off.output).toBe(0);
    expect(off.calls.at(-1)).toBe(
      'compose --project-name ak-notifier run --rm --no-deps -T bot node dist/cli/backup.js --list',
    );
  });
});

describe('scripts/restore.sh', () => {
  it('restores a nightly backup by name, then restarts the bot and waits for healthy', () => {
    const result = run('restore.sh', [NIGHTLY]);
    expect(result.code, result.output).toBe(0);
    expect(result.calls).toEqual([
      'compose --project-name ak-notifier ps -q --status running bot',
      `compose --project-name ak-notifier exec -T bot node dist/cli/restore.js /data/backups/${NIGHTLY}`,
      'compose --project-name ak-notifier restart bot',
      'compose --project-name ak-notifier ps -q bot',
      'inspect --format {{.State.Health.Status}} c0ffee',
    ]);
    expect(result.output).toContain('Restored, and the bot is healthy.');
    expect(result.output).toContain('ak-notifier.db.before-restore-<time>');
  });

  it('copies a file from elsewhere into data/ for the check, and removes the copy after', () => {
    const elsewhere = join(dir, 'copies');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'saved.sqlite'), 'SQLite format 3\0');
    // A path relative to where the owner ran it from.
    const result = run('restore.sh', ['copies/saved.sqlite'], { cwd: dir });
    expect(result.code, result.output).toBe(0);
    expect(result.calls).toContain(
      'compose --project-name ak-notifier exec -T bot node dist/cli/restore.js /data/.restore-upload.sqlite',
    );
    expect(result.calls).toContain('upload in place');
    expect(existsSync(join(repo, 'data', '.restore-upload.sqlite'))).toBe(
      false,
    );
  });

  it('changes nothing when the backup fails its check', () => {
    const result = run('restore.sh', [NIGHTLY], { restoreExit: 1 });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      'Nothing was changed: the bot carries on as it was.',
    );
    expect(result.calls.some((call) => call.includes('restart'))).toBe(false);
  });

  it('only stages the backup when the bot is off, for deploy.sh to start', () => {
    const result = run('restore.sh', [NIGHTLY], { running: false });
    expect(result.code, result.output).toBe(0);
    expect(result.calls.at(-1)).toBe(
      `compose --project-name ak-notifier run --rm --no-deps -T bot node dist/cli/restore.js /data/backups/${NIGHTLY}`,
    );
    expect(result.output).toContain('Start it with scripts/deploy.sh');
  });

  it('says so when there is no such file, and when the bot does not come back', () => {
    const missing = run('restore.sh', ['nothing-here.sqlite']);
    expect(missing.code).toBe(1);
    expect(missing.output).toContain(
      "There's no backup file at nothing-here.sqlite.",
    );
    expect(missing.calls).toEqual([]);

    const sick = run('restore.sh', [NIGHTLY], { health: 'unhealthy' });
    expect(sick.code).toBe(1);
    expect(sick.output).toContain('The bot is unhealthy');
    expect(sick.output).toContain('log line: started');

    const usage = run('restore.sh', []);
    expect(usage.code).toBe(2);
    expect(usage.output).toContain('scripts/restore.sh ak-notifier-');
  });
});
