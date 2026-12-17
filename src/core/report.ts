import type { ActivityRow, Store } from '../db/store.js';
import { activityEntry } from './activity.js';
import { DAY, HOUR, MINUTE } from './clock.js';
import { downtimes, recentRuns } from './housekeeping.js';
import { timeLabel } from './release.js';

// The run report on Activity (PLAN.md section 10: "It has run for 7 days
// with no missed or duplicate alerts in Activity"). It reads only the
// database, never a service.

/** The window the owner checks. */
export const REPORT_DAYS = 7;
/** Alerts that look the same are repeats if released this close together. */
const REPEAT_WITHIN_MS = 12 * HOUR;
/** A release still waiting this long after its time hasn't posted. */
const OVERDUE_AFTER_MS = 2 * HOUR;
/** An alert still being retried this long after it was due is stuck. */
const STUCK_AFTER_MS = HOUR;

export interface ReportEntry {
  kind: 'repeat' | 'failed' | 'stuck' | 'overdue';
  title: string;
  /** "channel:<id>" or "dm:<id>", when it was for one place. */
  destination: string | null;
  why: string;
  at: number;
  followId: number | null;
}

export interface RunReportData {
  days: number;
  since: number;
  counts: {
    sent: number;
    digests: number;
    filtered: number;
    held: number;
    failed: number;
  };
  /** The same thing posted more than once in one place. */
  repeats: (ReportEntry & { times: number })[];
  /** Alerts that failed, are stuck, or are overdue: possibly missed. */
  missed: ReportEntry[];
  /** Starts in the window, and the longest the bot was off before one. */
  starts: number;
  longestGap: { minutes: number; at: number } | null;
}

export function runReport(
  store: Store,
  now: number,
  days: number,
  timeZone: string,
): RunReportData {
  const since = now - days * DAY;
  const repeats = store.repeatedAlerts(since, REPEAT_WITHIN_MS).map((row) => ({
    kind: 'repeat' as const,
    title: `${row.sourceTitle}: ${row.title}`,
    destination: row.destination,
    why: `Posted ${row.times} times.`,
    at: row.lastAt,
    followId: row.followId,
    times: row.times,
  }));

  const entry = (kind: 'failed' | 'stuck', row: ActivityRow): ReportEntry => {
    const each = activityEntry(row, now, timeZone);
    return {
      kind,
      title: each.sourceTitle
        ? `${each.sourceTitle}: ${each.title}`
        : each.title,
      destination: row.destination,
      why: each.reason,
      at: each.createdAt,
      followId: each.followId,
    };
  };
  const failed = store
    .activity({ limit: 50, status: ['failed'] })
    .filter(
      (row) =>
        row.createdAt >= since &&
        (row.kind === 'alert' || row.kind === 'digest'),
    )
    .map((row) => entry('failed', row));
  const stuck = store
    .stuckDeliveries(now - STUCK_AFTER_MS)
    .map((row) => entry('stuck', row));
  const overdue = store
    .overdueUpcoming(now - OVERDUE_AFTER_MS, now)
    .map((row) => ({
      kind: 'overdue' as const,
      title: `${row.sourceTitle}: ${row.title}`,
      destination: null,
      why: `It was due ${timeLabel(row.airsAt, timeZone)} and hasn’t posted yet. Its source is checked until it does.`,
      at: row.airsAt,
      followId: row.followId,
    }));

  const runs = recentRuns(store).filter((run) => run.startedAt >= since);
  const gaps = downtimes(runs, since);
  const longest = gaps.reduce<{ at: number; downMs: number } | undefined>(
    (best, gap) => (!best || gap.downMs > best.downMs ? gap : best),
    undefined,
  );
  return {
    days,
    since,
    counts: store.reportCounts(since, now),
    repeats,
    missed: [...failed, ...stuck, ...overdue],
    starts: runs.length,
    longestGap: longest
      ? { minutes: Math.round(longest.downMs / MINUTE), at: longest.at }
      : null,
  };
}
