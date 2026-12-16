import { z } from 'zod';
import { DAY, HOUR } from '../../core/clock.js';
import { isDate, parseClock } from '../../core/release.js';
import { checkWords, wordFilters } from '../filters.js';
import { type Fetch, HttpError, query, requestJson } from '../http.js';
import { Pacer } from '../pace.js';
import { type TmdbClient, TmdbKeyRejected, tmdbImage } from '../tmdb.js';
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

// TV (PLAN.md section 5): TVmaze for air times, TMDB for artwork.
//
// - Each show is refreshed every 6 hours. Episodes still ahead are saved, and
//   the scheduler checks the show again at air time, so one that moved
//   doesn't post on its old day.
// - An episode with a blank air time (common for streaming) has only a date:
//   it goes out at the drop time.
// - Episodes of one season out at the same moment make one alert, drawn as
//   a List card ("Season 2 is out").
// - TVmaze caches its answers for up to 60 minutes (tvmaze.com/api, checked
//   December 2026), so a move made in the last hour before air time may not
//   be seen by that last check.
// - TVmaze allows at least 20 requests per 10 seconds: one every half second.

export const TV_ID = 'tv';
export const TVMAZE = 'https://api.tvmaze.com';
export const REFRESH_MS = 6 * HOUR;
/** Episodes that aired longer ago than this are left out of a check. */
const PAST_WINDOW_MS = 14 * DAY;
/** At most this many episodes still ahead are saved per show. */
const MAX_AHEAD = 40;
/** At most this many rows a season drop keeps. */
const MAX_DROP_ROWS = 30;
const ART_REFRESH_MS = 7 * DAY;

/** "HH:MM", or absent for the server's default. */
export const dropTimeFilter = z
  .string()
  .refine((text) => parseClock(text) !== undefined)
  .optional()
  .catch(undefined);

/** /edit's menu for a follow's own drop time. */
export const DROP_TIME_CHOICE = {
  key: 'dropTime',
  label: 'No time listed: post at',
  dropTime: true,
} as const;

export const tvFilters = wordFilters.extend({
  episodes: z.boolean().default(true).catch(true),
  premieres: z.boolean().default(true).catch(true),
  finales: z.boolean().default(true).catch(true),
  specials: z.boolean().default(false).catch(false),
  /** Hide episode titles and use the show's art instead of an episode still. */
  spoilerSafe: z.boolean().default(false).catch(false),
  dropTime: dropTimeFilter,
});

export interface TvmazeImage {
  medium?: string;
  original?: string;
}

export interface TvmazeEpisode {
  id: number;
  url: string;
  name: string;
  season: number;
  number: number | null;
  type?: string;
  airdate: string;
  airtime: string;
  airstamp: string | null;
  runtime?: number | null;
  image?: TvmazeImage | null;
}

export interface TvmazeShow {
  id: number;
  url: string;
  name: string;
  status?: string;
  premiered?: string | null;
  officialSite?: string | null;
  runtime?: number | null;
  averageRuntime?: number | null;
  network?: { name: string } | null;
  webChannel?: { name: string } | null;
  externals?: { thetvdb?: number | null; imdb?: string | null };
  image?: TvmazeImage | null;
  _embedded?: { episodes?: TvmazeEpisode[] };
}

export interface TvmazeSeason {
  number: number;
  episodeOrder: number | null;
}

export interface TvmazeShowImage {
  type: string | null;
  main: boolean;
  resolutions: { original?: { url: string } };
}

interface ShowState {
  /** Episodes in each season, where TVmaze knows: finds the finale. */
  seasons?: Record<string, number>;
  seasonsAt?: number;
  /** The show's landscape art: TMDB's backdrop, else TVmaze's background. */
  backdrop?: string;
  artAt?: number;
}

export interface TvOptions {
  tmdb: TmdbClient;
  fetch?: Fetch;
  now?: () => number;
  countApiCall?: (service: string, count?: number) => void;
  /** Gap between TVmaze requests. Tests use 0. */
  gapMs?: number;
}

