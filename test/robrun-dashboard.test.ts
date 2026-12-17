import { afterEach, describe, expect, it } from 'vitest';
import { HOUR } from '../src/core/clock.js';
import { silentLogger } from '../src/core/logger.js';
import { followServer } from '../src/core/robrun.js';
import { getProfile, SETTINGS } from '../src/providers/robrun/model.js';
import type { Connections, RobRunPage } from '../src/web/api-types.js';
import { buildWeb } from '../src/web/server.js';
import { APP_SECRET, PUBLIC_URL } from './phase3-helpers.js';
import {
  createRobRunTest,
  FRIEND,
  OWNER,
  ROBRUN_CHANNEL,
  type RobRunTest,
  START,
} from './robrun-helpers.js';

// PLAN-ROBRUN.md section 6: the dashboard's Rob Run page and MetaForge in
// Connections. The page reads what the checks saved and never calls MetaForge.

const LOGIN = 'owner@example.com';
const READ = { 'tailscale-user-login': LOGIN };
const WRITE = { ...READ, origin: new URL(PUBLIC_URL).origin };
const GAMES = '300000000000000031';

let test: RobRunTest | undefined;
let app: ReturnType<typeof buildWeb> | undefined;
afterEach(async () => {
  await app?.close();
  test?.cleanup();
  app = undefined;
  test = undefined;
});

function setup() {
  test = createRobRunTest();
  const t = test;
  app = buildWeb({
    ownerLogin: LOGIN,
    publicUrl: PUBLIC_URL,
    appSecret: APP_SECRET,
    spotify: undefined,
    log: silentLogger,
    now: () => t.clock.now(),
    version: 'test',
    timeZone: 'UTC',
    dashboard: {
      store: t.store,
      providers: [t.robrun.openings, t.robrun.server],
      now: () => t.clock.now(),
      timeZone: 'UTC',
      ownerId: OWNER,
      version: 'test',
      startedAt: t.clock.now(),
      log: silentLogger,
      databasePath: ':memory:',
      dataDir: t.dataDir,
      metaforge: t.robrun.client,
      robrunCycleHours: 168,
    },
  });
  return { t, web: app };
}

async function page(web: NonNullable<typeof app>): Promise<RobRunPage> {
  const answer = await web.inject({ url: '/api/robrun', headers: READ });
  expect(answer.statusCode).toBe(200);
  return answer.json<RobRunPage>();
}

