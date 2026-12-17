import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createArtLoader } from '../src/core/art-loader.js';
import { CardMaker, SETTINGS } from '../src/core/cards.js';
import { HOUR } from '../src/core/clock.js';
import { BACKUP_SETTING } from '../src/core/housekeeping.js';
import { themeData } from '../src/core/custom-themes.js';
import { silentLogger } from '../src/core/logger.js';
import { channelDestination, dmDestination } from '../src/core/message.js';
import { newNonce } from '../src/core/notices.js';
import { SETTING_KEYS } from '../src/core/settings.js';
import { applyPendingRestore } from '../src/db/backup.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import { renderCard } from '../src/render/index.js';
import { THEMES } from '../src/render/themes.js';
import type {
  ActivityPage,
  Backups,
  Connections,
  FollowDetail,
  FollowListItem,
  Home,
  MessagePreview,
  RunReport,
  ServerSettings,
  Session,
  ThemeSummary,
} from '../src/web/api-types.js';
import { buildWeb } from '../src/web/server.js';
import { CHANNEL, createHarness, type Harness, OWNER } from './helpers.js';
import { APP_SECRET, PUBLIC_URL } from './phase3-helpers.js';

// The dashboard's API (PLAN.md section 8): who it opens for, the follow
// editor with inherited values, its live preview (the posted card, byte for
// byte), Send test, Activity's reasons and Resend, themes, settings, and
// backup and restore.

const LOGIN = 'owner@example.com';
const ORIGIN = new URL(PUBLIC_URL).origin;
const READ = { 'tailscale-user-login': LOGIN };
const WRITE = { ...READ, origin: ORIGIN };
const OTHER_CHANNEL = '300000000000000002';

let h: Harness;
let app: ReturnType<typeof buildWeb>;
let restarts = 0;
const made: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of made.splice(0).reverse()) await close();
});

/** A harness and a web server on it; real cards when `draw` is set. */
function setup(
  options: { draw?: boolean; databasePath?: string; appDir?: string } = {},
) {
  h = createHarness({
    ...(options.databasePath ? { databasePath: options.databasePath } : {}),
    ...(options.draw
      ? {
          cards: (dataDir: string) =>
            new CardMaker({
              dataDir,
              renderer: {
                render: (card) => renderCard(card),
                close: () => Promise.resolve(),
              },
              loadArt: createArtLoader(),
              log: silentLogger,
            }),
        }
      : {}),
  });
  restarts = 0;
  app = buildWeb({
    ownerLogin: LOGIN,
    publicUrl: PUBLIC_URL,
    appSecret: APP_SECRET,
    spotify: undefined,
    log: silentLogger,
    now: () => h.clock.now(),
    version: 'test',
    timeZone: 'UTC',
    ...(options.appDir ? { appDir: options.appDir } : {}),
    dashboard: {
      store: h.store,
      providers: h.providers,
      now: () => h.clock.now(),
      timeZone: 'UTC',
      ownerId: OWNER,
      version: 'test',
      startedAt: h.clock.now(),
      log: silentLogger,
      databasePath: options.databasePath ?? ':memory:',
      dataDir: h.dataDir,
      cards: h.cards,
      send: async (destination, message) => {
        await h.discord.send(destination, message, newNonce());
      },
      restart: () => restarts++,
    },
  });
  made.push(() => h.cleanup());
  made.push(() => app.close());
}

/** A folder of its own, removed after the test. */
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ak-dash-'));
  made.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function get<T>(url: string): Promise<T> {
  const answer = await app.inject({ url, headers: READ });
  expect(answer.statusCode, answer.body).toBe(200);
  return answer.json<T>();
}

