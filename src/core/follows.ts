import type { FollowRow, Store } from '../db/store.js';
import { filtersFor } from '../providers/filters.js';
import type { Candidate, Category, Provider } from '../providers/types.js';
import { DAY } from './clock.js';
import { addFollow } from './rules.js';

// What following means, apart from Discord (PLAN.md sections 3 and 7):
// one follow per source and channel, shared by everyone who follows it there;
// each person is a subscriber who is pinged, DMed or silent.

export const DEFAULT_FOLLOW_LIMIT = 25;
export const PAUSE_MS = 7 * DAY;

export const SETTING = {
  followLimit: 'follow_limit',
  channel: (category: Category) => `channel.${category}`,
} as const;

/** How many follows one person may be attached to. The owner has no limit. */
export function followLimit(store: Store): number {
  const saved = Number(store.getSetting(SETTING.followLimit));
  return Number.isInteger(saved) && saved > 0 ? saved : DEFAULT_FOLLOW_LIMIT;
}

/** This person's limit: their own (Settings, People), or the server's. */
export function followLimitFor(store: Store, userId: string): number {
  const own = store.getUser(userId)?.followLimit;
  return own !== undefined && own !== null && own > 0
    ? own
    : followLimit(store);
}

/** The channel /setup picked for a category, if any. */
export function categoryChannel(
  store: Store,
  category: Category,
): string | undefined {
  return store.getSetting(SETTING.channel(category)) ?? undefined;
}

/** The follow's creator and the owner may change it for everyone. */
export function canManage(
  follow: Pick<FollowRow, 'createdBy'>,
  userId: string,
  ownerId: string,
): boolean {
  return follow.createdBy === userId || userId === ownerId;
}

export type FollowResult =
  | {
      ok: true;
      followId: number;
      sourceId: number;
      /** False when someone already followed it in that channel. */
      created: boolean;
      /** False when this person was already attached. */
      subscribed: boolean;
      createdBy: string;
    }
  | { ok: false; reason: string };

/**
 * Follows a matched item in a channel for one person: a new follow, or this
 * person added to the one already there, pinged by default.
 */
export function followItem(
  store: Store,
  input: {
    provider: Provider;
    candidate: Candidate;
    channelId: string;
    userId: string;
    ownerId: string;
  },
  now: number,
): FollowResult {
  return store.transaction(() => {
    const source = store.upsertSource(
      {
        provider: input.provider.id,
        externalId: input.candidate.externalId,
        title: input.candidate.title,
        link: input.candidate.link ?? null,
        artUrl: input.candidate.art ?? null,
      },
      now,
    );
    const existing = store.findFollow(source.id, input.channelId);
    const attached =
      existing !== undefined &&
      store.getSubscriber(existing.id, input.userId) !== undefined;
    if (!attached) {
      const limit = overLimit(store, input.userId, input.ownerId);
      if (limit) return { ok: false, reason: limit };
    }
    const { followId, created } = addFollow(
      store,
      {
        sourceId: source.id,
        channelId: input.channelId,
        createdBy: input.userId,
      },
      now,
    );
    if (!attached) store.upsertSubscriber(followId, input.userId, 'ping', now);
    const follow = store.getFollow(followId);
    return {
      ok: true,
      followId,
      sourceId: source.id,
      created,
      subscribed: !attached,
      createdBy: follow?.createdBy ?? input.userId,
    };
  });
}

/** "Ping me for this": adds the person, or removes them if they were there. */
export function togglePing(
  store: Store,
  input: { followId: number; userId: string; ownerId: string },
  now: number,
): { ok: true; pinged: boolean } | { ok: false; reason: string } {
  return store.transaction(() => {
    const current = store.getSubscriber(input.followId, input.userId);
    if (current?.mode === 'ping') {
      store.removeSubscriber(input.followId, input.userId);
      return { ok: true, pinged: false };
    }
    if (!current) {
      const limit = overLimit(store, input.userId, input.ownerId);
      if (limit) return { ok: false, reason: limit };
    }
    store.upsertSubscriber(input.followId, input.userId, 'ping', now);
    return { ok: true, pinged: true };
  });
}

/** Pauses a follow for a week, or resumes it if it is paused. */
export function togglePause(
  store: Store,
  followId: number,
  now: number,
): { pausedUntil: number | null } {
  const follow = store.getFollow(followId);
  const paused = follow?.pausedUntil != null && follow.pausedUntil > now;
  const pausedUntil = paused ? null : now + PAUSE_MS;
  store.updateFollow(followId, { pausedUntil });
  return { pausedUntil };
}

export function overLimit(
  store: Store,
  userId: string,
  ownerId: string,
): string | undefined {
  if (userId === ownerId) return undefined;
  const limit = followLimitFor(store, userId);
  if (store.subscriptionCount(userId) < limit) return undefined;
  return `You already follow ${limit} things, the most one person can here. Unfollow something first with /unfollow.`;
}

/**
 * /unfollow and "Unfollow": removes the person. A follow nobody is attached
 * to any more stops posting.
 */
export function unfollowItem(
  store: Store,
  followId: number,
  userId: string,
): { attached: false } | { attached: true; deleted: boolean } {
  return store.transaction(() => {
    if (!store.removeSubscriber(followId, userId)) return { attached: false };
    const deleted =
      store.subscribers(followId).length === 0 &&
      store.deleteFollowById(followId);
    return { attached: true, deleted };
  });
}

/** Moves a follow to another channel, unless the item already posts there. */
export function moveFollow(
  store: Store,
  followId: number,
  channelId: string,
): { ok: true } | { ok: false; reason: string } {
  return store.transaction(() => {
    const follow = store.getFollow(followId);
    if (!follow) return { ok: false, reason: 'That follow was removed.' };
    if (follow.channelId === channelId) return { ok: true };
    if (store.findFollow(follow.sourceId, channelId)) {
      return {
        ok: false,
        reason: `It already posts in <#${channelId}>. Use /follow there to be added to that one, and remove this one.`,
      };
    }
    store.updateFollow(followId, { channelId });
    return { ok: true };
  });
}

/** Sets which yes/no filters are on: the keys chosen are on, the rest off. */
export function withToggles(
  provider: Provider,
  saved: unknown,
  on: readonly string[],
): Record<string, unknown> {
  const filters = {
    ...(filtersFor(provider, saved) as Record<string, unknown>),
  };
  for (const toggle of provider.filterToggles ?? [])
    filters[toggle.key] = on.includes(toggle.key);
  return filters;
}

/** Changes some filters and keeps the rest, checked against the source's rules. */
export function withFilters(
  provider: Provider,
  saved: unknown,
  changes: Record<string, unknown>,
): Record<string, unknown> {
  return provider.filters.parse({
    ...(filtersFor(provider, saved) as Record<string, unknown>),
    ...changes,
  }) as Record<string, unknown>;
}