describe('the dashboard’s Rob Run page', () => {
  it('shows followed servers with time left and the newest openings, without calling MetaForge', async () => {
    const { t, web } = setup();
    t.turnOn(OWNER);
    t.turnOn(FRIEND);
    await t.step();
    const startTs = START - 30 * HOUR;
    for (const userId of [OWNER, FRIEND])
      expect(
        followServer(
          t.store,
          {
            region: 'na',
            type: 'first-timers',
            id: 6330,
            startTs,
            name: 'Nuevo Cerro',
            userId,
            ownerId: OWNER,
          },
          t.clock.now(),
        ).ok,
      ).toBe(true);
    t.requests();

    const shown = await page(web);
    expect(t.requests()).toEqual([]);
    expect(shown.profile.on).toBe(true);
    expect(shown.channel?.id).toBe(ROBRUN_CHANNEL);
    expect(shown.peopleOn).toBe(2);
    expect(shown.types.map((type) => type.name)).toEqual([
      'Fresh Fish',
      'Seasoned',
    ]);
    expect(shown.servers).toHaveLength(1);
    const server = shown.servers[0]!;
    expect(server.title).toBe('US 6330 Nuevo Cerro');
    expect(server.type).toBe('Fresh Fish');
    expect(server.wipeAt).toBe(startTs + 168 * HOUR);
    expect(server.left).toBe('5 days 18 hours');
    expect(server.mine).toBe(true);
    expect(server.people).toHaveLength(2);
    expect(shown.openings.map((group) => group.label)).toEqual([
      'US Fresh Fish',
    ]);
    expect(shown.openings[0]!.newest.length).toBeGreaterThan(0);
    expect(shown.metaforge.link).toMatch(/^https:\/\/metaforge\.app\//);
  });

  it('saves the owner’s alerts, refusing values the panel doesn’t offer', async () => {
    const { t, web } = setup();
    const before = await page(web);
    const good = {
      ...before.profile,
      on: true,
      soon: true,
      types: ['first-timers', 'veterans'],
      regions: ['eu'],
      every: true,
      limitMinutes: 180,
      reminders: [360, 15],
    };
    const saved = await web.inject({
      method: 'PUT',
      url: '/api/robrun/profile',
      headers: WRITE,
      payload: good,
    });
    expect(saved.statusCode).toBe(200);
    expect(getProfile(t.store, OWNER)).toMatchObject({
      on: true,
      soon: true,
      regions: ['eu'],
      limitMinutes: 180,
      reminders: [360, 15],
    });
    // It follows what the settings want: two types in Europe.
    expect(
      t.store
        .listFollows()
        .map((follow) => t.store.getSource(follow.sourceId)?.externalId)
        .sort(),
    ).toEqual(['eu:first-timers', 'eu:veterans']);

    for (const [field, bad] of [
      ['limitMinutes', 7],
      ['reminders', [90]],
      ['types', ['nope']],
      ['regions', []],
    ] as const) {
      const refused = await web.inject({
        method: 'PUT',
        url: '/api/robrun/profile',
        headers: WRITE,
        payload: { ...good, [field]: bad },
      });
      expect(refused.statusCode, field).toBe(400);
      expect(
        refused.json<{ problems: { field?: string }[] }>().problems[0]?.field,
      ).toBe(field);
    }
    // A change needs our Origin, like every other change.
    const noOrigin = await web.inject({
      method: 'PUT',
      url: '/api/robrun/profile',
      headers: READ,
      payload: good,
    });
    expect(noOrigin.statusCode).toBe(403);
  });

  it('moves Rob Run to another channel and back to the games channel', async () => {
    const { t, web } = setup();
    t.store.setSetting('channel.games', GAMES);
    t.turnOn(OWNER);
    const moved = await web.inject({
      method: 'PUT',
      url: '/api/robrun/channel',
      headers: WRITE,
      payload: { channelId: GAMES },
    });
    expect(moved.statusCode).toBe(200);
    expect(t.store.listFollows().map((follow) => follow.channelId)).toEqual([
      GAMES,
    ]);
    const back = await web.inject({
      method: 'PUT',
      url: '/api/robrun/channel',
      headers: WRITE,
      payload: { channelId: null },
    });
    expect(back.json<RobRunPage>().channelIsGames).toBe(true);
    expect(t.store.getSetting(SETTINGS.channel)).toBeUndefined();
  });

  it('lets the owner stop following their own server', async () => {
    const { t, web } = setup();
    t.turnOn(OWNER);
    const followed = followServer(
      t.store,
      {
        region: 'na',
        type: 'first-timers',
        id: 6330,
        startTs: START - HOUR,
        name: 'Nuevo Cerro',
        userId: OWNER,
        ownerId: OWNER,
      },
      t.clock.now(),
    );
    if (!followed.ok) throw new Error(followed.reason);
    const stopped = await web.inject({
      method: 'DELETE',
      url: `/api/robrun/servers/${followed.follow.id}`,
      headers: WRITE,
    });
    expect(stopped.statusCode).toBe(200);
    expect(stopped.json<RobRunPage>().servers).toEqual([]);
  });
});

describe('MetaForge in Connections', () => {
  it('shows the last answer, requests today and the limit', async () => {
    const { t, web } = setup();
    const before = await web.inject({ url: '/api/connections', headers: READ });
    expect(before.json<Connections>().metaforge).toMatchObject({
      name: 'MetaForge',
      keySet: false,
      lastSuccessAt: null,
      perMinute: 10,
    });
    t.turnOn(OWNER);
    await t.step();
    const after = (
      await web.inject({ url: '/api/connections', headers: READ })
    ).json<Connections>().metaforge;
    expect(after?.lastSuccessAt).toBe(START);
    expect(t.store.getSettingJson<number>(SETTINGS.lastSuccess)).toBe(START);
  });
});
