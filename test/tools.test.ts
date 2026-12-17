import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runFakeCli } from '../src/cli/fake.js';
import { BACKUP_SETTING, makeBackup } from '../src/core/housekeeping.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import { runDemo } from '../src/demo.js';
import { loadConfig } from '../src/core/config.js';
import { runDoctor } from '../src/doctor.js';
import { checkSourceSettings } from '../src/doctor-sources.js';
import { InlineRenderer } from '../src/render/inline.js';
import { HEARTBEAT_KEY } from '../src/heartbeat.js';

const TOKEN = 'FAKE_TOKEN_never_print_me_0123456789abcdef';
const GUILD = '100000000000000010';
const OWNER = '200000000000000001';
const CHANNEL = '300000000000000001';
const NOW = Date.parse('2026-12-15T12:00:00Z');

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'ak-tools-'));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

function collect() {
  const lines: string[] = [];
  return { lines, write: (line: string) => lines.push(line) };
}

describe('npm run demo', () => {
  // It draws about 20 cards: about 4 s here, and slower on CI's machines.
  it(
    'runs the whole engine offline and every step passes',
    { timeout: 60_000 },
    async () => {
      const { lines, write } = collect();
      const cardsOut = join(dataDir, 'cards-out');
      await runDemo(write, { renderer: new InlineRenderer(), cardsOut });
      const output = lines.join('\n');
      expect(output).toContain('Demo finished: every check passed.');
      expect(output.match(/✓/g)).toHaveLength(46);
      // Rob Run (PLAN-ROBRUN.md), on MetaForge's saved lists.
      for (const check of [
        '✓ the first check records the 25 servers listed and posts nothing',
        '✓ one message, pinging only the owner; the late listing is recorded quietly',
        '✓ the 1-hour reminder, then “wiped” once it closed; the follow is finished',
        '✓ under 10 requests a minute, and only for what someone switched on',
      ])
        expect(output).toContain(check);
      // Phase 7's done-when check: a restore onto a clean folder.
      for (const check of [
        '✓ one DM to the owner, and nothing posted again',
        '✓ each video once in #youtube and once in #catch-up: the bot picked up where it left off, with no repeats',
        '✓ nothing missed or posted twice',
      ])
        expect(output).toContain(check);
      // Phase 4's done-when checks, on fixtures.
      for (const check of [
        '✓ posted within 2 minutes of its listed air time',
        '✓ nothing posts at the old time',
        '✓ one alert for the 8 episodes, at the 8:00 AM drop time, with a List card',
        '✓ one alert for chapter 113',
      ])
        expect(output).toContain(check);
      // Phase 3's done-when checks, on fixtures.
      expect(output).toContain(
        '✓ the video: one message with its card, two pings',
      );
      expect(output).toContain('✓ RSS took over: the video still posted');
      expect(output).toContain(
        '✓ one DM to the owner when YouTube went down, one when it came back',
      );
      expect(output).toContain(
        '[card: New episode: Saltwater Kings. S2 E8: The Lantern Fleet.',
      );
    },
  );
});

/** Stands in for the render worker, which only exists once built. */
const quickCards = () => Promise.resolve({ first: 900, slowest: 400 });

