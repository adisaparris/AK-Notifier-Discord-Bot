import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Db } from './database.js';
import { MIGRATIONS } from './migrations.js';

// Backup and restore from the dashboard's Settings (PLAN.md section 8).
// A backup is a consistent copy made with VACUUM INTO while the bot runs.
// A restore is checked, saved beside the database as "<name>.restore", and
// swapped in at the next start, before the database is opened; the copy it
// replaces is kept as "<name>.before-restore-<time>".

const HEADER = Buffer.from('SQLite format 3\0', 'latin1');
/** Saved in each backup: when it was made, so a restore knows what came after. */
export const BACKUP_MADE_KEY = 'backup:made_at';
/** The bot's heartbeat setting (src/heartbeat.ts), read here without importing it. */
const HEARTBEAT = 'heartbeat_at';
/** Tables a backup of this bot always has. */
const NEEDED = ['sources', 'follows', 'subscribers', 'events', 'deliveries'];

/**
 * Writes a consistent copy of the live database to `file`, noting in the
 * copy when it was made.
 */
export function backupTo(db: Db, file: string, madeAt: number): void {
  rmSync(file, { force: true });
  db.prepare('VACUUM INTO ?').run(file);
  const copy = new DatabaseSync(file);
  try {
    copy
      .prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      )
      .run(BACKUP_MADE_KEY, String(madeAt));
  } finally {
    copy.close();
  }
}

/**
 * When the bot using this database was last alive: its last heartbeat, or
 * undefined if the file can't be read. Used on the copy a restore set aside.
 */
export function lastAliveOf(file: string): number | undefined {
  if (!existsSync(file)) return undefined;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const value = Number(
      db.prepare('SELECT value FROM settings WHERE key = ?').get(HEARTBEAT)
        ?.value,
    );
    return Number.isFinite(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/** Why this file can't be restored, or undefined if it can. */
export function restoreProblem(file: string): string | undefined {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const ok = db.prepare('PRAGMA quick_check').get();
    if (ok?.quick_check !== 'ok') return 'The file is damaged.';
    const version = Number(
      db.prepare('PRAGMA user_version').get()?.user_version,
    );
    if (version > MIGRATIONS.length)
      return 'It is from a newer version of AK Notifier. Update first.';
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row.name)),
    );
    const missing = NEEDED.filter((name) => !tables.has(name));
    if (missing.length > 0)
      return 'It isn’t an AK Notifier backup: it has no follows.';
    return undefined;
  } catch {
    return 'It isn’t a database file.';
  } finally {
    db?.close();
  }
}

/** Checks an uploaded backup and saves it to be swapped in at the next start. */
export function stageRestore(
  databasePath: string,
  data: Buffer,
): { ok: true } | { ok: false; problem: string } {
  if (
    data.length < HEADER.length ||
    !data.subarray(0, HEADER.length).equals(HEADER)
  )
    return { ok: false, problem: 'It isn’t a database file.' };
  const checking = `${databasePath}.restore-check`;
  writeFileSync(checking, data, { mode: 0o600 });
  const problem = restoreProblem(checking);
  if (problem) {
    rmSync(checking, { force: true });
    return { ok: false, problem };
  }
  renameSync(checking, `${databasePath}.restore`);
  return { ok: true };
}

/**
 * At start, before the database opens: swaps in a staged restore. Returns
 * where the replaced database was kept, or undefined if there was none.
 */
export function applyPendingRestore(
  databasePath: string,
  now: number,
): string | undefined {
  const staged = `${databasePath}.restore`;
  if (databasePath === ':memory:' || !existsSync(staged)) return undefined;
  const kept = `${databasePath}.before-restore-${new Date(now)
    .toISOString()
    .replace(/[:.]/g, '-')}`;
  if (existsSync(databasePath)) renameSync(databasePath, kept);
  // The old database's journal belongs to it, not to the restored copy.
  for (const extra of ['-wal', '-shm'])
    if (existsSync(databasePath + extra))
      renameSync(databasePath + extra, kept + extra);
  renameSync(staged, databasePath);
  // Fold that journal into the kept copy (after a crash it can hold the last
  // changes), so the copy is one whole file that can itself be restored.
  if (existsSync(kept) && existsSync(`${kept}-wal`)) {
    try {
      const db = new DatabaseSync(kept);
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.close();
    } catch {
      // Kept as it is, journal beside it.
    }
  }
  return kept;
}
