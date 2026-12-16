import { DAY, HOUR, MINUTE } from '../../core/clock.js';
import type { Store } from '../../db/store.js';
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
import {
  API,
  SpotifyAppRejected,
  type SpotifyAuth,
  SpotifyLoginNeeded,
} from './auth.js';

// Podcasts from Spotify (PLAN.md section 5): one GET /shows/{id}/episodes a
// show, always market=US, about every 30 minutes, spread out. Checked against
// developer.spotify.com in December 2026:
//
// - The show's publisher field was removed, so cards show the show's name only.
// - The episodes' order isn't documented, so they are sorted by release date.
// - A 429 with reason QUOTA_EXCEEDED means stop calling until Retry-After,
//   with no automatic retries; the owner is told and checks slow down.
// - A Development-mode app works only for its owner and up to 5 users added
//   in the dashboard, and the owner needs Premium; otherwise every call is 403.

export const SPOTIFY_ID = 'spotify';
export const CHECK_INTERVAL_MS = 30 * MINUTE;
/** How much slower checks get after each QUOTA_EXCEEDED, at most. */
const MAX_SLOWDOWN = 8;
const SLOWDOWN_KEY = 'spotify:slowdown';
const SLOWDOWN_RESET_MS = 7 * DAY;

export const spotifyFilters = wordFilters;

export interface ShowResource {
  id: string;
  name: string;
  external_urls?: { spotify?: string };
  images?: { url: string; width?: number | null; height?: number | null }[];
  total_episodes?: number;
}

export interface EpisodeResource {
  id: string;
  name: string;
  duration_ms?: number;
  explicit?: boolean;
  external_urls?: { spotify?: string };
  images?: { url: string }[];
  release_date?: string;
  release_date_precision?: 'year' | 'month' | 'day';
  is_playable?: boolean;
  show?: ShowResource;
}

interface Paging<T> {
  items: (T | null)[];
  next?: string | null;
  total?: number;
}

interface ShowState {
  showCheckedAt?: number;
}

export interface SpotifyOptions {
  auth: SpotifyAuth;
  store: Store;
  fetch?: Fetch;
  now?: () => number;
  countApiCall?: (service: string, count?: number) => void;
}

class QuotaExceeded extends Error {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super("Spotify's quota for this app is used up");
    this.retryAfterMs = retryAfterMs;
  }
}

