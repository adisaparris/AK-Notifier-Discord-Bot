import type { EventRow, Store } from '../db/store.js';
import { filtersFor } from '../providers/filters.js';
import type { Provider } from '../providers/types.js';
import { HOUR, MINUTE } from './clock.js';
import { channelDestination, dmDestination } from './message.js';
import { newNonce } from './notices.js';
import { dropTimeFor, isDate, zonedTime } from './release.js';

/**
 * After an outage, items that came out longer ago than this go into one
 * "While I was offline" digest per channel (PLAN.md section 4).
 */
export const STALE_AFTER_MS = 12 * HOUR;
/**
 * Late items wait this long before sending, so that the other sources
 * catching up after an outage can join the same digest.
 */
export const DIGEST_GATHER_MS = 2 * MINUTE;

export function isStale(publishedAt: number, now: number): boolean {
  return publishedAt < now - STALE_AFTER_MS;
}

/**
 * Decides who gets a new event and queues one delivery for each:
 * one message per channel (however many people follow it there), plus a DM
 * for anyone who chose DMs.
 *
 * - A follow whose filters turn the event down gets a skipped delivery with
 *   the reason, for the activity log, and nothing is posted.
 * - A release known only by its date goes out at each follow's drop time,
 *   plus its delay.
 * - An item that updates an earlier one (a stream ending) edits the messages
 *   sent for that one instead of posting.
 *
 * Runs inside the same transaction that saves the event, so an event is never
 * saved without its deliveries.
 */
export function queueDeliveries(
  store: Store,
  event: EventRow,
  now: number,
  options: {
    provider?: Provider;
    updates?: { kind: string; externalId: string };
    /** The server's time zone, for releases known only by their date. */
    timeZone?: string;
    /**
     * The service listed this after its date. It wasn't missed during an
     * outage, so it posts as an ordinary alert, not in a digest.
     */
    listedLate?: boolean;
  } = {},
): number {
  if (options.updates) return queueEdits(store, event, options.updates, now);

  const { provider } = options;
  const releaseDate = isDate(event.details.releaseDate)
    ? event.details.releaseDate
    : undefined;
  let queued = 0;
  const stale = !options.listedLate && isStale(event.publishedAt, now);
  for (const follow of store.activeFollows(event.sourceId, now)) {
    const out =
      releaseDate === undefined
        ? event.publishedAt
        : zonedTime(
            releaseDate,
            dropTimeFor(store, provider, follow),
            options.timeZone ?? 'UTC',
          );
    const dueAt = stale
      ? now + DIGEST_GATHER_MS
      : Math.max(now, out + follow.delayMinutes * MINUTE);
    const skipped = provider?.accepts?.(
      event,
      filtersFor(provider, follow.filters),
    );
    if (skipped !== undefined) {
      store.insertAlertDelivery(
        {
          eventId: event.id,
          followId: follow.id,
          destination: channelDestination(follow.channelId),
          dueAt: now,
          nonce: newNonce(),
          skipped: `Filtered out: ${skipped}`,
        },
        now,
      );
      continue;
    }
    const destinations = [
      channelDestination(follow.channelId),
      ...store
        .subscribers(follow.id)
        .filter((subscriber) => subscriber.mode === 'dm')
        .map((subscriber) => dmDestination(subscriber.userId)),
    ];
    for (const destination of destinations) {
      const added = store.insertAlertDelivery(
        {
          eventId: event.id,
          followId: follow.id,
          destination,
          dueAt,
          nonce: newNonce(),
        },
        now,
      );
      if (added) queued++;
    }
  }
  return queued;
}

/** Queues an edit of every message sent, or waiting to be sent, for the earlier item. */
function queueEdits(
  store: Store,
  event: EventRow,
  updates: { kind: string; externalId: string },
  now: number,
): number {
  const original = store.findEvent(
    event.sourceId,
    updates.kind,
    updates.externalId,
  );
  if (!original) return 0;
  let queued = 0;
  for (const delivery of store.deliveriesForEvent(original.id)) {
    if (delivery.kind !== 'alert') continue;
    if (delivery.status !== 'sent' && delivery.status !== 'pending') continue;
    const added = store.insertEditDelivery(
      {
        eventId: event.id,
        followId: delivery.followId,
        destination: delivery.destination,
        editOf: delivery.id,
        nonce: newNonce(),
      },
      now,
    );
    if (added) queued++;
  }
  return queued;
}

/**
 * Adds a follow. If nobody followed the source before, its next check
 * starts fresh and records what exists without posting, so following
 * (or re-following) never floods the channel.
 */
export function addFollow(
  store: Store,
  input: { sourceId: number; channelId: string; createdBy: string },
  now: number,
): { followId: number; created: boolean } {
  return store.transaction(() => {
    const wasFollowed = store.followsOf(input.sourceId).length > 0;
    const existing = store.findFollow(input.sourceId, input.channelId);
    if (!wasFollowed) store.resetSeed(input.sourceId, now);
    const follow = store.upsertFollow(input, now);
    return { followId: follow.id, created: existing === undefined };
  });
}
