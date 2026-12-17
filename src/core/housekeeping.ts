import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { backupTo, restoreProblem } from '../db/backup.js';
import type { Store } from '../db/store.js';
import { HEARTBEAT_KEY } from '../heartbeat.js';
import type { CardMaker } from './cards.js';
import { HOUR } from './clock.js';
import { errorMessage, type Logger } from './logger.js';
import type { Notices } from './notices.js';
import { formatClock, localDate, localMinutes } from './release.js';

// Phase 7 (PLAN.md section 10): a nightly backup of the database keeping 14
// copies, cards (the artwork the bot drew) deleted after 30 days, and a note
// of each start, so the owner can see when the bot was down.

/** Nightly backups kept: two weeks. */
export const BACKUP_KEEP = 14;
/** The nightly backup runs at 3:30 AM server time, when little else does. */
export const BACKUP_TIME = 3 * 60 + 30;
/** The last backup's outcome. */
export const BACKUP_SETTING = 'backup:last';
/** Starts of the bot, newest last, with when the run before was last alive. */
export const RUNS_SETTING = 'runs:recent';
const RUNS_KEEP = 60;
/** A failed backup is tried again after this long. */
const BACKUP_RETRY_MS = HOUR;
const NIGHTLY = /^ak-notifier-(\d{4}-\d{2}-\d{2})\.sqlite$/;
/** A half-written file older than this was left by a stop. */
const LEFTOVER_MS = HOUR;

export interface BackupFile {
  name: string;
  /** The server-time date it was made on, YYYY-MM-DD. */
  date: string;
  bytes: number;
  /** When the file was written. */
  at: number;
}

export interface BackupStatus {
  at: number;
  ok: boolean;
  name?: string;
  bytes?: number;
  error?: string;
}

export interface RunRecord {
  startedAt: number;
  /** The run before this one was last alive then (its last heartbeat). */
  previousBeat: number | null;
}

export function backupDir(dataDir: string): string {
  return join(dataDir, 'backups');
}

/** The nightly backups, newest first. Other files in the folder are ignored. */
export function listBackups(dataDir: string): BackupFile[] {
  let names: string[];
  try {
    names = readdirSync(backupDir(dataDir));
  } catch {
    return [];
  }
  const files: BackupFile[] = [];
  for (const name of names) {
    const date = NIGHTLY.exec(name)?.[1];
    if (!date) continue;
    try {
      const stat = statSync(join(backupDir(dataDir), name));
      if (stat.isFile())
        files.push({ name, date, bytes: stat.size, at: stat.mtimeMs });
    } catch {
      // Deleted meanwhile.
    }
  }
  return files.sort((a, b) => b.date.localeCompare(a.date));
}

/** A backup file's path, or undefined if the name isn't one of ours. */
export function backupPath(dataDir: string, name: string): string | undefined {
  return NIGHTLY.test(name) ? join(backupDir(dataDir), name) : undefined;
}

/**
 * Makes today's backup now (replacing today's if there is one), checks that
 * it opens and is whole, then deletes all but the newest `BACKUP_KEEP`.
 */
export function makeBackup(
  store: Store,
  dataDir: string,
  now: number,
  timeZone: string,
): BackupFile {
  const dir = backupDir(dataDir);
  const date = localDate(now, timeZone);
  const name = `ak-notifier-${date}.sqlite`;
  // Written beside the others under a name that isn't one, until it's checked.
  const partial = join(dir, `.${name}.partial`);
  try {
    mkdirSync(dir, { recursive: true });
    backupTo(store.db, partial, now);
    const problem = restoreProblem(partial);
    if (problem) throw new Error(`the copy failed its check: ${problem}`);
    renameSync(partial, join(dir, name));
  } catch (error) {
    try {
      rmSync(partial, { force: true });
    } catch {
      // Nothing to tidy.
    }
    store.setSettingJson(BACKUP_SETTING, {
      at: now,
      ok: false,
      error: errorMessage(error),
    } satisfies BackupStatus);
    throw error;
  }
  pruneBackups(dataDir, BACKUP_KEEP);
  const file = listBackups(dataDir).find((each) => each.name === name);
  const made: BackupFile = file ?? { name, date, bytes: 0, at: now };
  store.setSettingJson(BACKUP_SETTING, {
    at: now,
    ok: true,
    name,
    bytes: made.bytes,
  } satisfies BackupStatus);
  return made;
}

/** Deletes all but the newest `keep` nightly backups; returns their names. */
export function pruneBackups(dataDir: string, keep: number): string[] {
  const removed: string[] = [];
  for (const file of listBackups(dataDir).slice(keep)) {
    rmSync(join(backupDir(dataDir), file.name), { force: true });
    removed.push(file.name);
  }
  return removed;
}

