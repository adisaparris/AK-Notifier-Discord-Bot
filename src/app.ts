import type { Client } from 'discord.js';
import { type Clock, systemClock } from './core/clock.js';
import type { Config } from './core/config.js';
import type { Sender } from './core/deliveries.js';
import { createArtLoader } from './core/art-loader.js';
import { CardMaker } from './core/cards.js';
import { createEngine, type Engine } from './core/engine.js';
import type { Logger } from './core/logger.js';
import type { DeliveryRow } from './db/store.js';
import { openDatabase } from './db/database.js';
import { Store } from './db/store.js';
import { connectBot, createDiscordClient } from './discord/bot.js';
import { OfflineDiscord } from './discord/offline.js';
import { DiscordSender } from './discord/sender.js';
import type { OutgoingMessage } from './core/message.js';
import { createFakeProvider } from './providers/fake/index.js';
import type { Provider } from './providers/types.js';
import { WorkerRenderer } from './render/pool.js';
import { VERSION } from './version.js';
import { HEARTBEAT_KEY } from './heartbeat.js';

export interface App {
  engine: Engine;
  stop(): Promise<void>;
}

export interface AppOptions {
  log: Logger;
  clock?: Clock;
  /** How often the scheduler looks for due checks. */
  tickMs?: number;
  /** How often the fake source is checked. */
  fakeIntervalMs?: number;
}

/** Starts the bot: database, Discord (or the offline stand-in), scheduler and deliveries. */
export async function startApp(
  config: Config,
  options: AppOptions,
): Promise<App> {
  const { log } = options;
  const clock = options.clock ?? systemClock;
  const startedAt = clock.now();
  const store = new Store(openDatabase(config.databasePath));
  const providers: Provider[] = [
    createFakeProvider(
      options.fakeIntervalMs === undefined
        ? {}
        : { intervalMs: options.fakeIntervalMs },
    ),
  ];

  const renderer = new WorkerRenderer();
  const cards = new CardMaker({
    dataDir: config.dataDir,
    renderer,
    loadArt: createArtLoader(),
    log: log.child('cards'),
    now: () => clock.now(),
  });

  let client: Client | undefined;
  let sender: Sender;
  if (config.discordMode === 'live') {
    client = createDiscordClient();
    sender = new DiscordSender(client, { cardsDir: cards.dir });
    await connectBot(client, {
      config,
      store,
      providers,
      clock,
      log: log.child('discord'),
      startedAt,
      version: VERSION,
      cards,
    });
  } else {
    sender = new OfflineDiscord({
      file: `${config.dataDir}/offline-discord.json`,
      now: () => clock.now(),
      log: log.child('offline-discord'),
    });
    log.info(
      'Offline mode: messages go to offline-discord.json in the data folder, not to Discord',
    );
  }

  const engine = createEngine({
    store,
    providers,
    sender,
    clock,
    log,
    ownerId: config.ownerId,
    dataDir: config.dataDir,
    afterSend: simulatedCrash(log),
    cards,
  });

  await engine.worker.recoverInDoubt();
  engine.worker.start();
  engine.scheduler.start(options.tickMs);

  const beat = () => store.setSetting(HEARTBEAT_KEY, String(clock.now()));
  beat();
  const heartbeat = setInterval(beat, 15_000);
  heartbeat.unref();
  log.info('AK Notifier started', {
    version: VERSION,
    mode: config.discordMode,
  });

  return {
    engine,
    async stop() {
      clearInterval(heartbeat);
      await engine.scheduler.stop();
      await engine.worker.stop();
      await renderer.close();
      await client?.destroy();
      store.db.close();
      log.info('Stopped cleanly');
    },
  };
}

/**
 * Phase 1 check: "kill the container in the middle of a send". When the fake
 * source marks an item crashAfterSend, the bot kills itself right after
 * Discord accepts the message and before recording it, the worst moment.
 * Docker restarts it, and the restart must not post the alert again.
 */
function simulatedCrash(log: Logger) {
  return (delivery: DeliveryRow, message: OutgoingMessage): void => {
    if (!message.meta?.crashAfterSend || delivery.attempts > 0) return;
    log.warn(
      'Simulated crash: stopping now, after Discord accepted the message and before recording it',
    );
    process.kill(process.pid, 'SIGKILL');
    throw new Error('Simulated crash');
  };
}
