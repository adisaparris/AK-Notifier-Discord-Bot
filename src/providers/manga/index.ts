import { z } from 'zod';
import { DAY, MINUTE } from '../../core/clock.js';
import { type Fetch, HttpError, query, request } from '../http.js';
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

// Manga (PLAN.md section 5): MangaDex, every 30 minutes, one request per
// title.
//
// - MangaDex allows about 5 requests a second; we stay at 2. It requires a
//   real User-Agent and no Via header, and turns hotlinked images away
//   (api.mangadex.org/docs, checked December 2026). Covers are downloaded
//   when the card is drawn, never handed to Discord as a link.
// - Several groups may upload the same chapter: one alert per chapter number
//   and language. The official publisher's link wins; otherwise the alert
//   credits the group and MangaDex, as MangaDex's rules require.

export const MANGA_ID = 'manga';
export const MANGADEX = 'https://api.mangadex.org';
export const MANGADEX_SITE = 'https://mangadex.org';
export const COVERS = 'https://uploads.mangadex.org/covers';
export const REFRESH_MS = 30 * MINUTE;
const INFO_REFRESH_MS = DAY;
/** Chapters a check reads: the newest, by when they became readable. */
const FEED_LIMIT = 100;

export const mangaFilters = z.object({});

interface Relationship {
  id: string;
  type: string;
  attributes?: Record<string, unknown> | null;
}

export interface MangaResource {
  id: string;
  type: 'manga';
  attributes: {
    title: Record<string, string>;
    altTitles?: Record<string, string>[];
    links?: Record<string, string> | null;
    status?: string | null;
    year?: number | null;
    contentRating?: string;
  };
  relationships?: Relationship[];
}

export interface ChapterResource {
  id: string;
  type: 'chapter';
  attributes: {
    title?: string | null;
    volume?: string | null;
    chapter?: string | null;
    pages?: number;
    translatedLanguage: string;
    externalUrl?: string | null;
    publishAt?: string;
    readableAt?: string;
    createdAt?: string;
    isUnavailable?: boolean;
  };
  relationships?: Relationship[];
}

interface MangaState {
  info?: {
    title: string;
    cover?: string;
    /** The official English publisher's page. */
    official?: string;
    at: number;
  };
}

export interface MangaOptions {
  /** Chapter languages to alert for: MANGA_LANGUAGES, such as ["en"]. */
  languages?: string[];
  fetch?: Fetch;
  now?: () => number;
  countApiCall?: (service: string, count?: number) => void;
  /** Gap between MangaDex requests. Tests use 0. */
  gapMs?: number;
}

