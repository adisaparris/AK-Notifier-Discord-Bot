import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MINUTE, ManualClock, SECOND } from '../src/core/clock.js';
import { createEngine, type Engine } from '../src/core/engine.js';
import { followItem } from '../src/core/follows.js';
import { silentLogger } from '../src/core/logger.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import { OfflineDiscord, type OfflineMessage } from '../src/discord/offline.js';
import { FixtureWeb, fixtureSafeFetch } from '../src/providers/fixture-web.js';
import { createSources, type Sources } from '../src/providers/index.js';
import { spotifyFixtures } from '../src/providers/spotify/fixtures.js';
import { twitchFixtures } from '../src/providers/twitch/fixtures.js';
import type { Provider } from '../src/providers/types.js';
import { youtubeFixtures } from '../src/providers/youtube/fixtures.js';

// The real YouTube, Twitch and Spotify code, run by the engine against the
// saved responses in fixtures/. Nothing here reaches the network.

export const OWNER = '200000000000000001';
export const FRIEND = '200000000000000002';
export const YOUTUBE = '300000000000000002';
export const TWITCH = '300000000000000003';
export const PODCASTS = '300000000000000004';
export const START = Date.parse('2026-12-15T18:00:00Z');
export const APP_SECRET = 'test-app-secret-0123456789abcdef0123456';
export const PUBLIC_URL = 'https://ak-server.example.ts.net:8443';

export interface Phase3 {
  store: Store;
  clock: ManualClock;
  discord: OfflineDiscord;
  web: FixtureWeb;
  youtube: ReturnType<typeof youtubeFixtures>;
  twitch: ReturnType<typeof twitchFixtures>;
  spotify: ReturnType<typeof spotifyFixtures>;
  sources: Sources;
  engine: Engine;
  provider(id: string): Provider;
  /** Follows something for each person, then runs its first check. */
  follow(
    providerId: string,
    input: string,
    channelId: string,
    users?: string[],
  ): Promise<number>;
  /** Waits one check interval `times` times, then lets deliveries go out. */
  settle(providerId: string, times?: number): Promise<void>;
  /** Messages posted since the last call. */
  fresh(): OfflineMessage[];
  cleanup(): void;
}

export function createPhase3(
  options: { youtubeApiKey?: string | undefined } = {},
): Phase3 {
  const dataDir = mkdtempSync(join(tmpdir(), 'ak-phase3-'));
  const clock = new ManualClock(START);
  const store = new Store(openDatabase(':memory:'));
  const discord = new OfflineDiscord({ now: () => clock.now() });
  const web = new FixtureWeb();
  const youtube = youtubeFixtures(web);
  const twitch = twitchFixtures(web);
  const spotify = spotifyFixtures(web);
  const sources = createSources(
    {
      youtubeApiKey:
        'youtubeApiKey' in options ? options.youtubeApiKey : 'fixture-key',
      twitchClientId: 'fixture-id',
      twitchClientSecret: 'fixture-secret',
      spotifyClientId: 'fixture-id',
      spotifyClientSecret: 'fixture-secret',
      appSecret: APP_SECRET,
      publicUrl: PUBLIC_URL,
      tmdbApiKey: 'fixture-tmdb-key',
      itadApiKey: undefined,
      mangaLanguages: ['en'],
    },
    {
      store,
      now: () => clock.now(),
      fetch: web.fetch,
      safeFetch: fixtureSafeFetch(web).fetch,
      gapMs: 0,
    },
  );
  const engine = createEngine({
    store,
    providers: sources.providers,
    sender: discord,
    clock,
    log: silentLogger,
    ownerId: OWNER,
    dataDir,
    jitter: 0,
  });
  let seen = 0;

  const provider = (id: string): Provider => {
    const found = sources.providers.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`No ${id} source`);
    return found;
  };

  return {
    store,
    clock,
    discord,
    web,
    youtube,
    twitch,
    spotify,
    sources,
    engine,
    provider,
    async follow(providerId, input, channelId, users = [OWNER]) {
      const source = provider(providerId);
      const [candidate] = await source.resolve(input);
      if (!candidate) throw new Error(`${input} not found`);
      let sourceId = 0;
      for (const userId of users) {
        const result = followItem(
          store,
          { provider: source, candidate, channelId, userId, ownerId: OWNER },
          clock.now(),
        );
        if (!result.ok) throw new Error(result.reason);
        sourceId = result.sourceId;
      }
      await engine.scheduler.checkNow(sourceId);
      return sourceId;
    },
    async settle(providerId, times = 1) {
      const source = provider(providerId);
      for (let i = 0; i < times; i++) {
        clock.advance(source.intervalMs(1) + SECOND);
        await engine.scheduler.tick();
        await engine.worker.runOnce();
      }
      clock.advance(2 * MINUTE + SECOND);
      await engine.worker.runOnce();
    },
    fresh() {
      const messages = discord.messages.slice(seen);
      seen = discord.messages.length;
      return messages;
    },
    cleanup() {
      store.db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** Connects Spotify as the owner would, through the saved token responses. */
export async function connectSpotify(phase3: Phase3): Promise<void> {
  await phase3.sources.spotify.auth.connect('fixture-code');
}