describe('npm run doctor', () => {
  type Answer = { status: number; body?: unknown };
  function discord(answers: Record<string, Answer>) {
    const calls: { url: string; auth: string | null }[] = [];
    const fakeFetch = (input: string | URL, init?: RequestInit) => {
      const url = input.toString();
      calls.push({
        url,
        auth: new Headers(init?.headers).get('Authorization'),
      });
      const path = url.replace('https://discord.com/api/v10', '');
      const answer = answers[path] ?? { status: 404, body: { code: 10004 } };
      return Promise.resolve(
        new Response(JSON.stringify(answer.body ?? {}), {
          status: answer.status,
        }),
      );
    };
    return { calls, fetch: fakeFetch as unknown as typeof fetch };
  }

  const env = (extra: Record<string, string> = {}) => ({
    DATA_DIR: dataDir,
    DISCORD_TOKEN: TOKEN,
    DISCORD_GUILD_ID: GUILD,
    DISCORD_OWNER_ID: OWNER,
    ...extra,
  });

  const allGood = {
    '/users/@me': { status: 200, body: { username: 'AK Notifier' } },
    '/applications/@me': { status: 200, body: { bot_public: false } },
    [`/guilds/${GUILD}`]: { status: 200, body: { name: 'Homelab' } },
    [`/guilds/${GUILD}/members/${OWNER}`]: {
      status: 200,
      body: { user: { username: 'owner' } },
    },
  };

  it('reports every setting as working, and never prints the token', async () => {
    const { lines, write } = collect();
    const { calls, fetch } = discord(allGood);
    const code = await runDoctor({
      drawCards: quickCards,
      env: env(),
      fetch,
      write,
      now: NOW,
    });

    const output = lines.join('\n');
    expect(code).toBe(0);
    expect(output).toMatch(
      /✓ DISCORD_TOKEN +working: signed in as "AK Notifier"/,
    );
    expect(output).toMatch(
      /✓ DISCORD_GUILD_ID +working: the bot is in "Homelab"/,
    );
    expect(output).toMatch(
      /✓ DISCORD_OWNER_ID +working: "owner" is in the server/,
    );
    expect(output).toMatch(/✓ Public Bot +off/);
    expect(output).toContain('All good.');
    expect(output).not.toContain(TOKEN);
    expect(output).not.toContain(TOKEN.slice(0, 8));
    expect(calls.every((call) => call.auth === `Bot ${TOKEN}`)).toBe(true);
    expect(
      calls.every((call) =>
        call.url.startsWith('https://discord.com/api/v10/'),
      ),
    ).toBe(true);
  });

  it('says which key is missing, without calling Discord for it', async () => {
    const { lines, write } = collect();
    const { calls, fetch } = discord(allGood);
    const code = await runDoctor({
      drawCards: quickCards,
      env: { DATA_DIR: dataDir, DISCORD_GUILD_ID: GUILD },
      fetch,
      write,
    });
    const output = lines.join('\n');
    expect(code).toBe(1);
    expect(output).toMatch(/✗ DISCORD_TOKEN +missing/);
    expect(output).toMatch(/✗ DISCORD_OWNER_ID +missing/);
    expect(output).toMatch(/· DISCORD_GUILD_ID +not checked/);
    expect(calls).toEqual([]);
  });

  it('reports a rejected token, a server the bot is not in, and a wrong owner ID', async () => {
    const rejected = collect();
    expect(
      await runDoctor({
        drawCards: quickCards,
        env: env(),
        fetch: discord({ '/users/@me': { status: 401 } }).fetch,
        write: rejected.write,
      }),
    ).toBe(1);
    expect(rejected.lines.join('\n')).toMatch(
      /✗ DISCORD_TOKEN +rejected by Discord/,
    );
    expect(rejected.lines.join('\n')).not.toContain(TOKEN);

    const notInServer = collect();
    await runDoctor({
      drawCards: quickCards,
      env: env(),
      fetch: discord({ '/users/@me': allGood['/users/@me'] }).fetch,
      write: notInServer.write,
    });
    expect(notInServer.lines.join('\n')).toMatch(
      /✗ DISCORD_GUILD_ID +rejected: the bot is not in this server/,
    );

    const wrongOwner = collect();
    const noMember = Object.fromEntries(
      Object.entries(allGood).filter(([path]) => !path.includes('/members/')),
    );
    await runDoctor({
      drawCards: quickCards,
      env: env(),
      fetch: discord(noMember).fetch,
      write: wrongOwner.write,
    });
    expect(wrongOwner.lines.join('\n')).toMatch(
      /✗ DISCORD_OWNER_ID +rejected: nobody/,
    );
  });

  it('warns when the bot is public, and when Discord cannot be reached', async () => {
    const publicBot = collect();
    await runDoctor({
      drawCards: quickCards,
      env: env(),
      fetch: discord({
        ...allGood,
        '/applications/@me': { status: 200, body: { bot_public: true } },
      }).fetch,
      write: publicBot.write,
    });
    expect(publicBot.lines.join('\n')).toMatch(/! Public Bot +on/);

    const offline = collect();
    const code = await runDoctor({
      drawCards: quickCards,
      env: env(),
      fetch: () =>
        Promise.reject(new Error('getaddrinfo ENOTFOUND discord.com')),
      write: offline.write,
    });
    expect(code).toBe(1);
    expect(offline.lines.join('\n')).toMatch(
      /✗ DISCORD_TOKEN +could not reach Discord/,
    );
  });

  it('checks the database and whether the bot is running', async () => {
    const store = new Store(openDatabase(join(dataDir, 'ak-notifier.db')));
    store.setSetting(HEARTBEAT_KEY, String(NOW - 5000));
    store.db.close();
    const { lines, write } = collect();
    const code = await runDoctor({
      drawCards: quickCards,
      env: { DATA_DIR: dataDir, DISCORD_MODE: 'offline' },
      write,
      now: NOW,
    });
    const output = lines.join('\n');
    expect(code).toBe(0);
    expect(output).toMatch(/· Discord +not used/);
    expect(output).toMatch(/✓ Database +schema \d+, up to date/);
    expect(output).toMatch(/✓ Bot +running: last heartbeat 5 s ago/);
    expect(output).toMatch(
      /· Backups +none yet: the bot makes one every night at 3:30 AM/,
    );
    expect(output).toMatch(
      /✓ Cards +working: a card takes up to 400 ms \(the first after a start, 900 ms\)/,
    );
  });

  it('says how the nightly backups are doing', async () => {
    const store = new Store(openDatabase(join(dataDir, 'ak-notifier.db')));
    makeBackup(store, dataDir, NOW, 'UTC');
    const env = { DATA_DIR: dataDir, DISCORD_MODE: 'offline' };
    const run = async (now: number) => {
      const { lines, write } = collect();
      await runDoctor({ drawCards: quickCards, env, write, now });
      return lines.join('\n');
    };
    const date = new Date(NOW).toISOString().slice(0, 10);
    expect(await run(NOW)).toMatch(
      new RegExp(`✓ Backups +newest from ${date}, 1 kept in data/backups`),
    );
    store.setSettingJson(BACKUP_SETTING, {
      at: NOW,
      ok: false,
      error: 'the disk is full',
    });
    store.db.close();
    expect(await run(NOW)).toMatch(
      /! Backups +the last one failed: the disk is full\. Run scripts\/backup\.sh to try now/,
    );
  });

  it('says when cards are slow or cannot be drawn', async () => {
    const env = { DATA_DIR: dataDir, DISCORD_MODE: 'offline' };
    const slow = collect();
    expect(
      await runDoctor({
        env,
        write: slow.write,
        drawCards: () => Promise.resolve({ first: 4000, slowest: 2500 }),
      }),
    ).toBe(0);
    expect(slow.lines.join('\n')).toMatch(
      /! Cards +slow: a card took 2500 ms, over the 2 s target/,
    );

    const broken = collect();
    expect(
      await runDoctor({
        env,
        write: broken.write,
        drawCards: () => Promise.reject(new Error('no fonts')),
      }),
    ).toBe(1);
    expect(broken.lines.join('\n')).toMatch(
      /✗ Cards +could not draw a test card: no fonts/,
    );
  });
});