type Role = 'episode' | 'premiere' | 'finale' | 'special';

export function createTvProvider(options: TvOptions): Provider {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  const { tmdb } = options;
  const pacer = new Pacer(options.gapMs ?? 500);

  const tvmaze = async <T>(path: string, ctx?: Ctx): Promise<T> => {
    await pacer.wait();
    (ctx?.countApiCall ?? options.countApiCall)?.('tvmaze');
    try {
      return await requestJson<T>(doFetch, 'TVmaze', `${TVMAZE}${path}`);
    } catch (error) {
      // TVmaze asks for a wait of a few seconds after a 429.
      if (error instanceof HttpError && error.status === 429)
        throw new HttpError('TVmaze rate limit', {
          status: 429,
          retryAfterMs: error.retryAfterMs ?? 10_000,
        });
      throw error;
    }
  };

  const toCandidate = (show: TvmazeShow): Candidate => {
    const year = show.premiered?.slice(0, 4);
    const where = show.network?.name ?? show.webChannel?.name;
    const subtitle = [
      year,
      where,
      show.status === 'Ended' ? 'ended' : undefined,
    ]
      .filter(Boolean)
      .join(' · ');
    return {
      externalId: String(show.id),
      title: show.name,
      link: show.url,
      ...(show.image?.medium ? { art: show.image.medium } : {}),
      ...(subtitle ? { subtitle } : {}),
    };
  };

  /** A show by TheTVDB or IMDb ID. TVmaze answers with a redirect to the show. */
  const lookUp = async (
    key: 'thetvdb' | 'imdb',
    id: string,
  ): Promise<TvmazeShow | undefined> => {
    try {
      return await tvmaze<TvmazeShow>(`/lookup/shows?${query({ [key]: id })}`);
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return undefined;
      throw error;
    }
  };

  /** The show's landscape art. Failures keep what was saved. */
  const findArt = async (
    show: TvmazeShow,
    ctx: Ctx,
  ): Promise<{ backdrop?: string; keyRejected?: string }> => {
    let keyRejected: string | undefined;
    if (tmdb.configured) {
      const external = show.externals?.thetvdb
        ? { id: String(show.externals.thetvdb), source: 'tvdb_id' }
        : show.externals?.imdb
          ? { id: show.externals.imdb, source: 'imdb_id' }
          : undefined;
      if (external) {
        try {
          const found = await tmdb.get<{
            tv_results?: { backdrop_path?: string | null }[];
          }>(
            `/find/${encodeURIComponent(external.id)}`,
            { external_source: external.source },
            ctx.countApiCall,
          );
          const backdrop = tmdbImage(found.tv_results?.[0]?.backdrop_path);
          if (backdrop) return { backdrop };
        } catch (error) {
          if (error instanceof TmdbKeyRejected) keyRejected = error.message;
          else
            ctx.log.warn('TMDB artwork lookup failed', {
              show: show.name,
              error: describe(error),
            });
        }
      }
    }
    const images = await tvmaze<TvmazeShowImage[]>(
      `/shows/${show.id}/images`,
      ctx,
    );
    const backgrounds = images.filter(
      (image) => image.type === 'background' && image.resolutions.original,
    );
    const background = (
      backgrounds.find((image) => image.main) ?? backgrounds[0]
    )?.resolutions.original?.url;
    return {
      ...(background ? { backdrop: background } : {}),
      ...(keyRejected ? { keyRejected } : {}),
    };
  };

  const checkShow = async (
    source: Source,
    ctx: Ctx,
    time: number,
  ): Promise<{ result: SourceResult; keyRejected?: string }> => {
    const state = readState(source.checkState);
    let show: TvmazeShow;
    try {
      show = await tvmaze<TvmazeShow>(
        `/shows/${encodeURIComponent(source.externalId)}?embed=episodes`,
        ctx,
      );
    } catch (error) {
      if (error instanceof HttpError && error.status === 404)
        return {
          result: {
            sourceId: source.id,
            ok: false,
            notFound: true,
            error: 'TVmaze has no show with this ID any more.',
          },
        };
      throw error;
    }
    if ((state.seasonsAt ?? 0) < time - REFRESH_MS * 0.9) {
      const seasons = await tvmaze<TvmazeSeason[]>(
        `/shows/${show.id}/seasons`,
        ctx,
      );
      state.seasons = Object.fromEntries(
        seasons
          .filter((season) => season.episodeOrder)
          .map((season) => [String(season.number), season.episodeOrder]),
      ) as Record<string, number>;
      state.seasonsAt = time;
    }
    let keyRejected: string | undefined;
    if ((state.artAt ?? 0) < time - ART_REFRESH_MS) {
      try {
        const art = await findArt(show, ctx);
        if (art.backdrop) state.backdrop = art.backdrop;
        keyRejected = art.keyRejected;
        state.artAt = time;
      } catch (error) {
        ctx.log.warn('Show artwork lookup failed', {
          show: show.name,
          error: describe(error),
        });
      }
    }
    return {
      result: {
        sourceId: source.id,
        ok: true,
        items: episodeItems(show, state, time),
        checkState: state,
        title: show.name,
        link: show.url,
        ...(show.image?.medium ? { art: show.image.medium } : {}),
      },
      ...(keyRejected ? { keyRejected } : {}),
    };
  };

  return {
    id: TV_ID,
    label: 'TV',
    category: 'shows',
    mode: 'schedule',
    filters: tvFilters,
    filterChoices: [DROP_TIME_CHOICE],
    filterToggles: [
      { key: 'episodes', label: 'New episodes' },
      { key: 'premieres', label: 'Season premieres' },
      { key: 'finales', label: 'Season finales' },
      { key: 'specials', label: 'Specials' },
      {
        key: 'spoilerSafe',
        label: 'Spoiler-safe: no episode titles',
        description: 'And the show’s art instead of a scene from the episode',
        setting: true,
      },
    ],
    batchSize: 20,

    isLink: (input) =>
      tvmazeShowId(input) !== undefined || tmdbTvId(input) !== undefined,

    accepts(event: Event, saved: unknown): string | undefined {
      const filters = tvFilters.parse(saved ?? {});
      const roles: Role[] =
        event.kind === 'drop'
          ? (strings(event.details.roles) as Role[])
          : [(event.details.role as Role | undefined) ?? 'episode'];
      const wanted = roles.some((role) => roleWanted(role, filters));
      if (!wanted) return roleOff(roles[0] ?? 'episode');
      if (event.kind === 'drop') return undefined;
      return checkWords(event.title, filters);
    },

    async resolve(input: string): Promise<Candidate[]> {
      const text = input.trim();
      const showId = tvmazeShowId(text);
      if (showId) {
        try {
          return [toCandidate(await tvmaze<TvmazeShow>(`/shows/${showId}`))];
        } catch (error) {
          if (error instanceof HttpError && error.status === 404) return [];
          throw error;
        }
      }
      const tmdbId = tmdbTvId(text);
      if (tmdbId) {
        if (!tmdb.configured)
          throw new Error(
            'a TMDB link needs TMDB_API_KEY. Paste the show’s TVmaze link or its name instead.',
          );
        const ids = await tmdb.get<{
          tvdb_id?: number | null;
          imdb_id?: string | null;
        }>(`/tv/${tmdbId}/external_ids`);
        const show =
          (ids.tvdb_id
            ? await lookUp('thetvdb', String(ids.tvdb_id))
            : undefined) ??
          (ids.imdb_id ? await lookUp('imdb', ids.imdb_id) : undefined);
        return show ? [toCandidate(show)] : [];
      }
      const imdb = imdbId(text);
      if (imdb) {
        const show = await lookUp('imdb', imdb);
        return show ? [toCandidate(show)] : [];
      }
      const found = await tvmaze<{ show: TvmazeShow }[]>(
        `/search/shows?${query({ q: text.slice(0, 100) })}`,
      );
      return found.slice(0, 5).map((entry) => toCandidate(entry.show));
    },

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const time = now();
      const results: SourceResult[] = [];
      let keyRejected: string | undefined;
      let serviceFailure: SourceResult | undefined;
      for (const source of sources) {
        if (serviceFailure) {
          results.push({ ...serviceFailure, sourceId: source.id });
          continue;
        }
        try {
          const checked = await checkShow(source, ctx, time);
          results.push(checked.result);
          keyRejected ??= checked.keyRejected;
        } catch (error) {
          const failure = failureFor(source.id, error);
          results.push(failure);
          if (!failure.ok && failure.scope === 'service')
            serviceFailure = failure;
        }
      }
      return {
        results,
        ...(keyRejected
          ? { warning: { key: 'tmdb-key', text: `⚠️ ${keyRejected}` } }
          : {}),
      };
    },

    intervalMs: () => REFRESH_MS,

    upcomingLine(event, _source, saved) {
      const spoilerSafe = saved.some(
        (filters) => tvFilters.parse(filters ?? {}).spoilerSafe,
      );
      const details = event.details;
      const season = Number(details.season);
      if (event.kind === 'drop') {
        const count =
          Number(details.count) || dropRows(details.episodes).length;
        return {
          text:
            details.whole === true
              ? `Season ${season}, all ${count} episodes`
              : `${count} episodes of season ${season}`,
        };
      }
      const role = (details.role as Role | undefined) ?? 'episode';
      const number = typeof details.number === 'number' ? details.number : null;
      const code = number === null ? 'Special' : `S${season} E${number}`;
      const named =
        spoilerSafe || !event.title ? code : `${code}: ${event.title}`;
      const note =
        role === 'premiere'
          ? season === 1
            ? 'series premiere'
            : 'season premiere'
          : role === 'finale'
            ? 'season finale'
            : undefined;
      return { text: note ? `${named} (${note})` : named };
    },

    card(event: Event, source, saved): CardData {
      const filters = tvFilters.parse(saved ?? {});
      const details = event.details;
      const spoilerSafe = filters.spoilerSafe;
      const backdrop = text(details.backdrop);
      const still = text(details.still);
      const art = spoilerSafe ? backdrop : (still ?? backdrop);
      const network = text(details.network);
      const officialSite = text(details.officialSite);
      const link = officialSite
        ? { link: officialSite, linkLabel: 'Official site' }
        : {
            ...(event.url ? { link: event.url } : {}),
            linkLabel: 'TVmaze',
          };
      const season = Number(details.season);

      if (event.kind === 'drop') {
        const rows = dropRows(details.episodes);
        const count = Number(details.count) || rows.length;
        const whole = details.whole === true;
        const label = whole ? `Season ${season} is out` : 'New episodes';
        const title = `Season ${season}: ${count} episodes`;
        return {
          label,
          name: source.title,
          title,
          facts: [`${count} episodes`],
          ...(art ? { art } : {}),
          ...link,
          list: rows.slice(0, MAX_DROP_ROWS).map((row) => ({
            title:
              spoilerSafe || !row.name
                ? `E${row.number}`
                : `E${row.number}: ${row.name}`,
            ...(row.runtime ? { detail: `${row.runtime} min` } : {}),
            ...((spoilerSafe ? backdrop : (row.still ?? backdrop))
              ? { art: spoilerSafe ? backdrop : (row.still ?? backdrop) }
              : {}),
          })),
          text: whole
            ? `${source.title} season ${season} is out: ${count} episodes`
            : `${source.title}: ${count} new episodes of season ${season}`,
          vars: { season: String(season) },
          row: { title, ...(network ? { detail: network } : {}) },
        };
      }

      const role = (details.role as Role | undefined) ?? 'episode';
      const number = typeof details.number === 'number' ? details.number : null;
      const code = number === null ? 'Special' : `S${season} E${number}`;
      const title =
        spoilerSafe || !event.title ? code : `${code}: ${event.title}`;
      const runtime = Number(details.runtime);
      const label =
        role === 'premiere'
          ? season === 1
            ? 'Series premiere'
            : 'Season premiere'
          : role === 'finale'
            ? 'Season finale'
            : role === 'special'
              ? 'Special'
              : 'New episode';
      return {
        label,
        name: source.title,
        title,
        facts: [
          ...(network ? [network] : []),
          ...(runtime > 0 ? [`${runtime} min`] : []),
        ],
        ...(art ? { art } : {}),
        ...link,
        text:
          spoilerSafe || !event.title
            ? `${source.title} ${code} is out now`
            : `${source.title} ${code} is out now: ${event.title}`,
        row: { title, ...(runtime > 0 ? { detail: `${runtime} min` } : {}) },
        vars: {
          ...(Number.isFinite(season) && season > 0
            ? { season: String(season) }
            : {}),
          ...(number === null ? {} : { episode: String(number) }),
          ...(runtime > 0 ? { duration: `${runtime} min` } : {}),
        },
      };
    },
  };
}

