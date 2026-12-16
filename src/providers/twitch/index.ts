import { z } from 'zod';
import { DAY, HOUR, MINUTE } from '../../core/clock.js';
import { checkWords, wordFilters } from '../filters.js';
import { type Fetch, HttpError, query, requestJson } from '../http.js';
import type {
  Candidate,
  CardData,
  CheckResult,
  Ctx,
  Event,
  FoundItem,
  Provider,
  Source,
  SourceResult,
} from '../types.js';

// Twitch (PLAN.md section 5): GET /helix/streams with an app token, up to 100
// channels a request, every minute. A stream that drops and comes back within
// 15 minutes is the same stream: no second alert. Once it has been gone that
// long, its alert is edited to say "Ended" and how long it ran.
//
// Twitch leaves out streams it restricts from discovery, so those channels
// never show as live to an app token (dev.twitch.tv, checked December 2026).
//
// Each channel's stream schedule (GET /helix/schedule, one channel a request)
// is read every 6 hours for /upcoming. It never sends an alert by itself.

export const TWITCH_ID = 'twitch';
export const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
export const HELIX = 'https://api.twitch.tv/helix';
/** A stream back within this long is the same stream. */
export const RETURN_GRACE_MS = 15 * MINUTE;
/** How often a channel's stream schedule is read. */
export const SCHEDULE_REFRESH_MS = 6 * HOUR;
/** Most schedules read in one check, so a big batch spreads its reads out. */
export const SCHEDULES_PER_CHECK = 10;
/** How far ahead scheduled streams are kept: /upcoming shows 7 days. */
const SCHEDULE_AHEAD_MS = 8 * DAY;

export const twitchFilters = wordFilters.extend({
  live: z.boolean().default(true).catch(true),
  categoryChanges: z.boolean().default(false).catch(false),
});

export interface StreamResource {
  id: string;
  user_id: string;
  user_login: string;
  user_name: string;
  game_id: string;
  game_name: string;
  type: string;
  title: string;
  viewer_count?: number;
  started_at: string;
  thumbnail_url?: string;
}

export interface UserResource {
  id: string;
  login: string;
  display_name: string;
  profile_image_url?: string;
  offline_image_url?: string;
}

export interface ChannelSearchResult {
  id: string;
  broadcaster_login: string;
  display_name: string;
  game_name?: string;
  is_live?: boolean;
  thumbnail_url?: string;
}

interface Session {
  /** The first stream ID: what its alerts are keyed on. */
  id: string;
  startedAt: number;
  lastSeenAt: number;
  title: string;
  gameId: string;
  gameName: string;
  thumbnail?: string;
  changes: number;
}

export interface ScheduleSegment {
  id: string;
  start_time: string;
  end_time: string | null;
  title: string;
  canceled_until: string | null;
  category: { id: string; name: string } | null;
  is_recurring: boolean;
}

/** A stream on a channel's schedule, as saved between checks. */
interface Planned {
  id: string;
  startsAt: number;
  title: string;
  category?: string;
}

interface ChannelState {
  login?: string;
  usersCheckedAt?: number;
  session?: Session;
  scheduleCheckedAt?: number;
  schedule?: Planned[];
}

export interface TwitchOptions {
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  fetch?: Fetch;
  now?: () => number;
  countApiCall?: (service: string, count?: number) => void;
}

class KeyRejected extends Error {}

