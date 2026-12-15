import { DAY, MINUTE } from '../../core/clock.js';
import { decrypt, deriveKey, encrypt } from '../../core/secrets.js';
import type { Store } from '../../db/store.js';
import { type Fetch, HttpError, query, requestJson } from '../http.js';

// The owner's Spotify login (authorization code flow, PLAN.md section 5;
// developer.spotify.com, checked December 2026):
//
// - The refresh token is saved encrypted. Spotify may hand out a new one on
//   refresh; the old one then stops working, so the new one is saved.
// - The login lasts 180 days from when it was granted. Refreshing doesn't
//   extend it, so the grant date is saved for the reconnect reminders.
// - invalid_grant means the login has ended: the owner reconnects.
//   invalid_client means the app's ID or secret is wrong: the login is kept.

export const SPOTIFY = 'spotify';
export const ACCOUNTS = 'https://accounts.spotify.com';
export const API = 'https://api.spotify.com/v1';
/** Reads the owner's saved podcasts, for "Import my podcasts". */
export const SCOPES = 'user-library-read';
export const LOGIN_LIFETIME_MS = 180 * DAY;
export const CALLBACK_PATH = '/auth/spotify/callback';

export class SpotifyLoginNeeded extends Error {}
export class SpotifyAppRejected extends Error {}

export interface SpotifyAuthOptions {
  store: Store;
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  appSecret?: string | undefined;
  /** The private HTTPS address of the web server (PUBLIC_URL). */
  publicUrl?: string | undefined;
  fetch?: Fetch;
  now?: () => number;
}

interface TokenReply {
  access_token: string;
  token_type: string;
  scope?: string;
  expires_in: number;
  refresh_token?: string;
}

export class SpotifyAuth {
  private readonly options: SpotifyAuthOptions;
  private readonly fetch: Fetch;
  private readonly now: () => number;
  private access: { token: string; expiresAt: number } | undefined;

  constructor(options: SpotifyAuthOptions) {
    this.options = options;
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? (() => Date.now());
  }

  /** What is missing before anyone can log in, or undefined. */
  setupProblem(): string | undefined {
    const { clientId, clientSecret, appSecret, publicUrl } = this.options;
    const missing = [
      clientId ? undefined : 'SPOTIFY_CLIENT_ID',
      clientSecret ? undefined : 'SPOTIFY_CLIENT_SECRET',
      appSecret ? undefined : 'APP_SECRET',
      publicUrl ? undefined : 'PUBLIC_URL',
    ].filter((name) => name !== undefined);
    return missing.length
      ? `Spotify isn't set up yet: the owner adds ${missing.join(', ')} to .env (docs/SETUP.md).`
      : undefined;
  }

  redirectUri(): string {
    return `${(this.options.publicUrl ?? '').replace(/\/+$/, '')}${CALLBACK_PATH}`;
  }

  /** Where to send the owner to log in. `state` comes back to the callback. */
  authorizeUrl(state: string): string {
    return `${ACCOUNTS}/authorize?${query({
      client_id: this.options.clientId ?? '',
      response_type: 'code',
      redirect_uri: this.redirectUri(),
      scope: SCOPES,
      state,
      show_dialog: 'true',
    })}`;
  }

  /** The callback's code, swapped for a login that is then saved. */
  async connect(code: string): Promise<{ account: string; expiresAt: number }> {
    const reply = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri(),
    });
    if (!reply.refresh_token)
      throw new Error('Spotify did not send a refresh token.');
    const now = this.now();
    this.access = {
      token: reply.access_token,
      expiresAt: now + reply.expires_in * 1000,
    };
    const me = await requestJson<{ display_name?: string; id?: string }>(
      this.fetch,
      'Spotify',
      `${API}/me`,
      { headers: { Authorization: `Bearer ${reply.access_token}` } },
    ).catch(() => undefined);
    const account = me?.display_name ?? me?.id ?? 'your Spotify account';
    const expiresAt = now + LOGIN_LIFETIME_MS;
    this.options.store.saveConnection(
      {
        service: SPOTIFY,
        account,
        secret: encrypt(reply.refresh_token, this.key()),
        scope: reply.scope ?? SCOPES,
        grantedAt: now,
        expiresAt,
      },
      now,
    );
    return { account, expiresAt };
  }

  status():
    | { connected: false }
    | {
        connected: true;
        account: string | null;
        grantedAt: number;
        expiresAt: number;
      } {
    const connection = this.options.store.getConnection(SPOTIFY);
    if (!connection) return { connected: false };
    return {
      connected: true,
      account: connection.account,
      grantedAt: connection.grantedAt,
      expiresAt: connection.expiresAt,
    };
  }

  disconnect(): void {
    this.access = undefined;
    this.options.store.deleteConnection(SPOTIFY);
  }

  /** A working access token, refreshed when needed. */
  async accessToken(force = false): Promise<string> {
    const now = this.now();
    if (!force && this.access && this.access.expiresAt - MINUTE > now)
      return this.access.token;
    const problem = this.setupProblem();
    if (problem) throw new SpotifyLoginNeeded(problem);
    const connection = this.options.store.getConnection(SPOTIFY);
    if (!connection) {
      throw new SpotifyLoginNeeded(
        "Spotify isn't connected: the owner uses /setup, then Connect Spotify.",
      );
    }
    if (connection.expiresAt <= now) {
      throw new SpotifyLoginNeeded(
        'The Spotify login has expired (it lasts 6 months): the owner reconnects with /setup, then Connect Spotify.',
      );
    }
    let refreshToken: string;
    try {
      refreshToken = decrypt(connection.secret, this.key());
    } catch {
      throw new SpotifyLoginNeeded(
        "The saved Spotify login can't be read: APP_SECRET has changed. The owner reconnects with /setup, then Connect Spotify.",
      );
    }
    const reply = await this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
    this.access = {
      token: reply.access_token,
      expiresAt: now + reply.expires_in * 1000,
    };
    if (reply.refresh_token && reply.refresh_token !== refreshToken) {
      this.options.store.updateConnectionSecret(
        SPOTIFY,
        encrypt(reply.refresh_token, this.key()),
        now,
      );
    }
    return reply.access_token;
  }

  private async tokenRequest(
    form: Record<string, string>,
  ): Promise<TokenReply> {
    const { clientId, clientSecret } = this.options;
    try {
      return await requestJson<TokenReply>(
        this.fetch,
        'Spotify',
        `${ACCOUNTS}/api/token`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: `Basic ${Buffer.from(`${clientId ?? ''}:${clientSecret ?? ''}`).toString('base64')}`,
          },
          body: query(form),
        },
      );
    } catch (error) {
      const code = (error instanceof HttpError ? error.body : undefined) as
        { error?: unknown } | undefined;
      if (code?.error === 'invalid_grant') {
        throw new SpotifyLoginNeeded(
          'Spotify ended the login (it was revoked, or the 6 months are up): the owner reconnects with /setup, then Connect Spotify.',
        );
      }
      if (code?.error === 'invalid_client') {
        throw new SpotifyAppRejected(
          'Spotify turned down SPOTIFY_CLIENT_ID or SPOTIFY_CLIENT_SECRET. Check them in the Spotify Developer Dashboard, then run scripts/doctor.sh.',
        );
      }
      throw error;
    }
  }

  private key(): Buffer {
    return deriveKey(this.options.appSecret ?? '', 'spotify-token');
  }
}
