import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { actionId, parseActionId } from '../src/core/actions.js';
import { LIST_ROWS } from '../src/core/cards.js';
import { DAY, ManualClock } from '../src/core/clock.js';
import { loadConfig } from '../src/core/config.js';
import { chooseProvider, findCandidates } from '../src/core/find.js';
import {
  canManage,
  followItem,
  moveFollow,
  SETTING,
  togglePause,
  togglePing,
  unfollowItem,
  withFilters,
  withToggles,
} from '../src/core/follows.js';
import { Notices } from '../src/core/notices.js';
import { spotifyReminders } from '../src/core/reminders.js';
import {
  decrypt,
  deriveKey,
  encrypt,
  sign,
  verify,
} from '../src/core/secrets.js';
import { openDatabase } from '../src/db/database.js';
import { MIGRATIONS } from '../src/db/migrations.js';
import { Store } from '../src/db/store.js';
import { Pending } from '../src/discord/pending.js';
import { parseWords } from '../src/providers/filters.js';
import { FixtureWeb } from '../src/providers/fixture-web.js';
import { youtubeFixtures } from '../src/providers/youtube/fixtures.js';
import { createYouTubeProvider } from '../src/providers/youtube/index.js';
import { createTwitchProvider } from '../src/providers/twitch/index.js';
import type { Candidate } from '../src/providers/types.js';
import { LIST_ROWS as RENDER_LIST_ROWS } from '../src/render/card.js';

const OWNER = '200000000000000001';
const ALICE = '200000000000000002';
const BOB = '200000000000000003';
const CHANNEL = '300000000000000001';
const OTHER = '300000000000000009';
const NOW = Date.parse('2026-12-15T18:00:00Z');

const youtube = createYouTubeProvider({ apiKey: 'unused' });
const twitch = createTwitchProvider({ clientId: 'a', clientSecret: 'b' });
const item = (n: number): Candidate => ({
  externalId: `UC${String(n).padStart(22, '0')}`,
  title: `Channel ${n}`,
});

function setup() {
  const store = new Store(openDatabase(':memory:'));
  const follow = (userId: string, n = 1, channelId = CHANNEL) =>
    followItem(
      store,
      {
        provider: youtube,
        candidate: item(n),
        channelId,
        userId,
        ownerId: OWNER,
      },
      NOW,
    );
  return { store, follow };
}

