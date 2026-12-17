import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MINUTE } from '../src/core/clock.js';
import type { Config } from '../src/core/config.js';
import { silentLogger } from '../src/core/logger.js';
import type { BotDeps } from '../src/discord/deps.js';
import { Interactions } from '../src/discord/interactions.js';
import { getProfile, OPENINGS_ID } from '../src/providers/robrun/model.js';
import { FakeInteraction, ids, textOf } from './discord-fakes.js';
import {
  createRobRunTest,
  FRIEND,
  OWNER,
  type RobRunTest,
  START,
} from './robrun-helpers.js';

// The Discord side of Rob Run: /robrun alerts, server and next, and the
// buttons under its alerts.

let t: RobRunTest;
let bot: Interactions;

beforeEach(() => {
  t = createRobRunTest();
  const deps = {
    config: {
      ownerId: OWNER,
      defaultTimeZone: 'America/Chicago',
      robrunCycleHours: 168,
    } as Config,
    store: t.store,
    providers: [t.robrun.openings, t.robrun.server],
    clock: t.clock,
    log: silentLogger,
    startedAt: 0,
    version: 'test',
    metaforge: t.robrun.client,
  } satisfies BotDeps;
  bot = new Interactions(deps);
});
afterEach(() => t.cleanup());

async function run(interaction: FakeInteraction): Promise<FakeInteraction> {
  await bot.handle(interaction as never);
  return interaction;
}

function command(
  userId: string,
  sub: string,
  strings: Record<string, string> = {},
): FakeInteraction {
  return Object.assign(new FakeInteraction('command', userId, 'robrun'), {
    options: {
      getSubcommand: () => sub,
      getString: (name: string) => strings[name] ?? null,
    },
  });
}

const urls = (all: ReturnType<FakeInteraction['last']>) =>
  all.map((component) => component.url).filter(Boolean);

describe('/robrun alerts', () => {
  it('starts off, with the owner’s channel picker only for the owner', async () => {
    const friend = await run(command(FRIEND, 'alerts'));
    const view = friend.last();
    expect(view.length).toBeLessThanOrEqual(40);
    expect(textOf(view)).toContain('**Off.**');
    expect(ids(view)).toEqual([
      'rr:on',
      'rr:dm',
      'rr:t:open',
      'rr:t:soon',
      'rr:t:wiped',
      'rr:t:maintenance',
      'rr:types',
      'rr:regions',
      'rr:which',
      'rr:limit',
      'rr:reminders',
    ]);
    expect(urls(view)).toEqual(['https://metaforge.app/rob-run/servers']);
    const owner = await run(command(OWNER, 'alerts'));
    expect(ids(owner.last())).toContain('rr:channel');
  });

  it('turns on, and follows only the regions and types picked', async () => {
    await run(new FakeInteraction('button', FRIEND, 'rr:on'));
    const followed = () =>
      t.store
        .listFollows()
        .filter((follow) => follow.provider === OPENINGS_ID)
        .map((follow) => follow.sourceTitle);
    expect(followed()).toEqual(['US Fresh Fish openings']);
    await run(
      new FakeInteraction('select', FRIEND, 'rr:types', {
        picked: ['veterans'],
      }),
    );
    await run(
      new FakeInteraction('select', FRIEND, 'rr:regions', {
        picked: ['na', 'eu'],
      }),
    );
    expect(followed()).toEqual([
      'EU Seasoned openings',
      'US Seasoned openings',
    ]);
    await run(new FakeInteraction('button', FRIEND, 'rr:off'));
    expect(followed()).toEqual([]);
    expect(getProfile(t.store, FRIEND).types).toEqual(['veterans']);
  });

  it('lists a new server type from MetaForge, switched off', async () => {
    t.turnOn(OWNER);
    t.world.addType('repeat-offenders', 'Repeat Offenders');
    await t.runUntil(START + 5 * MINUTE);
    const panel = await run(command(FRIEND, 'alerts'));
    const types = panel.last().find((item) => item.custom_id === 'rr:types');
    expect(types?.options).toEqual([
      expect.objectContaining({ label: 'Fresh Fish', default: true }),
      expect.objectContaining({ label: 'Seasoned', default: false }),
      expect.objectContaining({ label: 'Career Criminals', default: false }),
    ]);
  });
});

