import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/core/config.js';
import { themeData } from '../src/core/custom-themes.js';
import { addFollow } from '../src/core/rules.js';
import { THEMES } from '../src/render/themes.js';
import { silentLogger } from '../src/core/logger.js';
import type { BotDeps } from '../src/discord/deps.js';
import { Interactions } from '../src/discord/interactions.js';
import {
  FakeInteraction,
  ids,
  inLimits,
  textOf,
  walk,
} from './discord-fakes.js';
import { CHANNEL, createHarness, type Harness, OWNER } from './helpers.js';

// The Discord side of Phase 6: /me, and /edit's delivery choices and
// "Look and text line…" form.

const FRIEND = '200000000000000002';

let h: Harness;
let bot: Interactions;

beforeEach(() => {
  h = createHarness();
  const deps = {
    config: { ownerId: OWNER, defaultTimeZone: 'America/Chicago' } as Config,
    store: h.store,
    providers: h.providers,
    clock: h.clock,
    log: silentLogger,
    startedAt: 0,
    version: 'test',
  } satisfies BotDeps;
  bot = new Interactions(deps);
});
afterEach(() => h.cleanup());

async function run(interaction: FakeInteraction): Promise<FakeInteraction> {
  await bot.handle(interaction as never);
  return interaction;
}

describe('/me', () => {
  it('shows the server’s time zone until someone sets their own', async () => {
    const me = await run(new FakeInteraction('command', FRIEND, 'me'));
    const view = me.last();
    const text = textOf(view);
    expect(text).toContain('America/Chicago (the server’s)');
    expect(text).toContain('**Quiet hours:** off');
    expect(text).toContain('**DM theme:** Same as the channel');
    expect(text).toContain('You aren’t attached to anything yet');
    expect(ids(view)).toEqual(['me:hours', 'me:dmtheme']);
  });

  it('saves a time zone and quiet hours, and refuses a wrong one', async () => {
    const open = await run(new FakeInteraction('button', FRIEND, 'me:hours'));
    expect(ids(walk([open.modal?.toJSON()]))).toEqual(['zone', 'start', 'end']);

    const wrong = await run(
      new FakeInteraction('modal', FRIEND, 'me:hourssave', {
        values: { zone: 'Mars/Olympus', start: '22:00', end: '07:00' },
      }),
    );
    expect(textOf(wrong.last())).toContain(
      'Not saved: Mars/Olympus isn’t a time zone.',
    );
    expect(h.store.getUser(FRIEND)).toBeUndefined();

    const half = await run(
      new FakeInteraction('modal', FRIEND, 'me:hourssave', {
        values: { zone: '', start: '22:00', end: '' },
      }),
    );
    expect(textOf(half.last())).toContain('Not saved: Quiet hours need');

    const saved = await run(
      new FakeInteraction('modal', FRIEND, 'me:hourssave', {
        values: { zone: 'Europe/London', start: '22:00', end: '7:00' },
      }),
    );
    const text = textOf(saved.last());
    expect(text).toContain('**Time zone:** Europe/London');
    expect(text).toContain('**Quiet hours:** 10:00 PM to 7:00 AM');
    expect(text).toContain('one DM summary when quiet hours end');
    expect(h.store.getUser(FRIEND)).toMatchObject({
      timeZone: 'Europe/London',
      quietStart: 22 * 60,
      quietEnd: 7 * 60,
    });

    // Both empty turns quiet hours off again.
    await run(
      new FakeInteraction('modal', FRIEND, 'me:hourssave', {
        values: { zone: 'Europe/London', start: '', end: '' },
      }),
    );
    expect(h.store.getUser(FRIEND)).toMatchObject({
      quietStart: null,
      quietEnd: null,
    });
  });

  it('picks a DM theme, a custom one included', async () => {
    h.store.saveTheme(
      {
        id: 'c-harbour',
        name: 'Harbour Night',
        data: { ...themeData(THEMES.neon), name: 'Harbour Night' },
      },
      h.clock.now(),
    );
    const me = await run(new FakeInteraction('command', FRIEND, 'me'));
    const menu = me.last().find((c) => c.custom_id === 'me:dmtheme');
    const values = (menu?.options as { value: string }[]).map((o) => o.value);
    expect(values[0]).toBe('default');
    expect(values).toContain('c-harbour');

    const picked = await run(
      new FakeInteraction('select', FRIEND, 'me:dmtheme', {
        picked: ['c-harbour'],
      }),
    );
    expect(textOf(picked.last())).toContain('**DM theme:** Harbour Night');
    expect(h.store.getUser(FRIEND)?.dmTheme).toBe('c-harbour');

    await run(
      new FakeInteraction('select', FRIEND, 'me:dmtheme', {
        picked: ['default'],
      }),
    );
    expect(h.store.getUser(FRIEND)?.dmTheme).toBeNull();
  });

  it('changes how a follow reaches you, and only yours', async () => {
    const followId = h.follow(CHANNEL, [FRIEND]);
    const me = await run(new FakeInteraction('command', FRIEND, 'me'));
    inLimits(meContainer(me));
    expect(textOf(me.last())).toContain('### Your follows (1)');

    const pick = await run(
      new FakeInteraction('select', FRIEND, 'me:follow', {
        picked: [String(followId)],
      }),
    );
    expect(textOf(pick.last())).toContain('Pinged in the channel.');
    expect(ids(pick.last())).toEqual([
      'me:hours',
      'me:dmtheme',
      'me:follow',
      `me:mode:${followId}:ping`,
      `me:mode:${followId}:dm`,
      `me:mode:${followId}:silent`,
    ]);

    const dm = await run(
      new FakeInteraction('button', FRIEND, `me:mode:${followId}:dm`),
    );
    expect(textOf(dm.last())).toContain('Sent to you as a DM.');
    expect(h.store.getSubscriber(followId, FRIEND)?.mode).toBe('dm');

    // Someone not attached can't attach themselves, or anyone else, this way.
    await run(new FakeInteraction('button', OWNER, `me:mode:${followId}:dm`));
    expect(h.store.getSubscriber(followId, OWNER)).toBeUndefined();
  });

  it('stays inside Discord’s limits with many follows', async () => {
    for (let n = 0; n < 30; n++) {
      const source = h.store.upsertSource(
        { provider: 'fake', externalId: `show-${n}`, title: `Show ${n}` },
        h.clock.now(),
      );
      const { followId } = addFollow(
        h.store,
        { sourceId: source.id, channelId: CHANNEL, createdBy: OWNER },
        h.clock.now(),
      );
      h.store.upsertSubscriber(followId, FRIEND, 'ping', h.clock.now());
    }
    const me = await run(new FakeInteraction('command', FRIEND, 'me'));
    inLimits(meContainer(me));
    const menu = me.last().find((c) => c.custom_id === 'me:follow');
    expect((menu?.options as unknown[]).length).toBe(25);
    expect(textOf(me.last())).toContain('The menu lists the first 25.');
  });
});

