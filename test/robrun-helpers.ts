import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ManualClock, SECOND } from '../src/core/clock.js';
import { createEngine, type Engine } from '../src/core/engine.js';
import { silentLogger } from '../src/core/logger.js';
import { saveProfile, setRobRunChannel } from '../src/core/robrun.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import { OfflineDiscord, type OfflineMessage } from '../src/discord/offline.js';
import { FixtureWeb } from '../src/providers/fixture-web.js';
import { createRobRun, type RobRun } from '../src/providers/robrun/index.js';
import {
  ROBRUN_FIXTURE_TIME,
  RobRunWorld,
} from '../src/providers/robrun/fixtures.js';
import { type Profile, profileSchema } from '../src/providers/robrun/model.js';
import { nextDue, OWNER } from './phase4-helpers.js';

// Rob Run's real sources, run by the engine against MetaForge's saved lists
// (src/providers/robrun/fixtures.ts), on a clock starting when they were saved.

export { FRIEND, OWNER } from './phase4-helpers.js';
export const ROBRUN_CHANNEL = '300000000000000030';
export const START = ROBRUN_FIXTURE_TIME;

export interface RobRunTest {
  store: Store;
  clock: ManualClock;
  discord: OfflineDiscord;
  web: FixtureWeb;
  world: RobRunWorld;
  robrun: RobRun;
  engine: Engine;
  dataDir: string;
  /** Saves someone's Rob Run settings, as /robrun alerts does. */
  turnOn(userId: string, profile?: Partial<Profile>): void;
  /** One scheduler round and one delivery round. */
  step(): Promise<void>;
  runUntil(time: number): Promise<void>;
  /** Messages since the last call. */
  fresh(): (OfflineMessage & { at: number })[];
  /** MetaForge requests since the last call. */
  requests(): string[];
  /** A new engine and sources on the same database: a restart. */
  restart(): void;
  cleanup(): void;
}

export function createRobRunTest(
  options: { cycleHours?: number; key?: string; store?: Store } = {},
): RobRunTest {
  const dataDir = mkdtempSync(join(tmpdir(), 'ak-robrun-'));
  const clock = new ManualClock(START);
  const store = options.store ?? new Store(openDatabase(':memory:'));
  const discord = new OfflineDiscord({ now: () => clock.now() });
  const web = new FixtureWeb();
  const world = new RobRunWorld(web, () => clock.now());
  setRobRunChannel(store, ROBRUN_CHANNEL);

  const build = () => {
    const robrun = createRobRun({
      store,
      now: () => clock.now(),
      fetch: web.fetch,
      gapMs: 0,
      key: options.key,
      cycleHours: options.cycleHours,
      countApiCall: (service, count = 1) =>
        store.countApiCall(service, '2026-12-17', count),
    });
    const engine = createEngine({
      store,
      providers: [robrun.openings, robrun.server],
      sender: discord,
      clock,
      log: silentLogger,
      ownerId: OWNER,
      dataDir,
      jitter: 0,
      timeZone: 'America/Chicago',
    });
    return { robrun, engine };
  };
  let built = build();
  const sentAt: number[] = [];
  let seen = 0;
  let requestsSeen = 0;

  const step = async () => {
    await built.engine.scheduler.tick();
    await built.engine.worker.runOnce();
    while (sentAt.length < discord.messages.length) sentAt.push(clock.now());
  };

  return {
    store,
    clock,
    discord,
    web,
    world,
    get robrun() {
      return built.robrun;
    },
    get engine() {
      return built.engine;
    },
    dataDir,
    turnOn(userId, profile = {}) {
      const saved = saveProfile(
        store,
        userId,
        profileSchema.parse({ on: true, ...profile }),
        clock.now(),
      );
      if (!saved.ok) throw new Error(saved.reason);
    },
    step,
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
    requests() {
      const all = world.requests();
      const fresh = all.slice(requestsSeen);
      requestsSeen = all.length;
      return fresh;
    },
    restart() {
      built = build();
    },
    cleanup() {
      if (!options.store) store.db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** The UTC time on 18 December 2026. */
export function dec18(hour: number, minute = 0): number {
  return Date.UTC(2026, 11, 18, hour, minute);
}
