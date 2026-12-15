// scripts/deploy.sh runs on the owner's server next to Jellyfin. These tests
// run it against a fake docker and git that record every call, to prove it
// only touches its own project and never prints a value from .env.

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TOKEN = 'FAKE_DEPLOY_SECRET_do_not_print_0123456789';

const FAKE_DOCKER = String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >>"$CALLS"
case "$*" in
  "compose version") echo "Docker Compose version v5.8.0" ;;
  info) echo ok ;;
  *" ps -q bot") echo c0ffee ;;
  "inspect --format {{.State.Health.Status}} c0ffee") echo "$FAKE_HEALTH" ;;
  "inspect --format {{.State.Status}} c0ffee") echo "$FAKE_STATE" ;;
  *" logs "*) echo "log line: started" ;;
  *" exec -T bot node dist/doctor.js") echo "  ✓ DISCORD_TOKEN      working" ;;
esac
exit 0
`;

let dir: string;
let bin: string;
let calls: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ak-deploy-'));
  mkdirSync(join(dir, 'repo', 'scripts'), { recursive: true });
  copyFileSync(
    join(ROOT, 'scripts', 'deploy.sh'),
    join(dir, 'repo', 'scripts', 'deploy.sh'),
  );
  copyFileSync(join(ROOT, '.env.example'), join(dir, 'repo', '.env.example'));
  bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), FAKE_DOCKER);
  chmodSync(join(bin, 'docker'), 0o755);
  writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'sleep'), 0o755);
  calls = join(dir, 'calls.log');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function deploy(
  options: { env?: string; health?: string; state?: string } = {},
) {
  if (options.env !== undefined) {
    writeFileSync(join(dir, 'repo', '.env'), options.env);
  }
  const result = spawnSync(
    '/bin/bash',
    [join(dir, 'repo', 'scripts', 'deploy.sh'), '--no-pull'],
    {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: dir,
        CALLS: calls,
        FAKE_HEALTH: options.health ?? 'healthy',
        FAKE_STATE: options.state ?? 'running',
        AK_HEALTH_WAIT_SECONDS: '9',
      },
    },
  );
  const log = existsSync(calls) ? readFileSync(calls, 'utf8') : '';
  return {
    code: result.status,
    output: `${result.stdout}${result.stderr}`,
    calls: log.trim().split('\n').filter(Boolean),
  };
}

const FULL_ENV = [
  '# settings',
  `DISCORD_TOKEN=${TOKEN}`,
  'DISCORD_GUILD_ID=100000000000000010',
  'DISCORD_OWNER_ID="200000000000000001"',
  '',
].join('\n');

describe('scripts/deploy.sh', () => {
  it('creates a private .env on the first run, then stops', () => {
    const result = deploy();
    expect(result.code).toBe(1);
    expect(result.output).toContain('Created .env from .env.example');
    const envFile = join(dir, 'repo', '.env');
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    expect(result.calls.some((call) => call.includes('build'))).toBe(false);
  });

  it('names missing keys without printing any value', () => {
    const result = deploy({
      env: `DISCORD_TOKEN=${TOKEN}\nDISCORD_GUILD_ID=\n`,
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      'Missing in .env: DISCORD_GUILD_ID DISCORD_OWNER_ID',
    );
    expect(result.output).not.toContain(TOKEN);
  });

  it('builds and starts only its own project, waits for healthy, and runs the doctor', () => {
    const result = deploy({ env: FULL_ENV });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('Healthy.');
    expect(result.output).toContain('✓ DISCORD_TOKEN');
    expect(result.output).not.toContain(TOKEN);
    expect(existsSync(join(dir, 'repo', 'data'))).toBe(true);

    for (const call of result.calls) {
      // Every compose call names this project, and nothing else is touched.
      if (call.startsWith('compose ') && call !== 'compose version') {
        expect(call).toMatch(/^compose --project-name ak-notifier /);
      }
      expect(call).not.toMatch(
        /\b(prune|rm|rmi|stop|kill|down|restart|jellyfin|update|network|volume)\b/,
      );
    }
    expect(result.calls).toContain(
      'compose --project-name ak-notifier build --pull bot',
    );
    expect(result.calls).toContain(
      'compose --project-name ak-notifier up -d bot',
    );
  });

  it('shows the logs and fails when the bot keeps restarting', () => {
    const result = deploy({
      env: FULL_ENV,
      health: 'starting',
      state: 'restarting',
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain('The bot is restarting');
    expect(result.output).toContain('log line: started');
    expect(result.output).toContain('scripts/doctor.sh');
  });

  it('gives up after the wait when the bot never turns healthy', () => {
    const result = deploy({ env: FULL_ENV, health: 'starting' });
    expect(result.code).toBe(1);
    expect(result.output).toContain('The bot is starting');
  });

  it('makes APP_SECRET once, keeps it, and never prints it', () => {
    const envFile = join(dir, 'repo', '.env');
    const first = deploy({ env: `${FULL_ENV}APP_SECRET=\n` });
    expect(first.code, first.output).toBe(0);
    expect(first.output).toContain('Made APP_SECRET in .env (value not shown)');
    const made = /^APP_SECRET=(.*)$/m.exec(readFileSync(envFile, 'utf8'))?.[1];
    expect(made).toMatch(/^[0-9a-f]{64}$/);
    expect(first.output).not.toContain(made);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);

    const second = deploy();
    expect(second.code, second.output).toBe(0);
    expect(second.output).not.toContain('Made APP_SECRET');
    expect(readFileSync(envFile, 'utf8')).toContain(`APP_SECRET=${made}`);
    expect(readFileSync(envFile, 'utf8').match(/^APP_SECRET=/gm)).toHaveLength(
      1,
    );

    // With no APP_SECRET line at all, one is added.
    const added = deploy({ env: FULL_ENV });
    expect(added.code, added.output).toBe(0);
    expect(readFileSync(envFile, 'utf8')).toMatch(/^APP_SECRET=[0-9a-f]{64}$/m);
  });

  it('accepts offline mode without Discord keys', () => {
    const result = deploy({ env: 'DISCORD_MODE=offline\n' });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('DISCORD_MODE=offline');
  });
});
