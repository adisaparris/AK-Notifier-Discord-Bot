import { utcDay } from '../core/clock.js';
import type { Config } from '../core/config.js';
import type { Store } from '../db/store.js';
import { createFakeProvider } from './fake/index.js';
import type { Fetch } from './http.js';
import { SpotifyAuth } from './spotify/auth.js';
import { createSpotifyProvider } from './spotify/index.js';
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
  >,
  options: {
    store: Store;
    now: () => number;
    /** Real fetch, or FixtureWeb's for the demo and tests. */
    fetch?: Fetch;
    fakeIntervalMs?: number;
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
    ],
    spotify: { auth, savedShows: () => spotify.savedShows() },
  };
}
