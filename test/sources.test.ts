import { describe, expect, it } from 'vitest';
import { DAY, HOUR, MINUTE } from '../src/core/clock.js';
import { silentLogger } from '../src/core/logger.js';
import { decrypt, deriveKey } from '../src/core/secrets.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import { FixtureWeb } from '../src/providers/fixture-web.js';
import {
  SpotifyAuth,
  SpotifyLoginNeeded,
} from '../src/providers/spotify/auth.js';
import {
  NIGHT_SIGNAL,
  spotifyFixtures,
} from '../src/providers/spotify/fixtures.js';
import {
  createSpotifyProvider,
  releaseTime,
  spotifyLink,
} from '../src/providers/spotify/index.js';
import {
  LANTERN_FIELDS,
  twitchFixtures,
} from '../src/providers/twitch/fixtures.js';
import {
  createTwitchProvider,
  streamLength,
  twitchLogin,
} from '../src/providers/twitch/index.js';
import type { CheckResult, Ctx, Provider } from '../src/providers/types.js';
import {
  durationSeconds,
  nextQuotaReset,
  parseYouTubeLink,
} from '../src/providers/youtube/api.js';
import {
  TINY_WORKSHOP,
  youtubeFixtures,
} from '../src/providers/youtube/fixtures.js';
import { createYouTubeProvider } from '../src/providers/youtube/index.js';
import { parseFeed } from '../src/providers/youtube/rss.js';
import { loadText } from '../src/providers/fixture-web.js';
import { APP_SECRET } from './phase3-helpers.js';

const START = Date.parse('2026-12-15T18:00:00Z');

/** Runs check() on one source again and again, keeping its state. */
function checker(provider: Provider, externalId: string, now: () => number) {
  let state: unknown = null;
  const calls: string[] = [];
  const ctx: Ctx = {
    now,
    log: silentLogger,
    dataDir: '/nonexistent',
    countApiCall: (service) => calls.push(service),
  };
  return {
    calls,
    async check(): Promise<CheckResult> {
      const result = await provider.check(
        [{ id: 1, externalId, title: 'Saved title', checkState: state }],
        ctx,
      );
      const [first] = result.results;
      if (first?.checkState !== undefined) state = first.checkState;
      return result;
    },
  };
}

const items = (result: CheckResult) => {
  const [first] = result.results;
  if (!first?.ok) throw new Error(first?.error ?? 'no result');
  return first.items;
};

