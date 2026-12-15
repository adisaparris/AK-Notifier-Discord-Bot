import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MINUTE } from '../src/core/clock.js';
import { loadConfig } from '../src/core/config.js';
import { silentLogger } from '../src/core/logger.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import { FixtureWeb } from '../src/providers/fixture-web.js';
import { SpotifyAuth } from '../src/providers/spotify/auth.js';
import { spotifyFixtures } from '../src/providers/spotify/fixtures.js';
import { escapeHtml } from '../src/web/page.js';
import { buildWeb, DEFAULT_WEB_HOST } from '../src/web/server.js';
import { APP_SECRET, PUBLIC_URL } from './phase3-helpers.js';

const LOGIN = 'owner@example.com';
const OWNER = { 'tailscale-user-login': LOGIN };

let now: number;
let store: Store;
let fixtures: ReturnType<typeof spotifyFixtures>;
let connected: string[];
let app: ReturnType<typeof buildWeb>;

beforeEach(() => {
  now = Date.parse('2026-12-15T18:00:00Z');
  store = new Store(openDatabase(':memory:'));
  const web = new FixtureWeb();
  fixtures = spotifyFixtures(web);
  connected = [];
  const auth = new SpotifyAuth({
    store,
    clientId: 'fixture-id',
    clientSecret: 'fixture-secret',
    appSecret: APP_SECRET,
    publicUrl: PUBLIC_URL,
    fetch: web.fetch,
    now: () => now,
  });
  app = buildWeb({
    ownerLogin: LOGIN,
    publicUrl: PUBLIC_URL,
    appSecret: APP_SECRET,
    spotify: auth,
    log: silentLogger,
    now: () => now,
    version: 'test',
    timeZone: 'America/Chicago',
    onSpotifyConnected: (account) => connected.push(account),
  });
});
afterEach(async () => {
  await app.close();
  store.db.close();
});

async function startLogin(): Promise<string> {
  const start = await app.inject({
    url: '/auth/spotify/start',
    headers: OWNER,
  });
  expect(start.statusCode).toBe(302);
  const location = new URL(String(start.headers.location));
  expect(location.origin).toBe('https://accounts.spotify.com');
  return location.searchParams.get('state') ?? '';
}

describe('the private web page', () => {
  it('opens only for the owner’s Tailscale login', async () => {
    expect((await app.inject({ url: '/' })).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          url: '/',
          headers: { 'tailscale-user-login': 'someone@example.com' },
        })
      ).statusCode,
    ).toBe(403);
    expect((await app.inject({ url: '/auth/spotify/start' })).statusCode).toBe(
      403,
    );
    const page = await app.inject({ url: '/', headers: OWNER });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Connect Spotify');
  });

  it('refuses everyone until OWNER_TAILSCALE_LOGIN is set', async () => {
    const closed = buildWeb({
      ownerLogin: undefined,
      publicUrl: PUBLIC_URL,
      appSecret: APP_SECRET,
      spotify: undefined,
      log: silentLogger,
      now: () => now,
      version: 'test',
      timeZone: 'UTC',
    });
    const page = await closed.inject({ url: '/', headers: OWNER });
    expect(page.statusCode).toBe(503);
    expect(page.body).toContain('OWNER_TAILSCALE_LOGIN');
    await closed.close();
  });

  it('checks the Origin of anything that changes something', async () => {
    const foreign = await app.inject({
      method: 'POST',
      url: '/',
      headers: { ...OWNER, origin: 'https://evil.example' },
    });
    expect(foreign.statusCode).toBe(403);
    const missing = await app.inject({
      method: 'POST',
      url: '/',
      headers: OWNER,
    });
    expect(missing.statusCode).toBe(403);
    const own = await app.inject({
      method: 'POST',
      url: '/',
      headers: { ...OWNER, origin: PUBLIC_URL },
    });
    // Past the check: there is just no such page.
    expect(own.statusCode).toBe(404);
  });

  it('sends headers that keep the login code private', async () => {
    const page = await app.inject({ url: '/', headers: OWNER });
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['x-frame-options']).toBe('DENY');
    expect(String(page.headers['content-security-policy'])).toContain(
      "default-src 'none'",
    );
    expect(escapeHtml('<b>"x"</b>')).toBe('&lt;b&gt;&quot;x&quot;&lt;/b&gt;');
  });
});

describe('the Spotify login', () => {
  it('connects, saves the login encrypted and tells the bot', async () => {
    const state = await startLogin();
    const back = await app.inject({
      url: `/auth/spotify/callback?code=fixture-code&state=${state}`,
      headers: OWNER,
    });
    expect(back.statusCode).toBe(200);
    expect(back.body).toContain('Spotify is connected');
    expect(back.body).toContain('June 13, 2027');
    expect(connected).toHaveLength(1);
    expect(store.getConnection('spotify')?.secret).toMatch(/^v1:/);
  });

  it('a state works once, for 10 minutes, and can’t be made up', async () => {
    const forged = await app.inject({
      url: '/auth/spotify/callback?code=x&state=abc.123.def',
      headers: OWNER,
    });
    expect(forged.statusCode).toBe(400);

    const state = await startLogin();
    const first = await app.inject({
      url: `/auth/spotify/callback?code=fixture-code&state=${state}`,
      headers: OWNER,
    });
    expect(first.statusCode).toBe(200);
    const replay = await app.inject({
      url: `/auth/spotify/callback?code=fixture-code&state=${state}`,
      headers: OWNER,
    });
    expect(replay.statusCode).toBe(400);

    const late = await startLogin();
    now += 11 * MINUTE;
    const expired = await app.inject({
      url: `/auth/spotify/callback?code=fixture-code&state=${late}`,
      headers: OWNER,
    });
    expect(expired.statusCode).toBe(400);
    expect(expired.body).toContain('expired');
  });

  it('says so when the owner says no, or Spotify rejects the app', async () => {
    const denied = await app.inject({
      url: `/auth/spotify/callback?error=access_denied&state=${await startLogin()}`,
      headers: OWNER,
    });
    expect(denied.statusCode).toBe(400);
    expect(denied.body).toContain('You chose not to allow it');

    fixtures.state.api = 'down';
    const down = await app.inject({
      url: `/auth/spotify/callback?code=fixture-code&state=${await startLogin()}`,
      headers: OWNER,
    });
    expect(down.statusCode).toBe(502);
    expect(store.getConnection('spotify')).toBeUndefined();
  });
});

describe('where it listens', () => {
  it('defaults to 127.0.0.1, and Docker publishes it on 127.0.0.1 only', () => {
    expect(DEFAULT_WEB_HOST).toBe('127.0.0.1');
    expect(loadConfig({ DISCORD_MODE: 'offline' }).webHost).toBe('127.0.0.1');
    const compose = readFileSync(
      new URL('../compose.yaml', import.meta.url),
      'utf8',
    );
    const ports = compose
      .split('\n')
      .filter(
        (line) => /^\s+- ['"]?[\d.$]/.test(line) && line.includes(':8420'),
      );
    expect(ports).toEqual(["      - '127.0.0.1:${WEB_PORT:-8420}:8420'"]);
    const settings = compose
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(settings).not.toMatch(/0\.0\.0\.0:/);
    expect(settings).not.toMatch(/funnel|network_mode:\s*host/i);
  });
});