export function createMangaProvider(options: MangaOptions = {}): Provider {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  const languages = options.languages?.length ? options.languages : ['en'];
  const pacer = new Pacer(options.gapMs ?? 500);

  const mangadex = async <T>(
    path: string,
    params: Record<string, string | number | readonly string[] | undefined>,
    count?: (service: string, n?: number) => void,
  ): Promise<T> => {
    await pacer.wait();
    (count ?? options.countApiCall)?.(MANGA_ID);
    const search = query(params);
    const reply = await request(
      doFetch,
      'MangaDex',
      `${MANGADEX}${path}${search ? `?${search}` : ''}`,
      { headers: { Accept: 'application/json' } },
    );
    let body: unknown;
    try {
      body = reply.text ? JSON.parse(reply.text) : undefined;
    } catch {
      body = undefined;
    }
    if (reply.status < 200 || reply.status >= 300) {
      // X-RateLimit-Retry-After: when the limit resets, as a UNIX time.
      const reset = Number(reply.headers.get('x-ratelimit-retry-after'));
      const retryAfterMs =
        Number.isFinite(reset) && reset > 0
          ? Math.max(1000, reset * 1000 - now())
          : reply.status === 429
            ? 60_000
            : undefined;
      throw new HttpError(`MangaDex answered ${reply.status}`, {
        status: reply.status,
        body,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      });
    }
    if (body === undefined)
      throw new HttpError('MangaDex sent something that is not JSON', {
        status: reply.status,
      });
    return body as T;
  };

  const toCandidate = (manga: MangaResource): Candidate => {
    const subtitle = [
      manga.attributes.year ? String(manga.attributes.year) : undefined,
      manga.attributes.status ?? undefined,
    ]
      .filter(Boolean)
      .join(' · ');
    // No picture: MangaDex turns hotlinked covers away.
    return {
      externalId: manga.id,
      title: mangaTitle(manga),
      link: `${MANGADEX_SITE}/title/${manga.id}`,
      ...(subtitle ? { subtitle } : {}),
    };
  };

  const checkManga = async (
    source: Source,
    ctx: Ctx,
    time: number,
  ): Promise<SourceResult> => {
    const state = readState(source.checkState);
    const id = encodeURIComponent(source.externalId);
    if (!state.info || state.info.at < time - INFO_REFRESH_MS) {
      try {
        const reply = await mangadex<{ data: MangaResource }>(
          `/manga/${id}`,
          { 'includes[]': ['cover_art'] },
          ctx.countApiCall,
        );
        state.info = infoOf(reply.data, time);
      } catch (error) {
        if (error instanceof HttpError && error.status === 404)
          return {
            sourceId: source.id,
            ok: false,
            notFound: true,
            error: 'MangaDex has no manga with this ID any more.',
          };
        throw error;
      }
    }
    const feed = await mangadex<{ data?: ChapterResource[] }>(
      `/manga/${id}/feed`,
      {
        'translatedLanguage[]': languages,
        'order[readableAt]': 'desc',
        'includes[]': ['scanlation_group'],
        limit: FEED_LIMIT,
      },
      ctx.countApiCall,
    );
    return {
      sourceId: source.id,
      ok: true,
      items: chapterItems(source.externalId, feed.data ?? [], state),
      checkState: state,
      ...(state.info ? { title: state.info.title } : {}),
      link: `${MANGADEX_SITE}/title/${source.externalId}`,
    };
  };

  return {
    id: MANGA_ID,
    label: 'Manga',
    category: 'manga',
    mode: 'poll',
    filters: mangaFilters,
    batchSize: 20,

    isLink: (input) => mangaDexId(input) !== undefined,

    async resolve(input: string): Promise<Candidate[]> {
      const text = input.trim();
      const id = mangaDexId(text);
      if (id) {
        try {
          const reply = await mangadex<{ data: MangaResource }>(
            `/manga/${id}`,
            {},
          );
          return [toCandidate(reply.data)];
        } catch (error) {
          if (error instanceof HttpError && error.status === 404) return [];
          throw error;
        }
      }
      const reply = await mangadex<{ data?: MangaResource[] }>('/manga', {
        title: text.slice(0, 100),
        limit: 5,
        'order[relevance]': 'desc',
      });
      return (reply.data ?? []).slice(0, 5).map(toCandidate);
    },

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const time = now();
      const results: SourceResult[] = [];
      let failure: Extract<SourceResult, { ok: false }> | undefined;
      for (const source of sources) {
        if (failure) {
          results.push({ ...failure, sourceId: source.id });
          continue;
        }
        try {
          results.push(await checkManga(source, ctx, time));
        } catch (error) {
          const service =
            error instanceof HttpError &&
            (error.serviceDown || error.status === 429 || error.status === 403);
          const entry: Extract<SourceResult, { ok: false }> = {
            sourceId: source.id,
            ok: false,
            error: `MangaDex can't be checked: ${error instanceof Error ? error.message : String(error)}`,
            ...(service ? { scope: 'service' as const } : {}),
            ...(error instanceof HttpError && error.retryAfterMs !== undefined
              ? { retryAfterMs: error.retryAfterMs }
              : {}),
          };
          results.push(entry);
          if (service) failure = entry;
        }
      }
      return { results };
    },

    intervalMs: () => REFRESH_MS,

    card(event: Event, source): CardData {
      const details = event.details;
      const chapter =
        typeof details.chapter === 'string' ? details.chapter : undefined;
      const volume =
        typeof details.volume === 'string' ? details.volume : undefined;
      const group =
        typeof details.group === 'string' ? details.group : undefined;
      const cover =
        typeof details.cover === 'string' ? details.cover : undefined;
      const externalUrl =
        typeof details.externalUrl === 'string'
          ? details.externalUrl
          : undefined;
      const official =
        typeof details.official === 'string' ? details.official : undefined;
      const number = chapter ? `Chapter ${chapter}` : 'Oneshot';
      const title = event.title || number;
      // An official release, else the official publisher, else MangaDex
      // with the group credited.
      const where = externalUrl
        ? { link: externalUrl, linkLabel: `Read on ${siteName(externalUrl)}` }
        : official
          ? { link: official, linkLabel: 'Official site' }
          : {
              ...(event.url ? { link: event.url } : {}),
              linkLabel: 'Read on MangaDex',
            };
      // The group, and MangaDex too unless the button already names it.
      const fromMangaDex = group ? `${group} · MangaDex` : 'MangaDex';
      const credit = externalUrl
        ? (group ?? siteName(externalUrl))
        : official
          ? fromMangaDex
          : (group ?? 'MangaDex');
      return {
        label: 'New chapter',
        name: source.title,
        ...(chapter ? { vars: { chapter } } : {}),
        title,
        facts: [
          ...(event.title ? [number] : []),
          ...(volume ? [`Vol. ${volume}`] : []),
          credit,
        ].slice(0, 3),
        ...(cover ? { art: cover } : {}),
        ...where,
        text: event.title
          ? `${source.title} ${number.toLowerCase()} is out: ${event.title}`
          : `${source.title} ${number.toLowerCase()} is out`,
        // A digest row has no button of its own.
        row: { title, detail: externalUrl ? credit : fromMangaDex },
      };
    },
  };
}