export function createTwitchProvider(options: TwitchOptions = {}): Provider {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  const clientId = options.clientId?.trim() || undefined;
  const clientSecret = options.clientSecret?.trim() || undefined;
  let token: { value: string; expiresAt: number } | undefined;

  const getToken = async (): Promise<string> => {
    if (token && token.expiresAt - 5 * MINUTE > now()) return token.value;
    if (!clientId || !clientSecret) throw new KeyRejected(NOT_SET_UP);
    try {
      const reply = await requestJson<{
        access_token: string;
        expires_in: number;
      }>(doFetch, 'Twitch', TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: query({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'client_credentials',
        }),
      });
      token = {
        value: reply.access_token,
        expiresAt: now() + reply.expires_in * 1000,
      };
      return token.value;
    } catch (error) {
      if (
        error instanceof HttpError &&
        [400, 401, 403].includes(error.status)
      ) {
        throw new KeyRejected(
          'Twitch turned down TWITCH_CLIENT_ID or TWITCH_CLIENT_SECRET. Check them in the Twitch Developer Console, then run scripts/doctor.sh.',
        );
      }
      throw error;
    }
  };

  const helix = async <T>(
    path: string,
    params: Record<string, string | number | readonly string[] | undefined>,
    count?: (service: string, n?: number) => void,
  ): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const bearer = await getToken();
      (count ?? options.countApiCall)?.(TWITCH_ID);
      try {
        return await requestJson<T>(
          doFetch,
          'Twitch',
          `${HELIX}/${path}?${query(params)}`,
          {
            headers: {
              Authorization: `Bearer ${bearer}`,
              'Client-Id': clientId ?? '',
            },
          },
        );
      } catch (error) {
        // An expired or revoked token: get a new one and try once more.
        if (
          error instanceof HttpError &&
          error.status === 401 &&
          attempt === 0
        ) {
          token = undefined;
          continue;
        }
        if (error instanceof HttpError && error.status === 429) {
          throw new HttpError('Twitch rate limit', {
            status: 429,
            retryAfterMs: resetIn(error, now()),
          });
        }
        throw error;
      }
    }
  };

  const toCandidate = (
    user: Pick<
      UserResource,
      'id' | 'login' | 'display_name' | 'profile_image_url'
    >,
    live?: boolean,
  ): Candidate => ({
    externalId: user.id,
    title: user.display_name || user.login,
    link: `https://www.twitch.tv/${user.login}`,
    ...(user.profile_image_url ? { art: user.profile_image_url } : {}),
    subtitle: `twitch.tv/${user.login}${live ? ' · live now' : ''}`,
  });

  return {
    id: TWITCH_ID,
    label: 'Twitch',
    category: 'twitch',
    mode: 'poll',
    filters: twitchFilters,
    filterToggles: [
      { key: 'live', label: 'Going live' },
      { key: 'categoryChanges', label: 'Category changes' },
    ],
    batchSize: 100,

    isLink: (input) => twitchLogin(input) !== undefined,

    unavailable: () => (clientId && clientSecret ? undefined : NOT_SET_UP),

    accepts(event: Event, saved: unknown): string | undefined {
      const filters = twitchFilters.parse(saved);
      if (event.kind === 'category')
        return filters.categoryChanges
          ? undefined
          : 'Category changes are turned off';
      if (event.kind === 'live') {
        if (!filters.live) return 'Going-live alerts are turned off';
        return checkWords(event.title, filters);
      }
      return undefined;
    },

    async resolve(input: string): Promise<Candidate[]> {
      const text = input.trim();
      const login =
        twitchLogin(text) ??
        (/^@?\w{3,25}$/.test(text) ? text.replace(/^@/, '') : undefined);
      const exact = login
        ? ((
            await helix<{ data: UserResource[] }>('users', {
              login: login.toLowerCase(),
            })
          ).data ?? [])
        : [];
      if (twitchLogin(text)) return exact.map((user) => toCandidate(user));
      const search = await helix<{ data: ChannelSearchResult[] }>(
        'search/channels',
        {
          query: text.slice(0, 100),
          first: 5,
        },
      );
      const found = [
        ...exact.map((user) => toCandidate(user)),
        ...(search.data ?? []).map((channel) =>
          toCandidate(
            {
              id: channel.id,
              login: channel.broadcaster_login,
              display_name: channel.display_name,
              ...(channel.thumbnail_url
                ? { profile_image_url: channel.thumbnail_url }
                : {}),
            },
            channel.is_live,
          ),
        ),
      ];
      return found
        .filter(
          (candidate, index) =>
            found.findIndex(
              (other) => other.externalId === candidate.externalId,
            ) === index,
        )
        .slice(0, 5);
    },

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const time = now();
      const states = new Map(
        sources.map((source) => [source.id, readState(source.checkState)]),
      );
      let streams: StreamResource[];
      let users: Map<string, UserResource> | undefined;
      try {
        const reply = await helix<{ data: StreamResource[] }>(
          'streams',
          { user_id: sources.map((source) => source.externalId), first: 100 },
          ctx.countApiCall,
        );
        streams = reply.data ?? [];
        // Once a day: names, pictures, and whether each account still exists.
        if (
          sources.some(
            (source) =>
              (states.get(source.id)?.usersCheckedAt ?? 0) < time - DAY,
          )
        ) {
          const found = await helix<{ data: UserResource[] }>(
            'users',
            { id: sources.map((source) => source.externalId) },
            ctx.countApiCall,
          );
          users = new Map((found.data ?? []).map((user) => [user.id, user]));
        }
      } catch (error) {
        const rejected = error instanceof KeyRejected;
        return {
          results: sources.map((source): SourceResult => ({
            sourceId: source.id,
            ok: false,
            scope: 'service',
            error: rejected
              ? error.message
              : `Twitch can't be checked: ${describe(error)}`,
            ...(error instanceof HttpError && error.retryAfterMs !== undefined
              ? { retryAfterMs: error.retryAfterMs }
              : {}),
          })),
          ...(rejected && clientId && clientSecret
            ? { warning: { key: 'key', text: `⚠️ ${error.message}` } }
            : {}),
        };
      }

      // Stream schedules, a few channels a check, oldest read first. A
      // failure keeps the schedule already saved and tries again later.
      const stale = sources
        .filter(
          (source) =>
            (states.get(source.id)?.scheduleCheckedAt ?? 0) <=
            time - SCHEDULE_REFRESH_MS,
        )
        .sort(
          (a, b) =>
            (states.get(a.id)?.scheduleCheckedAt ?? 0) -
            (states.get(b.id)?.scheduleCheckedAt ?? 0),
        )
        .slice(0, SCHEDULES_PER_CHECK);
      for (const source of stale) {
        const state = states.get(source.id);
        if (!state) continue;
        try {
          const reply = await helix<{
            data?: { segments?: ScheduleSegment[] | null };
          }>(
            'schedule',
            {
              broadcaster_id: source.externalId,
              start_time: new Date(time).toISOString(),
              first: 25,
            },
            ctx.countApiCall,
          );
          state.schedule = planned(reply.data?.segments ?? [], time);
          state.scheduleCheckedAt = time;
        } catch (error) {
          // 404: the channel has no schedule, or nothing on it.
          if (error instanceof HttpError && error.status === 404) {
            state.schedule = [];
            state.scheduleCheckedAt = time;
            continue;
          }
          if (error instanceof HttpError && error.status === 429) break;
          state.scheduleCheckedAt = time - SCHEDULE_REFRESH_MS + HOUR;
        }
      }

      const live = new Map(streams.map((stream) => [stream.user_id, stream]));
      const results = sources.map((source): SourceResult => {
        const state = states.get(source.id) ?? {};
        const user = users?.get(source.externalId);
        if (users && !user) {
          return {
            sourceId: source.id,
            ok: false,
            notFound: true,
            error:
              'Twitch has no account with this ID any more: it may have been deleted or banned.',
            checkState: { ...state, usersCheckedAt: time },
          };
        }
        if (users) state.usersCheckedAt = time;
        if (user) state.login = user.login;
        const stream = live.get(source.externalId);
        if (stream) state.login = stream.user_login;
        const items: FoundItem[] = [];
        const login = state.login ?? source.externalId;
        let session = state.session;

        if (stream) {
          const thumbnail = stream.thumbnail_url
            ?.replace('{width}', '1280')
            .replace('{height}', '720');
          if (!session) {
            const startedAt = Math.min(
              Date.parse(stream.started_at) || time,
              time,
            );
            session = {
              id: stream.id,
              startedAt,
              lastSeenAt: time,
              title: stream.title,
              gameId: stream.game_id,
              gameName: stream.game_name,
              changes: 0,
              ...(thumbnail ? { thumbnail } : {}),
            };
            items.push({
              kind: 'live',
              externalId: session.id,
              title: stream.title || `${stream.user_name} is live`,
              url: `https://www.twitch.tv/${login}`,
              publishedAt: startedAt,
              details: {
                login,
                game: stream.game_name,
                ...(thumbnail ? { art: thumbnail } : {}),
              },
            });
          } else {
            session.lastSeenAt = time;
            session.title = stream.title;
            if (thumbnail) session.thumbnail = thumbnail;
            if (stream.game_id && stream.game_id !== session.gameId) {
              session.changes += 1;
              session.gameId = stream.game_id;
              session.gameName = stream.game_name;
              items.push({
                kind: 'category',
                externalId: `${session.id}:${session.changes}`,
                title: stream.game_name,
                url: `https://www.twitch.tv/${login}`,
                publishedAt: time,
                details: {
                  login,
                  game: stream.game_name,
                  streamTitle: stream.title,
                  ...(thumbnail ? { art: thumbnail } : {}),
                },
              });
            }
          }
        } else if (session && time - session.lastSeenAt >= RETURN_GRACE_MS) {
          items.push({
            kind: 'ended',
            externalId: session.id,
            title: session.title || `${source.title}'s stream`,
            url: `https://www.twitch.tv/${login}/videos`,
            publishedAt: session.lastSeenAt,
            details: {
              login,
              game: session.gameName,
              startedAt: session.startedAt,
              endedAt: session.lastSeenAt,
              durationMs: Math.max(0, session.lastSeenAt - session.startedAt),
              ...(session.thumbnail ? { art: session.thumbnail } : {}),
            },
            updates: { kind: 'live', externalId: session.id },
          });
          session = undefined;
        }

        const schedule = (state.schedule ?? []).filter(
          (entry) => entry.startsAt > time,
        );
        const nextState: ChannelState = {
          ...(state.login ? { login: state.login } : {}),
          ...(state.usersCheckedAt
            ? { usersCheckedAt: state.usersCheckedAt }
            : {}),
          ...(session ? { session } : {}),
          ...(state.scheduleCheckedAt
            ? { scheduleCheckedAt: state.scheduleCheckedAt }
            : {}),
          ...(schedule.length > 0 ? { schedule } : {}),
        };
        const title = user?.display_name ?? stream?.user_name;
        return {
          sourceId: source.id,
          ok: true,
          items,
          // Live now: its next scheduled stream is probably this one.
          upcoming: schedule
            .filter((entry) => !(stream && entry.startsAt < time + HOUR))
            .map((entry) => ({
              kind: 'scheduled',
              externalId: entry.id,
              title: entry.title || `${source.title} is streaming`,
              url: `https://www.twitch.tv/${login}`,
              publishedAt: entry.startsAt,
              details: {
                login,
                ...(entry.category ? { game: entry.category } : {}),
              },
            })),
          checkState: nextState,
          ...(title ? { title } : {}),
          link: `https://www.twitch.tv/${login}`,
          ...(user?.profile_image_url ? { art: user.profile_image_url } : {}),
        };
      });
      return { results };
    },

    intervalMs: () => MINUTE,

    upcomingLine(event) {
      const game =
        typeof event.details.game === 'string' ? event.details.game : '';
      return {
        text: `Stream: ${event.title}${game ? ` (${game})` : ''}`,
      };
    },

    card(event: Event, source): CardData {
      const game =
        typeof event.details.game === 'string' ? event.details.game : '';
      const art =
        typeof event.details.art === 'string' ? event.details.art : undefined;
      const common = {
        name: source.title,
        ...(event.url ? { link: event.url } : {}),
        ...(art ? { art } : {}),
      };
      if (event.kind === 'ended') {
        const length = streamLength(Number(event.details.durationMs));
        return {
          ...common,
          label: 'Stream ended',
          title: event.title,
          facts: [`Ran ${length}`, ...(game ? [game] : [])],
          linkLabel: 'Videos',
          text: `${source.title} ended after ${length}: ${event.title}`,
          vars: { duration: length },
          row: { title: event.title, detail: length },
        };
      }
      if (event.kind === 'category') {
        return {
          ...common,
          label: 'Now playing',
          title: event.title,
          facts: [],
          linkLabel: 'Watch',
          text: `${source.title} switched to ${event.title}`,
          row: { title: `${source.title}: ${event.title}` },
        };
      }
      return {
        ...common,
        label: 'Live now',
        title: event.title,
        facts: game ? [game] : [],
        linkLabel: 'Watch',
        text: `${source.title} is live: ${event.title}`,
        row: { title: event.title, ...(game ? { detail: game } : {}) },
      };
    },
  };
}

