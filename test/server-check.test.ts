// scripts/server-check.sh runs on the owner's server next to Jellyfin, so it must
// only read, and must never print a key or password. These tests run it against
// fake versions of docker, tailscale, systemctl, ss and friends whose output
// contains planted secrets, and record every call it makes.

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(
  new URL('../scripts/server-check.sh', import.meta.url),
);

// Real tools the script may use. Anything not listed (or faked) is "not installed".
const REAL_TOOLS = [
  'awk',
  'cat',
  'cut',
  'date',
  'df',
  'free',
  'grep',
  'head',
  'id',
  'lscpu',
  'nproc',
  'python3',
  'readlink',
  'sed',
  'sort',
  'timeout',
  'tr',
  'uname',
];

const SECRETS = [
  'SECRET_ONE',
  'SECRET_TWO',
  'SECRET_THREE',
  'tskey-auth-kSECRETFOUR',
  'FAKE_SECRET_FIVE_abcdefghijklmnopqrstuvwxyz0123456789',
  'owner@example.com',
  'hunter2',
];

const FAKES: Record<string, string> = {
  docker: String.raw`
case "$1" in
  --version) echo "Docker version 29.1.0, build abc1234" ;;
  compose)
    case "$2" in
      version) echo "2.40.0" ;;
      ls) printf 'NAME      STATUS     CONFIG FILES\njellyfin  running(1) /srv/jellyfin/compose.yaml\n' ;;
      *) exit 1 ;;
    esac ;;
  info)
    if [ "$DOCKER_MODE" = denied ]; then
      echo "permission denied while trying to connect to the docker API at unix:///var/run/docker.sock" >&2
      exit 1
    fi
    case "$*" in
      *Warnings*) echo "WARNING: API is accessible on http://admin:SECRET_THREE@0.0.0.0:2375 without encryption." ;;
      *) echo "29.1.0|overlay2|/var/lib/docker|2|systemd|2|3|8|16658804736" ;;
    esac ;;
  ps)
    if [ "$2" = "-a" ]; then
      if [ "$JELLYFIN_MODE" = docker ]; then echo "jellyfin|jellyfin/jellyfin:10.11.0"; fi
      echo "watchtower|containrrr/watchtower:latest"
    else
      printf 'NAMES     IMAGE                       STATUS      PORTS\njellyfin  jellyfin/jellyfin:10.11.0   Up 3 days   0.0.0.0:8096->8096/tcp\n'
    fi ;;
  stats) printf 'NAME      CPU %%   MEM USAGE / LIMIT\njellyfin  1.20%%   512MiB / 15.5GiB\n' ;;
  inspect)
    printf '    Image:            jellyfin/jellyfin:10.11.0\n'
    printf '    CPU limit:        0 nano-CPUs\n'
    printf '    Memory limit:     0 bytes\n'
    printf '    Devices:          /dev/dri/renderD128\n'
    printf '    Compose file:     /srv/jellyfin/compose.yaml\n'
    printf '    Label:            com.example.api_key=SECRET_ONE\n'
    printf '      /srv/media -> /media (read-only)\n' ;;
  *) echo "unexpected docker call: $*" >&2; exit 1 ;;
esac`,

  tailscale: String.raw`
case "$1 $2" in
  "version "*) echo "1.90.0" ;;
  "status --json")
    echo '{"BackendState":"Running","Self":{"Online":true,"HostName":"box"},"CurrentTailnet":{"Name":"owner@example.com","MagicDNSEnabled":true},"CertDomains":["box.tail1234.ts.net"]}' ;;
  "serve status")
    printf 'https://box.tail1234.ts.net (tailnet only)\n|-- / proxy http://127.0.0.1:8096?token=SECRET_TWO\n# set up by owner@example.com\n' ;;
  "funnel status") echo "No serve config" ;;
  *) echo "unexpected tailscale call: $*" >&2; exit 1 ;;
esac`,

  systemctl: String.raw`
case "$1" in
  is-active) echo active ;;
  is-enabled) echo enabled ;;
  list-units)
    if [ "$JELLYFIN_MODE" = service ]; then echo "jellyfin.service loaded active running Jellyfin Media Server"; fi ;;
  show)
    printf 'ActiveState=active\nSubState=running\nUser=jellyfin\nEnvironment=TS_AUTHKEY=tskey-auth-kSECRETFOUR PASSWORD=hunter2\n' ;;
  *) echo "unexpected systemctl call: $*" >&2; exit 1 ;;
esac`,

  ss: String.raw`
case "$*" in
  "-H -tlnp")
    echo 'LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))'
    echo 'LISTEN 0 4096 0.0.0.0:8096 0.0.0.0:* users:(("docker-proxy",pid=2,fd=4))'
    if [ -n "$EXTRA_TCP_PORT" ]; then echo "LISTEN 0 511 127.0.0.1:$EXTRA_TCP_PORT 0.0.0.0:*"; fi ;;
  "-H -ulnp")
    echo 'UNCONN 0 0 0.0.0.0:7359 0.0.0.0:* users:(("jellyfin",pid=3,fd=5))' ;;
  *) echo "unexpected ss call: $*" >&2; exit 1 ;;
esac`,

  'dpkg-query': String.raw`
for pkg; do :; done # the last argument
case "$pkg" in
  docker-ce | tailscale)
    case "$2" in
      *Status-Status*) printf 'installed' ;;
      *Version*) printf '1.0-test' ;;
    esac ;;
  'jellyfin*')
    if [ "$JELLYFIN_MODE" = service ]; then
      printf 'installed jellyfin 10.11.0\ninstalled jellyfin-server 10.11.0\n'
    fi ;;
  *) exit 1 ;;
esac`,

  ps: String.raw`
echo "jellyfin 1234 3.0 4.1 680000 3-02:11:00 FAKE_SECRET_FIVE_abcdefghijklmnopqrstuvwxyz0123456789"`,
};

