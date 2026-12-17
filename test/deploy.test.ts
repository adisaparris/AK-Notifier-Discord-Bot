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
  *" ps -q --status running bot") [[ -n $FAKE_RUNNING ]] && echo c0ffee ;;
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
  // Whether Docker starts at boot, asked and never changed.
  writeFileSync(
    join(bin, 'systemctl'),
    '#!/bin/sh\nprintf \'systemctl %s\\n\' "$*" >>"$CALLS"\n[ "$1 $2" = "is-enabled docker.service" ] && echo "$FAKE_ON_BOOT"\nexit 0\n',
  );
  chmodSync(join(bin, 'systemctl'), 0o755);
  calls = join(dir, 'calls.log');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function deploy(
  options: {
    env?: string;
    health?: string;
    state?: string;
    pull?: boolean;
    running?: boolean;
    onBoot?: string;
  } = {},
) {
  if (options.env !== undefined) {
    writeFileSync(join(dir, 'repo', '.env'), options.env);
  }
  const result = spawnSync(
    '/bin/bash',
    [
      join(dir, 'repo', 'scripts', 'deploy.sh'),
      ...(options.pull ? [] : ['--no-pull']),
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: dir,
        CALLS: calls,
        FAKE_HEALTH: options.health ?? 'healthy',
        FAKE_STATE: options.state ?? 'running',
        FAKE_RUNNING: options.running ? '1' : '',
        FAKE_ON_BOOT: options.onBoot ?? 'enabled',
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

  it('adds settings that .env.example gained, and keeps every line already there', () => {
    const envFile = join(dir, 'repo', '.env');
    const before = `${FULL_ENV}LOG_LEVEL=debug\n# YOUTUBE_API_KEY=\n`;
    const first = deploy({ env: before });
    expect(first.code, first.output).toBe(0);
    const after = readFileSync(envFile, 'utf8');

    // What was there is untouched, and the new settings follow it.
    expect(after.startsWith(before)).toBe(true);
    expect(after).toContain('# ---- Sources (Phase 3) ----');
    expect(after).toContain('# Twitch app:');
    for (const key of [
      'TWITCH_CLIENT_ID',
      'TWITCH_CLIENT_SECRET',
      'SPOTIFY_CLIENT_ID',
      'SPOTIFY_CLIENT_SECRET',
      'PUBLIC_URL',
      'OWNER_TAILSCALE_LOGIN',
    ]) {
      expect(after).toMatch(new RegExp(`^${key}=$`, 'm'));
    }
    expect(after).toMatch(/^WEB_PORT=8420$/m);
    // Already set, or deliberately commented out: not added again.
    expect(after.match(/^LOG_LEVEL=/gm)).toHaveLength(1);
    expect(after).not.toMatch(/^YOUTUBE_API_KEY=/m);
    expect(after.match(/^DISCORD_TOKEN=/gm)).toHaveLength(1);
    // APP_SECRET is filled in where its note put it.
    expect(after).toMatch(
      /Encrypts the saved Spotify login[^\n]*\n[^\n]*\nAPP_SECRET=[0-9a-f]{64}\n/,
    );
    expect(after.match(/^APP_SECRET=/gm)).toHaveLength(1);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);

    expect(first.output).toMatch(
      /Added new settings to the end of \.env: DISCORD_MODE DEFAULT_TIME_ZONE TWITCH_CLIENT_ID .*APP_SECRET WEB_PORT/,
    );
    expect(first.output).not.toContain('YOUTUBE_API_KEY');
    expect(first.output).not.toContain(TOKEN);

    const second = deploy();
    expect(second.code, second.output).toBe(0);
    expect(second.output).not.toContain('Added new settings');
    expect(readFileSync(envFile, 'utf8')).toBe(after);
  });

  it('runs the new version of itself when an update changed it', () => {
    writeFileSync(
      join(bin, 'git'),
      String.raw`#!/usr/bin/env bash
printf 'git %s
' "$*" >>"$CALLS"
case "$1" in
  pull) printf '
# changed by the update
' >>scripts/deploy.sh ;;
  log) echo "abc1234 Newer code" ;;
esac
exit 0
`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const result = deploy({ env: FULL_ENV, pull: true });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      'This script changed in the update: running the new version.',
    );
    expect(
      result.calls.filter((call) => call === 'git pull --ff-only'),
    ).toHaveLength(1);
    expect(
      result.calls.filter((call) => call.includes(' build ')),
    ).toHaveLength(1);
    expect(result.output).toContain('Healthy.');
  });

  it('backs up the database before an update, when the bot is running', () => {
    const first = deploy({ env: FULL_ENV });
    expect(first.calls.some((call) => call.includes('backup.js'))).toBe(false);

    const result = deploy({ env: FULL_ENV, running: true });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      '== Backing up the database before the update',
    );
    // The calls of both runs are in the log: look at the second's.
    const backup = result.calls.lastIndexOf(
      'compose --project-name ak-notifier exec -T bot node dist/cli/backup.js',
    );
    const build = result.calls.lastIndexOf(
      'compose --project-name ak-notifier build --pull bot',
    );
    expect(backup).toBeGreaterThan(-1);
    expect(backup).toBeLessThan(build);
  });

  it('says whether Docker, and so the bot, comes back after a reboot, and changes nothing', () => {
    const on = deploy({ env: FULL_ENV });
    expect(on.output).toContain(
      'Docker starts with the server, and brings the bot back by itself.',
    );
    const off = deploy({ onBoot: 'disabled' });
    expect(off.code, off.output).toBe(0);
    expect(off.output).toContain(
      'Docker is not set to start with the server, so the bot would stay off after a reboot.',
    );
    expect(off.output).toContain('sudo systemctl enable docker');
    for (const call of [...on.calls, ...off.calls].filter((call) =>
      call.startsWith('systemctl '),
    ))
      expect(call).toMatch(/^systemctl is-enabled [\w.]+$/);
  });

  it('accepts offline mode without Discord keys', () => {
    const result = deploy({ env: 'DISCORD_MODE=offline\n' });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('DISCORD_MODE=offline');
  });
});
