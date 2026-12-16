import { z } from 'zod';
import { checkWords, wordFilters } from '../filters.js';
import { MINUTE } from '../../core/clock.js';
import { type Fetch, HttpError, query, requestJson } from '../http.js';
import type { ItadClient } from '../itad.js';
import { Pacer } from '../pace.js';
import { PlainProblem } from '../problem.js';
import { steamAppId, steamSlugName, steamStoreLink } from '../steam.js';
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

// Patch notes (PLAN.md section 5): Steam news, every 30 minutes, no key.
// ISteamNews/GetNewsForApp/v2 with feeds=steam_community_announcements gives
// only the developer's own posts, not press coverage; posts the developer
// marked as patch notes carry the "patchnotes" tag
// (partner.steamgames.com/doc/webapi/ISteamNews, checked December 2026).
// Steam answers 403 for an app that doesn't exist.

export const PATCHES_ID = 'patches';
export const STEAM_NEWS =
  'https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/';
export const PATCHES_INTERVAL_MS = 30 * MINUTE;
/** Posts a check reads: the newest. */
const NEWS_COUNT = 10;
/** Longest blurb asked for, in characters. */
const BLURB_LENGTH = 400;

export const patchFilters = wordFilters.extend({
  patches: z.boolean().default(true).catch(true),
  news: z.boolean().default(false).catch(false),
});
type PatchFilters = z.infer<typeof patchFilters>;

export interface NewsItem {
  gid: string;
  title: string;
  url: string;
  author?: string;
  contents?: string;
  feedlabel?: string;
  date: number;
  feedname?: string;
  tags?: string[];
  appid?: number;
}

/** A developer's title that reads like an update, for posts with no tag. */
const PATCH_TITLE =
  /\b(?:patch|hot-?fix|update|changelog|release notes|bug ?fix(?:es)?|v?\d+\.\d+(?:\.\d+)*[a-z]?)\b/i;

