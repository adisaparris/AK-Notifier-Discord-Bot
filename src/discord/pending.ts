import { randomBytes } from 'node:crypto';
import { MINUTE } from '../core/clock.js';

// What a menu needs to remember between one click and the next, such as the
// matches a search found. Kept in memory: a menu older than this, or one from
// before a restart, asks the person to run the command again.

export const PENDING_MS = 15 * MINUTE;
const MAX_ENTRIES = 500;

export class Pending<T> {
  private readonly entries = new Map<
    string,
    { userId: string; expires: number; value: T }
  >();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  /** Saves a value for one person and returns its token: 10 hex characters. */
  put(userId: string, value: T): string {
    this.prune();
    const token = randomBytes(5).toString('hex');
    this.entries.set(token, {
      userId,
      expires: this.now() + PENDING_MS,
      value,
    });
    return token;
  }

  /** The value, if it exists, hasn't expired and belongs to this person. */
  get(token: string, userId: string): T | undefined {
    const entry = this.entries.get(token);
    if (!entry || entry.userId !== userId) return undefined;
    if (entry.expires <= this.now()) {
      this.entries.delete(token);
      return undefined;
    }
    return entry.value;
  }

  delete(token: string): void {
    this.entries.delete(token);
  }

  private prune(): void {
    const now = this.now();
    for (const [token, entry] of this.entries) {
      if (entry.expires <= now) this.entries.delete(token);
    }
    while (this.entries.size >= MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
