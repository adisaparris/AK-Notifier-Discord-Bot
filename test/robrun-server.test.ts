import { afterEach, describe, expect, it } from 'vitest';
import { HOUR, MINUTE } from '../src/core/clock.js';
import { followServer, type ServerKey } from '../src/core/robrun.js';
import { searchServers } from '../src/providers/robrun/search.js';
import {
  createRobRunTest,
  FRIEND,
  OWNER,
  ROBRUN_CHANNEL,
  type RobRunTest,
  START,
} from './robrun-helpers.js';

// PLAN-ROBRUN.md section 8, step 3: following your own server.

let test: RobRunTest | undefined;
afterEach(() => {
  test?.cleanup();
  test = undefined;
});

const channel = `channel:${ROBRUN_CHANNEL}`;
const CYCLE = 168 * HOUR;

/** A server that wipes `hoursLeft` hours from now, followed by `users`. */
function withServer(
  hoursLeft: number,
  users: string[] = [OWNER],
  options: Parameters<typeof createRobRunTest>[0] = {},
) {
  test = createRobRunTest(options);
  const t = test;
  const key: ServerKey = {
    region: 'na',
    type: 'first-timers',
    id: 6330,
    startTs: START + hoursLeft * HOUR - CYCLE,
  };
  t.world.open('na', 'first-timers', {
    id: 6330,
    name: 'Nuevo Cerro',
    startTs: key.startTs,
  });
  let followId = 0;
  for (const userId of users) {
    t.turnOn(userId);
    const followed = followServer(
      t.store,
      { ...key, name: 'Nuevo Cerro', userId, ownerId: OWNER },
      t.clock.now(),
    );
    if (!followed.ok) throw new Error(followed.reason);
    followId = followed.follow.id;
  }
  return { t, key, wipe: key.startTs + CYCLE, followId };
}

const texts = (t: RobRunTest) =>
  t
    .fresh()
    .filter((message) => message.destination === channel)
    .map((message) => message.content);

describe('/robrun server', () => {
  it('finds the same server from US-0 6330, us-0 6330 and 6330', async () => {
    test = createRobRunTest();
    const t = test;
    t.world.open('na', 'first-timers', { id: 6330, name: 'Nuevo Cerro' });
    for (const input of ['US-0 6330', 'us-0 6330', '6330', 'NA 6330']) {
      const found = await searchServers(t.robrun.client, t.store, input, {
        cycleHours: 168,
      });
      expect(found.ok).toBe(true);
      if (!found.ok) continue;
      expect(found.byId).toBe(true);
      expect(
        found.servers.filter((server) => server.region === 'na'),
      ).toMatchObject([
        { id: 6330, name: 'Nuevo Cerro', type: 'first-timers' },
      ]);
    }
    // One request per region and type: the region given halves it.
    t.requests();
    await searchServers(t.robrun.client, t.store, 'us-0 6330', {
      cycleHours: 168,
    });
    expect(t.requests()).toHaveLength(2);
    await searchServers(t.robrun.client, t.store, '6330', { cycleHours: 168 });
    expect(t.requests()).toHaveLength(4);
  });

  it('never follows a name alone: it lists every match', async () => {
    test = createRobRunTest();
    const found = await searchServers(
      test.robrun.client,
      test.store,
      'silver',
      { cycleHours: 168 },
    );
    expect(found.ok && found.byId).toBe(false);
    expect(found.ok && found.servers.length).toBeGreaterThan(1);
  });
});