/**
 * The show's episodes from two weeks ago on, as alerts. Episodes of one
 * season out at the same moment become one "drop".
 */
export function episodeItems(
  show: TvmazeShow,
  state: ShowState,
  time: number,
): FoundItem[] {
  const network = show.network?.name ?? show.webChannel?.name;
  const officialSite = show.officialSite ?? undefined;
  const common = {
    ...(network ? { network } : {}),
    ...(officialSite ? { officialSite } : {}),
    ...(state.backdrop ? { backdrop: state.backdrop } : {}),
  };
  const all = (show._embedded?.episodes ?? []).filter((episode) =>
    isDate(episode.airdate),
  );
  const timed = all
    .map((episode) => {
      const stamp = episode.airstamp ? Date.parse(episode.airstamp) : NaN;
      // A blank air time makes the timestamp a placeholder: only the date counts.
      const dateOnly = !episode.airtime || Number.isNaN(stamp);
      return {
        episode,
        dateOnly,
        at: dateOnly ? Date.parse(`${episode.airdate}T12:00:00Z`) : stamp,
      };
    })
    .filter(({ at }) => at >= time - PAST_WINDOW_MS);

  const special = (episode: TvmazeEpisode) =>
    episode.number === null || (episode.type ?? '').includes('special');
  const regularOf = (season: number) =>
    all.filter((episode) => episode.season === season && !special(episode));
  const roleOf = (episode: TvmazeEpisode): Role => {
    if (special(episode)) return 'special';
    if (episode.number === 1) return 'premiere';
    const order = state.seasons?.[String(episode.season)];
    return order !== undefined && episode.number === order
      ? 'finale'
      : 'episode';
  };

  const groups = new Map<string, typeof timed>();
  for (const entry of timed) {
    const key = special(entry.episode)
      ? `special:${entry.episode.id}`
      : `${entry.episode.season}|${entry.dateOnly ? `d${entry.episode.airdate}` : `t${entry.at}`}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }

  const items: FoundItem[] = [];
  for (const group of groups.values()) {
    const first = group[0];
    if (!first) continue;
    const when = first.dateOnly
      ? { publishedAt: first.at, releaseDate: first.episode.airdate }
      : { publishedAt: first.at };
    if (group.length === 1) {
      const { episode } = first;
      items.push({
        kind: 'episode',
        externalId: String(episode.id),
        title: episode.name,
        url: episode.url,
        ...when,
        details: {
          ...common,
          season: episode.season,
          number: episode.number,
          role: roleOf(episode),
          ...(episode.runtime ? { runtime: episode.runtime } : {}),
          ...(episode.image?.original ? { still: episode.image.original } : {}),
        },
      });
      continue;
    }
    const episodes = group
      .map(({ episode }) => episode)
      .sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
    const season = first.episode.season;
    const roles = [...new Set(episodes.map(roleOf))];
    if (!roles.includes('episode')) roles.push('episode');
    const whole =
      episodes.some((episode) => episode.number === 1) &&
      episodes.length === regularOf(season).length;
    items.push({
      kind: 'drop',
      externalId: `S${season}:${first.dateOnly ? first.episode.airdate : new Date(first.at).toISOString()}`,
      title: `Season ${season}: ${episodes.length} episodes`,
      url: officialSite ?? show.url,
      ...when,
      details: {
        ...common,
        season,
        count: episodes.length,
        whole,
        roles,
        episodes: episodes.slice(0, MAX_DROP_ROWS).map((episode) => ({
          number: episode.number,
          name: episode.name,
          ...(episode.runtime ? { runtime: episode.runtime } : {}),
          ...(episode.image?.original ? { still: episode.image.original } : {}),
        })),
      },
    });
  }
  // Past episodes all count; of those ahead, the nearest MAX_AHEAD.
  const past = items.filter((item) => item.publishedAt <= time);
  const ahead = items
    .filter((item) => item.publishedAt > time)
    .sort((a, b) => a.publishedAt - b.publishedAt)
    .slice(0, MAX_AHEAD);
  return [...past, ...ahead];
}

function roleWanted(role: Role, filters: z.infer<typeof tvFilters>): boolean {
  if (role === 'premiere') return filters.premieres;
  if (role === 'finale') return filters.finales;
  if (role === 'special') return filters.specials;
  return filters.episodes;
}

function roleOff(role: Role): string {
  if (role === 'premiere') return 'Season premieres are turned off';
  if (role === 'finale') return 'Season finales are turned off';
  if (role === 'special') return 'Specials are turned off';
  return 'New episodes are turned off';
}

function failureFor(sourceId: number, error: unknown): SourceResult {
  const service =
    error instanceof HttpError && (error.serviceDown || error.status === 429);
  return {
    sourceId,
    ok: false,
    error: `TVmaze can't be checked: ${describe(error)}`,
    ...(service ? { scope: 'service' as const } : {}),
    ...(error instanceof HttpError && error.retryAfterMs !== undefined
      ? { retryAfterMs: error.retryAfterMs }
      : {}),
  };
}

