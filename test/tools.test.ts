import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runFakeCli } from '../src/cli/fake.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import { runDemo } from '../src/demo.js';
import { runDoctor } from '../src/doctor.js';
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
  it('runs the whole engine offline and every step passes', async () => {
    const { lines, write } = collect();
    const cardsOut = join(dataDir, 'cards-out');
    await runDemo(write, { renderer: new InlineRenderer(), cardsOut });
    const output = lines.join('\n');
    expect(output).toContain('Demo finished: every check passed.');
    expect(output.match(/✓/g)).toHaveLength(8);
    expect(output).toContain(
      '[card: New episode: Saltwater Kings. S2 E8: The Lantern Fleet.',
    );
  });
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
      /✓ Cards +working: a card takes up to 400 ms \(the first after a start, 900 ms\)/,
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
