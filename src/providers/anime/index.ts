import { z } from 'zod';
import { DAY, MINUTE } from '../../core/clock.js';
import { type Fetch, HttpError, requestJson } from '../http.js';
import { Pacer } from '../pace.js';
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

// Anime (PLAN.md section 5): AniList's airing schedule.
//
// - AniList allows 30 requests a minute while degraded (90 normally), with a
//   burst limit, and answers a 429 with Retry-After (docs.anilist.co, checked
//   December 2026). Every followed title is checked in one request: the
//   airing schedule of all of them, from 3 days ago to 15 days ahead, and
//   their titles and links.
// - Air times are the original broadcast. Streaming sites can be later: a
//   follow's delay holds its alert back.
// - Titles in English, romaji or Japanese, per follow. The button uses the
//   episode's streaming link when AniList has one, else the show's.

export const ANIME_ID = 'anime';
export const ANILIST = 'https://graphql.anilist.co';
export const REFRESH_MS = 30 * MINUTE;
/** Most titles in one request: AniList's page size. */
const PAGE_SIZE = 50;
const PAST_WINDOW_MS = 3 * DAY;
const AHEAD_WINDOW_MS = 15 * DAY;

export const animeFilters = z.object({
  titleLanguage: z
    .enum(['english', 'romaji', 'native'])
    .default('english')
    .catch('english'),
});

export type TitleLanguage = z.infer<typeof animeFilters>['titleLanguage'];

export const TITLE_LANGUAGES: { value: TitleLanguage; label: string }[] = [
  { value: 'english', label: 'English' },
  { value: 'romaji', label: 'Romaji' },
  { value: 'native', label: 'Japanese' },
];

export interface AniTitles {
  romaji?: string | null;
  english?: string | null;
  native?: string | null;
}

export interface AniMedia {
  id: number;
  idMal?: number | null;
  siteUrl: string;
  status?: string | null;
  episodes?: number | null;
  isAdult?: boolean;
  seasonYear?: number | null;
  title: AniTitles;
  coverImage?: { extraLarge?: string | null; large?: string | null } | null;
  bannerImage?: string | null;
  externalLinks?:
    | {
        url: string;
        site: string;
        type?: string | null;
        language?: string | null;
      }[]
    | null;
  streamingEpisodes?:
    | {
        title?: string | null;
        thumbnail?: string | null;
        url?: string | null;
        site?: string | null;
      }[]
    | null;
}

export interface AiringSchedule {
  id: number;
  airingAt: number;
  episode: number;
  mediaId: number;
}

const MEDIA_FIELDS = `
  id idMal siteUrl status episodes isAdult seasonYear
  title { romaji english native }
  coverImage { extraLarge large }
  bannerImage
  externalLinks { url site type language }
  streamingEpisodes { title thumbnail url site }`;

/** The airing schedule of up to 50 titles and, on the first page, the titles themselves. */
export const CHECK_QUERY = `query ($ids: [Int], $from: Int, $to: Int, $page: Int, $withMedia: Boolean!) {
  schedule: Page(page: $page, perPage: ${PAGE_SIZE}) {
    pageInfo { hasNextPage }
    airingSchedules(mediaId_in: $ids, airingAt_greater: $from, airingAt_lesser: $to, sort: TIME) {
      id airingAt episode mediaId
    }
  }
  titles: Page(perPage: ${PAGE_SIZE}) @include(if: $withMedia) {
    media(id_in: $ids, type: ANIME) {${MEDIA_FIELDS}
    }
  }
}`;

export const SEARCH_QUERY = `query ($search: String) {
  Page(perPage: 5) {
    media(search: $search, type: ANIME, isAdult: false, sort: [SEARCH_MATCH, POPULARITY_DESC]) {${MEDIA_FIELDS}
    }
  }
}`;

export const LOOKUP_QUERY = `query ($id: Int, $idMal: Int) {
  Media(id: $id, idMal: $idMal, type: ANIME) {${MEDIA_FIELDS}
  }
}`;

interface CheckReply {
  data?: {
    schedule?: {
      pageInfo?: { hasNextPage?: boolean };
      airingSchedules?: AiringSchedule[];
    };
    titles?: { media?: AniMedia[] };
  };
}

export interface AnimeOptions {
  fetch?: Fetch;
  now?: () => number;
  countApiCall?: (service: string, count?: number) => void;
  /** Gap between AniList requests. Tests use 0. */
  gapMs?: number;
}

