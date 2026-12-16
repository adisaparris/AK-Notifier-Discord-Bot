import type { DeliveryRow, Store } from '../db/store.js';
import type { Provider } from '../providers/types.js';
import type { CardMaker } from './cards.js';
import type { Clock } from './clock.js';
import { composeMessage } from './compose.js';
import { DeliveryWorker, type Sender } from './deliveries.js';
import type { Logger } from './logger.js';
import type { OutgoingMessage } from './message.js';
import { Notices } from './notices.js';
import { Scheduler } from './scheduler.js';

export interface EngineOptions {
  store: Store;
  providers: readonly Provider[];
  sender: Sender;
  clock: Clock;
  log: Logger;
  ownerId: string;
  dataDir: string;
  afterSend?: (delivery: DeliveryRow, message: OutgoingMessage) => void;
  jitter?: number;
  /** Draws alert cards. Without it, alerts are text only. */
  cards?: CardMaker;
  /** The server's time zone (DEFAULT_TIME_ZONE), for date-only releases. */
  timeZone?: string;
}

export interface Engine {
  store: Store;
  providers: ReadonlyMap<string, Provider>;
  notices: Notices;
  scheduler: Scheduler;
  worker: DeliveryWorker;
}

/** Sources -> Scheduler -> Events -> Rules -> Deliveries -> Discord (PLAN.md section 4). */
export function createEngine(options: EngineOptions): Engine {
  const providers = new Map(
    options.providers.map((provider) => [provider.id, provider]),
  );
  const notices = new Notices(options.store, options.ownerId, options.clock);
  const scheduler = new Scheduler({
    store: options.store,
    providers: options.providers,
    clock: options.clock,
    log: options.log.child('scheduler'),
    notices,
    dataDir: options.dataDir,
    ...(options.jitter === undefined ? {} : { jitter: options.jitter }),
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
  });
  const worker = new DeliveryWorker({
    store: options.store,
    sender: options.sender,
    clock: options.clock,
    log: options.log.child('delivery'),
    notices,
    buildMessage: (delivery) =>
      composeMessage(options.store, providers, delivery, options.cards, {
        now: options.clock.now(),
        ...(options.timeZone === undefined
          ? {}
          : { timeZone: options.timeZone }),
      }),
    ...(options.afterSend ? { afterSend: options.afterSend } : {}),
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
  });
  return { store: options.store, providers, notices, scheduler, worker };
}