describe('My server', () => {
  it('25 hours before the wipe: the 24h reminder, the 1h reminder and the wipe, once each', async () => {
    const { t, wipe } = withServer(25);
    await t.runUntil(wipe - 10 * MINUTE);
    t.world.close('na', 'first-timers', 6330);
    await t.runUntil(wipe + 30 * MINUTE);
    expect(texts(t)).toEqual([
      `Your server wipes in 24 hours: US 6330 Nuevo Cerro <@${OWNER}>`,
      `Your server wipes in 1 hour: US 6330 Nuevo Cerro <@${OWNER}>`,
      expect.stringMatching(
        new RegExp(
          `^Your server wiped: US 6330 Nuevo Cerro\\. Next daily server opens <t:\\d+:R> <@${OWNER}>$`,
        ),
      ),
    ]);
  });

  it('a restart between reminders neither repeats nor loses one', async () => {
    const { t, wipe } = withServer(25);
    await t.runUntil(wipe - 20 * HOUR);
    expect(texts(t)).toHaveLength(1);
    t.restart();
    await t.runUntil(wipe - 10 * MINUTE);
    t.world.close('na', 'first-timers', 6330);
    t.restart();
    await t.runUntil(wipe + 30 * MINUTE);
    expect(texts(t)).toEqual([
      `Your server wipes in 1 hour: US 6330 Nuevo Cerro <@${OWNER}>`,
      expect.stringMatching(/^Your server wiped: US 6330 Nuevo Cerro\./),
    ]);
  });

  it('after downtime sends only the most recent reminder, with the real time left', async () => {
    const { t, wipe } = withServer(25);
    await t.runUntil(wipe - 24 * HOUR + 10 * MINUTE);
    expect(texts(t)).toHaveLength(1);
    // The bot is off from 23h50 before the wipe until 30 minutes before.
    t.clock.advance(wipe - 30 * MINUTE - t.clock.now());
    await t.runUntil(wipe - 25 * MINUTE);
    expect(texts(t)).toEqual([
      `Your server wipes in 30 minutes: US 6330 Nuevo Cerro <@${OWNER}>`,
    ]);
  });

  it('skips reminders already past when it was followed', async () => {
    const { t, wipe } = withServer(3);
    await t.runUntil(wipe - 5 * MINUTE);
    expect(texts(t)).toEqual([
      `Your server wipes in 1 hour: US 6330 Nuevo Cerro <@${OWNER}>`,
    ]);
  });

  it('never calls an unavailable region a wipe, and says so after 2 hours', async () => {
    const { t, wipe, followId } = withServer(2);
    await t.runUntil(wipe - 10 * MINUTE);
    t.fresh();
    t.world.unavailable.add('na');
    t.world.close('na', 'first-timers', 6330);
    await t.runUntil(wipe + 110 * MINUTE);
    expect(texts(t)).toEqual([]);
    await t.runUntil(wipe + 125 * MINUTE);
    expect(texts(t)).toEqual([
      `Your server should have wiped by now: US 6330 Nuevo Cerro (MetaForge can’t confirm it) <@${OWNER}>`,
    ]);
    expect(t.store.getFollow(followId)?.endedAt).toBeNull();
  });

  it('after the wipe, marks the follow finished and stops checking it', async () => {
    const { t, wipe, followId } = withServer(1);
    await t.runUntil(wipe - 5 * MINUTE);
    t.world.close('na', 'first-timers', 6330);
    await t.runUntil(wipe + 20 * MINUTE);
    expect(texts(t).at(-1)).toMatch(/^Your server wiped/);
    expect(t.store.getFollow(followId)?.endedAt).not.toBeNull();
    expect(t.store.listFollows().some((row) => row.followId === followId)).toBe(
      false,
    );
    t.requests();
    await t.runUntil(wipe + 3 * HOUR);
    expect(t.requests().filter((call) => call.includes('q='))).toEqual([]);
  });

  it('says "closed early" only after three checks in a row without it', async () => {
    const { t } = withServer(48);
    await t.runUntil(START + 15 * MINUTE);
    t.world.remove('na', 'first-timers', 6330);
    await t.runUntil(START + 35 * MINUTE);
    expect(texts(t)).toEqual([]);
    await t.runUntil(START + 50 * MINUTE);
    expect(texts(t)).toEqual([
      expect.stringMatching(/^Your server closed early: US 6330 Nuevo Cerro/),
    ]);
  });

  it('pings each person for the reminders they chose', async () => {
    const { t, wipe, followId } = withServer(7, [OWNER, FRIEND]);
    t.store.setSubscriberOptions(followId, FRIEND, {
      reminders: [360],
      wiped: false,
    });
    await t.runUntil(wipe - 5 * MINUTE);
    t.world.close('na', 'first-timers', 6330);
    await t.runUntil(wipe + 20 * MINUTE);
    expect(texts(t)).toEqual([
      `Your server wipes in 6 hours: US 6330 Nuevo Cerro <@${FRIEND}>`,
      `Your server wipes in 1 hour: US 6330 Nuevo Cerro <@${OWNER}>`,
      expect.stringMatching(new RegExp(`^Your server wiped: .* <@${OWNER}>$`)),
    ]);
  });
});