export function createAnimeProvider(options: AnimeOptions = {}): Provider {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  // 30 a minute: one every 2 seconds keeps a burst under the limit.
  const pacer = new Pacer(options.gapMs ?? 2000);

  const graphql = async <T>(
    queryText: string,
    variables: Record<string, unknown>,
    count?: (service: string, n?: number) => void,
  ): Promise<T> => {
    await pacer.wait();
    (count ?? options.countApiCall)?.(ANIME_ID);
    return requestJson<T>(doFetch, 'AniList', ANILIST, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: queryText, variables }),
    });
  };

  const toCandidate = (media: AniMedia): Candidate => {
    const title = preferredTitle(media.title, 'english');
    const other =
      media.title.romaji && media.title.romaji !== title
        ? media.title.romaji
        : undefined;
    const subtitle = [
      other,
      media.seasonYear ? String(media.seasonYear) : undefined,
      statusWord(media.status),
    ]
      .filter(Boolean)
      .join(' · ');
    const art = media.coverImage?.large ?? media.coverImage?.extraLarge;
    return {
      externalId: String(media.id),
      title,
      link: media.siteUrl,
      ...(art ? { art } : {}),
      ...(subtitle ? { subtitle } : {}),
    };
  };

  return {
    id: ANIME_ID,
    label: 'Anime',
    category: 'anime',
    mode: 'schedule',
    filters: animeFilters,
    filterChoices: [
      {
        key: 'titleLanguage',
        label: 'Titles in',
        options: TITLE_LANGUAGES,
      },
    ],
    batchSize: PAGE_SIZE,

    isLink: (input) =>
      aniListId(input) !== undefined || malId(input) !== undefined,

    async resolve(input: string): Promise<Candidate[]> {
      const text = input.trim();
      const id = aniListId(text);
      const mal = malId(text);
      if (id || mal) {
        try {
          const reply = await graphql<{ data?: { Media?: AniMedia | null } }>(
            LOOKUP_QUERY,
            id ? { id: Number(id) } : { idMal: Number(mal) },
          );
          return reply.data?.Media ? [toCandidate(reply.data.Media)] : [];
        } catch (error) {
          if (error instanceof HttpError && error.status === 404) return [];
          throw error;
        }
      }
      const reply = await graphql<{ data?: { Page?: { media?: AniMedia[] } } }>(
        SEARCH_QUERY,
        { search: text.slice(0, 100) },
      );
      return (reply.data?.Page?.media ?? []).slice(0, 5).map(toCandidate);
    },

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const time = now();
      const ids = sources
        .map((source) => Number(source.externalId))
        .filter((id) => Number.isInteger(id));
      const airings: AiringSchedule[] = [];
      const media = new Map<number, AniMedia>();
      try {
        for (let page = 1; page <= 10; page++) {
          const reply = await graphql<CheckReply>(
            CHECK_QUERY,
            {
              ids,
              from: Math.floor((time - PAST_WINDOW_MS) / 1000),
              to: Math.floor((time + AHEAD_WINDOW_MS) / 1000),
              page,
              withMedia: page === 1,
            },
            ctx.countApiCall,
          );
          for (const entry of reply.data?.titles?.media ?? [])
            media.set(entry.id, entry);
          airings.push(...(reply.data?.schedule?.airingSchedules ?? []));
          if (!reply.data?.schedule?.pageInfo?.hasNextPage) break;
        }
      } catch (error) {
        return {
          results: sources.map((source): SourceResult => ({
            sourceId: source.id,
            ok: false,
            scope: 'service',
            error: `AniList can't be checked: ${error instanceof Error ? error.message : String(error)}`,
            ...(error instanceof HttpError && error.retryAfterMs !== undefined
              ? { retryAfterMs: error.retryAfterMs }
              : {}),
          })),
        };
      }

      return {
        results: sources.map((source): SourceResult => {
          const entry = media.get(Number(source.externalId));
          if (!entry)
            return {
              sourceId: source.id,
              ok: false,
              notFound: true,
              error: 'AniList has no anime with this ID any more.',
            };
          const art = entry.coverImage?.large ?? entry.coverImage?.extraLarge;
          return {
            sourceId: source.id,
            ok: true,
            items: airings
              .filter((airing) => airing.mediaId === entry.id)
              .map((airing) => episodeItem(entry, airing)),
            title: preferredTitle(entry.title, 'english'),
            link: entry.siteUrl,
            ...(art ? { art } : {}),
          };
        }),
      };
    },

    intervalMs: () => REFRESH_MS,

    upcomingLine(event, source, saved) {
      const language = animeFilters.parse(saved[0] ?? {}).titleLanguage;
      const titles = (event.details.titles ?? {}) as AniTitles;
      const episode = Number(event.details.episode);
      const total = Number(event.details.total);
      return {
        name:
          titles.english || titles.romaji || titles.native
            ? preferredTitle(titles, language)
            : source.title,
        text:
          total > 0 ? `Episode ${episode} of ${total}` : `Episode ${episode}`,
      };
    },

    card(event: Event, source, saved): CardData {
      const filters = animeFilters.parse(saved ?? {});
      const details = event.details;
      const titles = (details.titles ?? {}) as AniTitles;
      const name =
        titles.english || titles.romaji || titles.native
          ? preferredTitle(titles, filters.titleLanguage)
          : source.title;
      const episode = Number(details.episode);
      const total = Number(details.total);
      const art =
        typeof details.banner === 'string'
          ? details.banner
          : typeof details.cover === 'string'
            ? details.cover
            : undefined;
      const watch = details.watch as
        { url?: string; site?: string } | undefined;
      const label =
        episode === 1
          ? 'Premiere'
          : total > 0 && episode === total
            ? 'Final episode'
            : 'New episode';
      const title = `Episode ${episode}`;
      return {
        label,
        name,
        title,
        facts: [
          ...(total > 0 ? [`${episode} of ${total}`] : []),
          ...(watch?.site ? [watch.site] : []),
        ],
        ...(art ? { art } : {}),
        ...(watch?.url
          ? { link: watch.url, linkLabel: `Watch on ${watch.site ?? 'stream'}` }
          : {
              ...(event.url ? { link: event.url } : {}),
              linkLabel: 'AniList',
            }),
        text: `${name} episode ${episode} is out now`,
        row: { title: `${name}: ${title}` },
        vars: { episode: String(episode) },
      };
    },
  };
}