describe('following', () => {
  it('a second person joins the same follow, pinged, and is told so', () => {
    const { store, follow } = setup();
    const first = follow(ALICE);
    const second = follow(BOB);
    expect(first).toMatchObject({ ok: true, created: true, subscribed: true });
    expect(second).toMatchObject({
      ok: true,
      created: false,
      subscribed: true,
    });
    if (!first.ok || !second.ok) return;
    expect(second.followId).toBe(first.followId);
    expect(second.createdBy).toBe(ALICE);
    expect(
      store.subscribers(first.followId).map((s) => [s.userId, s.mode]),
    ).toEqual([
      [ALICE, 'ping'],
      [BOB, 'ping'],
    ]);
    // Following again changes nothing.
    expect(follow(BOB)).toMatchObject({ ok: true, subscribed: false });
  });

  it('allows 25 follows per person, and the owner any number', () => {
    const { follow, store } = setup();
    for (let n = 1; n <= 25; n++) expect(follow(ALICE, n).ok).toBe(true);
    const over = follow(ALICE, 26);
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.reason).toMatch(/already follow 25 things/);
    for (let n = 1; n <= 30; n++) expect(follow(OWNER, n).ok).toBe(true);
    store.setSetting(SETTING.followLimit, '30');
    expect(follow(ALICE, 26).ok).toBe(true);
  });

  it('"Ping me for this" adds and removes the person who pressed it', () => {
    const { store, follow } = setup();
    const made = follow(ALICE);
    if (!made.ok) throw new Error(made.reason);
    const input = { followId: made.followId, userId: BOB, ownerId: OWNER };
    expect(togglePing(store, input, NOW)).toEqual({ ok: true, pinged: true });
    expect(togglePing(store, input, NOW)).toEqual({ ok: true, pinged: false });
    expect(store.getSubscriber(made.followId, BOB)).toBeUndefined();
  });

  it('unfollowing removes the person; the last one out stops the posts', () => {
    const { store, follow } = setup();
    const made = follow(ALICE);
    follow(BOB);
    if (!made.ok) throw new Error(made.reason);
    expect(unfollowItem(store, made.followId, OWNER)).toEqual({
      attached: false,
    });
    expect(unfollowItem(store, made.followId, ALICE)).toEqual({
      attached: true,
      deleted: false,
    });
    expect(unfollowItem(store, made.followId, BOB)).toEqual({
      attached: true,
      deleted: true,
    });
    expect(store.getFollow(made.followId)).toBeUndefined();
  });

  it('pauses for a week, and resumes', () => {
    const { store, follow } = setup();
    const made = follow(ALICE);
    if (!made.ok) throw new Error(made.reason);
    expect(togglePause(store, made.followId, NOW).pausedUntil).toBe(
      NOW + 7 * DAY,
    );
    expect(togglePause(store, made.followId, NOW).pausedUntil).toBeNull();
  });

  it('moves to another channel, unless it already posts there', () => {
    const { store, follow } = setup();
    const here = follow(ALICE, 1, CHANNEL);
    const there = follow(ALICE, 1, OTHER);
    const lone = follow(ALICE, 2, CHANNEL);
    if (!here.ok || !there.ok || !lone.ok) throw new Error('not followed');
    const clash = moveFollow(store, here.followId, OTHER);
    expect(clash.ok).toBe(false);
    expect(moveFollow(store, lone.followId, OTHER)).toEqual({ ok: true });
    expect(store.getFollow(lone.followId)?.channelId).toBe(OTHER);
  });

  it('only the creator and the owner manage a follow', () => {
    expect(canManage({ createdBy: ALICE }, ALICE, OWNER)).toBe(true);
    expect(canManage({ createdBy: ALICE }, OWNER, OWNER)).toBe(true);
    expect(canManage({ createdBy: ALICE }, BOB, OWNER)).toBe(false);
  });

  it('changes filters within the source’s rules', () => {
    const toggled = withToggles(youtube, {}, ['videos', 'shorts']);
    expect(toggled).toMatchObject({
      videos: true,
      shorts: true,
      live: false,
      premieres: false,
    });
    expect(
      withFilters(youtube, toggled, { minMinutes: 10, exclude: ['asmr'] }),
    ).toMatchObject({ shorts: true, minMinutes: 10, exclude: ['asmr'] });
    expect(parseWords('trailer, Q&A\nlive ,, trailer')).toEqual([
      'trailer',
      'Q&A',
      'live',
    ]);
  });
});

describe('/follow: what was typed', () => {
  const followable = [youtube, twitch];

  it('recognizes a link with no type, and asks the type for a name', () => {
    expect(
      chooseProvider(followable, 'https://www.twitch.tv/lanternfields'),
    ).toMatchObject({ kind: 'provider', provider: { id: 'twitch' } });
    expect(chooseProvider(followable, '@tinyworkshop')).toMatchObject({
      kind: 'ask-type',
    });
    expect(
      chooseProvider(followable, 'tiny workshop', 'youtube'),
    ).toMatchObject({ kind: 'provider', provider: { id: 'youtube' } });
    expect(chooseProvider(followable, '   ')).toMatchObject({
      kind: 'problem',
    });
  });

  it('says when a source is not set up', () => {
    expect(
      chooseProvider([createTwitchProvider({})], 'x', 'twitch'),
    ).toMatchObject({
      kind: 'problem',
      text: expect.stringMatching(/TWITCH/) as unknown,
    });
  });

  it('follows a link straight away, and shows a name’s matches first', async () => {
    const web = new FixtureWeb();
    youtubeFixtures(web);
    const provider = createYouTubeProvider({
      apiKey: 'fixture-key',
      fetch: web.fetch,
    });
    expect(await findCandidates(provider, '@tinyworkshop')).toMatchObject({
      kind: 'found',
      exact: true,
    });
    const byName = await findCandidates(provider, 'tiny workshop');
    expect(byName).toMatchObject({ kind: 'found', exact: false });
    web.turnOff('youtube.googleapis.com');
    expect(await findCandidates(provider, 'anything')).toMatchObject({
      kind: 'problem',
      text: expect.stringMatching(/^Couldn’t search YouTube/) as unknown,
    });
  });

  it('button IDs round-trip and stay short', () => {
    const id = actionId('ping', 123456789012);
    expect(id.length).toBeLessThanOrEqual(100);
    expect(parseActionId(id)).toEqual({
      action: 'ping',
      followId: 123456789012,
    });
    expect(parseActionId('ak:delete:1')).toBeUndefined();
  });

  it('a menu’s memory belongs to one person and expires', () => {
    const clock = new ManualClock(NOW);
    const pending = new Pending<string>(() => clock.now());
    const token = pending.put(ALICE, 'matches');
    expect(pending.get(token, BOB)).toBeUndefined();
    expect(pending.get(token, ALICE)).toBe('matches');
    clock.advance(16 * 60_000);
    expect(pending.get(token, ALICE)).toBeUndefined();
  });
});

