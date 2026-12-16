import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CardMaker } from '../src/core/cards.js';
import { ManualClock } from '../src/core/clock.js';
import type { DeliveryRow } from '../src/db/store.js';
import { createEngine, type Engine } from '../src/core/engine.js';
import { silentLogger } from '../src/core/logger.js';
import type { OutgoingMessage } from '../src/core/message.js';
import { addFollow } from '../src/core/rules.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import { OfflineDiscord } from '../src/discord/offline.js';
import {
  createFakeProvider,
  publishFakeItem,
} from '../src/providers/fake/index.js';
import type { Provider } from '../src/providers/types.js';

export const OWNER = '200000000000000001';
export const CHANNEL = '300000000000000001';
export const SHOW = 'saltwater-kings';
export const START = Date.parse('2026-12-15T12:00:00Z');

export interface Harness {
  engine: Engine;
  /** The cards made for alerts, when the harness draws them. */
  cards: CardMaker | undefined;
  store: Store;
  providers: Provider[];
  clock: ManualClock;
  discord: OfflineDiscord;
  dataDir: string;
  /** Follows the fake show in a channel, with these people pinged. */
  follow(channelId?: string, pings?: string[]): number;
  publish(options?: { title?: string; crashAfterSend?: boolean }): void;
  /** Moves time on and runs one scheduler pass. */
  check(): Promise<void>;
  /** One scheduler pass and one delivery pass. */
  cycle(): Promise<void>;
  /** Builds a fresh engine on the same database and "Discord", like a restart. */
  restart(
    afterSend?: (delivery: DeliveryRow, message: OutgoingMessage) => void,
  ): Engine;
  cleanup(): void;
}

export function createHarness(
  options: {
    databasePath?: string;
    afterSend?: (delivery: DeliveryRow, message: OutgoingMessage) => void;
    /** Makes cards for the alerts, given the harness's data folder. */
    cards?: (dataDir: string) => CardMaker;
    /** The server's time zone; UTC when not given. */
    timeZone?: string;
  } = {},
): Harness {
  const dataDir = mkdtempSync(join(tmpdir(), 'ak-test-'));
  const clock = new ManualClock(START);
  const store = new Store(openDatabase(options.databasePath ?? ':memory:'));
  const discord = new OfflineDiscord({ now: () => clock.now() });
  const providers: Provider[] = [createFakeProvider({ intervalMs: 10_000 })];
  const cards = options.cards?.(dataDir);
  const build = (
    afterSend?: (delivery: DeliveryRow, message: OutgoingMessage) => void,
  ) =>
    createEngine({
      store,
      providers,
      sender: discord,
      clock,
      log: silentLogger,
      ownerId: OWNER,
      dataDir,
      jitter: 0,
      ...(afterSend ? { afterSend } : {}),
      ...(cards ? { cards } : {}),
      ...(options.timeZone ? { timeZone: options.timeZone } : {}),
    });

  const harness: Harness = {
    engine: build(options.afterSend),
    cards,
    store,
    providers,
    clock,
    discord,
    dataDir,
    follow(channelId = CHANNEL, pings = []) {
      const source = store.upsertSource(
        { provider: 'fake', externalId: SHOW, title: 'Saltwater Kings' },
        clock.now(),
      );
      const { followId } = addFollow(
        store,
        { sourceId: source.id, channelId, createdBy: OWNER },
        clock.now(),
      );
      for (const user of pings)
        store.upsertSubscriber(followId, user, 'ping', clock.now());
      return followId;
    },
    publish(publishOptions = {}) {
      publishFakeItem(
        { dataDir, externalId: SHOW, ...publishOptions },
        clock.now(),
      );
    },
    async check() {
      clock.advance(10_000);
      await harness.engine.scheduler.tick();
    },
    async cycle() {
      await harness.check();
      await harness.engine.worker.runOnce();
    },
    restart(afterSend) {
      harness.engine = build(afterSend);
      return harness.engine;
    },
    cleanup() {
      if (store.db.isOpen) store.db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return harness;
}
