import { randomUUID } from 'node:crypto';
import type { Store } from '../db/store.js';
import type { Clock } from './clock.js';
import { dmDestination, type MessageAction } from './message.js';

/** A Discord nonce: at most 25 characters, the same on every try of one delivery. */
export function newNonce(): string {
  return `ak${randomUUID().replaceAll('-', '').slice(0, 22)}`;
}

/**
 * Messages to the owner, such as "a source is failing". They go through the
 * same delivery queue as alerts, so they survive restarts and are retried.
 * Each key is sent at most once.
 */
export class Notices {
  private readonly store: Store;
  private readonly ownerId: string;
  private readonly clock: Clock;

  constructor(store: Store, ownerId: string, clock: Clock) {
    this.store = store;
    this.ownerId = ownerId;
    this.clock = clock;
  }

  notifyOwner(key: string, text: string, actions?: MessageAction[]): boolean {
    return this.notify(this.ownerId, key, text, actions);
  }

  /** A DM to anyone, such as a friend whose page watch was approved. */
  notify(
    userId: string,
    key: string,
    text: string,
    actions?: MessageAction[],
  ): boolean {
    return this.store.insertNotice(
      {
        key,
        destination: dmDestination(userId),
        text,
        nonce: newNonce(),
        ...(actions ? { actions } : {}),
      },
      this.clock.now(),
    );
  }
}
