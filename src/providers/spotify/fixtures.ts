import { type FixtureWeb, image, json, loadJson } from '../fixture-web.js';
import type { EpisodeResource } from './index.js';

// Spotify offline, from fixtures/spotify/: the show Night Signal with its ten
// latest episodes. publish() releases the next episode; the switches act out
// the quota running out, the login being revoked, or Spotify being down.

export const NIGHT_SIGNAL = '4NightSignalShow000001';
export const ACCOUNTS_HOST = 'accounts.spotify.com';
export const API_HOST = 'api.spotify.com';

export interface SpotifyFixture {
  api: 'ok' | 'quota' | 'down';
  /** revoked: the refresh token no longer works (invalid_grant). */
  login: 'ok' | 'revoked';
  published: EpisodeResource[];
}

export function spotifyFixtures(web: FixtureWeb): {
  state: SpotifyFixture;
  /** Releases the saved new episode, dated on this day. */
  publish(at: number): void;
} {
  const state: SpotifyFixture = { api: 'ok', login: 'ok', published: [] };
  const episodes = loadJson<{ items: EpisodeResource[] }>(
    'spotify',
    'episodes.json',
  );

  web.route(ACCOUNTS_HOST, async (url, init) => {
    if (url.pathname !== '/api/token') return undefined;
    if (state.api === 'down') return json({}, 503);
    const form = new URLSearchParams(
      init.body instanceof URLSearchParams
        ? init.body
        : typeof init.body === 'string'
          ? init.body
          : '',
    );
    if (form.get('grant_type') === 'authorization_code')
      return json(loadJson('spotify', 'token.json'));
    if (state.login === 'revoked')
      return json(loadJson('spotify', 'error-invalid-grant.json'), 400);
    return Promise.resolve(json(loadJson('spotify', 'token-refresh.json')));
  });

  web.route(API_HOST, (url, init) => {
    if (state.api === 'down') return json({}, 503);
    if (state.api === 'quota') {
      return json(loadJson('spotify', 'error-quota.json'), 429, {
        'retry-after': '3600',
      });
    }
    const headers = new Headers(init.headers);
    if (headers.get('authorization') !== 'Bearer fixture-access-token')
      return json(
        { error: { status: 401, message: 'Invalid access token' } },
        401,
      );
    const path = url.pathname.replace('/v1/', '');
    if (path === `shows/${NIGHT_SIGNAL}/episodes`) {
      return json({
        ...episodes,
        items: [...[...state.published].reverse(), ...episodes.items].slice(
          0,
          10,
        ),
      });
    }
    if (path === `shows/${NIGHT_SIGNAL}`)
      return json(loadJson('spotify', 'show.json'));
    if (path.startsWith('shows/'))
      return json(loadJson('spotify', 'error-not-found.json'), 404);
    if (path === 'search') return json(loadJson('spotify', 'search.json'));
    if (path === 'me/shows') return json(loadJson('spotify', 'me-shows.json'));
    if (path === 'me') return json(loadJson('spotify', 'me.json'));
    return undefined;
  });

  web.route('i.scdn.co', () => image('cover.jpg'));

  return {
    state,
    publish(at) {
      const episode = loadJson<EpisodeResource>('spotify', 'episode-new.json');
      state.published.push({
        ...episode,
        release_date: new Date(at).toISOString().slice(0, 10),
      });
    },
  };
}