export function createSpotifyProvider(options: SpotifyOptions): Provider & {
  savedShows(): Promise<Candidate[]>;
} {
  const { auth, store } = options;
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  /** No calls before this: Spotify said the quota is used up. */
  let pausedUntil = 0;

  const call = async <T>(
    path: string,
    params: Record<string, string | number | undefined> = {},
    count?: (service: string, n?: number) => void,
  ): Promise<T> => {
    if (now() < pausedUntil) throw new QuotaExceeded(pausedUntil - now());
    const url = `${API}/${path}${Object.keys(params).length ? `?${query(params)}` : ''}`;
    for (let attempt = 0; ; attempt++) {
      const token = await auth.accessToken(attempt > 0);
      (count ?? options.countApiCall)?.(SPOTIFY_ID);
      try {
        return await requestJson<T>(doFetch, 'Spotify', url, {
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch (error) {
        if (error instanceof HttpError && error.status === 401 && attempt === 0)
          continue;
        if (error instanceof HttpError && error.status === 429) {
          const reason = (
            error.body as { error?: { reason?: unknown } } | undefined
          )?.error?.reason;
          if (reason === 'QUOTA_EXCEEDED') {
            const wait = error.retryAfterMs ?? HOUR;
            pausedUntil = now() + wait;
            slowDown();
            throw new QuotaExceeded(wait);
          }
        }
        throw error;
      }
    }
  };

  const slowDown = () => {
    const saved = store.getSettingJson<{ factor: number; at: number }>(
      SLOWDOWN_KEY,
    );
    store.setSettingJson(SLOWDOWN_KEY, {
      factor: Math.min(MAX_SLOWDOWN, (saved?.factor ?? 1) * 2),
      at: now(),
    });
  };

  const slowdown = (): number => {
    const saved = store.getSettingJson<{ factor: number; at: number }>(
      SLOWDOWN_KEY,
    );
    if (!saved || now() - saved.at > SLOWDOWN_RESET_MS) return 1;
    return Math.max(1, Math.min(MAX_SLOWDOWN, saved.factor));
  };

  const toCandidate = (show: ShowResource): Candidate => ({
    externalId: show.id,
    title: show.name,
    link:
      show.external_urls?.spotify ?? `https://open.spotify.com/show/${show.id}`,
    ...(show.images?.[0]?.url ? { art: show.images[0].url } : {}),
    ...(show.total_episodes
      ? { subtitle: `Podcast · ${show.total_episodes} episodes` }
      : { subtitle: 'Podcast' }),
  });

  const provider: Provider & { savedShows(): Promise<Candidate[]> } = {
    id: SPOTIFY_ID,
    label: 'Podcasts',
    category: 'podcasts',
    mode: 'poll',
    filters: spotifyFilters,
    filterToggles: [],
    batchSize: 10,
    jitter: 0.5,

    isLink: (input) => spotifyLink(input) !== undefined,

    unavailable: () => {
      const problem = auth.setupProblem();
      if (problem) return problem;
      return auth.status().connected
        ? undefined
        : "Spotify isn't connected yet: the owner uses /setup, then Connect Spotify.";
    },

    accepts(event: Event, saved: unknown): string | undefined {
      return checkWords(event.title, spotifyFilters.parse(saved));
    },

    async resolve(input: string): Promise<Candidate[]> {
      const link = spotifyLink(input.trim());
      if (link?.type === 'show')
        return [
          toCandidate(
            await call<ShowResource>(`shows/${link.id}`, { market: 'US' }),
          ),
        ];
      if (link?.type === 'episode') {
        const episode = await call<EpisodeResource>(`episodes/${link.id}`, {
          market: 'US',
        });
        return episode.show ? [toCandidate(episode.show)] : [];
      }
      const found = await call<{ shows?: Paging<ShowResource> }>('search', {
        q: input.trim().slice(0, 100),
        type: 'show',
        market: 'US',
        limit: 5,
      });
      return (found.shows?.items ?? [])
        .filter((show) => show !== null)
        .map(toCandidate);
    },

    /** The owner's saved podcasts, for "Import my podcasts". */
    async savedShows(): Promise<Candidate[]> {
      const shows: Candidate[] = [];
      for (let offset = 0; offset < 200; offset += 50) {
        const page = await call<Paging<{ show: ShowResource }>>('me/shows', {
          limit: 50,
          offset,
        });
        for (const item of page.items)
          if (item?.show) shows.push(toCandidate(item.show));
        if (!page.next) break;
      }
      return shows;
    },

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const results: SourceResult[] = [];
      let warning: CheckResult['warning'];
      for (const [index, source] of sources.entries()) {
        const state: ShowState = { ...(source.checkState as ShowState | null) };
        try {
          const time = now();
          let show: ShowResource | undefined;
          // Once a day: the show's name and cover, and whether it still exists.
          if ((state.showCheckedAt ?? 0) < time - DAY) {
            show = await call<ShowResource>(
              `shows/${source.externalId}`,
              { market: 'US' },
              ctx.countApiCall,
            );
            state.showCheckedAt = time;
          }
          const page = await call<Paging<EpisodeResource>>(
            `shows/${source.externalId}/episodes`,
            { market: 'US', limit: 10 },
            ctx.countApiCall,
          );
          const items = page.items
            .filter((episode) => episode !== null)
            .map((episode) =>
              episodeItem(episode, time, show?.images?.[0]?.url),
            );
          results.push({
            sourceId: source.id,
            ok: true,
            items,
            checkState: state,
            ...(show ? { title: show.name } : {}),
            ...(show?.external_urls?.spotify
              ? { link: show.external_urls.spotify }
              : {}),
            ...(show?.images?.[0]?.url ? { art: show.images[0].url } : {}),
          });
        } catch (error) {
          const failure = describe(error);
          results.push({ sourceId: source.id, ok: false, ...failure });
          if (failure.warning) warning = failure.warning;
          // The whole service is out: don't call it for the rest of the batch.
          if (failure.scope === 'service') {
            for (const rest of sources.slice(index + 1)) {
              results.push({
                sourceId: rest.id,
                ok: false,
                scope: 'service',
                error: failure.error,
                ...(failure.retryAfterMs
                  ? { retryAfterMs: failure.retryAfterMs }
                  : {}),
              });
            }
            break;
          }
        }
      }
      return { results, ...(warning ? { warning } : {}) };
    },

    intervalMs: () => CHECK_INTERVAL_MS * slowdown(),

    card(event: Event, source): CardData {
      const ms = Number(event.details.durationMs);
      const minutes =
        Number.isFinite(ms) && ms > 0
          ? Math.max(1, Math.round(ms / MINUTE))
          : 0;
      const length = minutes ? `${minutes} min` : undefined;
      const art =
        typeof event.details.art === 'string' ? event.details.art : undefined;
      return {
        label: 'New podcast episode',
        name: source.title,
        title: event.title,
        facts: [
          ...(length ? [length] : []),
          ...(event.details.explicit === true ? ['Explicit'] : []),
        ],
        linkLabel: 'Listen on Spotify',
        spotify: true,
        ...(event.url ? { link: event.url } : {}),
        ...(art ? { art } : {}),
        text: `${source.title}: ${event.title}`,
        ...(length ? { vars: { duration: length } } : {}),
        row: {
          title: `${source.title}: ${event.title}`,
          ...(length ? { detail: length } : {}),
        },
      };
    },
  };
  return provider;

  function describe(error: unknown): {
    error: string;
    scope?: 'service';
    notFound?: boolean;
    retryAfterMs?: number;
    warning?: { key: string; text: string };
  } {
    if (error instanceof QuotaExceeded) {
      return {
        scope: 'service',
        error: `${error.message}; paused until ${new Date(now() + error.retryAfterMs).toISOString()}`,
        retryAfterMs: error.retryAfterMs,
        warning: {
          key: 'quota',
          text: `⚠️ Spotify says this app's quota is used up, so podcast checks are paused for ${Math.ceil(error.retryAfterMs / MINUTE)} min and will run ${slowdown()}× less often for a week. Following fewer podcasts helps.`,
        },
      };
    }
    if (error instanceof SpotifyLoginNeeded) {
      return {
        scope: 'service',
        error: error.message,
        ...(auth.setupProblem()
          ? {}
          : { warning: { key: 'login', text: `⚠️ ${error.message}` } }),
      };
    }
    if (error instanceof SpotifyAppRejected) {
      return {
        scope: 'service',
        error: error.message,
        warning: { key: 'app', text: `⚠️ ${error.message}` },
      };
    }
    if (error instanceof HttpError) {
      if (error.status === 404 || error.status === 400) {
        return {
          notFound: error.status === 404,
          error:
            error.status === 404
              ? 'Spotify has no show with this ID any more: it may have been removed.'
              : `Spotify answered ${error.status} for this show.`,
        };
      }
      if (error.status === 403) {
        return {
          scope: 'service',
          error:
            'Spotify answered 403. A Development-mode app works only for its owner and up to 5 users added in the Spotify Developer Dashboard, and the owner needs Premium.',
        };
      }
      if (error.status === 429) {
        return {
          scope: 'service',
          error: 'Spotify rate limit',
          retryAfterMs: error.retryAfterMs ?? MINUTE,
        };
      }
      return { scope: 'service', error: error.message };
    }
    return {
      scope: 'service',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * When an episode came out. Spotify often gives only the day, so a
 * day-only date counts from the end of that day (UTC), and never later than
 * now: an episode dated today is new, not 12 hours old.
 */
export function releaseTime(
  date: string | undefined,
  precision: string | undefined,
  now: number,
): number {
  const parsed = Date.parse(
    precision === 'year'
      ? `${date}-01-01`
      : precision === 'month'
        ? `${date}-01`
        : (date ?? ''),
  );
  if (Number.isNaN(parsed)) return now;
  const span = precision === 'day' || precision === undefined ? DAY : 0;
  return Math.min(now, parsed + span);
}

function episodeItem(
  episode: EpisodeResource,
  now: number,
  showArt?: string,
): FoundItem {
  const art = episode.images?.[0]?.url ?? showArt;
  return {
    kind: 'episode',
    externalId: episode.id,
    title: episode.name,
    url:
      episode.external_urls?.spotify ??
      `https://open.spotify.com/episode/${episode.id}`,
    publishedAt: releaseTime(
      episode.release_date,
      episode.release_date_precision,
      now,
    ),
    details: {
      ...(episode.duration_ms ? { durationMs: episode.duration_ms } : {}),
      ...(episode.explicit ? { explicit: true } : {}),
      ...(art ? { art } : {}),
      ...(episode.release_date ? { releaseDate: episode.release_date } : {}),
    },
  };
}

/** A show or episode in an open.spotify.com link or a spotify: URI. */
export function spotifyLink(
  input: string,
): { type: 'show' | 'episode'; id: string } | undefined {
  const uri = /^spotify:(show|episode):([A-Za-z0-9]{22})$/.exec(input);
  if (uri?.[1] && uri[2])
    return { type: uri[1] as 'show' | 'episode', id: uri[2] };
  const link =
    /^(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[\w-]+\/)?(show|episode)\/([A-Za-z0-9]{22})(?:[/?#].*)?$/i.exec(
      input,
    );
  if (link?.[1] && link[2])
    return { type: link[1].toLowerCase() as 'show' | 'episode', id: link[2] };
  return undefined;
}
