import { afterEach, describe, expect, it } from 'vitest';
import { HOUR, MINUTE } from '../src/core/clock.js';
import { getProfile, knownTypes } from '../src/providers/robrun/model.js';
import {
  createRobRunTest,
  dec18,
  FRIEND,
  OWNER,
  ROBRUN_CHANNEL,
  type RobRunTest,
  START,
} from './robrun-helpers.js';

// PLAN-ROBRUN.md section 8, step 2: new servers, opening soon, maintenance.

let test: RobRunTest | undefined;
afterEach(() => {
  test?.cleanup();
  test = undefined;
});

function setUp(options: Parameters<typeof createRobRunTest>[0] = {}) {
  test = createRobRunTest(options);
  return test;
}

const channel = `channel:${ROBRUN_CHANNEL}`;

describe('Rob Run openings', () => {
  it('posts nothing when turned on with 100+ servers running', async () => {
    const t = setUp();
    t.turnOn(OWNER, {
      regions: ['na', 'eu'],
      types: ['first-timers', 'veterans'],
      every: true,
    });
    await t.runUntil(START + 30 * MINUTE);
    expect(t.fresh()).toEqual([]);
    // Four lists, one request each per check.
    const first = t.requests();
    expect(first.filter((call) => call.includes('page=1')).length).toBe(
      first.length,
    );
    expect(new Set(first.map((call) => call.split('?')[1])).size).toBe(4);
  });

  it('posts a real daily server within 10 minutes, with the MetaForge credit', async () => {
    const t = setUp();
    t.turnOn(OWNER);
    await t.runUntil(dec18(0, 59));
    expect(t.fresh()).toEqual([]);
    t.world.open('na', 'first-timers', {
      id: 6330,
      name: 'Nuevo Cerro',
      scheduled: true,
      startTs: dec18(1),
    });
    await t.runUntil(dec18(1, 10));
    const sent = t.fresh();
    expect(sent).toHaveLength(1);
    const [alert] = sent;
    expect(alert?.destination).toBe(channel);
    expect(alert?.at).toBeLessThanOrEqual(dec18(1, 10));
    const wipe = Math.floor((dec18(1) + 168 * HOUR) / 1000);
    expect(alert?.content).toBe(
      `Fresh Fish server open: US 6330 Nuevo Cerro. Wipes <t:${wipe}:F> <@${OWNER}>`,
    );
    expect(alert?.allowedUserIds).toEqual([OWNER]);
    expect(alert?.linkButton).toEqual({
      label: 'Data: MetaForge',
      url: 'https://metaforge.app/rob-run/servers',
    });
    expect(alert?.actions?.map((action) => action.label)).toEqual([
      'This is my server',
      'Ping me for these',
      'More',
    ]);
  });

  it('pings two people with different types only for their own', async () => {
    const t = setUp();
    t.turnOn(OWNER, { types: ['first-timers'] });
    t.turnOn(FRIEND, { types: ['veterans'] });
    await t.runUntil(dec18(0, 59));
    t.world.open('na', 'first-timers', {
      id: 6330,
      name: 'Nuevo Cerro',
      scheduled: true,
    });
    t.world.open('na', 'veterans', {
      id: 7101,
      name: 'Pine Tierra',
      scheduled: true,
    });
    await t.runUntil(dec18(1, 10));
    const sent = t.fresh();
    expect(sent.map((message) => message.allowedUserIds)).toEqual(
      expect.arrayContaining([[OWNER], [FRIEND]]),
    );
    expect(sent).toHaveLength(2);
    const fresh = sent.find((message) => message.content.includes('6330'));
    const seasoned = sent.find((message) => message.content.includes('7101'));
    expect(fresh?.content).toMatch(/^Fresh Fish server open/);
    expect(fresh?.content).not.toContain(FRIEND);
    expect(seasoned?.content).toMatch(/^Seasoned server open: US 7101/);
    expect(seasoned?.content).not.toContain(OWNER);
  });

  it('with Seasoned off for everyone, never asks for it or posts it', async () => {
    const t = setUp();
    t.turnOn(OWNER);
    t.turnOn(FRIEND, { every: true });
    await t.runUntil(dec18(0, 59));
    t.world.open('na', 'veterans', {
      id: 7101,
      name: 'Pine Tierra',
      scheduled: true,
    });
    await t.runUntil(dec18(1, 10));
    expect(t.fresh()).toEqual([]);
    expect(t.world.requests().some((call) => call.includes('veterans'))).toBe(
      false,
    );
  });

  it('with every new server and a 1 hour limit, five openings in an hour make one alert', async () => {
    const t = setUp();
    t.turnOn(OWNER, { every: true, limitMinutes: 60 });
    await t.runUntil(START + 10 * MINUTE);
    t.fresh();
    for (let n = 0; n < 5; n++) {
      t.world.open('na', 'first-timers', {
        id: 4000 + n,
        name: `Test Town ${n}`,
      });
      await t.runUntil(t.clock.now() + 12 * MINUTE);
    }
    const hour = t.fresh();
    expect(hour).toHaveLength(1);
    expect(hour[0]?.content).toMatch(/^Fresh Fish server open: US 4000 /);
    // The next one after the hour says what was combined.
    await t.runUntil(t.clock.now() + 10 * MINUTE);
    t.world.open('na', 'first-timers', { id: 4005, name: 'Late Town' });
    await t.runUntil(t.clock.now() + 4 * MINUTE);
    const next = t.fresh();
    expect(next).toHaveLength(1);
    expect(next[0]?.content).toContain(
      'US 4005 Late Town (+4 more since the last alert)',
    );
  });

  it('lists a new server type, switched off, and tells the owner once', async () => {
    const t = setUp();
    t.turnOn(OWNER);
    await t.runUntil(START + 5 * MINUTE);
    t.world.addType('repeat-offenders', 'Repeat Offenders');
    await t.runUntil(START + 30 * MINUTE);
    const dms = t
      .fresh()
      .filter((message) => message.destination === `dm:${OWNER}`);
    expect(dms).toHaveLength(1);
    expect(dms[0]?.content).toContain('Career Criminals');
    expect(knownTypes(t.store).map((type) => type.id)).toContain(
      'repeat-offenders',
    );
    expect(getProfile(t.store, OWNER).types).toEqual(['first-timers']);
  });

  it('sends Opening soon once, 15 minutes before, even if the time moves', async () => {
    const t = setUp();
    t.turnOn(OWNER, { soon: true });
    t.turnOn(FRIEND);
    await t.runUntil(dec18(0, 40));
    expect(t.fresh()).toEqual([]);
    await t.runUntil(dec18(0, 50));
    const soon = t.fresh();
    expect(soon).toHaveLength(1);
    expect(soon[0]?.content).toBe(
      `US Fresh Fish daily server opens <t:${dec18(1) / 1000}:R> <@${OWNER}>`,
    );
    t.world.dailyShift.na = 5 * MINUTE;
    await t.runUntil(dec18(0, 59));
    expect(t.fresh()).toEqual([]);
  });

  it('says when maintenance starts and ends, to those who want it', async () => {
    const t = setUp();
    t.turnOn(OWNER, { maintenance: true });
    t.turnOn(FRIEND);
    await t.runUntil(START + 10 * MINUTE);
    t.world.startMaintenance();
    await t.runUntil(START + 20 * MINUTE);
    const started = t.fresh();
    expect(started.map((message) => message.content)).toEqual([
      `Rob Run maintenance has started <@${OWNER}>`,
    ]);
    t.world.endMaintenance();
    await t.runUntil(START + 30 * MINUTE);
    expect(t.fresh().map((message) => message.content)).toEqual([
      `Rob Run maintenance is over <@${OWNER}>`,
    ]);
  });

  it('tells the owner once when MetaForge drops the closed list or maintenance', async () => {
    const t = setUp();
    t.turnOn(OWNER, { maintenance: true });
    await t.runUntil(START + 5 * MINUTE);
    t.world.drop.add('closed');
    t.world.drop.add('maintenance');
    await t.runUntil(START + 2 * HOUR);
    const dms = t
      .fresh()
      .filter((message) => message.destination === `dm:${OWNER}`);
    expect(dms).toHaveLength(1);
    expect(dms[0]?.content).toContain('stopped listing closed Rob Run servers');
    expect(dms[0]?.content).toContain('maintenance alerts are off');
  });

  it('after downtime posts only the latest daily server, if it opened within 12 hours', async () => {
    const t = setUp();
    t.turnOn(OWNER, { every: true, limitMinutes: 15 });
    await t.runUntil(dec18(0, 30));
    t.fresh();
    // The bot is off from 00:30 to 03:00.
    t.world.open('na', 'first-timers', {
      id: 6330,
      name: 'Nuevo Cerro',
      scheduled: true,
      startTs: dec18(1),
    });
    t.world.open('na', 'first-timers', {
      id: 6331,
      name: 'Other Town',
      startTs: dec18(2),
    });
    t.clock.advance(dec18(3) - t.clock.now());
    await t.runUntil(dec18(3, 10));
    const sent = t.fresh();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toMatch(/^Fresh Fish server open: US 6330 /);
    const skipped = t.store
      .activity({ limit: 20 })
      .find((row) => row.eventTitle === 'US 6331 Other Town');
    expect(skipped?.lastError).toContain('after downtime only the latest');
  });

  it('records a server MetaForge lists more than 2 hours late, without an alert', async () => {
    const t = setUp();
    t.turnOn(OWNER, { every: true, limitMinutes: 15 });
    await t.runUntil(START + 10 * MINUTE);
    t.world.open('na', 'first-timers', {
      id: 5999,
      name: 'Late Listing',
      startTs: t.clock.now() - 3 * HOUR,
    });
    await t.runUntil(START + 20 * MINUTE);
    expect(t.fresh()).toEqual([]);
  });

  it('writes to Activity when the daily server never opens', async () => {
    const t = setUp();
    t.turnOn(OWNER);
    await t.runUntil(dec18(2, 40));
    expect(t.fresh()).toEqual([]);
    const missing = t.store
      .activity({ limit: 20 })
      .find((row) => row.eventTitle === 'No US Fresh Fish daily server');
    expect(missing?.lastError).toContain(
      'no US Fresh Fish daily server opened within 90 minutes of 01:00 UTC',
    );
  });

  it('waits as long as a 429 asks', async () => {
    const t = setUp();
    t.turnOn(OWNER);
    await t.runUntil(START + 5 * MINUTE);
    t.requests();
    t.world.rateLimit(600);
    await t.runUntil(START + 14 * MINUTE);
    expect(t.requests()).toHaveLength(1);
    await t.runUntil(START + 20 * MINUTE);
    expect(t.requests().length).toBeGreaterThan(0);
  });

  it('slows to every 5 minutes while MetaForge’s data stays frozen', async () => {
    const t = setUp();
    t.turnOn(OWNER);
    await t.runUntil(START + 10 * MINUTE);
    t.world.freeze();
    await t.runUntil(START + 30 * MINUTE);
    t.requests();
    await t.runUntil(START + 60 * MINUTE);
    expect(t.requests()).toHaveLength(6);
    t.world.thaw();
    await t.runUntil(START + 70 * MINUTE);
    t.requests();
    await t.runUntil(START + 100 * MINUTE);
    expect(t.requests()).toHaveLength(10);
  });

  it('sends our User-Agent, and the key only when one is set', async () => {
    const t = setUp({ key: 'FAKE_metaforge_key_never_print' });
    t.turnOn(OWNER);
    await t.runUntil(START + 5 * MINUTE);
    expect(t.world.lastHeaders?.get('user-agent')).toMatch(
      /^AK-Notifier\/.*github\.com/,
    );
    expect(t.world.lastHeaders?.get('x-api-key')).toBe(
      'FAKE_metaforge_key_never_print',
    );
    const plain = createRobRunTest();
    plain.turnOn(OWNER);
    await plain.runUntil(START + 5 * MINUTE);
    expect(plain.world.lastHeaders?.has('x-api-key')).toBe(false);
    plain.cleanup();
  });

  it('tells the owner when servers live longer than ROBRUN_CYCLE_HOURS', async () => {
    const t = setUp({ cycleHours: 160 });
    t.turnOn(OWNER);
    await t.runUntil(START + 5 * MINUTE);
    const dms = t
      .fresh()
      .filter((message) => message.destination === `dm:${OWNER}`);
    expect(dms).toHaveLength(1);
    expect(dms[0]?.content).toContain('closing after about 167.9 hours');
    expect(dms[0]?.content).toContain('ROBRUN_CYCLE_HOURS is 160');
  });
});
