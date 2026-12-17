import type { EventRow, Store } from '../db/store.js';
import { filtersFor } from '../providers/filters.js';
import type { Provider } from '../providers/types.js';
import { HOUR, MINUTE } from './clock.js';
import { channelDestination, dmDestination } from './message.js';
import { newNonce } from './notices.js';
import {
  clockLabel,
  dropTimeFor,
  isDate,
  minutesLabel,
  timeLabel,
  zonedTime,
} from './release.js';
import { restoreSkipReason } from './restore.js';
import { nextDigestAt } from './settings.js';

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
 * - A follow whose filters turn the event down, or that is paused, gets a
 *   skipped delivery with the reason, for Activity, and nothing is posted.
 *   So does anything that would have gone out before a restore
 *   (src/core/restore.ts): the copy before it sent that.
 * - A follow in a daily or weekly digest holds the alert for the next one.
 * - Every alert that waits says why, for Activity.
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
  const zone = options.timeZone ?? 'UTC';
  const stale = !options.listedLate && isStale(event.publishedAt, now);
  for (const follow of store.followsOf(event.sourceId)) {
    if (follow.endedAt !== null) continue;
    if (follow.pausedUntil !== null && follow.pausedUntil > now) {
      store.insertAlertDelivery(
        {
          eventId: event.id,
          followId: follow.id,
          destination: channelDestination(follow.channelId),
          dueAt: now,
          nonce: newNonce(),
          skipped: `Not sent: the follow is paused until ${timeLabel(follow.pausedUntil, zone)}`,
        },
        now,
      );
      continue;
    }
    const dropTime =
      releaseDate === undefined
        ? undefined
        : dropTimeFor(store, provider, follow);
    const out =
      releaseDate === undefined || dropTime === undefined
        ? event.publishedAt
        : zonedTime(releaseDate, dropTime, zone);
    const ready = Math.max(now, out + follow.delayMinutes * MINUTE);
    let dueAt: number;
    let note: string | undefined;
    const hold =
      follow.deliveryMode === 'instant' ? undefined : follow.deliveryMode;
    if (hold) {
      dueAt = nextDigestAt(store, hold, ready, zone);
      note = `Held for the ${hold} digest, ${timeLabel(dueAt, zone)}`;
    } else if (stale) {
      dueAt = now + DIGEST_GATHER_MS;
      note =
        'Came out while the bot was offline: waiting to join a "While I was offline" digest';
    } else {
      dueAt = ready;
      if (dueAt > now)
        note =
          follow.delayMinutes > 0
            ? `Held: this follow waits ${minutesLabel(follow.delayMinutes)} after a release`
            : dropTime !== undefined
              ? `Held for the drop time, ${clockLabel(dropTime)} (${zone})`
              : `Held until it comes out, ${timeLabel(dueAt, zone)}`;
    }
    // Just after a restore: if this would have gone out before it, the copy
    // of the bot before the restore sent it already.
    const wanted = out + follow.delayMinutes * MINUTE;
    const restored = restoreSkipReason(
      store,
      hold ? nextDigestAt(store, hold, wanted, zone) : wanted,
      now,
      zone,
    );
    if (restored !== undefined) {
      store.insertAlertDelivery(
        {
          eventId: event.id,
          followId: follow.id,
          destination: channelDestination(follow.channelId),
          dueAt: now,
          nonce: newNonce(),
          skipped: restored,
        },
        now,
      );
      continue;
    }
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
    const subscribers = store.subscribers(follow.id);
    // Some sources pick who gets each event from people's own settings.
    const audience = provider?.audience?.(
      event,
      { id: follow.id, filters: filtersFor(provider, follow.filters) },
      subscribers
        .filter((subscriber) => subscriber.mode !== 'silent')
        .map((subscriber) => ({
          userId: subscriber.userId,
          mode: subscriber.mode === 'dm' ? ('dm' as const) : ('ping' as const),
          options: subscriber.options,
          lastAlertAt: store.lastAlertTo(follow.id, subscriber.userId),
        })),
      now,
    );
    if (audience && 'none' in audience) {
      store.insertAlertDelivery(
        {
          eventId: event.id,
          followId: follow.id,
          destination: channelDestination(follow.channelId),
          dueAt: now,
          nonce: newNonce(),
          skipped: `Not sent: ${audience.none}`,
        },
        now,
      );
      continue;
    }
    if (audience?.details)
      store.updateEventDetails(event.id, {
        ...(store.getEvent(event.id)?.details ?? event.details),
        ...audience.details,
      });
    const chosen = audience ? new Set(audience.users) : undefined;
    const pings = chosen
      ? subscribers
          .filter(
            (subscriber) =>
              subscriber.mode === 'ping' && chosen.has(subscriber.userId),
          )
          .map((subscriber) => subscriber.userId)
      : undefined;
    const destinations = [
      // With an audience, the channel message posts only if it pings someone.
      ...(pings === undefined || pings.length > 0
        ? [channelDestination(follow.channelId)]
        : []),
      ...subscribers
        .filter(
          (subscriber) =>
            subscriber.mode === 'dm' &&
            (chosen === undefined || chosen.has(subscriber.userId)),
        )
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
          ...(hold ? { hold } : {}),
          ...(note ? { note } : {}),
          ...(pings && destination.startsWith('channel:') ? { pings } : {}),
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