describe('/edit in Phase 6', () => {
  it('holds alerts for a digest from the delay menu', async () => {
    const followId = h.follow(CHANNEL, [OWNER]);
    const daily = await run(
      new FakeInteraction('select', OWNER, `ed:delay:${followId}`, {
        picked: ['daily'],
      }),
    );
    expect(textOf(daily.last())).toContain(
      'Alerts wait for the daily digest at 6:00 PM (America/Chicago time).',
    );
    expect(h.store.getFollow(followId)).toMatchObject({
      deliveryMode: 'daily',
      delayMinutes: 0,
    });

    const back = await run(
      new FakeInteraction('select', OWNER, `ed:delay:${followId}`, {
        picked: ['15'],
      }),
    );
    expect(textOf(back.last())).toContain('Alerts wait 15 minutes');
    expect(h.store.getFollow(followId)).toMatchObject({
      deliveryMode: 'instant',
      delayMinutes: 15,
    });
  });

  it('saves a text line, card size, buttons and colour from one form', async () => {
    const followId = h.follow(CHANNEL, [OWNER]);
    const open = await run(
      new FakeInteraction('button', OWNER, `ed:look:${followId}`),
    );
    expect(ids(walk([open.modal?.toJSON()]))).toEqual([
      'template',
      'size',
      'buttons',
      'accent',
    ]);

    const wrong = await run(
      new FakeInteraction('modal', OWNER, `ed:looksave:${followId}`, {
        values: {
          template: '{name}: {titel}',
          size: [],
          buttons: ['link', 'ping', 'more'],
          accent: '',
        },
      }),
    );
    expect(textOf(wrong.last())).toContain(
      'Not saved: {titel} isn’t a variable.',
    );
    expect(h.store.getFollow(followId)?.textTemplate).toBeNull();

    const saved = await run(
      new FakeInteraction('modal', OWNER, `ed:looksave:${followId}`, {
        values: {
          template: 'New: {name} {season}x{episode}',
          size: ['small'],
          buttons: ['link', 'more'],
          accent: 'ff7a59',
        },
      }),
    );
    expect(textOf(saved.last())).toContain('Look saved.');
    expect(textOf(saved.last())).toContain(
      'Text line: New: {name} {season}x{episode}',
    );
    expect(h.store.getFollow(followId)).toMatchObject({
      textTemplate: 'New: {name} {season}x{episode}',
      cardSize: 'small',
      buttons: ['link', 'more'],
      accent: '#FF7A59',
    });

    // A friend can't change someone else's follow.
    await run(
      new FakeInteraction('modal', FRIEND, `ed:looksave:${followId}`, {
        values: { template: '', size: [], buttons: [], accent: '' },
      }),
    );
    expect(h.store.getFollow(followId)?.cardSize).toBe('small');
  });
});

/** The /me container from the last answer, for the limit check. */
function meContainer(me: FakeInteraction) {
  const payload = me.answers.at(-1)?.payload as {
    components: Parameters<typeof inLimits>[0][];
  };
  const [container] = payload.components;
  if (!container) throw new Error('No menu');
  return container;
}
