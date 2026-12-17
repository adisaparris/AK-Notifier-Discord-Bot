import type { FollowRow, SourceRow, Store } from '../db/store.js';
import {
  METAFORGE_LINK,
  type Region,
  REGIONS,
  serverLabel,
} from '../providers/robrun/api.js';
import {
  getProfile,
  knownTypes,
  MAINTENANCE_SOURCE,
  OPENINGS_ID,
  type Profile,
  profileSchema,
  regionTypeLabel,
  SERVER_ID,
  SETTINGS,
} from '../providers/robrun/model.js';
import { categoryChannel, overLimit } from './follows.js';
import { addFollow } from './rules.js';

// Who gets which Rob Run alerts (PLAN-ROBRUN.md section 2). Everyone has
// their own settings; the bot keeps one follow per region and type in the
// Rob Run channel, and each person is a subscriber on the ones their
// settings want, with their own options. A region and type nobody wants is
// not followed, so MetaForge isn't asked for it.

/** Where Rob Run posts: the channel the owner picked, or the games channel. */
export function robrunChannel(store: Store): string | undefined {
  return store.getSetting(SETTINGS.channel) ?? categoryChannel(store, 'games');
}

export type Saved = { ok: true } | { ok: false; reason: string };

/** Saves someone's settings and attaches them to what the settings want. */
export function saveProfile(
  store: Store,
  userId: string,
  profile: Profile,
  now: number,
): Saved {
  const clean = profileSchema.parse(profile);
  if (clean.on && !robrunChannel(store))
    return {
      ok: false,
      reason:
        'Rob Run has no channel yet: the owner picks one in /robrun alerts, or a Games channel in /setup.',
    };
  return store.transaction(() => {
    store.setSettingJson(SETTINGS.person(userId), clean);
    applyProfile(store, userId, now);
    return { ok: true as const };
  });
}

/** Attaches someone to the openings, maintenance and servers their settings want. */
export function applyProfile(store: Store, userId: string, now: number): void {
  const profile = getProfile(store, userId);
  const channel = robrunChannel(store);
  const mode = profile.dm ? 'dm' : 'ping';
  for (const type of knownTypes(store)) {
    for (const region of REGIONS) {
      const wanted =
        profile.on &&
        (profile.open || profile.soon) &&
        profile.types.includes(type.id) &&
        profile.regions.includes(region);
      setMembership(
        store,
        {
          provider: OPENINGS_ID,
          externalId: `${region}:${type.id}`,
          title: `${regionTypeLabel(store, region, type.id)} openings`,
        },
        userId,
        wanted && channel ? { channel, mode } : undefined,
        {
          open: profile.open,
          soon: profile.soon,
          every: profile.every,
          limitMinutes: profile.limitMinutes,
        },
        now,
      );
    }
  }
  setMembership(
    store,
    {
      provider: OPENINGS_ID,
      externalId: MAINTENANCE_SOURCE,
      title: 'Rob Run maintenance',
    },
    userId,
    profile.on && profile.maintenance && channel
      ? { channel, mode }
      : undefined,
    {},
    now,
  );
  // Followed servers keep running while Rob Run is off, without alerts.
  for (const follow of serverFollowsOf(store, userId)) {
    store.upsertSubscriber(follow.id, userId, mode, now);
    store.setSubscriberOptions(
      follow.id,
      userId,
      profile.on
        ? { reminders: profile.reminders, wiped: profile.wiped }
        : { reminders: [], wiped: false },
    );
  }
}

function setMembership(
  store: Store,
  source: { provider: string; externalId: string; title: string },
  userId: string,
  wanted: { channel: string; mode: 'ping' | 'dm' } | undefined,
  options: Record<string, unknown>,
  now: number,
): void {
  if (wanted) {
    const row = store.upsertSource({ ...source, link: METAFORGE_LINK }, now);
    const follow =
      runningFollow(store, row.id) ??
      store.getFollow(
        addFollow(
          store,
          { sourceId: row.id, channelId: wanted.channel, createdBy: userId },
          now,
        ).followId,
      );
    if (!follow) return;
    store.upsertSubscriber(follow.id, userId, wanted.mode, now);
    store.setSubscriberOptions(follow.id, userId, options);
    return;
  }
  const row = store.findSource(source.provider, source.externalId);
  if (!row) return;
  for (const follow of store.followsOf(row.id)) leave(store, follow, userId);
}