describe('YouTube', () => {
  const setup = (options: { apiKey?: string } = { apiKey: 'fixture-key' }) => {
    let now = START;
    const web = new FixtureWeb();
    const fixtures = youtubeFixtures(web);
    const provider = createYouTubeProvider({
      apiKey: options.apiKey,
      fetch: web.fetch,
      now: () => now,
    });
    const run = checker(provider, TINY_WORKSHOP, () => now);
    return {
      web,
      fixtures,
      provider,
      run,
      advance: (ms: number) => (now += ms),
      now: () => now,
    };
  };

  it('understands channel, handle, video and Shorts links', () => {
    expect(
      parseYouTubeLink(`https://www.youtube.com/channel/${TINY_WORKSHOP}`),
    ).toEqual({ channelId: TINY_WORKSHOP });
    expect(parseYouTubeLink('youtube.com/@tinyworkshop/videos')).toEqual({
      handle: '@tinyworkshop',
    });
    expect(parseYouTubeLink('https://youtu.be/twVideo0011?t=4')).toEqual({
      videoId: 'twVideo0011',
    });
    expect(
      parseYouTubeLink('https://www.youtube.com/shorts/twVideo0012'),
    ).toEqual({ videoId: 'twVideo0012' });
    expect(parseYouTubeLink('Tiny Workshop')).toBeUndefined();
    expect(durationSeconds('PT1H2M3S')).toBe(3723);
  });

  it('finds a channel by @handle, link or name', async () => {
    const { provider, web } = setup();
    const [byHandle] = await provider.resolve('@tinyworkshop');
    expect(byHandle).toMatchObject({
      externalId: TINY_WORKSHOP,
      title: 'Tiny Workshop',
    });
    expect(byHandle?.subtitle).toMatch(/@tinyworkshop/);
    const byVideo = await provider.resolve('https://youtu.be/twVideo0011');
    expect(byVideo[0]?.externalId).toBe(TINY_WORKSHOP);
    web.calls.length = 0;
    const byName = await provider.resolve('tiny workshop');
    expect(byName.length).toBeGreaterThan(0);
    // A name costs one search and one lookup, never more.
    expect(web.calls.filter((url) => url.includes('/search?'))).toHaveLength(1);
  });

  it('without a key, follows channel links by RSS and explains the rest', async () => {
    const { provider } = setup({});
    const [found] = await provider.resolve(
      `https://www.youtube.com/channel/${TINY_WORKSHOP}`,
    );
    expect(found?.title).toBe('Tiny Workshop');
    await expect(provider.resolve('@tinyworkshop')).rejects.toThrow(
      /needs YOUTUBE_API_KEY/,
    );
  });

  it('tells videos, Shorts, live streams and premieres apart', async () => {
    const { fixtures, run, advance, now } = setup();
    expect(items(await run.check())).toHaveLength(10);

    fixtures.publish('twVideo0011', now());
    fixtures.publish('twVideo0012', now());
    fixtures.publish('twVideo0013', now());
    advance(5 * MINUTE);
    const fresh = items(await run.check()).filter((item) =>
      ['twVideo0011', 'twVideo0012', 'twVideo0013'].includes(item.externalId),
    );
    expect(
      Object.fromEntries(
        fresh.map((item) => [item.externalId, item.details?.type]),
      ),
    ).toEqual({
      twVideo0011: 'video',
      twVideo0012: 'short',
      // 2:10 long, and not in the channel's Shorts list: a video.
      twVideo0013: 'video',
    });

    // A premiere waiting to start is not news yet; it is when it starts.
    fixtures.publish('twPremi0015', now());
    advance(5 * MINUTE);
    const waiting = items(await run.check());
    expect(waiting.some((item) => item.externalId === 'twPremi0015')).toBe(
      false,
    );
    fixtures.state.live.twPremi0015 = 'live';
    advance(5 * MINUTE);
    const started = items(await run.check()).find(
      (item) => item.externalId === 'twPremi0015',
    );
    expect(started?.details?.type).toBe('premiere');
  });

  it('runs out of quota: RSS until midnight Pacific, then the API again', async () => {
    const { fixtures, run, advance, now, web } = setup();
    await run.check();
    fixtures.state.api = 'quota';
    fixtures.publish('twVideo0011', now());
    advance(5 * MINUTE);
    const result = await run.check();
    expect(items(result).some((i) => i.externalId === 'twVideo0011')).toBe(
      true,
    );
    expect(result.warning?.key).toBe('quota');

    // Paused: no API calls at all until the reset.
    web.calls.length = 0;
    advance(5 * MINUTE);
    await run.check();
    expect(web.callsTo('youtube.googleapis.com')).toHaveLength(0);
    expect(nextQuotaReset(START)).toBe(Date.parse('2026-12-16T08:00:00Z'));
  });

  it('a deleted channel is "not found", not a service outage', async () => {
    const { fixtures, run, web } = setup();
    await run.check();
    fixtures.state.rss = '404';
    // The saved error for a playlist that no longer exists.
    const result = await createYouTubeProvider({
      apiKey: 'fixture-key',
      fetch: (input, init) =>
        (input instanceof Request ? input.url : input.toString()).includes(
          'playlistItems',
        )
          ? Promise.resolve(
              new Response(
                loadText('youtube', 'error-playlist-not-found.json'),
                { status: 404 },
              ),
            )
          : web.fetch(input, init),
    }).check(
      [{ id: 1, externalId: TINY_WORKSHOP, title: 'x', checkState: null }],
      {
        now: () => START,
        log: silentLogger,
        dataDir: '/nonexistent',
        countApiCall: () => undefined,
      },
    );
    const [first] = result.results;
    expect(first?.ok).toBe(false);
    if (first && !first.ok) {
      expect(first.notFound).toBe(true);
      expect(first.scope).not.toBe('service');
    }
  });

  it('reads the RSS feed, with Shorts marked', () => {
    const { entries } = parseFeed(loadText('youtube', 'feed.xml'));
    expect(entries.length).toBeGreaterThan(5);
    expect(entries[0]).toMatchObject({
      videoId: expect.any(String) as unknown,
    });
    expect(entries.some((entry) => entry.short)).toBe(true);
  });

  it('filters by kind, length and words', () => {
    const { provider } = setup();
    const event = (type: string, seconds: number, title = 'A title') => ({
      id: 1,
      kind: 'upload',
      externalId: 'x',
      title,
      url: null,
      publishedAt: START,
      details: { type, durationSeconds: seconds },
    });
    expect(provider.accepts?.(event('video', 600), {})).toBeUndefined();
    expect(provider.accepts?.(event('short', 40), {})).toMatch(/Shorts/);
    expect(
      provider.accepts?.(event('short', 40), { shorts: true }),
    ).toBeUndefined();
    expect(provider.accepts?.(event('video', 120), { minMinutes: 5 })).toMatch(
      /shorter than 5 min/,
    );
    expect(
      provider.accepts?.(event('video', 600, 'Live Q&A'), {
        exclude: ['q&a'],
      }),
    ).toMatch(/excluded/);
  });
});