/** One episode's airing, as an item. */
export function episodeItem(
  media: AniMedia,
  airing: AiringSchedule,
): FoundItem {
  const watch = watchLink(media, airing.episode);
  const banner = media.bannerImage ?? undefined;
  const cover =
    media.coverImage?.extraLarge ?? media.coverImage?.large ?? undefined;
  return {
    kind: 'episode',
    externalId: String(airing.episode),
    title: `Episode ${airing.episode}`,
    url: watch?.url ?? media.siteUrl,
    publishedAt: airing.airingAt * 1000,
    details: {
      episode: airing.episode,
      ...(media.episodes ? { total: media.episodes } : {}),
      titles: {
        ...(media.title.english ? { english: media.title.english } : {}),
        ...(media.title.romaji ? { romaji: media.title.romaji } : {}),
        ...(media.title.native ? { native: media.title.native } : {}),
      },
      ...(banner ? { banner } : {}),
      ...(cover ? { cover } : {}),
      ...(watch ? { watch } : {}),
    },
  };
}

/**
 * Where to watch: this episode's streaming link, else the show's streaming
 * link (English first), else nothing.
 */
export function watchLink(
  media: AniMedia,
  episode: number,
): { url: string; site: string } | undefined {
  const exact = (media.streamingEpisodes ?? []).find(
    (entry) =>
      entry.url &&
      new RegExp(`^Episode ${episode}(?!\\d)`, 'i').test(entry.title ?? ''),
  );
  if (exact?.url) return { url: exact.url, site: exact.site ?? 'stream' };
  const streaming = (media.externalLinks ?? []).filter(
    (link) => link.type === 'STREAMING' && /^https:\/\//.test(link.url),
  );
  const best =
    streaming.find((link) => !link.language || link.language === 'English') ??
    streaming[0];
  return best ? { url: best.url, site: best.site } : undefined;
}

/** The title in the language asked for, else English, romaji, Japanese. */
export function preferredTitle(
  titles: AniTitles,
  language: TitleLanguage,
): string {
  return (
    titles[language] ||
    titles.english ||
    titles.romaji ||
    titles.native ||
    'Untitled'
  );
}

function statusWord(status: string | null | undefined): string | undefined {
  if (status === 'RELEASING') return 'airing';
  if (status === 'NOT_YET_RELEASED') return 'not yet aired';
  if (status === 'FINISHED') return 'finished';
  return undefined;
}

/** 154587 from anilist.co/anime/154587/... */
export function aniListId(input: string): string | undefined {
  return /^(?:https?:\/\/)?(?:www\.)?anilist\.co\/anime\/(\d+)/i.exec(
    input.trim(),
  )?.[1];
}

/** 52991 from myanimelist.net/anime/52991/... */
export function malId(input: string): string | undefined {
  return /^(?:https?:\/\/)?(?:www\.)?myanimelist\.net\/anime\/(\d+)/i.exec(
    input.trim(),
  )?.[1];
}