/** Takes someone off a follow; a follow nobody is on any more goes. */
function leave(store: Store, follow: FollowRow, userId: string): void {
  if (!store.removeSubscriber(follow.id, userId)) return;
  if (store.subscribers(follow.id).length === 0)
    store.deleteFollowById(follow.id);
}

function runningFollow(store: Store, sourceId: number): FollowRow | undefined {
  return store.followsOf(sourceId).find((follow) => follow.endedAt === null);
}

/**
 * The owner moves Rob Run to another channel, or back to the games channel
 * (null): every Rob Run follow goes there.
 */
export function setRobRunChannel(store: Store, chosen: string | null): void {
  store.transaction(() => {
    if (chosen === null) store.deleteSetting(SETTINGS.channel);
    else store.setSetting(SETTINGS.channel, chosen);
    const channelId = robrunChannel(store);
    if (!channelId) return;
    for (const provider of [OPENINGS_ID, SERVER_ID])
      for (const source of store.followedSources(provider))
        for (const follow of store.followsOf(source.id))
          if (follow.channelId !== channelId)
            store.updateFollow(follow.id, { channelId });
  });
}

// ---- followed servers ---------------------------------------------------------

/** A server as the bot keys it: IDs are reused, so its start time is part of it. */
export interface ServerKey {
  region: Region;
  type: string;
  id: number;
  startTs: number;
}

export function serverExternalId(key: ServerKey): string {
  return `${key.region}:${key.type}:${key.id}:${key.startTs}`;
}

export function parseServerExternalId(
  externalId: string,
): ServerKey | undefined {
  const match = /^(na|eu):([a-z0-9-]+):(\d+):(\d+)$/.exec(externalId);
  if (!match?.[1] || !match[2] || !match[3] || !match[4]) return undefined;
  return {
    region: match[1] as Region,
    type: match[2],
    id: Number(match[3]),
    startTs: Number(match[4]),
  };
}

/** "US 6330 Nuevo Cerro" */
export function serverTitle(key: ServerKey, name: string): string {
  return `${serverLabel(key.region, key.id)} ${name}`;
}

/** The running server follows someone is on. */
export function serverFollowsOf(store: Store, userId: string): FollowRow[] {
  return store
    .subscriptionsOf(userId)
    .filter((entry) => entry.provider === SERVER_ID)
    .map((entry) => store.getFollow(entry.followId))
    .filter(
      (follow): follow is FollowRow =>
        follow !== undefined && follow.endedAt === null,
    );
}

export type Followed =
  | { ok: true; follow: FollowRow; source: SourceRow; already: boolean }
  | { ok: false; reason: string };

/** "This is my server" and /robrun server: follows one server for someone. */
export function followServer(
  store: Store,
  input: ServerKey & { name: string; userId: string; ownerId: string },
  now: number,
): Followed {
  const channel = robrunChannel(store);
  if (!channel)
    return {
      ok: false,
      reason:
        'Rob Run has no channel yet: the owner picks one in /robrun alerts, or a Games channel in /setup.',
    };
  return store.transaction((): Followed => {
    const source = store.upsertSource(
      {
        provider: SERVER_ID,
        externalId: serverExternalId(input),
        title: serverTitle(input, input.name),
        link: METAFORGE_LINK,
      },
      now,
    );
    let follow = store.followsOf(source.id)[0];
    const already =
      follow !== undefined &&
      follow.endedAt === null &&
      store.getSubscriber(follow.id, input.userId) !== undefined;
    if (!already) {
      const limit = overLimit(store, input.userId, input.ownerId);
      if (limit) return { ok: false, reason: limit };
    }
    if (!follow || follow.endedAt !== null)
      follow = store.getFollow(
        addFollow(
          store,
          { sourceId: source.id, channelId: channel, createdBy: input.userId },
          now,
        ).followId,
      );
    if (!follow) return { ok: false, reason: 'The follow could not be saved.' };
    const profile = getProfile(store, input.userId);
    store.upsertSubscriber(
      follow.id,
      input.userId,
      profile.dm ? 'dm' : 'ping',
      now,
    );
    if (!already)
      store.setSubscriberOptions(follow.id, input.userId, {
        reminders: profile.reminders,
        wiped: profile.wiped,
      });
    return { ok: true, follow, source, already };
  });
}

/** Stops following a server; the follow goes when nobody is on it. */
export function unfollowServer(
  store: Store,
  followId: number,
  userId: string,
): boolean {
  const follow = store.getFollow(followId);
  if (!follow) return false;
  return store.transaction(() => {
    const was = store.getSubscriber(follow.id, userId) !== undefined;
    leave(store, follow, userId);
    return was;
  });
}