export function backupStatus(store: Store): BackupStatus | undefined {
  return store.getSettingJson<BackupStatus>(BACKUP_SETTING);
}

/**
 * When the run before this start was last alive. After a restore that is the
 * restore's cut, as for what is sent again: the backup's own heartbeat would
 * count every day since the backup as time off.
 */
export function lastBeatBefore(
  store: Store,
  restored?: { cut: number },
): number | null {
  if (restored) return restored.cut;
  const beat = Number(store.getSetting(HEARTBEAT_KEY));
  return Number.isFinite(beat) && beat > 0 ? beat : null;
}

/** Notes this start, and when the run before it was last alive. */
export function recordStart(
  store: Store,
  startedAt: number,
  previousBeat: number | null,
): void {
  const runs = store.getSettingJson<RunRecord[]>(RUNS_SETTING) ?? [];
  runs.push({ startedAt, previousBeat });
  store.setSettingJson(RUNS_SETTING, runs.slice(-RUNS_KEEP));
}

export function recentRuns(store: Store): RunRecord[] {
  return store.getSettingJson<RunRecord[]>(RUNS_SETTING) ?? [];
}

export interface HousekeepingOptions {
  store: Store;
  dataDir: string;
  timeZone: string;
  now: () => number;
  log: Logger;
  cards?: CardMaker | undefined;
  notices?: Notices | undefined;
}

/**
 * What runs in the background: tonight's backup once it is due, and the
 * cleanup of old cards. `run` is cheap when nothing is due, so the app calls
 * it every few minutes; a missed night (the bot was off) is made up as soon
 * as it runs again.
 */
export class Housekeeping {
  private readonly options: HousekeepingOptions;
  private lastFailure = 0;

  constructor(options: HousekeepingOptions) {
    this.options = options;
  }

  /** Whether tonight's backup is due: none yet today, and past 3:30 AM. */
  backupDue(now: number): boolean {
    const { dataDir, timeZone } = this.options;
    if (localMinutes(now, timeZone) < BACKUP_TIME) return false;
    if (now - this.lastFailure < BACKUP_RETRY_MS) return false;
    const today = localDate(now, timeZone);
    return !listBackups(dataDir).some((file) => file.date === today);
  }

  run(): { backup?: BackupFile } {
    const { store, dataDir, timeZone, log, cards, notices } = this.options;
    const now = this.options.now();
    cards?.prune();
    removeLeftovers(dataDir, now);
    if (!this.backupDue(now)) return {};
    try {
      const backup = makeBackup(store, dataDir, now, timeZone);
      log.info('Nightly backup made', {
        file: backup.name,
        kb: Math.round(backup.bytes / 1024),
        kept: Math.min(listBackups(dataDir).length, BACKUP_KEEP),
      });
      return { backup };
    } catch (error) {
      this.lastFailure = now;
      log.error('The nightly backup failed', { error: errorMessage(error) });
      notices?.notifyOwner(
        `backup-failed:${localDate(now, timeZone)}`,
        `⚠️ Tonight’s backup of the bot’s database failed: ${errorMessage(error)}. I’ll try again in an hour. The dashboard’s Settings can make one now.`,
      );
      return {};
    }
  }
}

/**
 * Half-written files a stop left in the backups folder (".<name>.partial",
 * ".download-<time>.sqlite"), once they are an hour old.
 */
export function removeLeftovers(dataDir: string, now: number): string[] {
  const dir = backupDir(dataDir);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    if (!name.startsWith('.')) continue;
    try {
      const path = join(dir, name);
      const stat = statSync(path);
      if (stat.isFile() && now - stat.mtimeMs > LEFTOVER_MS) {
        rmSync(path, { force: true });
        removed.push(name);
      }
    } catch {
      // Gone meanwhile.
    }
  }
  return removed;
}

/** "3:30 AM": when the nightly backup runs. */
export function backupTimeLabel(): string {
  const clock = formatClock(BACKUP_TIME);
  const [hours = 0, minutes = 0] = clock.split(':').map(Number);
  const suffix = hours < 12 ? 'AM' : 'PM';
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${suffix}`;
}

/** How long the bot was down before each start in the window. */
export function downtimes(
  runs: readonly RunRecord[],
  since: number,
): { at: number; downMs: number }[] {
  return runs
    .filter((run) => run.startedAt >= since && run.previousBeat !== null)
    .map((run) => ({
      at: run.startedAt,
      downMs: Math.max(0, run.startedAt - (run.previousBeat ?? run.startedAt)),
    }));
}
