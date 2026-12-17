import { parseArgs } from 'node:util';
import { loadConfig } from '../core/config.js';
import {
  BACKUP_KEEP,
  backupStatus,
  backupTimeLabel,
  listBackups,
  makeBackup,
} from '../core/housekeeping.js';
import { errorMessage } from '../core/logger.js';
import { timeLabel } from '../core/release.js';
import { openDatabase } from '../db/database.js';
import { Store } from '../db/store.js';

// A backup by hand. On the server: scripts/backup.sh. The bot makes one
// itself every night; this one is for before a change. It is the same file:
// today's, in data/backups, replacing an earlier one from today.

const USAGE = `Usage: scripts/backup.sh [--list]

  (nothing)   Back up the database now, into data/backups
  --list      List the backups kept there

The bot also backs up by itself every night at ${backupTimeLabel()} and keeps the last ${BACKUP_KEEP}.`;

export function runBackupCli(
  argv: string[],
  env: Record<string, string | undefined>,
  write: (line: string) => void,
  now = Date.now(),
): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      list: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    write(USAGE);
    return 0;
  }
  // Only the data folder and time zone are needed, never a key.
  const config = loadConfig({ ...env, DISCORD_MODE: 'offline' });

  if (values.list) {
    const files = listBackups(config.dataDir);
    if (files.length === 0) write('No backups yet in data/backups.');
    for (const file of files)
      write(
        `${file.name}  ${kb(file.bytes)}  ${timeLabel(file.at, config.defaultTimeZone)}`,
      );
    return 0;
  }

  const store = new Store(openDatabase(config.databasePath));
  try {
    const made = makeBackup(store, config.dataDir, now, config.defaultTimeZone);
    const kept = listBackups(config.dataDir).length;
    write(`Backed up to data/backups/${made.name} (${kb(made.bytes)}).`);
    write(
      `It opens and is whole. ${kept} ${kept === 1 ? 'backup is' : 'backups are'} kept there.`,
    );
    write(
      'Copy it off the server too, so a failed disk can’t take both: see docs/OPERATIONS.md.',
    );
    return 0;
  } catch (error) {
    write(`The backup failed: ${errorMessage(error)}`);
    const last = backupStatus(store);
    if (last?.ok === false) write('The dashboard shows this too.');
    return 1;
  } finally {
    store.db.close();
  }
}

function kb(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

if (import.meta.main) {
  try {
    process.exitCode = runBackupCli(
      process.argv.slice(2),
      process.env,
      (line) => process.stdout.write(`${line}\n`),
    );
  } catch (error) {
    process.stderr.write(`backup: ${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
}