describe('/robrun server', () => {
  it('follows straight away from an ID, and shows its reminders', async () => {
    t.turnOn(FRIEND);
    t.world.open('na', 'first-timers', { id: 6330, name: 'Nuevo Cerro' });
    const reply = await run(command(FRIEND, 'server', { server: 'US-0 6330' }));
    const view = reply.last();
    expect(textOf(view)).toContain('### US 6330 Nuevo Cerro');
    expect(textOf(view)).toContain('**Reminders:** 24 hours, 1 hour');
    expect(ids(view)).toContain(
      `rr:sunf:${t.store.listFollows().find((f) => f.sourceTitle === 'US 6330 Nuevo Cerro')?.followId}`,
    );
    expect(urls(view)).toEqual(['https://metaforge.app/rob-run/servers']);
  });

  it('shows a menu for a name, and follows the one picked', async () => {
    t.turnOn(FRIEND);
    const reply = await run(command(FRIEND, 'server', { server: 'silver' }));
    const menu = reply
      .last()
      .find((item) => String(item.custom_id).startsWith('rr:pick:'));
    const options = menu?.options as { label: string; value: string }[];
    expect(options.length).toBeGreaterThan(1);
    expect(options.every((option) => /silver/i.test(option.label))).toBe(true);
    const picked = await run(
      new FakeInteraction('select', FRIEND, String(menu?.custom_id), {
        picked: ['0'],
      }),
    );
    expect(textOf(picked.last())).toContain(`Following ${options[0]?.label}`);
  });

  it('says what type names it knows', async () => {
    const reply = await run(
      command(FRIEND, 'server', { server: '6330', type: 'Sneaky' }),
    );
    expect(textOf(reply.last())).toContain(
      '“Sneaky” isn’t a server type. Try Fresh Fish or Seasoned.',
    );
    const either = await run(
      command(FRIEND, 'server', { server: '9999', type: 'first-timers' }),
    );
    expect(textOf(either.last())).toContain('No running server matches');
  });
});

describe('/robrun next and the alert buttons', () => {
  it('/robrun next reads saved data and never asks MetaForge', async () => {
    t.turnOn(OWNER);
    await t.runUntil(START + 5 * MINUTE);
    t.requests();
    const reply = await run(command(OWNER, 'next'));
    const text = textOf(reply.last());
    expect(text).toContain('**US Fresh Fish**');
    expect(text).toMatch(/Daily server <t:\d+:f>/);
    expect(urls(reply.last())).toEqual([
      'https://metaforge.app/rob-run/servers',
    ]);
    expect(t.requests()).toEqual([]);
  });

  it('“This is my server” follows the opening, and “Ping me for these” turns its type on', async () => {
    t.turnOn(OWNER);
    await t.runUntil(START + 5 * MINUTE);
    t.world.open('na', 'first-timers', {
      id: 6330,
      name: 'Nuevo Cerro',
      scheduled: true,
    });
    await t.runUntil(START + 10 * MINUTE);
    const [alert] = t.fresh();
    const mine = alert?.actions?.find(
      (action) => action.label === 'This is my server',
    );
    const ping = alert?.actions?.find(
      (action) => action.label === 'Ping me for these',
    );
    const reply = await run(
      new FakeInteraction('button', FRIEND, String(mine?.id)),
    );
    expect(textOf(reply.last())).toContain('Following US 6330 Nuevo Cerro');

    const pinged = await run(
      new FakeInteraction('button', FRIEND, String(ping?.id)),
    );
    expect(textOf(pinged.last())).toContain(
      'You’ll be pinged for US Fresh Fish servers',
    );
    expect(getProfile(t.store, FRIEND)).toMatchObject({
      on: true,
      types: ['first-timers'],
      regions: ['na'],
    });
  });
});
