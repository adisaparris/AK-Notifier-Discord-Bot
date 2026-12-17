import {
  applyPendingRestore,
  BACKUP_MADE_KEY,
  lastAliveOf,
} from '../db/backup.js';
import { openDatabase } from '../db/database.js';
import { Store } from '../db/store.js';
import { HEARTBEAT_KEY } from '../heartbeat.js';
import { DAY } from './clock.js';
import { timeLabel } from './release.js';

// After a restore (PLAN.md section 10: "picks up where it left off with no
// repeats"). A backup is a moment in the past. The copy of the bot that ran
// after it kept posting, so any alert that would have gone out before that
// copy stopped (waiting in the backup, or found after the restore) is taken
// as sent. Each is listed in Activity with the reason and a Resend button
// instead of being posted again. Everything due after goes out as usual.

/** The last restore: when, from a backup made when, and up to when it assumed. */
export const RESTORE_SETTING = 'restore:last';
/** New items found this soon after a restore are checked against its cut. */
const AFTER_RESTORE_MS = DAY;

export interface RestoreRecord {
  /** When the backup was swapped in. */
  at: number;
  /** When the backup was made, if it says. */
  backupMadeAt: number | null;
  /** Taken as sent up to here: when the copy before was last alive. */
  cut: number;
  /** Waiting alerts and messages not sent again. */
  skipped: number;
}

/**
 * Opens the database as the bot starts: a restore staged by the dashboard or
 * scripts/restore.sh is swapped in first, then settled, before anything is
 * sent. `kept` is where the replaced database was set aside.
 */
export function openAtStart(
  databasePath: string,
  now: number,
  timeZone: string,
): { store: Store; restored?: RestoreRecord & { kept: string } } {
  const kept = applyPendingRestore(databasePath, now);
  const store = new Store(openDatabase(databasePath));
  if (!kept) return { store };
  const record = settleRestore(
    store,
    { restoredAt: now, lastAlive: lastAliveOf(kept) },
    timeZone,
  );
  return { store, restored: { ...record, kept } };
}

/**
 * Runs once, at the start that swapped a backup in, before anything is sent.
 * `lastAlive` is the replaced database's last heartbeat; without one (a clean
 * folder), the copy before is taken to have run until now.
 */
export function settleRestore(
  store: Store,
  input: { restoredAt: number; lastAlive: number | undefined },
  timeZone: string,
): RestoreRecord {
  const stamp = Number(store.getSetting(BACKUP_MADE_KEY));
  const beat = Number(store.getSetting(HEARTBEAT_KEY));
  const made = valid(stamp) ? stamp : valid(beat) ? beat : null;
  const cut = Math.min(
    input.restoredAt,
    Math.max(input.lastAlive ?? input.restoredAt, made ?? 0),
  );
  const skipped = store.skipDueBy(
    cut,
    restoreReason(input.restoredAt, timeZone),
  );
  store.deleteSetting(BACKUP_MADE_KEY);
  const record: RestoreRecord = {
    at: input.restoredAt,
    backupMadeAt: made,
    cut,
    skipped,
  };
  store.setSettingJson(RESTORE_SETTING, record);
  return record;
}

/**
 * Why a new alert isn't posted: it would have gone out (`dueAt`) before the
 * last restore's cut, so the copy before the restore sent it. Undefined if it
 * should post as usual.
 */
export function restoreSkipReason(
  store: Store,
  dueAt: number,
  now: number,
  timeZone: string,
): string | undefined {
  const last = store.getSettingJson<RestoreRecord>(RESTORE_SETTING);
  if (!last || now - last.at > AFTER_RESTORE_MS || dueAt > last.cut)
    return undefined;
  return restoreReason(last.at, timeZone);
}

function restoreReason(restoredAt: number, timeZone: string): string {
  return `Not sent: it was due before the restore on ${timeLabel(restoredAt, timeZone)}, so the copy of the bot before the restore sent it. Resend it if it didn’t.`;
}

/** The DM to the owner after a restore. */
export function restoreNotice(record: RestoreRecord, timeZone: string): string {
  const from =
    record.backupMadeAt === null
      ? 'a backup'
      : `the backup made ${timeLabel(record.backupMadeAt, timeZone)}`;
  const skipped =
    record.skipped === 0
      ? ''
      : ` ${record.skipped} ${record.skipped === 1 ? 'message that was' : 'messages that were'} due before the restore ${record.skipped === 1 ? 'wasn’t' : 'weren’t'} sent again.`;
  return `♻️ Restored the bot’s data from ${from}, and picked up from there.${skipped} Nor is anything else that was due before the restore, since the copy before it sent it. The dashboard’s Activity lists each one with a Resend button.`;
}

function valid(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}
