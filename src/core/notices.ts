import { randomUUID } from 'node:crypto';
import type { Store } from '../db/store.js';
import type { Clock } from './clock.js';
import { dmDestination } from './message.js';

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

  notifyOwner(key: string, text: string): boolean {
    return this.store.insertNotice(
      {
        key,
        destination: dmDestination(this.ownerId),
        text,
        nonce: newNonce(),
      },
      this.clock.now(),
    );
  }
}