describe('Twitch', () => {
  const setup = () => {
    let now = START;
    const web = new FixtureWeb();
    const fixtures = twitchFixtures(web);
    const provider = createTwitchProvider({
      clientId: 'fixture-id',
      clientSecret: 'fixture-secret',
      fetch: web.fetch,
      now: () => now,
    });
    const run = checker(provider, LANTERN_FIELDS, () => now);
    const step = async (minutes = 1) => {
      now += minutes * MINUTE;
      return items(await run.check());
    };
    return { web, fixtures, provider, step, now: () => now };
  };

  it('finds a channel by link or by name', async () => {
    const { provider } = setup();
    expect(twitchLogin('https://www.twitch.tv/LanternFields/videos')).toBe(
      'lanternfields',
    );
    expect(twitchLogin('https://www.twitch.tv/directory')).toBeUndefined();
    const [byLink] = await provider.resolve(
      'https://www.twitch.tv/lanternfields',
    );
    expect(byLink?.externalId).toBe(LANTERN_FIELDS);
    const byName = await provider.resolve('lantern');
    expect(byName.length).toBeGreaterThan(0);
    expect(byName.length).toBeLessThanOrEqual(5);
  });

  it('live, a category change, and the end after 15 minutes away', async () => {
    const { fixtures, step, now } = setup();
    expect(await step()).toEqual([]);
    fixtures.goLive(LANTERN_FIELDS, now());
    const live = await step();
    expect(live.map((item) => item.kind)).toEqual(['live']);

    fixtures.goOffline(LANTERN_FIELDS);
    expect(await step(6)).toEqual([]);
    fixtures.goLive(LANTERN_FIELDS, now(), { id: '318845217999' });
    // Back within 15 minutes: the same stream, no second alert.
    expect((await step()).filter((item) => item.kind === 'live')).toHaveLength(
      0,
    );

    fixtures.goLive(LANTERN_FIELDS, now(), {
      id: '318845217999',
      game_id: '33214',
      game_name: 'Fortnite',
    });
    const changed = await step();
    expect(changed.find((item) => item.kind === 'category')?.title).toBe(
      'Fortnite',
    );

    fixtures.goOffline(LANTERN_FIELDS);
    expect(await step()).toEqual([]);
    const ended = (await step(15)).find((item) => item.kind === 'ended');
    expect(ended?.updates).toEqual({
      kind: 'live',
      externalId: live[0]?.externalId,
    });
    expect(streamLength(3 * HOUR + 12 * MINUTE)).toBe('3h 12m');
  });

  it('a rejected app is a service problem, with a warning', async () => {
    const { fixtures, provider } = setup();
    fixtures.state.api = 'key';
    const result = await provider.check(
      [{ id: 1, externalId: LANTERN_FIELDS, title: 'x', checkState: null }],
      {
        now: () => START,
        log: silentLogger,
        dataDir: '/nonexistent',
        countApiCall: () => undefined,
      },
    );
    const [first] = result.results;
    expect(first?.ok).toBe(false);
    if (first && !first.ok) expect(first.scope).toBe('service');
  });

  it('says what is missing without keys', () => {
    expect(createTwitchProvider({}).unavailable?.()).toMatch(
      /TWITCH_CLIENT_ID/,
    );
  });
});