/**
 * One item per chapter number and language. Among the uploads of one
 * chapter, the official one wins, else the first to become readable.
 */
export function chapterItems(
  mangaId: string,
  chapters: ChapterResource[],
  state: MangaState,
): FoundItem[] {
  const groups = new Map<string, ChapterResource[]>();
  for (const entry of chapters) {
    if (entry.attributes.isUnavailable) continue;
    const key = chapterKey(entry);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const cover = state.info?.cover
    ? `${COVERS}/${mangaId}/${state.info.cover}.512.jpg`
    : undefined;
  const items: FoundItem[] = [];
  for (const [key, uploads] of groups) {
    const time = (entry: ChapterResource) =>
      Date.parse(
        entry.attributes.readableAt ??
          entry.attributes.publishAt ??
          entry.attributes.createdAt ??
          '',
      );
    const byTime = [...uploads].sort((a, b) => time(a) - time(b));
    const chosen =
      byTime.find(
        (entry) => entry.attributes.externalUrl || groupOf(entry)?.official,
      ) ?? byTime[0];
    const first = byTime[0];
    if (!chosen || !first) continue;
    const publishedAt = time(first);
    if (Number.isNaN(publishedAt)) continue;
    const group = groupOf(chosen);
    const attributes = chosen.attributes;
    items.push({
      kind: 'chapter',
      externalId: key,
      title: attributes.title?.trim() ?? '',
      url: `${MANGADEX_SITE}/chapter/${chosen.id}`,
      publishedAt,
      details: {
        language: attributes.translatedLanguage,
        ...(attributes.chapter ? { chapter: attributes.chapter } : {}),
        ...(attributes.volume ? { volume: attributes.volume } : {}),
        ...(group?.name ? { group: group.name } : {}),
        ...(attributes.externalUrl
          ? { externalUrl: attributes.externalUrl }
          : {}),
        ...(state.info?.official ? { official: state.info.official } : {}),
        ...(cover ? { cover } : {}),
        uploads: uploads.length,
      },
    });
  }
  return items;
}

/** "en:112". A chapter without a number (a oneshot) is its own. */
export function chapterKey(entry: ChapterResource): string {
  const language = entry.attributes.translatedLanguage;
  const number = entry.attributes.chapter?.trim();
  if (!number) return `${language}:oneshot:${entry.id}`;
  const value = Number(number);
  return `${language}:${Number.isFinite(value) ? String(value) : number}`;
}

function groupOf(
  entry: ChapterResource,
): { name?: string; official: boolean } | undefined {
  const group = entry.relationships?.find(
    (relation) => relation.type === 'scanlation_group',
  );
  if (!group) return undefined;
  const name = group.attributes?.name;
  return {
    ...(typeof name === 'string' ? { name } : {}),
    official: group.attributes?.official === true,
  };
}

function infoOf(
  manga: MangaResource,
  time: number,
): NonNullable<MangaState['info']> {
  const cover = manga.relationships?.find(
    (relation) => relation.type === 'cover_art',
  )?.attributes?.fileName;
  const official = manga.attributes.links?.engtl;
  return {
    title: mangaTitle(manga),
    ...(typeof cover === 'string' ? { cover } : {}),
    ...(official && /^https:\/\//.test(official) ? { official } : {}),
    at: time,
  };
}

/** The English title, else any English alternative, else the first one. */
export function mangaTitle(manga: MangaResource): string {
  const titles = manga.attributes.title;
  const english =
    titles.en ??
    manga.attributes.altTitles?.find((alt) => alt.en)?.en ??
    titles['ja-ro'] ??
    Object.values(titles)[0];
  return english?.trim() || 'Untitled';
}

function siteName(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'the publisher’s site';
  }
  if (host.endsWith('mangaplus.shueisha.co.jp')) return 'MANGA Plus';
  if (host.endsWith('viz.com')) return 'VIZ';
  return host;
}

function readState(value: unknown): MangaState {
  if (!value || typeof value !== 'object') return {};
  const info = (value as MangaState).info;
  return info && typeof info.title === 'string' && typeof info.at === 'number'
    ? { info }
    : {};
}

/** The ID from mangadex.org/title/<uuid>/... */
export function mangaDexId(input: string): string | undefined {
  return /^(?:https?:\/\/)?(?:www\.)?mangadex\.org\/title\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(
    input.trim(),
  )?.[1];
}