function readState(value: unknown): ShowState {
  if (!value || typeof value !== 'object') return {};
  const state = value as ShowState;
  return {
    ...(state.seasons && typeof state.seasons === 'object'
      ? { seasons: state.seasons }
      : {}),
    ...(typeof state.seasonsAt === 'number'
      ? { seasonsAt: state.seasonsAt }
      : {}),
    ...(typeof state.backdrop === 'string' ? { backdrop: state.backdrop } : {}),
    ...(typeof state.artAt === 'number' ? { artAt: state.artAt } : {}),
  };
}

interface DropRow {
  number: number;
  name?: string;
  runtime?: number;
  still?: string;
}

function dropRows(value: unknown): DropRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row): DropRow[] => {
    if (!row || typeof row !== 'object') return [];
    const entry = row as Record<string, unknown>;
    if (typeof entry.number !== 'number') return [];
    return [
      {
        number: entry.number,
        ...(typeof entry.name === 'string' ? { name: entry.name } : {}),
        ...(typeof entry.runtime === 'number'
          ? { runtime: entry.runtime }
          : {}),
        ...(typeof entry.still === 'string' ? { still: entry.still } : {}),
      },
    ];
  });
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 123 from tvmaze.com/shows/123/saltwater-kings. */
export function tvmazeShowId(input: string): string | undefined {
  return /^(?:https?:\/\/)?(?:www\.)?tvmaze\.com\/shows\/(\d+)/i.exec(
    input.trim(),
  )?.[1];
}

/** 123 from themoviedb.org/tv/123-saltwater-kings. */
export function tmdbTvId(input: string): string | undefined {
  return /^(?:https?:\/\/)?(?:www\.)?themoviedb\.org\/tv\/(\d+)/i.exec(
    input.trim(),
  )?.[1];
}

/** tt0944947 from imdb.com/title/tt0944947/. */
export function imdbId(input: string): string | undefined {
  return /^(?:https?:\/\/)?(?:www\.|m\.)?imdb\.com\/title\/(tt\d+)/i.exec(
    input.trim(),
  )?.[1];
}
