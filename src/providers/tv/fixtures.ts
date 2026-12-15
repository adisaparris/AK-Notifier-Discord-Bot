import { type FixtureWeb, image, json, loadJson } from '../fixture-web.js';
import type { TvmazeEpisode, TvmazeShow } from './index.js';

// TVmaze offline, from fixtures/tvmaze/: Saltwater Kings, a network show on
// Tuesdays at 8 PM Central, and The Glass Orchard, a streaming show whose
// first season drops all at once with no air time. move() acts out a
// schedule change; the switch acts out TVmaze being down or busy.

export const TVMAZE_HOST = 'api.tvmaze.com';
export const TVMAZE_IMAGES_HOST = 'static.tvmaze.com';
export const SALTWATER_KINGS = '81001';
export const GLASS_ORCHARD = '81002';

export interface TvFixture {
  api: 'ok' | 'down' | 'busy';
  /** The shows with their episodes, as TVmaze would send them now. */
  shows: Map<string, TvmazeShow>;
}

export function tvFixtures(web: FixtureWeb): {
  state: TvFixture;
  /** An episode of a show, to read or change. */
  episode(show: string, season: number, number: number): TvmazeEpisode;
  /** Moves an episode to another time ("2026-12-24T02:00:00+00:00") or, with airtime "", to a date. */
  move(
    show: string,
    season: number,
    number: number,
    to: { airstamp: string; airdate: string; airtime: string },
  ): void;
} {
  const state: TvFixture = {
    api: 'ok',
    shows: new Map(
      [SALTWATER_KINGS, GLASS_ORCHARD].map((id) => [
        id,
        loadJson<TvmazeShow>('tvmaze', `show-${id}.json`),
      ]),
    ),
  };
  const notFound = () =>
    json({ name: 'Not Found', message: '', code: 0, status: 404 }, 404);
  const plain = (show: TvmazeShow): TvmazeShow => {
    const copy = { ...show };
    delete copy._embedded;
    return copy;
  };

  web.route(TVMAZE_HOST, (url) => {
    if (state.api === 'down') return json({}, 503);
    if (state.api === 'busy')
      return json({ name: 'Too Many Requests', status: 429 }, 429);
    const path = url.pathname;
    const params = url.searchParams;
    const show = /^\/shows\/(\d+)(\/seasons|\/images)?$/.exec(path);
    if (show) {
      const id = show[1] ?? '';
      const found = state.shows.get(id);
      if (!found) return notFound();
      if (show[2] === '/seasons')
        return json(loadJson('tvmaze', `seasons-${id}.json`));
      if (show[2] === '/images')
        return json(loadJson('tvmaze', `images-${id}.json`));
      const embeds = [...params.getAll('embed'), ...params.getAll('embed[]')];
      return json(embeds.includes('episodes') ? found : plain(found));
    }
    if (path === '/search/shows') {
      const words = (params.get('q') ?? '').toLowerCase();
      return json(
        [...state.shows.values()]
          .filter((entry) => entry.name.toLowerCase().includes(words))
          .map((entry, index) => ({
            score: 0.9 - index / 10,
            show: plain(entry),
          })),
      );
    }
    if (path === '/lookup/shows') {
      // TVmaze redirects to the show; fetch follows the redirect.
      const tvdb = params.get('thetvdb');
      const imdb = params.get('imdb');
      const found = [...state.shows.values()].find(
        (entry) =>
          (tvdb !== null && String(entry.externals?.thetvdb) === tvdb) ||
          (imdb !== null && entry.externals?.imdb === imdb),
      );
      return found ? json(plain(found)) : notFound();
    }
    return undefined;
  });

  web.route(TVMAZE_IMAGES_HOST, (url) => {
    if (url.pathname.endsWith('/810026.jpg')) return image('orchard.jpg');
    if (url.pathname.includes('portrait')) return image('cover.jpg');
    return image('scene.jpg');
  });

  const episode = (show: string, season: number, number: number) => {
    const found = state.shows
      .get(show)
      ?._embedded?.episodes?.find(
        (entry) => entry.season === season && entry.number === number,
      );
    if (!found) throw new Error(`No S${season} E${number} of show ${show}`);
    return found;
  };
  return {
    state,
    episode,
    move(show, season, number, to) {
      Object.assign(episode(show, season, number), to);
      const list = state.shows.get(show)?._embedded?.episodes;
      list?.sort((a, b) => a.airdate.localeCompare(b.airdate));
    },
  };
}
