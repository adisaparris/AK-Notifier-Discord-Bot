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
import {
  FixtureWeb,
  fixtureSafeFetch,
  type FixtureSafeFetch,
} from '../src/providers/fixture-web.js';
import {
  type GameFixtures,
  gameFixtures,
} from '../src/providers/games-fixtures.js';
import { createSources, type Sources } from '../src/providers/index.js';
import {
  SITE_DNS,
  type SiteFixtures,
  siteFixtures,
} from '../src/providers/sites/fixtures.js';
import type { Candidate, Provider } from '../src/providers/types.js';
import { nextDue, OWNER } from './phase4-helpers.js';

// The real deal, free game, patch note, Minecraft, Paper, feed and page
// code, run by the engine against the saved responses in fixtures/. Links
// people give go through the real safe fetch, with a pretend DNS.

export { FRIEND, OWNER } from './phase4-helpers.js';
export const GAMES = '300000000000000020';
export const SITES = '300000000000000021';
/** Wednesday 16 December 2026, noon in Chicago. */
export const START = Date.parse('2026-12-16T18:00:00Z');

export interface Phase5 {
  store: Store;
  clock: ManualClock;
  discord: OfflineDiscord;
  web: FixtureWeb;
  games: GameFixtures;
  sites: SiteFixtures;
  safe: FixtureSafeFetch;
  sources: Sources;
  engine: Engine;
  provider(id: string): Provider;
  /** Follows something, then runs its first check. */
  follow(
    providerId: string,
    input: string | Candidate,
    channelId: string,
    options?: { users?: string[]; filters?: Record<string, unknown> },
  ): Promise<{ sourceId: number; followId: number }>;
  runUntil(time: number): Promise<void>;
  fresh(): (OfflineMessage & { at: number })[];
  cleanup(): void;
}

export function createPhase5(
  options: { itadApiKey?: string | undefined } = {},
): Phase5 {
  const dataDir = mkdtempSync(join(tmpdir(), 'ak-phase5-'));
  const clock = new ManualClock(START);
  const store = new Store(openDatabase(':memory:'));
  const discord = new OfflineDiscord({ now: () => clock.now() });
  const web = new FixtureWeb();
  const games = gameFixtures(web);
  const sites = siteFixtures(web);
  const safe = fixtureSafeFetch(web, SITE_DNS);
  const sources = createSources(
    {
      youtubeApiKey: undefined,
      twitchClientId: undefined,
      twitchClientSecret: undefined,
      spotifyClientId: undefined,
      spotifyClientSecret: undefined,
      appSecret: undefined,
      publicUrl: undefined,
      tmdbApiKey: undefined,
      itadApiKey:
        'itadApiKey' in options ? options.itadApiKey : 'fixture-itad-key',
      mangaLanguages: ['en'],
    },
    {
      store,
      now: () => clock.now(),
      fetch: web.fetch,
      safeFetch: safe.fetch,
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
    timeZone: 'America/Chicago',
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
    games,
    sites,
    safe,
    sources,
    engine,
    provider,
    async follow(providerId, input, channelId, followOptions = {}) {
      const source = provider(providerId);
      const candidate =
        typeof input === 'string' ? (await source.resolve(input))[0] : input;
      if (!candidate)
        throw new Error(
          `${typeof input === 'string' ? input : input.title} not found`,
        );
      let sourceId = 0;
      let followId = 0;
      for (const userId of followOptions.users ?? [OWNER]) {
        const result = followItem(
          store,
          {
            provider: source,
            candidate,
            channelId,
            userId,
            ownerId: OWNER,
          },
          clock.now(),
        );
        if (!result.ok) throw new Error(result.reason);
        sourceId = result.sourceId;
        followId = result.followId;
      }
      if (followOptions.filters)
        store.updateFollow(followId, { filters: followOptions.filters });
      await engine.scheduler.checkNow(sourceId);
      await step();
      return { sourceId, followId };
    },
    async runUntil(time) {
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