describe('npm run doctor: the source keys', () => {
  const KEYS = {
    YOUTUBE_API_KEY: 'FAKE_youtube_key_never_print_0123',
    TWITCH_CLIENT_ID: 'FAKE_twitch_id_never_print_0123',
    TWITCH_CLIENT_SECRET: 'FAKE_twitch_secret_never_print_0123',
    SPOTIFY_CLIENT_ID: 'FAKE_spotify_id_never_print_0123',
    SPOTIFY_CLIENT_SECRET: 'FAKE_spotify_secret_never_print_0123',
    PUBLIC_URL: 'https://ak.example.ts.net:8443',
    OWNER_TAILSCALE_LOGIN: 'owner@example.com',
    APP_SECRET: 'FAKE_app_secret_never_print_0123456789abcdef',
    TMDB_API_KEY: 'FAKE_tmdb_key_never_print_0123',
    ITAD_API_KEY: 'FAKE_itad_key_never_print_0123',
  };

  async function check(
    env: Record<string, string>,
    answer: (url: string) => { status: number; body?: unknown },
  ) {
    const urls: string[] = [];
    const fakeFetch = (input: string | URL) => {
      const url = input.toString();
      urls.push(url);
      const { status, body } = answer(url);
      return Promise.resolve(
        new Response(JSON.stringify(body ?? {}), { status }),
      );
    };
    const lines: string[] = [];
    await checkSourceSettings(
      loadConfig({ DISCORD_MODE: 'offline', ...env }),
      fakeFetch as unknown as typeof fetch,
      (status, name, text) => lines.push(`${status} ${name}: ${text}`),
    );
    return { urls, output: lines.join('\n') };
  }

  it('says working for good keys, and never prints a key', async () => {
    const { urls, output } = await check(KEYS, () => ({
      status: 200,
      body: { access_token: 'x', expires_in: 3600, items: [] },
    }));
    expect(output).toContain('ok YOUTUBE_API_KEY: working');
    expect(output).toContain('ok TWITCH_CLIENT_ID: working, with the secret');
    expect(output).toContain('ok SPOTIFY_CLIENT_ID: working, with the secret');
    expect(output).toContain('ok TMDB_API_KEY: working');
    expect(output).toContain('ok ITAD_API_KEY: working');
    expect(output).toContain('ok MANGA_LANGUAGES: en');
    expect(output).toContain(
      "Spotify's Redirect URI: https://ak.example.ts.net:8443/auth/spotify/callback",
    );
    expect(output).toContain('ok OWNER_TAILSCALE_LOGIN: set');
    expect(output).toContain('ok APP_SECRET: set (not shown)');
    for (const [name, value] of Object.entries(KEYS)) {
      if (name === 'PUBLIC_URL') continue;
      expect(output).not.toContain(value);
    }
    expect(urls.map((url) => new URL(url).host)).toEqual([
      'youtube.googleapis.com',
      'id.twitch.tv',
      'accounts.spotify.com',
      'api.themoviedb.org',
      'api.isthereanydeal.com',
    ]);
  });

  it('says rejected for bad keys, and when the YouTube quota is used up', async () => {
    const { output } = await check(KEYS, (url) =>
      url.includes('googleapis')
        ? {
            status: 400,
            body: { error: { errors: [{ reason: 'keyInvalid' }] } },
          }
        : { status: 401, body: { error: 'invalid_client' } },
    );
    expect(output).toMatch(/fail YOUTUBE_API_KEY: rejected/);
    expect(output).toMatch(/fail TWITCH_CLIENT_ID: rejected/);
    expect(output).toMatch(/fail SPOTIFY_CLIENT_ID: rejected/);
    expect(output).toMatch(/fail TMDB_API_KEY: rejected/);
    expect(output).toMatch(/fail ITAD_API_KEY: rejected/);

    const quota = await check(
      { YOUTUBE_API_KEY: KEYS.YOUTUBE_API_KEY },
      () => ({
        status: 403,
        body: { error: { errors: [{ reason: 'quotaExceeded' }] } },
      }),
    );
    expect(quota.output).toMatch(/warn YOUTUBE_API_KEY: accepted, but/);
  });

  it('missing source keys are information, not failures', async () => {
    const { urls, output } = await check({}, () => ({ status: 500 }));
    expect(urls).toEqual([]);
    expect(output).not.toMatch(/^fail/m);
    expect(output).toMatch(/info YOUTUBE_API_KEY: not set/);
    expect(output).toMatch(/info TMDB_API_KEY: not set: movies/);
    expect(output).toMatch(/warn APP_SECRET: missing/);

    const half = await check(
      { TWITCH_CLIENT_ID: 'x', PUBLIC_URL: KEYS.PUBLIC_URL },
      () => ({ status: 500 }),
    );
    expect(half.output).toMatch(/fail TWITCH_CLIENT_SECRET: missing/);
    expect(half.output).toMatch(/fail OWNER_TAILSCALE_LOGIN: missing/);
  });
});

