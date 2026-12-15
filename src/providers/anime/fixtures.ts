import { type FixtureWeb, image, json, loadJson } from '../fixture-web.js';
import type { AiringSchedule, AniMedia } from './index.js';

// AniList offline, from fixtures/anilist/: Starfall Courier, which airs on
// Thursdays at midnight in Japan. delay() acts out a broadcast moved; the
// switch acts out AniList being down or rate limited.

export const ANILIST_HOST = 'graphql.anilist.co';
export const ANILIST_IMAGES_HOST = 's4.anilist.co';
export const STARFALL_COURIER = '170001';

export interface AnimeFixture {
  api: 'ok' | 'down' | 'busy';
  media: Map<number, AniMedia>;
  airings: AiringSchedule[];
}

export function animeFixtures(web: FixtureWeb): {
  state: AnimeFixture;
  /** Moves an episode's broadcast to another time (milliseconds, like Date.now()). */
  delay(episode: number, at: number): void;
} {
  const media = loadJson<AniMedia>('anilist', `media-${STARFALL_COURIER}.json`);
  const state: AnimeFixture = {
    api: 'ok',
    media: new Map([[media.id, media]]),
    airings: loadJson<AiringSchedule[]>(
      'anilist',
      `airing-${STARFALL_COURIER}.json`,
    ),
  };

  web.route(ANILIST_HOST, (_url, init) => {
    if (state.api === 'down') return json({}, 503);
    if (state.api === 'busy')
      return json(loadJson('anilist', 'error-rate-limit.json'), 429, {
        'retry-after': '60',
      });
    const body = JSON.parse(
      typeof init.body === 'string' ? init.body : '{}',
    ) as {
      query?: string;
      variables?: Record<string, unknown>;
    };
    const text = body.query ?? '';
    const vars = body.variables ?? {};
    if (text.includes('airingSchedules')) {
      const ids = (vars.ids as number[] | undefined) ?? [];
      const from = Number(vars.from);
      const to = Number(vars.to);
      const page = Number(vars.page ?? 1);
      const all = state.airings
        .filter(
          (airing) =>
            ids.includes(airing.mediaId) &&
            airing.airingAt > from &&
            airing.airingAt < to,
        )
        .sort((a, b) => a.airingAt - b.airingAt);
      const slice = all.slice((page - 1) * 50, page * 50);
      return json({
        data: {
          schedule: {
            pageInfo: { hasNextPage: all.length > page * 50 },
            airingSchedules: slice,
          },
          ...(vars.withMedia === true
            ? {
                titles: {
                  media: ids
                    .map((id) => state.media.get(id))
                    .filter((entry) => entry !== undefined),
                },
              }
            : {}),
        },
      });
    }
    if (text.includes('search:')) {
      const words = (
        typeof vars.search === 'string' ? vars.search : ''
      ).toLowerCase();
      return json({
        data: {
          Page: {
            media: [...state.media.values()].filter((entry) =>
              [entry.title.english, entry.title.romaji]
                .filter(Boolean)
                .some((title) => title?.toLowerCase().includes(words)),
            ),
          },
        },
      });
    }
    if (text.includes('Media(')) {
      const found = [...state.media.values()].find(
        (entry) => entry.id === vars.id || entry.idMal === vars.idMal,
      );
      return found
        ? json({ data: { Media: found } })
        : json(
            {
              data: { Media: null },
              errors: [{ message: 'Not Found.', status: 404 }],
            },
            404,
          );
    }
    return json({ errors: [{ message: 'Unknown query', status: 400 }] }, 400);
  });

  web.route(ANILIST_IMAGES_HOST, (url) =>
    url.pathname.includes('/banner/')
      ? image('anime-banner.jpg')
      : image('anime-cover.jpg'),
  );

  return {
    state,
    delay(episode, at) {
      const airing = state.airings.find((entry) => entry.episode === episode);
      if (!airing) throw new Error(`No episode ${episode}`);
      // AniList counts in seconds.
      airing.airingAt = Math.floor(at / 1000);
    },
  };
}