export function createPatchesProvider(options: {
  itad: ItadClient;
  fetch?: Fetch;
  countApiCall?: (service: string, count?: number) => void;
  /** Gap between Steam requests. Tests use 0. */
  gapMs?: number;
}): Provider {
  const { itad } = options;
  const doFetch = options.fetch ?? fetch;
  const pacer = new Pacer(options.gapMs ?? 1000);

  const news = async (appid: string, ctx?: Ctx): Promise<NewsItem[]> => {
    await pacer.wait();
    (ctx?.countApiCall ?? options.countApiCall)?.(PATCHES_ID);
    const reply = await requestJson<{
      appnews?: { newsitems?: NewsItem[] };
    }>(
      doFetch,
      'Steam',
      `${STEAM_NEWS}?${query({
        appid,
        count: NEWS_COUNT,
        maxlength: BLURB_LENGTH,
        feeds: 'steam_community_announcements',
      })}`,
    );
    return reply.appnews?.newsitems ?? [];
  };

  const checkOne = async (source: Source, ctx: Ctx): Promise<SourceResult> => {
    try {
      const items = (await news(source.externalId, ctx))
        .map(newsItem)
        .filter((item) => item !== undefined);
      return {
        sourceId: source.id,
        ok: true,
        items,
        link: steamStoreLink(Number(source.externalId)),
      };
    } catch (error) {
      if (
        error instanceof HttpError &&
        (error.status === 403 || error.status === 404)
      )
        return {
          sourceId: source.id,
          ok: false,
          notFound: true,
          error: 'Steam has no app with this ID any more.',
        };
      throw error;
    }
  };

  return {
    id: PATCHES_ID,
    label: 'Patch notes',
    category: 'games',
    mode: 'poll',
    filters: patchFilters,
    filterToggles: [
      { key: 'patches', label: 'Patch notes and updates' },
      {
        key: 'news',
        label: 'Other news from the developer',
        description: 'Events, sales, merchandise and the like',
      },
    ],
    hasMinLength: false,
    batchSize: 20,

    isLink: (input) => steamAppId(input) !== undefined,

    async resolve(input: string): Promise<Candidate[]> {
      const text = input.trim();
      const appid = steamAppId(text);
      if (appid !== undefined) {
        const game = itad.configured
          ? await itad.byAppId(appid).catch(() => undefined)
          : undefined;
        return [
          {
            externalId: String(appid),
            title: game?.title ?? steamSlugName(text) ?? `Steam app ${appid}`,
            link: steamStoreLink(appid),
          },
        ];
      }
      if (!itad.configured)
        throw new PlainProblem(
          'Paste the game’s Steam store link (store.steampowered.com/app/…). Searching by name needs IsThereAnyDeal, which isn’t set up.',
        );
      const games = (await itad.search(text, 8)).filter(
        (game) => game.type === 'game',
      );
      const found: Candidate[] = [];
      for (const game of games.slice(0, 5)) {
        const info = await itad.info(game.id).catch(() => undefined);
        if (info?.appid)
          found.push({
            externalId: String(info.appid),
            title: game.title,
            link: steamStoreLink(info.appid),
          });
      }
      return found;
    },

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const results: SourceResult[] = [];
      let failure: Extract<SourceResult, { ok: false }> | undefined;
      for (const source of sources) {
        if (failure) {
          results.push({ ...failure, sourceId: source.id });
          continue;
        }
        try {
          results.push(await checkOne(source, ctx));
        } catch (error) {
          const service =
            error instanceof HttpError &&
            (error.serviceDown || error.status === 429);
          const entry: Extract<SourceResult, { ok: false }> = {
            sourceId: source.id,
            ok: false,
            error: `Steam can't be checked: ${error instanceof Error ? error.message : String(error)}`,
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

    intervalMs: () => PATCHES_INTERVAL_MS,

    accepts(event: Event, saved: unknown): string | undefined {
      const filters = saved as PatchFilters;
      if (event.kind === 'patch' && !filters.patches)
        return 'Patch notes are turned off';
      if (event.kind === 'news' && !filters.news)
        return 'Other news is turned off';
      return checkWords(event.title, filters);
    },

    card(event: Event, source): CardData {
      const blurb =
        typeof event.details.blurb === 'string' ? event.details.blurb : '';
      const label = event.kind === 'patch' ? 'Patch notes' : 'News';
      return {
        plain: true,
        label,
        name: source.title,
        title: event.title,
        ...(blurb ? { subtitle: blurb } : {}),
        facts: [],
        ...(event.url ? { link: event.url } : {}),
        linkLabel: 'Read on Steam',
        text: `${source.title} ${label.toLowerCase()}: ${event.title}`,
        row: { title: event.title, detail: source.title },
      };
    },
  };
}

export function newsItem(entry: NewsItem): FoundItem | undefined {
  if (!entry.gid || !entry.title || !Number.isFinite(entry.date))
    return undefined;
  const tagged = (entry.tags ?? []).includes('patchnotes');
  return {
    kind: tagged || PATCH_TITLE.test(entry.title) ? 'patch' : 'news',
    externalId: entry.gid,
    title: entry.title.trim(),
    url: entry.url,
    publishedAt: entry.date * 1000,
    details: {
      ...(entry.contents ? { blurb: blurbOf(entry.contents) } : {}),
      ...(tagged ? { tagged: true } : {}),
    },
  };
}

/** The post's first sentence or so, without Steam's markup or image links. */
export function blurbOf(contents: string): string {
  const text = contents
    .replace(/\[img\][\s\S]*?\[\/img\]/gi, ' ')
    .replace(
      /\[(?:previewyoutube|video)[^\]]*\][\s\S]*?\[\/(?:previewyoutube|video)\]/gi,
      ' ',
    )
    .replace(/\{STEAM_CLAN_IMAGE\}\S*/g, ' ')
    .replace(/\[\/?[a-z0-9*]+(?:=[^\]]*)?\]/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= 100) return text;
  const sentence = /^(.{20,100}?[.!?])\s/.exec(text)?.[1];
  return sentence ?? `${text.slice(0, 99).replace(/\s+\S*$/, '')}…`;
}
