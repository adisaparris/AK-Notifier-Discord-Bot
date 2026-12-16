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
/** Tables a backup of this bot always has. */
const NEEDED = ['sources', 'follows', 'subscribers', 'events', 'deliveries'];

/** Writes a consistent copy of the live database to `file`. */
export function backupTo(db: Db, file: string): void {
  rmSync(file, { force: true });
  db.prepare('VACUUM INTO ?').run(file);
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
  return kept;
}
