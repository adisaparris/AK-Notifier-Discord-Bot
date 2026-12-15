import { utcDay } from '../core/clock.js';
import type { Config } from '../core/config.js';
import type { Store } from '../db/store.js';
import { createAnimeProvider } from './anime/index.js';
import { createFakeProvider } from './fake/index.js';
import type { Fetch } from './http.js';
import { createMangaProvider } from './manga/index.js';
import { createMovieProvider } from './movies/index.js';
import { SpotifyAuth } from './spotify/auth.js';
import { createSpotifyProvider } from './spotify/index.js';
import { TmdbClient } from './tmdb.js';
import { createTvProvider } from './tv/index.js';
import { createTwitchProvider } from './twitch/index.js';
import type { Candidate, Provider } from './types.js';
import { createYouTubeProvider } from './youtube/index.js';

// Every source the bot has, built from the settings. A source without its
// keys is still listed: it says what's missing instead of being checked.

export interface Sources {
  providers: Provider[];
  spotify: { auth: SpotifyAuth; savedShows(): Promise<Candidate[]> };
}

export function createSources(
  config: Pick<
    Config,
    | 'youtubeApiKey'
    | 'twitchClientId'
    | 'twitchClientSecret'
    | 'spotifyClientId'
    | 'spotifyClientSecret'
    | 'appSecret'
    | 'publicUrl'
    | 'tmdbApiKey'
    | 'mangaLanguages'
  >,
  options: {
    store: Store;
    now: () => number;
    /** Real fetch, or FixtureWeb's for the demo and tests. */
    fetch?: Fetch;
    fakeIntervalMs?: number;
    /** Gap between requests to services with a rate limit. The demo and tests use 0. */
    gapMs?: number;
  },
): Sources {
  const { store, now } = options;
  const shared = {
    now,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    countApiCall: (service: string, count = 1) =>
      store.countApiCall(service, utcDay(now()), count),
  };
  const auth = new SpotifyAuth({
    store,
    clientId: config.spotifyClientId,
    clientSecret: config.spotifyClientSecret,
    appSecret: config.appSecret,
    publicUrl: config.publicUrl,
    ...shared,
  });
  const spotify = createSpotifyProvider({ auth, store, ...shared });
  const tmdb = new TmdbClient({
    key: config.tmdbApiKey,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    countApiCall: shared.countApiCall,
  });
  const paced = {
    ...shared,
    ...(options.gapMs === undefined ? {} : { gapMs: options.gapMs }),
  };
  return {
    providers: [
      createFakeProvider(
        options.fakeIntervalMs === undefined
          ? {}
          : { intervalMs: options.fakeIntervalMs },
      ),
      createYouTubeProvider({ apiKey: config.youtubeApiKey, ...shared }),
      createTwitchProvider({
        clientId: config.twitchClientId,
        clientSecret: config.twitchClientSecret,
        ...shared,
      }),
      spotify,
      createTvProvider({ tmdb, ...paced }),
      createAnimeProvider(paced),
      createMovieProvider({ tmdb, now }),
      createMangaProvider({ languages: config.mangaLanguages, ...paced }),
    ],
    spotify: { auth, savedShows: () => spotify.savedShows() },
  };
}
