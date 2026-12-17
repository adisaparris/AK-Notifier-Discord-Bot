import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { loadConfig } from '../core/config.js';
import { backupPath, listBackups } from '../core/housekeeping.js';
import { errorMessage } from '../core/logger.js';
import { timeLabel } from '../core/release.js';
import { BACKUP_MADE_KEY, stageRestore } from '../db/backup.js';

// A restore by hand. On the server: scripts/restore.sh <backup>, which runs
// this inside the bot's container and then restarts the bot. This checks the
// file and stages it; the bot swaps it in as it starts, keeping the database
// it replaces beside it. Nothing here needs a key.

const USAGE = `Usage: scripts/restore.sh <backup>

  <backup> is one of the backups in data/backups (scripts/backup.sh --list),
  by name, or the path to a backup file from anywhere on the server.

It checks the file, then restarts the bot, which swaps it in. The database it
replaces is kept beside it as data/ak-notifier.db.before-restore-<time>.`;

export function runRestoreCli(
  argv: string[],
  env: Record<string, string | undefined>,
  write: (line: string) => void,
): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { help: { type: 'boolean', short: 'h', default: false } },
  });
  const [given] = positionals;
  if (values.help || !given || positionals.length > 1) {
    write(USAGE);
    return values.help ? 0 : 2;
  }
  const config = loadConfig({ ...env, DISCORD_MODE: 'offline' });

  // A nightly backup by name, or a path.
  const named = backupPath(config.dataDir, basename(given));
  const file =
    named && given === basename(given) && existsSync(named)
      ? named
      : resolve(given);
  if (!existsSync(file)) {
    write(`There’s no backup at ${given}.`);
    const newest = listBackups(config.dataDir)[0];
    if (newest) write(`The newest in data/backups is ${newest.name}.`);
    return 1;
  }

  let data: Buffer;
  try {
    data = readFileSync(file);
  } catch (error) {
    write(`Can’t read ${given}: ${errorMessage(error)}`);
    return 1;
  }
  const staged = stageRestore(config.databasePath, data);
  if (!staged.ok) {
    write(`Not restored: ${staged.problem}`);
    return 1;
  }
  const about = describe(
    `${config.databasePath}.restore`,
    config.defaultTimeZone,
  );
  write(`Checked ${basename(file)}: it opens and is whole.`);
  if (about) write(about);
  write('It is swapped in when the bot next starts.');
  return 0;
}

/** What a backup holds, in a line: when it was made, and its follows. */
function describe(file: string, timeZone: string): string | undefined {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const follows = Number(
      db.prepare('SELECT COUNT(*) AS n FROM follows').get()?.n ?? 0,
    );
    const made = Number(
      db
        .prepare('SELECT value FROM settings WHERE key = ?')
        .get(BACKUP_MADE_KEY)?.value,
    );
    const when =
      Number.isFinite(made) && made > 0
        ? `made ${timeLabel(made, timeZone)}, `
        : '';
    return `The backup was ${when}with ${follows} ${follows === 1 ? 'follow' : 'follows'}.`;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

if (import.meta.main) {
  try {
    process.exitCode = runRestoreCli(
      process.argv.slice(2),
      process.env,
      (line) => process.stdout.write(`${line}\n`),
    );
  } catch (error) {
    process.stderr.write(`restore: ${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
}