// Every call the script may make to the faked tools. Anything else fails the test.
const ALLOWED_CALLS: Record<string, RegExp> = {
  docker:
    /^docker (--version|compose version --short|compose ls --all|info --format .*|ps -a --format .*|ps --format .*|stats --no-stream --format .*|inspect --format .*)$/s,
  tailscale: /^tailscale (version|status --json|serve status|funnel status)$/,
  systemctl:
    /^systemctl (is-active tailscaled|is-enabled docker\.service|list-units --all --type=service --no-legend --plain jellyfin\*|show jellyfin\.service( -p \w+)+)$/,
  ss: /^ss -H -[tu]lnp$/,
  'dpkg-query': /^dpkg-query -W -f=\S+( \S+)* \S+$/,
  ps: /^ps -C jellyfin -o \S+$/,
};

let bash: string;
let workDir: string;
let realBin: string;
let fakeBin: string;

beforeAll(() => {
  bash = spawnSync('bash', ['-c', 'command -v bash'], {
    encoding: 'utf8',
  }).stdout.trim();
  workDir = mkdtempSync(join(tmpdir(), 'server-check-'));
  realBin = join(workDir, 'real-bin');
  fakeBin = join(workDir, 'fake-bin');
  mkdirSync(realBin);
  mkdirSync(fakeBin);

  for (const tool of REAL_TOOLS) {
    const found = spawnSync('bash', ['-c', `command -v ${tool}`], {
      encoding: 'utf8',
    }).stdout.trim();
    if (found) symlinkSync(found, join(realBin, tool));
  }

  for (const [name, body] of Object.entries(FAKES)) {
    const file = join(fakeBin, name);
    writeFileSync(
      file,
      `#!${bash}\nprintf '%s\\0' "${name} $*" >> "$CALL_LOG"\n${body}\n`,
    );
    chmodSync(file, 0o755);
  }
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

interface Run {
  status: number | null;
  output: string;
  calls: string[];
}

function runCheck(options: {
  fakes: boolean;
  env?: Record<string, string>;
}): Run {
  const callLog = join(
    workDir,
    `calls-${Math.random().toString(36).slice(2)}.log`,
  );
  writeFileSync(callLog, '');
  const result = spawnSync(bash, [SCRIPT], {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      PATH: options.fakes ? `${fakeBin}:${realBin}` : realBin,
      CALL_LOG: callLog,
      JELLYFIN_MODE: 'docker',
      DOCKER_MODE: 'ok',
      ...options.env,
    },
  });
  const calls = readFileSync(callLog, 'utf8').split('\0').filter(Boolean);
  return {
    status: result.status,
    output: result.stdout + result.stderr,
    calls,
  };
}

function expectNoSecrets(output: string): void {
  for (const secret of SECRETS) {
    expect(output, `report leaked ${secret}`).not.toContain(secret);
  }
}

function expectReadOnlyCalls(calls: string[]): void {
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    const tool = call.split(' ')[0] ?? '';
    const allowed = ALLOWED_CALLS[tool];
    expect(allowed, `unexpected tool: ${call}`).toBeDefined();
    expect(call, 'unexpected call').toMatch(allowed ?? /^$/);
  }
}

