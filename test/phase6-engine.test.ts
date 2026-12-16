import { readFileSync, unlinkSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { activityEntry } from '../src/core/activity.js';
import { textLine } from '../src/core/alert.js';
import { createArtLoader } from '../src/core/art-loader.js';
import { CardMaker } from '../src/core/cards.js';
import { DAY, HOUR, MINUTE } from '../src/core/clock.js';
import { renderAlert } from '../src/core/compose.js';
import { themeData } from '../src/core/custom-themes.js';
import { silentLogger } from '../src/core/logger.js';
import { channelDestination, dmDestination } from '../src/core/message.js';
import { newNonce } from '../src/core/notices.js';
import { quietUntil } from '../src/core/people.js';
import { applyTemplate, templateProblem } from '../src/core/templates.js';
import { SETTING_KEYS } from '../src/core/settings.js';
import type { CardData } from '../src/providers/types.js';
import type { Card } from '../src/render/card.js';
import { renderCard } from '../src/render/index.js';
import type { Renderer } from '../src/render/pool.js';
import { THEMES } from '../src/render/themes.js';
import {
  CHANNEL,
  createHarness,
  type Harness,
  OWNER,
  START,
} from './helpers.js';

// Phase 6 in the engine: text templates, daily and weekly digests, quiet
// hours, personal DM themes, per-follow looks, and a reason in Activity for
// everything that was filtered out or held.

const FRIEND = '200000000000000002';
const channel = channelDestination(CHANNEL);

let harness: Harness;
const made: Harness[] = [];
afterEach(() => {
  for (const each of made.splice(0)) each.cleanup();
});

function create(options: Parameters<typeof createHarness>[0] = {}): Harness {
  harness = createHarness(options);
  made.push(harness);
  return harness;
}

/** Records what it was asked to draw; answers with a tiny "PNG". */
class StubRenderer implements Renderer {
  readonly drawn: Card[] = [];
  render(card: Card) {
    this.drawn.push(card);
    return Promise.resolve({ png: Buffer.from('png'), alt: card.heading });
  }
  close() {
    return Promise.resolve();
  }
}

function withCards(renderer: Renderer) {
  return (dataDir: string) =>
    new CardMaker({
      dataDir,
      renderer,
      loadArt: createArtLoader(),
      log: silentLogger,
    });
}

function activity(h: Harness) {
  return h.store
    .activity({ limit: 100 })
    .map((row) => activityEntry(row, h.clock.now(), 'UTC'));
}

async function seeded(
  options: Parameters<typeof createHarness>[0] = {},
  pings = [OWNER],
): Promise<number> {
  create(options);
  const followId = harness.follow(CHANNEL, pings);
  await harness.cycle();
  return followId;
}

describe('text templates', () => {
  it('refuses an unknown variable, naming it', () => {
    expect(templateProblem('{name} episode {episod}')).toMatch(
      /^\{episod\} isn’t a variable\. You can use \{name\}, \{title\}/,
    );
    expect(templateProblem('{name}: {title} at {time}')).toBeUndefined();
    expect(templateProblem('')).toBe('The text line is empty.');
    expect(templateProblem('a\nb')).toBe('The text line must be one line.');
  });

  it('leaves out a variable with no value, and what was around it', () => {
    expect(
      applyTemplate('{name} ({season}): {title}', {
        name: 'Saltwater Kings',
        title: 'The Drowned Bell',
      }),
    ).toBe('Saltwater Kings: The Drowned Bell');
    expect(
      applyTemplate('{price} for {name}', { name: 'Lantern Harbour' }),
    ).toBe('for Lantern Harbour');
  });

  it('keeps a credit the service requires, whatever the template says', () => {
    const deal: CardData = {
      label: 'On sale',
      name: 'Lantern Harbour',
      title: '$9.99 at Steam',
      facts: [],
      linkLabel: 'View deal',
      text: 'Lantern Harbour is $9.99 at Steam (60% off) · IsThereAnyDeal',
      credit: '· IsThereAnyDeal',
      vars: { price: '$9.99', discount: '60%' },
    };
    expect(
      textLine(deal, { template: '{name}: {discount} off, {price}' }),
    ).toBe('Lantern Harbour: 60% off, $9.99 · IsThereAnyDeal');
    expect(textLine(deal, { template: `${'x'.repeat(120)} {name}` })).toMatch(
      /… · IsThereAnyDeal$/,
    );
  });

  it('writes the posted text line: the follow’s, else the category’s', async () => {
    const followId = await seeded();
    harness.store.setSetting(
      SETTING_KEYS.categoryTemplate('shows'),
      '{name} is back: {title}',
    );
    harness.publish({ title: 'The Lantern Fleet' });
    await harness.cycle();
    harness.store.updateFollow(followId, {
      textTemplate: '{label}: {name} S{season}E{episode} at {time}',
    });
    harness.publish({ title: 'Undertow' });
    await harness.cycle();
    const [first, second] = harness.discord.messagesTo(channel);
    expect(first?.content).toBe(
      `Saltwater Kings is back: S2 E8: The Lantern Fleet <@${OWNER}>`,
    );
    expect(second?.content).toMatch(
      new RegExp(
        `^New episode: Saltwater Kings S2E9 at <t:\\d+:t> <@${OWNER}>$`,
      ),
    );
  });
});

describe('daily and weekly digests', () => {
  it('holds alerts for the daily digest, says why, and sends one message', async () => {
    const followId = await seeded();
    harness.store.updateFollow(followId, { deliveryMode: 'daily' });
    harness.publish({ title: 'The Lantern Fleet' });
    await harness.cycle();
    harness.clock.advance(HOUR);
    harness.publish({ title: 'Undertow' });
    await harness.cycle();
    expect(harness.discord.messages).toEqual([]);
    const held = activity(harness);
    expect(held.map((entry) => entry.state)).toEqual(['held', 'held']);
    for (const entry of held)
      expect(entry.reason).toBe(
        'Held for the daily digest, Tue, Dec 15, 6:00 PM',
      );

    harness.clock.advance(
      Date.parse('2026-12-15T18:00:00Z') - harness.clock.now(),
    );
    await harness.engine.worker.runOnce();
    const [digest] = harness.discord.messagesTo(channel);
    expect(harness.discord.messages).toHaveLength(1);
    expect(digest?.content).toMatch(
      new RegExp(
        `^Daily digest: 2 new alerts \\(Saltwater Kings\\) <@${OWNER}>\\n- Saltwater Kings: S2 E8: The Lantern Fleet`,
      ),
    );
    const after = activity(harness);
    expect(after.map((entry) => entry.state)).toEqual([
      'sent',
      'digest',
      'digest',
    ]);
    expect(after[1]?.reason).toBe('Sent in the daily digest');
  });

  it('holds the weekly digest for the day and time set', async () => {
    const followId = await seeded();
    harness.store.updateFollow(followId, { deliveryMode: 'weekly' });
    harness.store.setSetting(SETTING_KEYS.digestWeeklyDay, '5'); // Friday
    harness.store.setSetting(SETTING_KEYS.digestWeeklyTime, '09:30');
    harness.publish({ title: 'The Lantern Fleet' });
    await harness.cycle();
    expect(activity(harness)[0]?.reason).toBe(
      'Held for the weekly digest, Fri, Dec 18, 9:30 AM',
    );
    harness.clock.advance(
      Date.parse('2026-12-18T09:30:00Z') - harness.clock.now(),
    );
    await harness.engine.worker.runOnce();
    expect(harness.discord.messages[0]?.content).toMatch(
      /^Weekly digest: 1 new alert /,
    );
  });
});

describe('quiet hours', () => {
  it('posts in the shared channel without the ping, then sends one summary DM', async () => {
    await seeded({}, [OWNER, FRIEND]);
    // 11:00 to 13:00 UTC; it is 12:00.
    harness.store.updateUser(
      FRIEND,
      { quietStart: 11 * 60, quietEnd: 13 * 60 },
      START,
    );
    expect(quietUntil(harness.store, FRIEND, harness.clock.now(), 'UTC')).toBe(
      Date.parse('2026-12-15T13:00:00Z'),
    );
    harness.publish({ title: 'The Lantern Fleet' });
    await harness.cycle();
    harness.publish({ title: 'Undertow' });
    await harness.cycle();

    const posted = harness.discord.messagesTo(channel);
    expect(posted).toHaveLength(2);
    for (const message of posted) {
      expect(message.allowedUserIds).toEqual([OWNER]);
      expect(message.content).not.toContain(FRIEND);
    }
    const entries = activity(harness);
    const sent = entries.filter((entry) => entry.state === 'sent');
    expect(sent[0]?.reason).toBe(
      `Posted without pinging <@${FRIEND}> (quiet hours)`,
    );
    const waiting = entries.filter((entry) => entry.state === 'held');
    expect(waiting).toHaveLength(2);
    expect(waiting[0]?.reason).toBe(
      `Not pinged in <#${CHANNEL}> during quiet hours: in their summary at Tue, Dec 15, 1:00 PM`,
    );
    expect(harness.discord.messagesTo(dmDestination(FRIEND))).toEqual([]);

    harness.clock.advance(
      Date.parse('2026-12-15T13:00:00Z') - harness.clock.now(),
    );
    await harness.engine.worker.runOnce();
    const summary = harness.discord.messagesTo(dmDestination(FRIEND));
    expect(summary).toHaveLength(1);
    expect(summary[0]?.content).toMatch(
      /^While you were in quiet hours: 2 new alerts \(Saltwater Kings\)\n/,
    );
    expect(summary[0]?.allowedUserIds).toEqual([]);
  });

  it('holds a DM until quiet hours end, and it joins the summary', async () => {
    const followId = await seeded();
    harness.store.upsertSubscriber(followId, FRIEND, 'dm', START);
    harness.store.updateUser(
      FRIEND,
      { quietStart: 22 * 60, quietEnd: 13 * 60 },
      START,
    );
    harness.publish({ title: 'The Lantern Fleet' });
    await harness.cycle();
    expect(harness.discord.messagesTo(channel)).toHaveLength(1);
    expect(harness.discord.messagesTo(dmDestination(FRIEND))).toEqual([]);
    const dm = activity(harness).find(
      (entry) => entry.destination.type === 'dm',
    );
    expect(dm).toMatchObject({
      state: 'held',
      reason: 'Held: quiet hours until Tue, Dec 15, 1:00 PM',
    });
    harness.clock.advance(HOUR);
    await harness.engine.worker.runOnce();
    expect(
      harness.discord.messagesTo(dmDestination(FRIEND))[0]?.content,
    ).toMatch(/^While you were in quiet hours: 1 new alert/);
  });

  it('works across midnight, in the person’s own time zone', () => {
    create();
    harness.store.updateUser(
      FRIEND,
      { quietStart: 22 * 60, quietEnd: 7 * 60, timeZone: 'America/Chicago' },
      START,
    );
    // 23:30 in Chicago is 05:30 UTC the next day.
    expect(
      quietUntil(
        harness.store,
        FRIEND,
        Date.parse('2026-12-16T05:30:00Z'),
        'UTC',
      ),
    ).toBe(Date.parse('2026-12-16T13:00:00Z'));
    // 12:00 in Chicago: not quiet.
    expect(
      quietUntil(
        harness.store,
        FRIEND,
        Date.parse('2026-12-16T18:00:00Z'),
        'UTC',
      ),
    ).toBeUndefined();
  });
});

describe('Activity: every filtered or held alert says why', () => {
  it('paused, delayed and resent', async () => {
    const followId = await seeded();
    harness.store.updateFollow(followId, { pausedUntil: START + 7 * DAY });
    harness.publish({ title: 'While paused' });
    await harness.cycle();
    harness.store.updateFollow(followId, {
      pausedUntil: null,
      delayMinutes: 30,
    });
    harness.publish({ title: 'Delayed' });
    await harness.cycle();

    const [delayed, paused] = activity(harness);
    expect(paused).toMatchObject({
      state: 'filtered',
      reason: 'Not sent: the follow is paused until Tue, Dec 22, 12:00 PM',
      canResend: true,
    });
    expect(delayed).toMatchObject({
      state: 'held',
      reason: 'Held: this follow waits 30 minutes after a release',
    });
    for (const entry of activity(harness))
      if (entry.state === 'filtered' || entry.state === 'held')
        expect(entry.reason.length).toBeGreaterThan(10);

    // Resend posts the paused one after all.
    expect(
      harness.store.resendDelivery(
        paused?.id ?? 0,
        newNonce(),
        harness.clock.now(),
      ),
    ).toBe(true);
    await harness.engine.worker.runOnce();
    expect(harness.discord.messagesTo(channel)[0]?.content).toMatch(
      /While paused/,
    );
    expect(
      activity(harness).find((entry) => entry.id === paused?.id),
    ).toMatchObject({
      state: 'sent',
      reason: 'Resent from the dashboard',
    });
  });
});

describe('how an alert looks', () => {
  it('uses the follow’s accent, a custom theme with its own layout, and a DM theme', async () => {
    const renderer = new StubRenderer();
    const followId = await seeded({ cards: withCards(renderer) });
    harness.store.saveTheme(
      {
        id: 'c-harbour',
        name: 'Harbour',
        data: {
          ...themeData(THEMES.neon),
          name: 'Harbour',
          colors: { ...THEMES.neon.colors, background: '#001020' },
          layouts: { shows: 'cover' },
        },
      },
      START,
    );
    harness.store.updateFollow(followId, {
      theme: 'c-harbour',
      accent: '#33CC99',
    });
    harness.store.upsertSubscriber(followId, FRIEND, 'dm', START);
    harness.store.updateUser(FRIEND, { dmTheme: 'minimal' }, START);
    harness.publish({ title: 'The Lantern Fleet' });
    await harness.cycle();

    const [channelCard, dmCard] = renderer.drawn;
    expect(channelCard?.layout).toBe('cover');
    expect(channelCard?.theme).toMatchObject({
      kind: 'neon',
      name: 'Harbour',
      colors: { background: '#001020', accent: '#33CC99' },
      accentFromArt: false,
    });
    // A personal theme replaces the follow's in that person's DMs only.
    expect(dmCard).toMatchObject({ layout: 'backdrop', theme: 'minimal' });
  });

  it('shows only the buttons chosen, and no card when asked', async () => {
    const renderer = new StubRenderer();
    const followId = await seeded({ cards: withCards(renderer) });
    harness.store.updateFollow(followId, {
      buttons: ['more'],
      cardSize: 'none',
    });
    harness.publish({ title: 'The Lantern Fleet' });
    await harness.cycle();
    const [message] = harness.discord.messagesTo(channel);
    expect(message?.card).toBeUndefined();
    expect(message?.linkButton).toBeUndefined();
    expect(message?.actions?.map((action) => action.label)).toEqual(['More']);
    expect(renderer.drawn).toEqual([]);
  });
});

describe('Phase 6: done when', () => {
  it('the preview image and the posted image are identical', async () => {
    const renderer: Renderer = {
      render: (card) => renderCard(card),
      close: () => Promise.resolve(),
    };
    const followId = await seeded({ cards: withCards(renderer) });
    harness.store.updateFollow(followId, {
      delayMinutes: 30,
      accent: '#33CC99',
      textTemplate: '{name} S{season}E{episode}: {title}',
    });
    harness.publish({ title: 'The Lantern Fleet' });
    await harness.cycle();
    expect(harness.discord.messages).toEqual([]);

    // What the dashboard's preview draws, with the same code.
    const follow = harness.store.getFollow(followId);
    const source = follow && harness.store.getSource(follow.sourceId);
    const event = source && harness.store.latestEvent(source.id);
    const provider = harness.engine.providers.get('fake');
    if (!follow || !source || !event || !provider) throw new Error('missing');
    const preview = await renderAlert(harness.store, {
      provider,
      source,
      event,
      follow,
      pings: [],
      cards: harness.cards,
    });
    const previewFile = preview.message.card?.file ?? '';
    const previewPng = readFileSync(harness.cards?.path(previewFile) ?? '');
    expect(previewPng.subarray(1, 4).toString()).toBe('PNG');
    // Drawn again from scratch for the post, not reused.
    unlinkSync(harness.cards?.path(previewFile) ?? '');

    harness.clock.advance(30 * MINUTE);
    await harness.engine.worker.runOnce();
    const [posted] = harness.discord.messagesTo(channel);
    expect(posted?.card?.file).toBe(previewFile);
    expect(
      readFileSync(harness.cards?.path(previewFile) ?? '').equals(previewPng),
    ).toBe(true);
    expect(posted?.content).toBe(`${preview.message.content} <@${OWNER}>`);
  }, 30_000);

  it('a small card is the same card at 480 by 252', async () => {
    const renderer: Renderer = {
      render: (card) => renderCard(card),
      close: () => Promise.resolve(),
    };
    const followId = await seeded({ cards: withCards(renderer) });
    harness.store.updateFollow(followId, { cardSize: 'small' });
    harness.publish({ title: 'The Lantern Fleet' });
    await harness.cycle();
    const [message] = harness.discord.messagesTo(channel);
    const png = readFileSync(
      harness.cards?.path(message?.card?.file ?? '') ?? '',
    );
    expect(png.readUInt32BE(16)).toBe(480);
    expect(png.readUInt32BE(20)).toBe(252);
  }, 30_000);
});
