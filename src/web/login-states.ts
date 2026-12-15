import { MINUTE } from '../core/clock.js';
import { deriveKey, randomSecret, sign, verify } from '../core/secrets.js';

// The OAuth "state" for the Spotify login: signed with APP_SECRET, good for
// 10 minutes and for one use, so a callback can't be forged or replayed.

export const STATE_LIFETIME_MS = 10 * MINUTE;
const MAX_OPEN = 20;

export class LoginStates {
  private readonly key: Buffer;
  private readonly now: () => number;
  /** Issued and not yet used, by nonce: when each expires. */
  private readonly open = new Map<string, number>();

  constructor(appSecret: string, now: () => number) {
    this.key = deriveKey(appSecret, 'oauth-state');
    this.now = now;
  }

  issue(): string {
    const now = this.now();
    for (const [nonce, expires] of this.open)
      if (expires <= now) this.open.delete(nonce);
    while (this.open.size >= MAX_OPEN) {
      const oldest = this.open.keys().next().value;
      if (oldest === undefined) break;
      this.open.delete(oldest);
    }
    const nonce = randomSecret(16);
    const expires = now + STATE_LIFETIME_MS;
    this.open.set(nonce, expires);
    const value = `${nonce}.${expires}`;
    return `${value}.${sign(value, this.key)}`;
  }

  /** True once for each state issued here, within its lifetime. */
  consume(state: string): boolean {
    const [nonce, expires, signature] = state.split('.');
    if (!nonce || !expires || !signature) return false;
    if (!verify(`${nonce}.${expires}`, signature, this.key)) return false;
    const known = this.open.get(nonce);
    this.open.delete(nonce);
    return (
      known !== undefined && known === Number(expires) && known > this.now()
    );
  }
}