describe('Spotify', () => {
  const setup = () => {
    let now = START;
    const web = new FixtureWeb();
    const fixtures = spotifyFixtures(web);
    const store = new Store(openDatabase(':memory:'));
    const auth = new SpotifyAuth({
      store,
      clientId: 'fixture-id',
      clientSecret: 'fixture-secret',
      appSecret: APP_SECRET,
      publicUrl: 'https://ak.example.ts.net:8443',
      fetch: web.fetch,
      now: () => now,
    });
    const provider = createSpotifyProvider({
      auth,
      store,
      fetch: web.fetch,
      now: () => now,
    });
    const run = checker(provider, NIGHT_SIGNAL, () => now);
    return {
      web,
      fixtures,
      store,
      auth,
      provider,
      run,
      advance: (ms: number) => (now += ms),
      now: () => now,
    };
  };

  it('needs setting up, then a login, before podcasts can be followed', async () => {
    const { auth, provider, store } = setup();
    expect(new SpotifyAuth({ store }).setupProblem()).toMatch(
      /SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, APP_SECRET, PUBLIC_URL/,
    );
    expect(provider.unavailable?.()).toMatch(/Connect Spotify|connect/i);

    const url = new URL(auth.authorizeUrl('a-state'));
    expect(url.origin).toBe('https://accounts.spotify.com');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://ak.example.ts.net:8443/auth/spotify/callback',
    );
    expect(url.searchParams.get('scope')).toBe('user-library-read');

    const { account, expiresAt } = await auth.connect('fixture-code');
    expect(account).toBeTruthy();
    expect(expiresAt).toBe(START + 180 * DAY);
    const saved = store.getConnection('spotify');
    // Saved encrypted, and readable only with APP_SECRET.
    expect(saved?.secret.startsWith('v1:')).toBe(true);
    expect(saved?.secret).not.toContain('fixture');
    expect(
      decrypt(saved?.secret ?? '', deriveKey(APP_SECRET, 'spotify-token')),
    ).toBeTruthy();
    expect(provider.unavailable?.()).toBeUndefined();
  });

  it('finds a show by link, lists saved shows, and sees a new episode', async () => {
    const { auth, provider, fixtures, run, advance, now } = setup();
    await auth.connect('fixture-code');
    expect(
      spotifyLink(`https://open.spotify.com/show/${NIGHT_SIGNAL}?si=x`),
    ).toEqual({ type: 'show', id: NIGHT_SIGNAL });
    const [show] = await provider.resolve(
      `https://open.spotify.com/show/${NIGHT_SIGNAL}`,
    );
    expect(show?.title).toBe('Night Signal');
    expect((await provider.savedShows()).length).toBeGreaterThan(0);

    const first = items(await run.check());
    expect(first.length).toBeGreaterThan(0);
    fixtures.publish(now());
    advance(MINUTE);
    const next = items(await run.check());
    const episode = next.find(
      (item) => !first.some((old) => old.externalId === item.externalId),
    );
    expect(episode?.title).toBe('The station that went quiet');
    // Spotify gives only the day: an episode out today counts as now.
    expect(episode?.publishedAt).toBe(now());
    expect(releaseTime('2026-12-14', 'day', now())).toBe(
      Date.parse('2026-12-15T00:00:00Z'),
    );
  });

  it('out of quota: waits as told, checks less often, and warns', async () => {
    const { auth, provider, fixtures, run } = setup();
    await auth.connect('fixture-code');
    await run.check();
    const before = provider.intervalMs(1);
    fixtures.state.api = 'quota';
    const result = await run.check();
    const [first] = result.results;
    expect(first?.ok).toBe(false);
    if (first && !first.ok) expect(first.scope).toBe('service');
    expect(result.warning?.text).toMatch(/quota/i);
    expect(provider.intervalMs(1)).toBe(before * 2);
  });

  it('a revoked login asks the owner to reconnect', async () => {
    const { auth, fixtures, run, advance } = setup();
    await auth.connect('fixture-code');
    advance(2 * HOUR);
    fixtures.state.login = 'revoked';
    await expect(auth.accessToken(true)).rejects.toBeInstanceOf(
      SpotifyLoginNeeded,
    );
    const result = await run.check();
    expect(result.warning?.text).toMatch(/Spotify/);
  });
});