const NOT_SET_UP =
  "Twitch isn't set up yet: the owner adds TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET to .env (docs/SETUP.md).";

const RESERVED = new Set([
  'directory',
  'downloads',
  'jobs',
  'p',
  'search',
  'settings',
  'subscriptions',
  'turbo',
  'videos',
  'wallet',
]);

/** The channel name in a twitch.tv link. */
export function twitchLogin(input: string): string | undefined {
  const match =
    /^(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\/(\w{3,25})(?:[/?#].*)?$/i.exec(
      input.trim(),
    );
  const login = match?.[1]?.toLowerCase();
  return login && !RESERVED.has(login) ? login : undefined;
}

/** "3h 12m" or "48m". */
export function streamLength(ms: number): string {
  if (!Number.isFinite(ms) || ms < MINUTE) return 'under a minute';
  const minutes = Math.round(ms / MINUTE);
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

/** The streams on a schedule in the next 8 days, leaving out canceled ones. */
function planned(segments: readonly ScheduleSegment[], now: number): Planned[] {
  const found: Planned[] = [];
  for (const segment of segments) {
    const startsAt = Date.parse(segment.start_time);
    if (!Number.isFinite(startsAt) || segment.canceled_until) continue;
    if (startsAt <= now || startsAt > now + SCHEDULE_AHEAD_MS) continue;
    found.push({
      id: segment.id.slice(0, 200),
      startsAt,
      title: (segment.title || '').slice(0, 140),
      ...(segment.category?.name
        ? { category: segment.category.name.slice(0, 100) }
        : {}),
    });
  }
  return found.sort((a, b) => a.startsAt - b.startsAt).slice(0, 20);
}

function readState(value: unknown): ChannelState {
  if (!value || typeof value !== 'object') return {};
  return { ...(value as ChannelState) };
}

function resetIn(error: HttpError, now: number): number {
  return error.retryAfterMs ?? Math.max(1000, 60_000 - (now % 60_000));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
