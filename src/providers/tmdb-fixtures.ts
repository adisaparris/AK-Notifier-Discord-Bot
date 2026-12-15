import { type FixtureWeb, image, json, loadJson } from './fixture-web.js';
import type { TmdbMovie } from './movies/index.js';

// TMDB offline, from fixtures/tmdb/: The Lighthouse Keepers, and the
// artwork of the two invented shows. The switch acts out a rejected key or
// TMDB being down.

export const TMDB_HOST = 'api.themoviedb.org';
export const TMDB_IMAGES_HOST = 'image.tmdb.org';
export const FIXTURE_TMDB_KEY = 'fixture-tmdb-key';
export const LIGHTHOUSE_KEEPERS = '500001';

export interface TmdbFixture {
  api: 'ok' | 'key' | 'down';
  /** Movies by ID, release dates included: change one to act out a move. */
  movies: Map<string, TmdbMovie>;
}

export function tmdbFixtures(web: FixtureWeb): TmdbFixture {
  const state: TmdbFixture = {
    api: 'ok',
    movies: new Map([
      [
        LIGHTHOUSE_KEEPERS,
        loadJson<TmdbMovie>('tmdb', `movie-${LIGHTHOUSE_KEEPERS}.json`),
      ],
    ]),
  };
  const notFound = () => json(loadJson('tmdb', 'error-not-found.json'), 404);

  web.route(TMDB_HOST, (url, init) => {
    if (state.api === 'down') return json({}, 503);
    const bearer = new Headers(init.headers).get('authorization');
    const key = url.searchParams.get('api_key');
    if (
      state.api === 'key' ||
      (key !== FIXTURE_TMDB_KEY && bearer !== `Bearer ${FIXTURE_TMDB_KEY}`)
    )
      return json(loadJson('tmdb', 'error-key.json'), 401);
    const path = url.pathname.replace(/^\/3/, '');
    const find = /^\/find\/([\w.-]+)$/.exec(path);
    if (find) {
      const id = find[1] ?? '';
      const empty = {
        movie_results: [],
        person_results: [],
        tv_results: [],
        tv_episode_results: [],
        tv_season_results: [],
      };
      if (id === '900001' || id === 'tt9900001')
        return json(loadJson('tmdb', 'find-900001.json'));
      if (id === '900002' || id === 'tt9900002')
        return json(loadJson('tmdb', 'find-900002.json'));
      const movie = [...state.movies.values()].find(
        (entry) => (entry as { imdb_id?: string }).imdb_id === id,
      );
      return json(
        movie ? { ...empty, movie_results: [withoutDates(movie)] } : empty,
      );
    }
    if (path === '/tv/300001/external_ids')
      return json(loadJson('tmdb', 'tv-external-ids-300001.json'));
    const movie = /^\/movie\/(\d+)$/.exec(path);
    if (movie) {
      const found = state.movies.get(movie[1] ?? '');
      if (!found) return notFound();
      const appended = (url.searchParams.get('append_to_response') ?? '')
        .split(',')
        .includes('release_dates');
      return json(appended ? found : withoutDates(found));
    }
    if (path === '/search/movie') {
      const words = (url.searchParams.get('query') ?? '').toLowerCase();
      const saved = loadJson<{ results: TmdbMovie[] }>(
        'tmdb',
        'search-movie.json',
      );
      return json({
        ...saved,
        results: saved.results.filter((entry) =>
          entry.title.toLowerCase().includes(words),
        ),
      });
    }
    return notFound();
  });

  web.route(TMDB_IMAGES_HOST, (url) => {
    if (url.pathname.endsWith('/saltwater-kings.jpg'))
      return image('scene.jpg');
    if (url.pathname.endsWith('/glass-orchard.jpg'))
      return image('orchard.jpg');
    if (url.pathname.endsWith('/lighthouse-keepers.jpg'))
      return image('movie.jpg');
    if (url.pathname.includes('-poster')) return image('cover.jpg');
    return undefined;
  });
  return state;
}

function withoutDates(movie: TmdbMovie): TmdbMovie {
  const copy = { ...movie };
  delete copy.release_dates;
  return copy;
}
