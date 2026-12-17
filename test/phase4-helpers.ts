import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ManualClock, SECOND } from '../src/core/clock.js';
import { createEngine, type Engine } from '../src/core/engine.js';
import { followItem } from '../src/core/follows.js';
import { silentLogger } from '../src/core/logger.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import { OfflineDiscord, type OfflineMessage } from '../src/discord/offline.js';
import { animeFixtures } from '../src/providers/anime/fixtures.js';
import { FixtureWeb, fixtureSafeFetch } from '../src/providers/fixture-web.js';
import { createSources, type Sources } from '../src/providers/index.js';
import { mangaFixtures } from '../src/providers/manga/fixtures.js';
import { tmdbFixtures } from '../src/providers/tmdb-fixtures.js';
import { tvFixtures } from '../src/providers/tv/fixtures.js';
import type { Provider } from '../src/providers/types.js';

// The real TV, anime, movie and manga code, run by the engine against the
// saved responses in fixtures/. Nothing here reaches the network.

export const OWNER = '200000000000000001';
export const FRIEND = '200000000000000002';
export const TV = '300000000000000010';
export const ANIME = '300000000000000011';
export const MOVIES = '300000000000000012';
export const MANGA = '300000000000000013';
/** Tuesday 15 December 2026, noon in Chicago. */
export const START = Date.parse('2026-12-15T18:00:00Z');
export const TIME_ZONE = 'America/Chicago';

export interface Phase4 {
  store: Store;
  clock: ManualClock;
  discord: OfflineDiscord;
  web: FixtureWeb;
  tv: ReturnType<typeof tvFixtures>;
  tmdb: ReturnType<typeof tmdbFixtures>;
  anime: ReturnType<typeof animeFixtures>;
  manga: ReturnType<typeof mangaFixtures>;
  sources: Sources;
  engine: Engine;
  provider(id: string): Provider;
  /** Follows something for each person, then runs its first check. */
  follow(
    providerId: string,
    input: string,
    channelId: string,
    users?: string[],
  ): Promise<{ sourceId: number; followId: number }>;
  /** Runs the engine until this time. */
  runUntil(time: number): Promise<void>;
  /** Messages posted since the last call, with when each was sent. */
  fresh(): (OfflineMessage & { at: number })[];
  cleanup(): void;
}

export function createPhase4(
  options: { tmdbApiKey?: string | undefined } = {},
): Phase4 {
  const dataDir = mkdtempSync(join(tmpdir(), 'ak-phase4-'));
  const clock = new ManualClock(START);
  const store = new Store(openDatabase(':memory:'));
  const discord = new OfflineDiscord({ now: () => clock.now() });
  const web = new FixtureWeb();
  const tv = tvFixtures(web);
  const tmdb = tmdbFixtures(web);
  const anime = animeFixtures(web);
  const manga = mangaFixtures(web);
  const sources = createSources(
    {
      youtubeApiKey: undefined,
      twitchClientId: undefined,
      twitchClientSecret: undefined,
      spotifyClientId: undefined,
      spotifyClientSecret: undefined,
      appSecret: undefined,
      publicUrl: undefined,
      tmdbApiKey:
        'tmdbApiKey' in options ? options.tmdbApiKey : 'fixture-tmdb-key',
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
    timeZone: TIME_ZONE,
  });
  const sentAt: number[] = [];
  let seen = 0;

  const provider = (id: string): Provider => {
    const found = sources.providers.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`No ${id} source`);
    return found;
  };

  const step = async () => {
    await engine.scheduler.tick();
    await engine.worker.runOnce();
    while (sentAt.length < discord.messages.length) sentAt.push(clock.now());
  };

  return {
    store,
    clock,
    discord,
    web,
    tv,
    tmdb,
    anime,
    manga,
    sources,
    engine,
    provider,
    async follow(providerId, input, channelId, users = [OWNER]) {
      const source = provider(providerId);
      const [candidate] = await source.resolve(input);
      if (!candidate) throw new Error(`${input} not found`);
      let sourceId = 0;
      let followId = 0;
      for (const userId of users) {
        const result = followItem(
          store,
          { provider: source, candidate, channelId, userId, ownerId: OWNER },
          clock.now(),
        );
        if (!result.ok) throw new Error(result.reason);
        sourceId = result.sourceId;
        followId = result.followId;
      }
      await engine.scheduler.checkNow(sourceId);
      await step();
      return { sourceId, followId };
    },
    async runUntil(time) {
      // The real loop looks every 2 seconds; here time jumps to the next
      // check or delivery that is due, a second late at most.
      while (clock.now() < time) {
        const due = nextDue(store);
        const next = Math.min(
          time,
          Math.max(clock.now() + SECOND, due ?? time),
        );
        clock.advance(next - clock.now());
        await step();
      }
    },
    fresh() {
      const messages = discord.messages.slice(seen).map((message, index) => ({
        ...message,
        at: sentAt[seen + index] ?? clock.now(),
      }));
      seen = discord.messages.length;
      return messages;
    },
    cleanup() {
      store.db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** When the next followed source check or delivery attempt is due. */
export function nextDue(store: Store): number | undefined {
  const row = store.db
    .prepare(
      `SELECT MIN(t) AS t FROM (
         SELECT MIN(next_check_at) AS t FROM sources s
           WHERE EXISTS (SELECT 1 FROM follows f WHERE f.source_id = s.id AND f.ended_at IS NULL)
         UNION ALL
         SELECT MIN(next_attempt_at) FROM deliveries WHERE status = 'pending')`,
    )
    .get();
  return row?.t === null || row?.t === undefined ? undefined : Number(row.t);
}
