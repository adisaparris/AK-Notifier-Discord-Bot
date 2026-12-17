import { utcDay } from '../core/clock.js';
import type { Config } from '../core/config.js';
import type { Store } from '../db/store.js';
import { createSafeFetch } from '../net/safe-fetch.js';
import { createAnimeProvider } from './anime/index.js';
import { createDealsProvider } from './deals/index.js';
import { createFakeProvider } from './fake/index.js';
import { createFreeGamesProvider } from './freegames/index.js';
import type { Fetch } from './http.js';
import { ItadClient } from './itad.js';
import { createMangaProvider } from './manga/index.js';
import {
  createMinecraftProvider,
  createPaperProvider,
} from './minecraft/index.js';
import { createMovieProvider } from './movies/index.js';
import { createPatchesProvider } from './patches/index.js';
import type { MetaForge } from './robrun/api.js';
import { createRobRun } from './robrun/index.js';
import {
  createFeedProvider,
  createPageProvider,
  PageReader,
} from './sites/index.js';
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
  /** Reads pages for watches, for the follow form's preview. */
  pages: PageReader;
  /** Rob Run's MetaForge client, for /robrun server's search. */
  metaforge: MetaForge;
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
    | 'itadApiKey'
    | 'mangaLanguages'
  > &
    Partial<Pick<Config, 'metaforgeApiKey' | 'robrunCycleHours'>>,
  options: {
    store: Store;
    now: () => number;
    /** Real fetch, or FixtureWeb's for the demo and tests. */
    fetch?: Fetch;
    /**
     * For links people give (feeds, watched pages): only the public
     * internet. FixtureWeb's safeFetch in the demo and tests.
     */
    safeFetch?: Fetch;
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
  const itad = new ItadClient({
    key: config.itadApiKey,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    countApiCall: shared.countApiCall,
  });
  const safeFetch = options.safeFetch ?? createSafeFetch();
  const pages = new PageReader({ safeFetch, now });
  const paced = {
    ...shared,
    ...(options.gapMs === undefined ? {} : { gapMs: options.gapMs }),
  };
  const robrun = createRobRun({
    store,
    key: config.metaforgeApiKey,
    cycleHours: config.robrunCycleHours,
    ...paced,
  });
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
      createDealsProvider({ itad, now }),
      createFreeGamesProvider(shared),
      createPatchesProvider({ itad, ...paced }),
      createMinecraftProvider(shared),
      createPaperProvider(shared),
      createFeedProvider({ safeFetch, now }),
      createPageProvider({ reader: pages, now }),
      robrun.openings,
      robrun.server,
    ],
    spotify: { auth, savedShows: () => spotify.savedShows() },
    pages,
    metaforge: robrun.client,
  };
}
