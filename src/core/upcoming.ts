import type { Store } from '../db/store.js';
import { filtersFor } from '../providers/filters.js';
import type { Event, Provider } from '../providers/types.js';
import { DAY, HOUR, MINUTE } from './clock.js';
import { dropTimeFor, zonedTime } from './release.js';

// /upcoming (PLAN.md section 3): the next 7 days of episodes, movies and
// scheduled streams that this server follows, from the releases each check
// saved. Nothing here calls a service.

export const UPCOMING_DAYS = 7;
/** The longest delay /edit offers: a release this far back can still be ahead in a channel. */
const LONGEST_DELAY_MS = 6 * HOUR;

export interface UpcomingLine {
  /** When it posts in these channels: its time, or the drop time, plus the delay. */
  at: number;
  name: string;
  /** What is coming: "S2 E15: The Kings' Crossing" */
  text: string;
  url: string | null;
  providerId: string;
  /** Known only by its date: `at` is the drop time. */
  dateOnly: boolean;
  channelIds: string[];
}

/**
 * What posts in the next 7 days, soonest first. A follow's filters and delay
 * apply: a special that a follow turned off isn't listed for its channel,
 * and an alert that waits 30 minutes is listed 30 minutes later.
 */
export function upcomingLines(
  store: Store,
  providers: readonly Provider[],
  timeZone: string,
  now: number,
): UpcomingLine[] {
  const until = now + UPCOMING_DAYS * DAY;
  const lines: UpcomingLine[] = [];
  for (const row of store.upcomingBetween(now - LONGEST_DELAY_MS, until, 500)) {
    const provider = providers.find((each) => each.id === row.provider);
    if (!provider) continue;
    const event: Event = {
      id: 0,
      kind: row.kind,
      externalId: row.externalId,
      title: row.title,
      url: row.url,
      publishedAt: row.airsAt,
      details: row.details,
    };
    // The follows that get it, grouped by when it posts for them.
    const groups = new Map<
      number,
      { channels: string[]; filters: unknown[] }
    >();
    for (const follow of store.activeFollows(row.sourceId, row.airsAt)) {
      const filters = filtersFor(provider, follow.filters);
      if (provider.accepts?.(event, filters) !== undefined) continue;
      const out = row.releaseDate
        ? zonedTime(
            row.releaseDate,
            dropTimeFor(store, provider, follow),
            timeZone,
          )
        : row.airsAt;
      const at = out + follow.delayMinutes * MINUTE;
      if (at < now || at >= until) continue;
      const group = groups.get(at) ?? { channels: [], filters: [] };
      if (!group.channels.includes(follow.channelId))
        group.channels.push(follow.channelId);
      group.filters.push(filters);
      groups.set(at, group);
    }
    for (const [at, group] of groups) {
      const line = provider.upcomingLine?.(
        event,
        { title: row.sourceTitle },
        group.filters,
      ) ?? { text: row.title };
      lines.push({
        at,
        name: line.name ?? row.sourceTitle,
        text: line.text,
        url: row.url,
        providerId: provider.id,
        dateOnly: row.releaseDate !== null,
        channelIds: group.channels,
      });
    }
  }
  return lines.sort((a, b) => a.at - b.at || a.name.localeCompare(b.name));
}
