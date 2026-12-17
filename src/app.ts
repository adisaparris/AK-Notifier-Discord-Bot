import type { Client } from 'discord.js';
import { type Clock, systemClock } from './core/clock.js';
import type { Config } from './core/config.js';
import type { Sender } from './core/deliveries.js';
import { createArtLoader } from './core/art-loader.js';
import { CardMaker } from './core/cards.js';
import { createEngine, type Engine } from './core/engine.js';
import type { Logger } from './core/logger.js';
import type { DeliveryRow } from './db/store.js';
import { connectBot, createDiscordClient } from './discord/bot.js';
import { OfflineDiscord } from './discord/offline.js';
import { DiscordSender } from './discord/sender.js';
import type { OutgoingMessage } from './core/message.js';
import { HOUR, MINUTE } from './core/clock.js';
import { errorMessage } from './core/logger.js';
import { spotifyReminders } from './core/reminders.js';
import { createSources } from './providers/index.js';
import { WorkerRenderer } from './render/pool.js';
import { VERSION } from './version.js';
import { HEARTBEAT_KEY } from './heartbeat.js';
import { START_PATH, startWeb } from './web/server.js';
import type { FastifyInstance } from 'fastify';
import { fileURLToPath } from 'node:url';
import { openAtStart, restoreNotice } from './core/restore.js';
import { discordDirectory } from './discord/directory.js';
import { newNonce } from './core/notices.js';
import {
  Housekeeping,
  lastBeatBefore,
  recordStart,
} from './core/housekeeping.js';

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
  // A restore from the dashboard or scripts/restore.sh is swapped in first,
  // and nothing the copy before it already sent goes out again.
  const { store, restored } = openAtStart(
    config.databasePath,
    startedAt,
    config.defaultTimeZone,
  );
  if (restored)
    log.warn('Restored the database from a backup; the old one is kept', {
      kept: restored.kept,
      backupMadeAt: restored.backupMadeAt
        ? new Date(restored.backupMadeAt).toISOString()
        : 'unknown',
      notSentAgain: restored.skipped,
    });
  const sources = createSources(config, {
    store,
    now: () => clock.now(),
    ...(options.fakeIntervalMs === undefined
      ? {}
      : { fakeIntervalMs: options.fakeIntervalMs }),
  });
  const { providers } = sources;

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
    timeZone: config.defaultTimeZone,
  });
  if (restored)
    engine.notices.notifyOwner(
      `restored:${restored.at}`,
      restoreNotice(restored, config.defaultTimeZone),
    );

  if (client) {
    await connectBot(client, {
      config,
      store,
      providers,
      clock,
      log: log.child('discord'),
      startedAt,
      version: VERSION,
      cards,
      checkNow: (sourceId) => engine.scheduler.checkNow(sourceId),
      spotify: sources.spotify,
      pages: sources.pages,
      metaforge: sources.metaforge,
      publicUrl: config.publicUrl,
    });
  }

  await engine.worker.recoverInDoubt();
  engine.worker.start();
  engine.scheduler.start(options.tickMs);

  const web = await startWeb({
    host: config.webHost,
    port: config.webPort,
    ownerLogin: config.ownerTailscaleLogin,
    publicUrl: config.publicUrl,
    appSecret: config.appSecret,
    spotify: sources.spotify.auth,
    log: log.child('web'),
    now: () => clock.now(),
    version: VERSION,
    timeZone: config.defaultTimeZone,
    appDir: fileURLToPath(new URL('./dashboard/', import.meta.url)),
    dashboard: {
      store,
      providers,
      now: () => clock.now(),
      timeZone: config.defaultTimeZone,
      ownerId: config.ownerId,
      version: VERSION,
      startedAt,
      log: log.child('dashboard'),
      databasePath: config.databasePath,
      dataDir: config.dataDir,
      cards,
      send: async (destination, message) => {
        await sender.send(destination, message, newNonce());
      },
      directory: client ? discordDirectory(client, config.guildId) : undefined,
      spotify: sources.spotify,
      metaforge: sources.metaforge,
      robrunCycleHours: config.robrunCycleHours,
      checkNow: (sourceId) => engine.scheduler.checkNow(sourceId),
      // Docker starts the bot again after it stops cleanly.
      restart: () => process.kill(process.pid, 'SIGTERM'),
    },
    onSpotifyConnected: (account, expiresAt) =>
      engine.notices.notifyOwner(
        `spotify-connected:${clock.now()}`,
        `✅ Spotify is connected as ${account}. Reconnect by <t:${Math.floor(expiresAt / 1000)}:D>; I'll remind you before then. /follow finds podcasts now, and /setup can import your saved ones.`,
      ),
  }).catch((error: unknown): FastifyInstance | undefined => {
    // The bot works without it; the dashboard and Spotify login need it.
    log.error(
      'The web server could not start, so the dashboard and Spotify login are unavailable',
      {
        error: errorMessage(error),
      },
    );
    return undefined;
  });

  const remind = () => {
    try {
      spotifyReminders(
        store,
        engine.notices,
        clock.now(),
        config.publicUrl ? `${config.publicUrl}${START_PATH}` : undefined,
      );
    } catch (error) {
      log.error('Reminder check failed', { error });
    }
  };
  remind();
  const reminders = setInterval(remind, HOUR);
  reminders.unref();

  // When the run before this one was last alive, for Activity's report.
  recordStart(store, startedAt, lastBeatBefore(store, restored));
  const beat = () => store.setSetting(HEARTBEAT_KEY, String(clock.now()));
  beat();
  const heartbeat = setInterval(beat, 15_000);
  heartbeat.unref();
  // The nightly backup and old card cleanup (Phase 7).
  const housekeeping = new Housekeeping({
    store,
    dataDir: config.dataDir,
    timeZone: config.defaultTimeZone,
    now: () => clock.now(),
    log: log.child('housekeeping'),
    cards,
    notices: engine.notices,
  });
  const tidy = () => {
    try {
      housekeeping.run();
    } catch (error) {
      log.error('Housekeeping failed', { error: errorMessage(error) });
    }
  };
  tidy();
  const tidying = setInterval(tidy, 5 * MINUTE);
  tidying.unref();
  log.info('AK Notifier started', {
    version: VERSION,
    mode: config.discordMode,
  });

  return {
    engine,
    async stop() {
      clearInterval(heartbeat);
      clearInterval(tidying);
      clearInterval(reminders);
      await web?.close();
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