describe('npm run doctor: MetaForge', () => {
  const KEY = 'FAKE_metaforge_key_never_print_0123';
  const saved = JSON.parse(
    readFileSync('fixtures/robrun/servers-na-first-timers.json', 'utf8'),
  ) as { region: Record<string, unknown>; maintenance?: unknown };

  async function check(body: unknown) {
    const seen: { url: string; key: string | null }[] = [];
    const fakeFetch = (input: string | URL, init?: RequestInit) => {
      seen.push({
        url: input.toString(),
        key: new Headers(init?.headers).get('x-api-key'),
      });
      return Promise.resolve(
        new Response(JSON.stringify(body), { status: 200 }),
      );
    };
    const lines: string[] = [];
    await checkSourceSettings(
      loadConfig({ DISCORD_MODE: 'offline', METAFORGE_API_KEY: KEY }),
      fakeFetch as unknown as typeof fetch,
      (status, name, text) => lines.push(`${status} ${name}: ${text}`),
    );
    return { seen, output: lines.join('\n') };
  }

  it('with a key, makes one request that sends it, and says MetaForge answers', async () => {
    const { seen, output } = await check(saved);
    expect(seen).toHaveLength(1);
    expect(new URL(seen[0]!.url).host).toBe('metaforge.app');
    expect(seen[0]!.key).toBe(KEY);
    expect(output).toMatch(/ok METAFORGE_API_KEY: MetaForge answers/);
    expect(output).not.toContain(KEY);
  });

  it('warns when closed servers or maintenance are missing, and fails on a new shape', async () => {
    const { region } = saved;
    const bare = {
      ...saved,
      region: { ...region, closed: undefined },
      maintenance: undefined,
    };
    const { output } = await check(bare);
    expect(output).toMatch(
      /warn METAFORGE_API_KEY: MetaForge answers, without closed servers or maintenance/,
    );
    const changed = await check({ servers: 'not a list' });
    expect(changed.output).toMatch(/fail METAFORGE_API_KEY: /);
  });
});

