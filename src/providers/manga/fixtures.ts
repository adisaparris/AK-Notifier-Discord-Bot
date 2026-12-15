import { type FixtureWeb, image, json, loadJson } from '../fixture-web.js';
import type { ChapterResource, MangaResource } from './index.js';

// MangaDex offline, from fixtures/mangadex/: Iron Lantern, scanlated by
// Lamplight Scans. upload() acts out a group uploading a chapter. Like the
// real API, it turns away requests without a User-Agent or with a Via header.

export const MANGADEX_HOST = 'api.mangadex.org';
export const MANGADEX_UPLOADS_HOST = 'uploads.mangadex.org';
export const IRON_LANTERN = '7d3f1c2a-5b6e-4f80-9a1b-2c3d4e5f6a7b';

type Group = 'lamplight' | 'nightowl';

export interface MangaFixture {
  api: 'ok' | 'down' | 'busy';
  manga: Map<string, MangaResource>;
  chapters: ChapterResource[];
}

export function mangaFixtures(web: FixtureWeb): {
  state: MangaFixture;
  /** A group uploads a chapter of Iron Lantern, readable at this time. */
  upload(
    chapter: string,
    group: Group,
    readableAt: number,
    extra?: Partial<ChapterResource['attributes']>,
  ): ChapterResource;
} {
  const manga = loadJson<{ data: MangaResource }>(
    'mangadex',
    'manga.json',
  ).data;
  const groups = loadJson<Record<Group, ChapterResource['relationships']>>(
    'mangadex',
    'groups.json',
  ) as unknown as Record<
    Group,
    NonNullable<ChapterResource['relationships']>[number]
  >;
  const state: MangaFixture = {
    api: 'ok',
    manga: new Map([[manga.id, manga]]),
    chapters: loadJson<{ data: ChapterResource[] }>('mangadex', 'feed.json')
      .data,
  };
  const refused = (init: RequestInit) => {
    const headers = new Headers(init.headers);
    return (
      !(headers.get('user-agent') ?? '').startsWith('AK-Notifier/') ||
      headers.has('via')
    );
  };
  const error = (
    status: number,
    title: string,
    headers: Record<string, string> = {},
  ) =>
    json(
      {
        result: 'error',
        errors: [{ id: 'e0', status, title, detail: title, context: null }],
      },
      status,
      headers,
    );

  web.route(MANGADEX_HOST, (url, init) => {
    if (refused(init))
      return error(400, 'User-Agent required, Via not allowed');
    if (state.api === 'down') return json({}, 503);
    if (state.api === 'busy')
      return error(429, 'Too many requests', {
        'x-ratelimit-retry-after': String(Math.floor(Date.now() / 1000) + 60),
      });
    const path = url.pathname;
    const feed = /^\/manga\/([0-9a-f-]{36})\/feed$/.exec(path);
    if (feed) {
      if (!state.manga.has(feed[1] ?? ''))
        return json(loadJson('mangadex', 'error-not-found.json'), 404);
      const languages = url.searchParams.getAll('translatedLanguage[]');
      const time = (entry: ChapterResource) =>
        Date.parse(entry.attributes.readableAt ?? '');
      const data = state.chapters
        .filter(
          (entry) =>
            languages.length === 0 ||
            languages.includes(entry.attributes.translatedLanguage),
        )
        .sort((a, b) => time(b) - time(a))
        .slice(0, Number(url.searchParams.get('limit') ?? 100));
      return json({
        result: 'ok',
        response: 'collection',
        data,
        limit: 100,
        offset: 0,
        total: data.length,
      });
    }
    const one = /^\/manga\/([0-9a-f-]{36})$/.exec(path);
    if (one) {
      const found = state.manga.get(one[1] ?? '');
      return found
        ? json({ result: 'ok', response: 'entity', data: found })
        : json(loadJson('mangadex', 'error-not-found.json'), 404);
    }
    if (path === '/manga') {
      const words = (url.searchParams.get('title') ?? '').toLowerCase();
      const saved = loadJson<{ data: MangaResource[] }>(
        'mangadex',
        'search.json',
      );
      return json({
        ...saved,
        data: saved.data.filter((entry) =>
          Object.values(entry.attributes.title).some((title) =>
            title.toLowerCase().includes(words),
          ),
        ),
      });
    }
    return undefined;
  });

  web.route(MANGADEX_UPLOADS_HOST, (url, init) => {
    if (refused(init))
      return new Response('Hotlinking is not allowed', { status: 403 });
    return url.pathname.startsWith(`/covers/${IRON_LANTERN}/`)
      ? image('manga-cover.jpg')
      : undefined;
  });

  let next = 1;
  return {
    state,
    upload(chapter, group, readableAt, extra = {}) {
      const when = new Date(readableAt)
        .toISOString()
        .replace('.000Z', '+00:00');
      const entry: ChapterResource = {
        id: `f2000000-0000-4000-8000-${String(next++).padStart(12, '0')}`,
        type: 'chapter',
        attributes: {
          volume: '12',
          chapter,
          title: '',
          translatedLanguage: 'en',
          externalUrl: null,
          isUnavailable: false,
          publishAt: when,
          readableAt: when,
          createdAt: when,
          pages: 18,
          ...extra,
        },
        relationships: [groups[group], { id: IRON_LANTERN, type: 'manga' }],
      };
      state.chapters.push(entry);
      return entry;
    },
  };
}