async function send(
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
) {
  return app.inject({
    method,
    url,
    headers: WRITE,
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

/** A followed show with one episode out, its alert sent. */
async function followed(): Promise<number> {
  const followId = h.follow(CHANNEL, [OWNER]);
  await h.cycle();
  h.publish({ title: 'The Lantern Fleet' });
  await h.cycle();
  return followId;
}

describe('who the dashboard opens for', () => {
  it('refuses anyone but the owner, and changes without our Origin', async () => {
    setup();
    const followId = await followed();
    for (const headers of [
      {},
      { 'tailscale-user-login': 'friend@example.com' },
    ]) {
      const answer = await app.inject({ url: '/api/session', headers });
      expect(answer.statusCode).toBe(403);
      expect(answer.json()).toEqual({
        problems: [
          {
            message:
              'This page only opens for the owner, on their own devices, through Tailscale.',
          },
        ],
      });
    }
    const page = await app.inject({ url: '/follows', headers: {} });
    expect(page.statusCode).toBe(403);

    // A change from another site, or with no Origin, is refused.
    for (const origin of [undefined, 'https://evil.example']) {
      const answer = await app.inject({
        method: 'PATCH',
        url: `/api/follows/${followId}`,
        headers: { ...READ, ...(origin ? { origin } : {}) },
        payload: { theme: 'neon' },
      });
      expect(answer.statusCode).toBe(403);
    }
    expect(h.store.getFollow(followId)?.theme).toBeNull();
    const ok = await send('PATCH', `/api/follows/${followId}`, {
      theme: 'neon',
    });
    expect(ok.statusCode).toBe(200);
    expect(h.store.getFollow(followId)?.theme).toBe('neon');

    const headers = (await app.inject({ url: '/api/session', headers: READ }))
      .headers;
    expect(headers['content-security-policy']).toContain("script-src 'self'");
    expect(headers['content-security-policy']).toContain(
      "frame-ancestors 'none'",
    );
    expect(headers['cache-control']).toBe('no-store');
  });

  it('serves the built app for its pages, and nothing outside its folders', async () => {
    const dir = join(folder(), 'app');
    mkdirSync(join(dir, 'assets'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>AK</title>');
    writeFileSync(join(dir, 'assets', 'app-1234.js'), 'console.log(1)');
    // As app.ts gives it: a folder URL, with a slash at the end.
    setup({ appDir: `${dir}/` });
    for (const url of [
      '/',
      '/follows',
      '/follows/3',
      '/themes',
      '/activity',
      '/about',
    ]) {
      const answer = await app.inject({ url, headers: READ });
      expect(answer.statusCode, url).toBe(200);
      expect(answer.body).toContain('<title>AK</title>');
    }
    const script = await app.inject({
      url: '/assets/app-1234.js',
      headers: READ,
    });
    expect(script.headers['content-type']).toContain('text/javascript');
    expect(script.headers['cache-control']).toContain('immutable');
    for (const url of [
      '/assets/../index.html',
      '/assets/%2e%2e/%2e%2e/package.json',
      '/cards/../../etc/passwd',
      '/cards/abc.png',
      '/fonts/noto-sans-sc-latin-500-normal.woff',
      '/fonts/barlow-latin-900-normal.woff',
      '/nope',
    ]) {
      const answer = await app.inject({ url, headers: READ });
      expect(answer.statusCode, url).toBe(404);
    }
    const font = await app.inject({
      url: '/fonts/barlow-condensed-latin-700-normal.woff',
      headers: READ,
    });
    expect(font.statusCode).toBe(200);
    expect(font.headers['content-type']).toBe('font/woff');
  });
});

describe('the follow editor', () => {
  it('marks each value as inherited or changed, and resets it', async () => {
    setup();
    const followId = await followed();
    h.store.setSetting(SETTINGS.categoryTheme('shows'), 'manga');
    h.store.setSetting(SETTING_KEYS.cardSize, 'small');

    let detail = await get<FollowDetail>(`/api/follows/${followId}`);
    expect(detail.item).toMatchObject({
      title: 'Saltwater Kings',
      channel: { id: CHANNEL },
      people: [{ id: OWNER, mode: 'ping' }],
    });
    expect(detail.settings).toMatchObject({
      theme: null,
      cardSize: null,
      textTemplate: null,
      buttons: null,
      deliveryMode: 'instant',
    });
    expect(detail.inherited).toEqual({
      theme: { value: { id: 'manga', name: 'Manga' }, from: 'category' },
      cardSize: { value: 'small', from: 'server' },
      buttons: { value: ['link', 'ping', 'more'], from: 'default' },
      template: { value: null, from: 'default' },
    });

    const wrong = await send('PATCH', `/api/follows/${followId}`, {
      textTemplate: '{name}: {episod}',
      accent: 'teal',
    });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toEqual({
      problems: [
        {
          field: 'accent',
          message: 'teal isn’t a colour. Use one such as #FFB65C.',
        },
        {
          field: 'textTemplate',
          message: expect.stringMatching(
            /^\{episod\} isn’t a variable\. You can use \{name\}/,
          ) as string,
        },
      ],
    });

    const saved = await send('PATCH', `/api/follows/${followId}`, {
      theme: 'neon',
      textTemplate: 'New: {name} {season}x{episode}',
      accent: '#ff7a59',
      buttons: ['link'],
      deliveryMode: 'daily',
    });
    expect(saved.statusCode).toBe(200);
    detail = saved.json<FollowDetail>();
    expect(detail.settings).toMatchObject({
      theme: 'neon',
      textTemplate: 'New: {name} {season}x{episode}',
      accent: '#FF7A59',
      buttons: ['link'],
      deliveryMode: 'daily',
    });

    // Reset: back to what the category and server say.
    const reset = await send('PATCH', `/api/follows/${followId}`, {
      theme: null,
      textTemplate: null,
      buttons: null,
    });
    expect(reset.json<FollowDetail>().settings).toMatchObject({
      theme: null,
      textTemplate: null,
      buttons: null,
    });
  });

  it('previews exactly the card that posts, and Send test sends it', async () => {
    setup({ draw: true });
    const followId = h.follow(CHANNEL, [OWNER]);
    await h.cycle();
    h.publish({ title: 'The Lantern Fleet' });
    await h.check(); // The alert waits in the queue, not sent yet.

    const draft = {
      theme: 'minimal',
      cardSize: 'small',
      textTemplate: '{name} is back: {title}',
    };
    const answer = await send(
      'POST',
      `/api/follows/${followId}/preview`,
      draft,
    );
    expect(answer.statusCode, answer.body).toBe(200);
    const preview = answer.json<MessagePreview>();
    expect(preview.content).toBe(
      `Saltwater Kings is back: S2 E8: The Lantern Fleet <@${OWNER}>`,
    );
    expect(preview.card).toMatchObject({ width: 480, height: 252 });
    expect(preview.actions).toEqual(['Ping me for this', 'More']);
    // Not saved by a preview.
    expect(h.store.getFollow(followId)?.theme).toBeNull();

    const image = await app.inject({
      url: preview.card?.url ?? '',
      headers: READ,
    });
    expect(image.headers['content-type']).toBe('image/png');
    const previewed = image.rawPayload;

    // Send test: the same message, to the owner's DMs, pinging nobody.
    const test = await send('POST', `/api/follows/${followId}/test`, draft);
    expect(test.statusCode, test.body).toBe(200);
    const dm = h.discord.messagesTo(dmDestination(OWNER)).at(-1);
    expect(dm?.content).toBe(preview.content);
    expect(dm?.allowedUserIds).toEqual([]);
    expect(`/cards/${dm?.card?.file}`).toBe(preview.card?.url);

    // Save it, throw the drawn file away, and let the alert post: the bot
    // draws it again, and it is the same picture.
    await send('PATCH', `/api/follows/${followId}`, draft);
    const file = preview.card?.url.split('/').pop() ?? '';
    unlinkSync(join(h.dataDir, 'cards', file));
    await h.engine.worker.runOnce();
    const posted = h.discord.messagesTo(channelDestination(CHANNEL)).at(-1);
    expect(posted?.content).toBe(preview.content);
    expect(posted?.card?.file).toBe(file);
    expect(readFileSync(join(h.dataDir, 'cards', file)).equals(previewed)).toBe(
      true,
    );
  }, 60_000);

  it('says why there is nothing to preview yet', async () => {
    setup();
    const followId = h.follow(CHANNEL, [OWNER]);
    const answer = await send('POST', `/api/follows/${followId}/preview`, {});
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toEqual({
      problems: [
        {
          message:
            'Nothing to preview yet: the first check of Saltwater Kings hasn’t run.',
        },
      ],
    });
  });

  it('edits many follows at once', async () => {
    setup();
    const followId = await followed();
    const pause = await send('POST', '/api/follows/bulk', {
      ids: [followId],
      action: 'pause',
    });
    const list = pause.json<{ changed: number; follows: FollowListItem[] }>();
    expect(list.changed).toBe(1);
    expect(list.follows[0]?.pausedUntil).toBe(h.clock.now() + 7 * 24 * HOUR);
    await send('POST', '/api/follows/bulk', {
      ids: [followId],
      action: 'channel',
      value: OTHER_CHANNEL,
    });
    expect(h.store.getFollow(followId)?.channelId).toBe(OTHER_CHANNEL);
    const bad = await send('POST', '/api/follows/bulk', {
      ids: [followId],
      action: 'theme',
      value: 'gone',
    });
    expect(bad.statusCode).toBe(400);
    await send('POST', '/api/follows/bulk', {
      ids: [followId],
      action: 'remove',
    });
    expect(h.store.getFollow(followId)).toBeUndefined();
  });
});

describe('Activity', () => {
  it('gives every filtered or held alert its reason, and resends', async () => {
    setup();
    const followId = await followed();
    h.store.updateFollow(followId, { delayMinutes: 30 });
    h.publish({ title: 'The Drowned Bell' });
    await h.cycle();
    h.store.updateFollow(followId, {
      delayMinutes: 0,
      pausedUntil: h.clock.now() + HOUR,
    });
    h.publish({ title: 'Saltwater Rising' });
    await h.cycle();

    const page = await get<ActivityPage>('/api/activity');
    const byTitle = new Map(page.items.map((item) => [item.title, item]));
    expect(byTitle.get('Saltwater Rising')).toMatchObject({
      state: 'filtered',
      stateLabel: 'Filtered out',
      reason: expect.stringMatching(
        /^Not sent: the follow is paused until /,
      ) as string,
      where: `#channel ${CHANNEL.slice(-4)}`,
    });
    expect(byTitle.get('The Drowned Bell')).toMatchObject({
      state: 'held',
      reason: 'Held: this follow waits 30 minutes after a release',
    });
    expect(byTitle.get('The Lantern Fleet')).toMatchObject({
      state: 'sent',
      canResend: true,
    });
    for (const item of page.items) expect(item.reason).not.toBe('');

    const held = await get<ActivityPage>('/api/activity?state=held');
    expect(held.items.map((item) => item.title)).toEqual(['The Drowned Bell']);

    const sent = byTitle.get('The Lantern Fleet');
    const resend = await send('POST', `/api/activity/${sent?.id}/resend`);
    expect(resend.statusCode).toBe(200);
    await h.engine.worker.runOnce();
    const again = h.discord
      .messagesTo(channelDestination(CHANNEL))
      .filter((message) => message.content.includes('The Lantern Fleet'));
    expect(again).toHaveLength(2);
  });
});

describe('themes and settings', () => {
  it('saves a custom theme, refuses a clashing name, and draws its preview', async () => {
    setup({ draw: true });
    const data = { ...themeData(THEMES.neon), name: 'Harbour Night' };
    const created = await send('POST', '/api/themes', { data });
    expect(created.statusCode, created.body).toBe(200);
    const { id } = created.json<{ id: string }>();
    expect(id).toBe('c-harbour-night');
    const clash = await send('POST', '/api/themes', { data });
    expect(clash.statusCode).toBe(409);
    const builtIn = await send('POST', '/api/themes', { id: 'neon', data });
    expect(builtIn.statusCode).toBe(400);
    const broken = await send('POST', '/api/themes', {
      data: { ...data, colors: { ...data.colors, accent: 'red' } },
    });
    expect(broken.json()).toEqual({
      problems: [
        { message: 'colors accent: must be a colour such as #FFB65C' },
      ],
    });

    const preview = await send('POST', '/api/themes/preview', {
      data,
      category: 'shows',
    });
    expect(preview.json<{ card: { width: number } }>().card.width).toBe(1200);

    const themes = await get<ThemeSummary[]>('/api/themes');
    expect(themes.map((theme) => theme.id)).toEqual([
      'cinematic',
      'neon',
      'minimal',
      'manga',
      'c-harbour-night',
    ]);
    await send('PATCH', '/api/settings', { dashboardTheme: id });
    const session = await get<Session>('/api/session');
    expect(session.theme).toMatchObject({
      id,
      name: 'Harbour Night',
      scheme: 'dark',
    });

    expect((await send('DELETE', `/api/themes/${id}`)).statusCode).toBe(200);
    expect((await get<Session>('/api/session')).theme.id).toBe('cinematic');
  }, 60_000);

  it('changes server settings, checking each, and moves held digests', async () => {
    setup();
    const followId = await followed();
    h.store.updateFollow(followId, { deliveryMode: 'daily' });
    h.publish({ title: 'The Drowned Bell' });
    await h.cycle();

    const bad = await send('PATCH', '/api/settings', {
      template: 'Hi {nam}',
      followLimit: 0,
      digest: { daily: '25:00' },
    });
    expect(bad.statusCode).toBe(400);
    expect(
      bad
        .json<{ problems: { field: string }[] }>()
        .problems.map((p) => p.field),
    ).toEqual(['template', 'digest.daily', 'followLimit']);

    const saved = await send('PATCH', '/api/settings', {
      digest: { daily: '20:30' },
      followLimit: 10,
      pageWatches: 'owner',
      categories: { shows: { theme: 'neon', cardSize: 'none' } },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const settings = saved.json<ServerSettings>();
    expect(settings).toMatchObject({
      followLimit: 10,
      pageWatches: 'owner',
      digest: { daily: '20:30' },
    });
    expect(settings.categories.shows).toMatchObject({
      theme: 'neon',
      cardSize: 'none',
    });
    const page = await get<ActivityPage>('/api/activity?state=held');
    expect(page.items[0]?.reason).toBe(
      'Held for the daily digest, Tue, Dec 15, 8:30 PM',
    );
  });

  it('shows each service and today’s usage', async () => {
    setup();
    await followed();
    const connections = await get<Connections>('/api/connections');
    expect(connections.spotify).toMatchObject({
      configured: false,
      connected: false,
    });
    expect(connections.usage).toEqual([]);
  });
});

describe('the last 7 days on Activity', () => {
  it('reports what went out, and anything posted twice, with where', async () => {
    setup();
    await followed();
    const clean = await get<RunReport>('/api/report?days=7');
    expect(clean).toMatchObject({
      days: 7,
      ok: true,
      counts: { sent: 1, failed: 0 },
      repeats: [],
      missed: [],
    });
    expect((await get<RunReport>('/api/report?days=99')).days).toBe(30);

    // The source lists the same episode again under a new ID.
    h.publish({ title: 'The Lantern Fleet' });
    await h.cycle();
    const report = await get<RunReport>('/api/report');
    expect(report.ok).toBe(false);
    expect(report.repeats).toEqual([
      expect.objectContaining({
        title: 'Saltwater Kings: The Lantern Fleet',
        where: expect.stringMatching(/^#/) as unknown,
        times: 2,
        href: expect.stringMatching(/^\/follows\/\d+$/) as unknown,
      }),
    ]);
  });
});

describe('backup and restore', () => {
  it('downloads a copy, and swaps in a checked one at the next start', async () => {
    const path = join(folder(), 'live.db');
    setup({ databasePath: path });
    await followed();
    const backup = await app.inject({ url: '/api/backup', headers: READ });
    expect(backup.statusCode).toBe(200);
    expect(backup.headers['content-disposition']).toMatch(
      /^attachment; filename="ak-notifier-2026-12-15\.sqlite"$/,
    );
    const copy = backup.rawPayload;
    expect(copy.subarray(0, 15).toString('latin1')).toBe('SQLite format 3');

    const junk = await app.inject({
      method: 'POST',
      url: '/api/restore',
      headers: { ...WRITE, 'content-type': 'application/octet-stream' },
      payload: Buffer.from('not a database at all'),
    });
    expect(junk.statusCode).toBe(400);
    expect(junk.json()).toEqual({
      problems: [{ message: 'It isn’t a database file.' }],
    });

    // A change after the backup, which the restore takes away.
    h.store.setSetting('marker', 'after the backup');
    const restore = await app.inject({
      method: 'POST',
      url: '/api/restore',
      headers: { ...WRITE, 'content-type': 'application/octet-stream' },
      payload: copy,
    });
    expect(restore.statusCode, restore.body).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(restarts).toBe(1);
    expect(existsSync(`${path}.restore`)).toBe(true);

    // The restart: the bot stops, and the next start swaps the copy in.
    await app.close();
    h.store.db.close();
    const kept = applyPendingRestore(path, h.clock.now());
    expect(kept && existsSync(kept)).toBe(true);
    const restored = new Store(openDatabase(path));
    expect(restored.getSetting('marker')).toBeUndefined();
    expect(restored.listFollows()).toHaveLength(1);
    restored.db.close();
  });

  it('lists the nightly backups, makes one now, and downloads or restores one', async () => {
    const path = join(folder(), 'live.db');
    setup({ databasePath: path });
    await followed();
    expect(await get<Backups>('/api/backups')).toEqual({
      time: '3:30 AM',
      timeZone: 'UTC',
      keep: 14,
      last: null,
      files: [],
    });

    const now = await send('POST', '/api/backups');
    expect(now.statusCode, now.body).toBe(200);
    const name = 'ak-notifier-2026-12-15.sqlite';
    const list = now.json<Backups>();
    expect(list.files.map((file) => file.name)).toEqual([name]);
    expect(list.last).toEqual({ at: h.clock.now(), ok: true, name });

    // Downloading a fresh copy leaves the nightly one alone.
    const fresh = await app.inject({ url: '/api/backup', headers: READ });
    expect(fresh.statusCode).toBe(200);
    expect(readdirSync(join(h.dataDir, 'backups'))).toEqual([name]);

    const download = await app.inject({
      url: `/api/backups/${name}`,
      headers: READ,
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-disposition']).toBe(
      `attachment; filename="${name}"`,
    );
    expect(download.rawPayload.subarray(0, 15).toString('latin1')).toBe(
      'SQLite format 3',
    );
    // Only the nightly backups, by name: nothing else in the data folder.
    for (const other of [
      '..%2Flive.db',
      'live.db',
      '.ak-notifier-2026-12-15.sqlite.partial',
      'ak-notifier-2026-12-14.sqlite',
    ]) {
      const answer = await app.inject({
        url: `/api/backups/${other}`,
        headers: READ,
      });
      expect(answer.statusCode, other).toBe(404);
    }

    const restore = await send('POST', `/api/backups/${name}/restore`);
    expect(restore.statusCode, restore.body).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(restarts).toBe(1);
    expect(existsSync(`${path}.restore`)).toBe(true);
  });

  it('asks for attention on Home when a backup failed, or none is recent', async () => {
    setup({ databasePath: join(folder(), 'live.db') });
    const backupItems = async () =>
      (await get<Home>('/api/home')).attention.filter(
        (item) => item.kind === 'backup',
      );
    expect(await backupItems()).toEqual([]);

    h.store.setSettingJson(BACKUP_SETTING, {
      at: h.clock.now(),
      ok: false,
      error: 'the disk is full',
    });
    expect(await backupItems()).toEqual([
      {
        kind: 'backup',
        text: 'The last backup failed: the disk is full.',
        href: '/settings',
      },
    ]);

    // Fine since, but two nights went by with none made.
    h.store.deleteSetting(BACKUP_SETTING);
    h.clock.advance(49 * HOUR);
    expect(await backupItems()).toEqual([
      {
        kind: 'backup',
        text: 'There’s no backup yet. Nightly backups aren’t running.',
        href: '/settings',
      },
    ]);
  });
});
