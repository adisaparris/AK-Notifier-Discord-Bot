import type { EventRow, Store } from '../db/store.js';
import { MINUTE } from './clock.js';
import { channelDestination, dmDestination } from './message.js';
import { newNonce } from './notices.js';

/**
 * Decides who gets a new event and queues one delivery for each:
 * one message per channel (however many people follow it there), plus a DM
 * for anyone who chose DMs. Filters arrive with the real sources in Phase 3.
 *
 * Runs inside the same transaction that saves the event, so an event is never
 * saved without its deliveries.
 */
export function queueDeliveries(
  store: Store,
  event: EventRow,
  now: number,
): number {
  let queued = 0;
  for (const follow of store.activeFollows(event.sourceId, now)) {
    const dueAt = Math.max(
      now,
      event.publishedAt + follow.delayMinutes * MINUTE,
    );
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
    const wasFollowed = store
      .listFollows()
      .some((follow) => follow.sourceId === input.sourceId);
    const existing = store
      .listFollows()
      .find(
        (follow) =>
          follow.sourceId === input.sourceId &&
          follow.channelId === input.channelId,
      );
    if (!wasFollowed) store.resetSeed(input.sourceId, now);
    const follow = store.upsertFollow(input, now);
    return { followId: follow.id, created: existing === undefined };
  });
}