describe('scripts/fake.sh', () => {
  const env = () => ({ DATA_DIR: dataDir, DISCORD_OWNER_ID: OWNER });
  const run = (...args: string[]) => {
    const { lines, write } = collect();
    const code = runFakeCli(args, env(), write, NOW);
    return { code, output: lines.join('\n') };
  };

  it('follows the test show in a channel, optionally pinging the owner', () => {
    const followed = run('follow', CHANNEL, '--ping-me');
    expect(followed.code).toBe(0);
    expect(followed.output).toContain('Following Saltwater Kings in channel');
    expect(followed.output).toContain('It already has 15 episodes');

    const store = new Store(openDatabase(join(dataDir, 'ak-notifier.db')));
    const [follow] = store.listFollows();
    expect(follow?.channelId).toBe(CHANNEL);
    expect(store.subscribers(follow?.followId ?? 0)).toMatchObject([
      { userId: OWNER, mode: 'ping' },
    ]);
    store.db.close();

    expect(run('follow', CHANNEL).output).toContain('already followed');
    expect(run('show').output).toContain('Saltwater Kings in channel');
    expect(run('unfollow', CHANNEL).output).toContain('Stopped following');
  });

  it('rejects a channel that is not an ID', () => {
    expect(run('follow', '#shows').code).toBe(2);
  });

  it('publishes the next episode, with the crash flag when asked', () => {
    const published = run(
      'publish',
      '--title',
      '@everyone look',
      '--crash-after-send',
    );
    expect(published.code).toBe(0);
    expect(published.output).toContain('S2 E8: @everyone look');
    expect(published.output).toContain('exactly one message');
    expect(run('publish').output).toContain('S2 E9');
  });

  it('makes the next checks fail', () => {
    expect(run('fail', '3').output).toContain('The next 3 checks');
    expect(run('fail', 'lots').code).toBe(2);
  });

  it('prints help for no command, and refuses unknown ones', () => {
    expect(run().code).toBe(2);
    expect(run('explode').code).toBe(2);
  });
});