describe('scripts/server-check.sh', () => {
  it('reports Jellyfin in Docker, hides secrets and only reads', () => {
    const run = runCheck({ fakes: true });
    expect(run.status).toBe(0);
    expect(run.output).toContain('Docker container: jellyfin');
    expect(run.output).toContain('/srv/media -> /media (read-only)');
    expect(run.output).toMatch(/CPU limit:\s+none/);
    expect(run.output).toMatch(/Memory limit:\s+none/);
    expect(run.output).toContain('tcp 8096: listening');
    expect(run.output).toContain('tcp 8920: not listening');
    expect(run.output).toContain('udp 7359: listening');
    expect(run.output).toContain('Port 8420 (planned dashboard): free');
    expect(run.output).toMatch(/State:\s+Running/);
    expect(run.output).toMatch(/HTTPS certificates:\s+enabled/);
    expect(run.output).toMatch(/Starts at boot:\s+enabled/);
    expect(run.output).toContain('- Jellyfin: Docker container "jellyfin"');
    expect(run.output).toContain('<hidden>');
    expect(run.output).toContain('End of report. Nothing was changed.');
    expectNoSecrets(run.output);
    expectReadOnlyCalls(run.calls);
  });

  it('reports Jellyfin as an apt-installed systemd service', () => {
    const run = runCheck({ fakes: true, env: { JELLYFIN_MODE: 'service' } });
    expect(run.status).toBe(0);
    expect(run.output).toContain('systemd service: jellyfin.service');
    expect(run.output).toContain(
      '- Jellyfin: systemd service jellyfin.service, apt packages',
    );
    expectNoSecrets(run.output);
    expectReadOnlyCalls(run.calls);
  });

  it('explains when Docker is not readable by this user', () => {
    const run = runCheck({ fakes: true, env: { DOCKER_MODE: 'denied' } });
    expect(run.status).toBe(0);
    expect(run.output).toContain(
      '- Docker: installed, daemon not readable by this user',
    );
    expect(run.output).toContain('run this with sudo to see it');
    expectNoSecrets(run.output);
    expectReadOnlyCalls(run.calls);
  });

  it('flags the dashboard port when something already uses it', () => {
    const run = runCheck({ fakes: true, env: { EXTRA_TCP_PORT: '8420' } });
    expect(run.output).toContain('Port 8420 (planned dashboard): IN USE');
  });

  it('still finishes on a machine with none of the tools', () => {
    const run = runCheck({ fakes: false });
    expect(run.status).toBe(0);
    expect(run.output).toContain('Docker is not installed.');
    expect(run.output).toContain('Tailscale is not installed.');
    expect(run.output).toContain(
      '- Ports: could not be listed (ss is missing)',
    );
    expect(run.output).toContain('- Jellyfin: not found');
    expect(run.output).toContain('End of report. Nothing was changed.');
  });
});
