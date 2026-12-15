import type { FollowRow, Store } from '../db/store.js';
import { filtersFor } from '../providers/filters.js';
import type { FoundItem, Provider } from '../providers/types.js';
import { MINUTE } from './clock.js';

// When a release goes out. Most have an exact time (an anime's broadcast, a
// TV episode's air time). Some have only a date: a streaming show with a
// blank air time, or a movie. Those go out at the drop time: the server's
// default (PLAN.md section 7), or the follow's own (section 5, "an override
// per show").

/** The server's default drop time, in the settings table, as "HH:MM". */
export const DROP_TIME_SETTING = 'default_drop_time';
export const DEFAULT_DROP_TIME = '08:00';

/** Minutes after midnight from "8:00", "08:00" or "20:30". Undefined if it isn't a time. */
export function parseClock(text: string): number | undefined {
  const match = /^\s*([01]?\d|2[0-3])[:.]([0-5]\d)\s*$/.exec(text);
  if (!match) return undefined;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** "08:00" */
export function formatClock(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** "8:00 AM", for people. */
export function clockLabel(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const twelve = hours % 12 === 0 ? 12 : hours % 12;
  return `${twelve}:${String(minutes % 60).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** Is this "YYYY-MM-DD"? */
export function isDate(text: unknown): text is string {
  return (
    typeof text === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(text) &&
    !Number.isNaN(Date.parse(`${text}T00:00:00Z`))
  );
}

/** The calendar date at this moment in this time zone: "2026-12-15". */
export function localDate(time: number, timeZone: string): string {
  const parts = partsIn(time, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * The moment a clock in this time zone reads this date and time. Across a
 * daylight-saving change, a time that doesn't exist moves forward an hour.
 */
export function zonedTime(
  date: string,
  minutes: number,
  timeZone: string,
): number {
  const asUtc = Date.parse(`${date}T00:00:00Z`) + minutes * MINUTE;
  // Guess with the offset at that moment, then correct with the offset at
  // the guess, which differs only near a change.
  const first = asUtc - offsetAt(asUtc, timeZone);
  const second = asUtc - offsetAt(first, timeZone);
  if (second + offsetAt(second, timeZone) === asUtc) return second;
  // The clock skips this time: the later of the two is an hour after it.
  return Math.max(first, second);
}

/** How far this time zone is ahead of UTC at this moment, in milliseconds. */
function offsetAt(time: number, timeZone: string): number {
  const parts = partsIn(time, timeZone);
  const shown = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  );
  return shown - Math.floor(time / 1000) * 1000;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function partsIn(time: number, timeZone: string): Record<string, string> {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, format);
  }
  const parts: Record<string, string> = {};
  for (const part of format.formatToParts(time)) parts[part.type] = part.value;
  return parts;
}

/** The server's default drop time, in minutes after midnight. */
export function serverDropTime(store: Store): number {
  return (
    parseClock(store.getSetting(DROP_TIME_SETTING) ?? '') ??
    (parseClock(DEFAULT_DROP_TIME) as number)
  );
}

/**
 * A follow's drop time: its own `dropTime` filter ("HH:MM"), or the
 * server's default.
 */
export function dropTimeFor(
  store: Store,
  provider: Provider | undefined,
  follow: Pick<FollowRow, 'filters'>,
): number {
  const filters = provider ? filtersFor(provider, follow.filters) : undefined;
  const own =
    filters !== null &&
    typeof filters === 'object' &&
    'dropTime' in filters &&
    typeof filters.dropTime === 'string'
      ? parseClock(filters.dropTime)
      : undefined;
  return own ?? serverDropTime(store);
}

/**
 * When an item goes out. An item with only a date goes out at the earliest
 * drop time among the source's follows: the source is re-checked then, and
 * a follow with a later drop time waits for its own.
 */
export function releaseAt(
  store: Store,
  provider: Provider,
  sourceId: number,
  item: Pick<FoundItem, 'publishedAt' | 'releaseDate'>,
  timeZone: string,
  now: number,
): number {
  if (!isDate(item.releaseDate)) return item.publishedAt;
  const follows = store.activeFollows(sourceId, now);
  const minutes =
    follows.length === 0
      ? serverDropTime(store)
      : Math.min(
          ...follows.map((follow) => dropTimeFor(store, provider, follow)),
        );
  return zonedTime(item.releaseDate, minutes, timeZone);
}

/**
 * After a drop time changes (the server's, or one follow's): moves the saved
 * releases that have only a date to the new time, and has their sources
 * checked by then, so an earlier time isn't missed. Needs no network.
 */
export function rescheduleDrops(
  store: Store,
  providers: readonly Provider[],
  timeZone: string,
  now: number,
  sourceId?: number,
): number {
  let moved = 0;
  for (const row of store.datedUpcoming(sourceId)) {
    const provider = providers.find((each) => each.id === row.provider);
    if (!provider) continue;
    const at = releaseAt(
      store,
      provider,
      row.sourceId,
      {
        publishedAt: row.airsAt,
        ...(row.releaseDate ? { releaseDate: row.releaseDate } : {}),
      },
      timeZone,
      now,
    );
    if (at === row.airsAt) continue;
    store.moveUpcoming(row.id, at);
    moved += 1;
  }
  return moved;
}
