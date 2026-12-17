import { accessSync, constants, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { RouteBases, Routes } from 'discord.js';
import { ConfigError, loadConfig } from './core/config.js';
import {
  BACKUP_SETTING,
  backupTimeLabel,
  listBackups,
} from './core/housekeeping.js';
import { schemaVersion } from './db/database.js';
import { MIGRATIONS } from './db/migrations.js';
import { WorkerRenderer } from './render/pool.js';
import {
  approvedSamples,
  JAPANESE_TITLE,
  loadSampleArt,
} from './render/samples.js';
import { HEARTBEAT_KEY } from './heartbeat.js';
import { VERSION } from './version.js';
import { checkSourceSettings } from './doctor-sources.js';

// `npm run doctor` (scripts/doctor.sh on the server): reports each setting as
// working, missing or rejected. It never prints a key, not even part of one.

type Status = 'ok' | 'warn' | 'fail' | 'info';
const MARK: Record<Status, string> = {
  ok: '✓',
  warn: '!',
  fail: '✗',
  info: '·',
};

export interface DoctorOptions {
  env: Record<string, string | undefined>;
  fetch?: typeof fetch;
  now?: number;
  write: (line: string) => void;
  /** Draws test cards; returns the first card's time and the slowest after it, in ms. */
  drawCards?: () => Promise<{ first: number; slowest: number }>;
}

/** A card must render in under this on the server (PLAN.md, Phase 2). */
export const CARD_TIME_LIMIT_MS = 2000;

/**
 * Draws a few sample cards in the render worker, as the bot does: the first
 * one loads the fonts. A Japanese title checks the CJK fonts are there.
 */
export async function drawTestCards(): Promise<{
  first: number;
  slowest: number;
}> {
  const renderer = new WorkerRenderer();
  try {
    const art = loadSampleArt();
    const samples = approvedSamples(art);
    const time = async (card: Parameters<typeof renderer.render>[0]) => {
      const started = performance.now();
      await renderer.render(card);
      return Math.round(performance.now() - started);
    };
    const first = await time({ ...samples.episode, theme: 'cinematic' });
    const rest = [
      await time({ ...samples.video, theme: 'neon' }),
      await time({ ...samples.podcast, theme: 'minimal' }),
      await time({
        ...samples.episode,
        heading: JAPANESE_TITLE,
        theme: 'manga',
        soundEffect: 'boom',
      }),
    ];
    return { first, slowest: Math.max(...rest) };
  } finally {
    await renderer.close();
  }
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

/** Returns the exit code: 0 when nothing failed. */
export async function runDoctor(options: DoctorOptions): Promise<number> {
  const { env, write } = options;
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now();
  let failed = false;
  const report = (status: Status, name: string, text: string) => {
    if (status === 'fail') failed = true;
    write(`  ${MARK[status]} ${name.padEnd(18)} ${text}`);
  };

  const mode = env.DISCORD_MODE?.trim() || 'live';
  write(`AK Notifier doctor (version ${VERSION}, ${mode} mode)`);

  // The Discord settings are checked one by one below, so that one problem
  // doesn't hide the others. Everything else is read the same way the bot does.
  let config;
  try {
    config = loadConfig({
      ...env,
      DISCORD_MODE: 'offline',
      DISCORD_TOKEN: undefined,
      DISCORD_GUILD_ID: undefined,
      DISCORD_OWNER_ID: undefined,
    });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    write(error.message);
    return 1;
  }

  if (mode === 'offline') {
    report(
      'info',
      'Discord',
      'not used: offline mode writes to offline-discord.json',
    );
  } else {
    const token = env.DISCORD_TOKEN?.trim();
    const guildId = env.DISCORD_GUILD_ID?.trim();
    const ownerId = env.DISCORD_OWNER_ID?.trim();
    const call = async (path: string): Promise<Reply> => {
      const response = await doFetch(`${RouteBases.api}${path}`, {
        headers: {
          Authorization: `Bot ${token ?? ''}`,
          'User-Agent': `DiscordBot (ak-notifier, ${VERSION})`,
        },
        signal: AbortSignal.timeout(10_000),
      });
      const body = (await response.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      return { status: response.status, body };
    };

    let tokenWorks = false;
    if (!token) {
      report(
        'fail',
        'DISCORD_TOKEN',
        'missing: add it to .env (docs/SETUP.md, step 2)',
      );
    } else {
      try {
        const me = await call('/users/@me');
        if (me.status === 200) {
          tokenWorks = true;
          report(
            'ok',
            'DISCORD_TOKEN',
            `working: signed in as ${clean(me.body.username)}`,
          );
        } else if (me.status === 401) {
          report(
            'fail',
            'DISCORD_TOKEN',
            'rejected by Discord: reset the token on the Bot page and put the new one in .env',
          );
        } else {
          report(
            'fail',
            'DISCORD_TOKEN',
            `could not check: Discord answered ${me.status}`,
          );
        }
      } catch (error) {
        report(
          'fail',
          'DISCORD_TOKEN',
          `could not reach Discord: ${reason(error)}`,
        );
      }
    }

    if (tokenWorks) {
      try {
        const app = await call(Routes.currentApplication());
        if (app.status === 200 && app.body.bot_public === true) {
          report(
            'warn',
            'Public Bot',
            'on: anyone with the invite link could add the bot. Turn it off on the Bot page.',
          );
        } else if (app.status === 200) {
          report('ok', 'Public Bot', 'off');
        }
      } catch {
        // Only advice; the checks below matter more.
      }
    }

    let guildWorks = false;
    if (!guildId) {
      report(
        'fail',
        'DISCORD_GUILD_ID',
        'missing: add it to .env (docs/SETUP.md, step 4)',
      );
    } else if (!/^\d{17,20}$/.test(guildId)) {
      report(
        'fail',
        'DISCORD_GUILD_ID',
        'not a Discord ID: it should be 17 to 20 digits',
      );
    } else if (!tokenWorks) {
      report('info', 'DISCORD_GUILD_ID', 'not checked: needs a working token');
    } else {
      try {
        const guild = await call(Routes.guild(guildId));
        if (guild.status === 200) {
          guildWorks = true;
          report(
            'ok',
            'DISCORD_GUILD_ID',
            `working: the bot is in ${clean(guild.body.name)}`,
          );
        } else if ([403, 404].includes(guild.status)) {
          report(
            'fail',
            'DISCORD_GUILD_ID',
            'rejected: the bot is not in this server. Invite it with the link in docs/SETUP.md, step 3',
          );
        } else {
          report(
            'fail',
            'DISCORD_GUILD_ID',
            `could not check: Discord answered ${guild.status}`,
          );
        }
      } catch (error) {
        report(
          'fail',
          'DISCORD_GUILD_ID',
          `could not reach Discord: ${reason(error)}`,
        );
      }
    }

    if (!ownerId) {
      report(
        'fail',
        'DISCORD_OWNER_ID',
        'missing: add it to .env (docs/SETUP.md, step 4)',
      );
    } else if (!/^\d{17,20}$/.test(ownerId)) {
      report(
        'fail',
        'DISCORD_OWNER_ID',
        'not a Discord ID: it should be 17 to 20 digits',
      );
    } else if (!guildWorks || !guildId) {
      report(
        'info',
        'DISCORD_OWNER_ID',
        'not checked: needs a working token and server',
      );
    } else {
      try {
        const member = await call(Routes.guildMember(guildId, ownerId));
        const user = member.body.user as Record<string, unknown> | undefined;
        if (member.status === 200) {
          report(
            'ok',
            'DISCORD_OWNER_ID',
            `working: ${clean(user?.username)} is in the server`,
          );
        } else if (member.status === 404) {
          report(
            'fail',
            'DISCORD_OWNER_ID',
            'rejected: nobody in the server has this ID. Copy your own ID (docs/SETUP.md, step 4)',
          );
        } else {
          report(
            'fail',
            'DISCORD_OWNER_ID',
            `could not check: Discord answered ${member.status}`,
          );
        }
      } catch (error) {
        report(
          'fail',
          'DISCORD_OWNER_ID',
          `could not reach Discord: ${reason(error)}`,
        );
      }
    }
  }

  report('ok', 'DEFAULT_TIME_ZONE', config.defaultTimeZone);
  await checkSourceSettings(config, doFetch, report);

  try {
    accessSync(config.dataDir, constants.W_OK);
    report('ok', 'Data folder', `${config.dataDir} can be written`);
  } catch {
    report(
      'fail',
      'Data folder',
      `${config.dataDir} is missing or cannot be written by this user`,
    );
  }

  let running = false;
  if (!existsSync(config.databasePath)) {
    report(
      'info',
      'Database',
      'not created yet: the bot creates it when it starts',
    );
  } else {
    try {
      const db = new DatabaseSync(config.databasePath, {
        readOnly: true,
        timeout: 5000,
      });
      try {
        const version = schemaVersion(db);
        report(
          version === MIGRATIONS.length ? 'ok' : 'warn',
          'Database',
          version === MIGRATIONS.length
            ? `schema ${version}, up to date`
            : `schema ${version}; this version updates it to ${MIGRATIONS.length} when the bot starts`,
        );
        const row = db
          .prepare('SELECT value FROM settings WHERE key = ?')
          .get(HEARTBEAT_KEY);
        const beat = Number(row?.value ?? 0);
        const age = Math.round((now - beat) / 1000);
        running = beat > 0 && age <= 60;
        if (running) {
          report('ok', 'Bot', `running: last heartbeat ${age} s ago`);
        } else {
          report(
            'info',
            'Bot',
            beat > 0
              ? `not running: last seen ${age} s ago`
              : 'has not run yet',
          );
        }
        if (config.spotifyClientId) spotifyLogin(db, now, report);
        backups(db, config.dataDir, now, report);
      } finally {
        db.close();
      }
    } catch (error) {
      report('fail', 'Database', `could not open it: ${reason(error)}`);
    }
  }

  // Run inside the bot's container (scripts/doctor.sh), 127.0.0.1 is the bot.
  if (running) {
    try {
      await doFetch(`http://127.0.0.1:${config.webPort}/`, {
        signal: AbortSignal.timeout(3000),
      });
      report(
        'ok',
        'Web server',
        `listening on port ${config.webPort}, for tailscale serve`,
      );
    } catch (error) {
      report(
        'warn',
        'Web server',
        `not answering on port ${config.webPort}: ${reason(error)}. The Spotify login needs it; see the bot's log`,
      );
    }
  }

  try {
    const { first, slowest } = await (options.drawCards ?? drawTestCards)();
    report(
      slowest < CARD_TIME_LIMIT_MS ? 'ok' : 'warn',
      'Cards',
      slowest < CARD_TIME_LIMIT_MS
        ? `working: a card takes up to ${slowest} ms (the first after a start, ${first} ms)`
        : `slow: a card took ${slowest} ms, over the ${CARD_TIME_LIMIT_MS / 1000} s target`,
    );
  } catch (error) {
    report('fail', 'Cards', `could not draw a test card: ${reason(error)}`);
  }

  write(
    failed ? 'Something needs fixing: see the ✗ lines above.' : 'All good.',
  );
  return failed ? 1 : 0;
}

/** The nightly backups: the newest, how many are kept, and any failure. */
function backups(
  db: DatabaseSync,
  dataDir: string,
  now: number,
  report: (status: Status, name: string, text: string) => void,
): void {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(BACKUP_SETTING);
  let last: { ok?: boolean; error?: string } | undefined;
  try {
    last = row ? (JSON.parse(String(row.value)) as typeof last) : undefined;
  } catch {
    last = undefined;
  }
  const files = listBackups(dataDir);
  const newest = files[0];
  if (last?.ok === false)
    report(
      'warn',
      'Backups',
      `the last one failed: ${last.error ?? 'no reason given'}. Run scripts/backup.sh to try now`,
    );
  else if (!newest)
    report(
      'info',
      'Backups',
      `none yet: the bot makes one every night at ${backupTimeLabel()}`,
    );
  else
    report(
      now - newest.at > 48 * 3_600_000 ? 'warn' : 'ok',
      'Backups',
      `newest from ${newest.date}, ${files.length} kept in data/backups`,
    );
}

/** The saved Spotify login: when it must be renewed. Never the token. */
function spotifyLogin(
  db: DatabaseSync,
  now: number,
  report: (status: Status, name: string, text: string) => void,
): void {
  let row: Record<string, unknown> | undefined;
  try {
    row = db
      .prepare(
        "SELECT account, expires_at FROM connections WHERE service = 'spotify'",
      )
      .get();
  } catch {
    return; // An older database, from before the Spotify login existed.
  }
  if (!row) {
    report(
      'warn',
      'Spotify login',
      'not connected: /setup in Discord has the Connect Spotify button',
    );
    return;
  }
  const expires = Number(row.expires_at);
  const days = Math.floor((expires - now) / 86_400_000);
  report(
    days < 0 ? 'fail' : days <= 14 ? 'warn' : 'ok',
    'Spotify login',
    days < 0
      ? 'ran out: reconnect with /setup in Discord'
      : `connected as ${clean(row.account)}; reconnect within ${days} days (/setup)`,
  );
}

/** Text from Discord, shown safely on one line. */
function clean(value: unknown): string {
  const text = typeof value === 'string' ? value : '?';
  // eslint-disable-next-line no-control-regex
  return `"${text.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 100)}"`;
}

function reason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === 'TimeoutError') return 'timed out';
  // fetch puts the useful part (such as ENOTFOUND) in the cause.
  const cause = error.cause instanceof Error ? error.cause.message : undefined;
  return cause ? `${error.message}: ${cause}` : error.message;
}

if (import.meta.main) {
  runDoctor({
    env: process.env,
    write: (line) => process.stdout.write(`${line}\n`),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${reason(error)}\n`);
      process.exitCode = 1;
    },
  );
}