describe('secrets', () => {
  const key = deriveKey('x'.repeat(40), 'test');

  it('encrypts so a copy of the database alone is useless', () => {
    const sealed = encrypt('refresh-token', key);
    expect(sealed).not.toContain('refresh-token');
    expect(decrypt(sealed, key)).toBe('refresh-token');
    expect(() => decrypt(sealed, deriveKey('y'.repeat(40), 'test'))).toThrow();
    const tampered = `${sealed.slice(0, -2)}AA`;
    expect(() => decrypt(tampered, key)).toThrow();
    expect(() => deriveKey('short', 'test')).toThrow(/32 characters/);
  });

  it('signs and checks', () => {
    const signature = sign('state', key);
    expect(verify('state', signature, key)).toBe(true);
    expect(verify('other', signature, key)).toBe(false);
  });
});

describe('Spotify reconnect reminders', () => {
  it('DM 14 and 3 days before, and when it runs out: each once', () => {
    const store = new Store(openDatabase(':memory:'));
    const clock = new ManualClock(NOW);
    const notices = new Notices(store, OWNER, clock);
    const run = () => spotifyReminders(store, notices, clock.now(), undefined);
    const notes = () =>
      store.recentDeliveries(10).map((delivery) => delivery.noticeKey);

    run();
    expect(notes()).toEqual([]);
    store.saveConnection(
      {
        service: 'spotify',
        account: 'Owner',
        secret: 'v1:x',
        scope: null,
        grantedAt: NOW,
        expiresAt: NOW + 180 * DAY,
      },
      NOW,
    );
    clock.advance(160 * DAY);
    run();
    expect(notes()).toEqual([]);
    clock.advance(7 * DAY);
    run();
    run();
    expect(notes()).toEqual([`spotify-reminder:14:${NOW}`]);
    clock.advance(11 * DAY);
    run();
    expect(notes()).toHaveLength(2);
    clock.advance(3 * DAY);
    run();
    run();
    expect(notes()).toHaveLength(3);
    expect(notes()[0]).toBe(`spotify-expired:${NOW}`);
  });
});

describe('the database', () => {
  it('migration 2 keeps every delivery and its references', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(MIGRATIONS[0] ?? '');
    db.exec(
      `INSERT INTO deliveries (kind, notice_key, notice_text, destination, due_at, next_attempt_at, nonce, created_at)
       VALUES ('notice', 'k', 't', 'dm:1', 1, 1, 'n', 1)`,
    );
    db.exec(MIGRATIONS[1] ?? '');
    expect(db.prepare('SELECT kind, notice_key FROM deliveries').all()).toEqual(
      [{ kind: 'notice', notice_key: 'k' }],
    );
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    const sql = String(
      db
        .prepare("SELECT sql FROM sqlite_master WHERE name = 'deliveries'")
        .get()?.sql,
    );
    expect(sql).not.toContain('deliveries_v2');
    db.close();
  });

  it('the List card row count matches the renderer', () => {
    expect(LIST_ROWS).toBe(RENDER_LIST_ROWS);
  });
});

describe('Phase 3 settings', () => {
  it('reads the new keys, and never prints a value in an error', () => {
    const config = loadConfig({
      DISCORD_MODE: 'offline',
      PUBLIC_URL: 'https://ak.example.ts.net:8443/',
      APP_SECRET: 'z'.repeat(40),
      YOUTUBE_API_KEY: ' key ',
    });
    expect(config.publicUrl).toBe('https://ak.example.ts.net:8443');
    expect(config.youtubeApiKey).toBe('key');
    expect(config.webHost).toBe('127.0.0.1');
    expect(config.webPort).toBe(8420);

    const secret = 'too-short-secret-value';
    expect(() =>
      loadConfig({ DISCORD_MODE: 'offline', APP_SECRET: secret }),
    ).toThrow(/APP_SECRET: must be at least 32 characters/);
    try {
      loadConfig({ DISCORD_MODE: 'offline', APP_SECRET: secret });
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
    expect(() =>
      loadConfig({
        DISCORD_MODE: 'offline',
        PUBLIC_URL: 'http://plain.example',
      }),
    ).toThrow(/PUBLIC_URL: must be the https:\/\/ address/);
  });
});
