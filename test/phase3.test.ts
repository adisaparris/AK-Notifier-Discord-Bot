import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOUR, MINUTE } from '../src/core/clock.js';
import { channelDestination, dmDestination } from '../src/core/message.js';
import { FAILURES_BEFORE_UNHEALTHY } from '../src/core/scheduler.js';
import { buildStatusReport } from '../src/core/status.js';
import { NIGHT_SIGNAL } from '../src/providers/spotify/fixtures.js';
import { LANTERN_FIELDS } from '../src/providers/twitch/fixtures.js';
import {
  connectSpotify,
  createPhase3,
  FRIEND,
  OWNER,
  type Phase3,
  PODCASTS,
  TWITCH,
  YOUTUBE,
} from './phase3-helpers.js';

let p: Phase3;
beforeEach(() => {
  p = createPhase3();
});
afterEach(() => p.cleanup());

describe('Phase 3: done when', () => {
  it('a new upload arrives once, with its card data and link', async () => {
    const source = await p.follow('youtube', '@tinyworkshop', YOUTUBE);
    expect(p.store.countEvents(source).baseline).toBe(10);
    expect(p.fresh()).toEqual([]);

    p.youtube.publish('twVideo0011', p.clock.now());
    await p.settle('youtube');
    await p.settle('youtube');
    const [alert, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(alert?.destination).toBe(channelDestination(YOUTUBE));
    expect(alert?.content).toBe(
      `Tiny Workshop: Rebuilding a 1970s drum machine <@${OWNER}>`,
    );
    expect(alert?.linkButton).toEqual({
      label: 'Watch',
      url: 'https://www.youtube.com/watch?v=twVideo0011',
    });
    expect(alert?.actions?.map((action) => action.label)).toEqual([
      'Ping me for this',
      'More',
    ]);
  });

  it('a stream going live arrives once, and its end edits that message', async () => {
    await p.follow('twitch', 'https://www.twitch.tv/lanternfields', TWITCH);
    p.twitch.goLive(LANTERN_FIELDS, p.clock.now());
    await p.settle('twitch', 3);
    const [live, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(live?.content).toMatch(/^Lantern Fields is live: /);

    // A short drop is not the end.
    p.twitch.goOffline(LANTERN_FIELDS);
    await p.settle('twitch', 5);
    p.twitch.goLive(LANTERN_FIELDS, p.clock.now() - 40 * MINUTE);
    await p.settle('twitch', 3);
    expect(p.fresh()).toEqual([]);

    p.twitch.goOffline(LANTERN_FIELDS);
    await p.settle('twitch', 17);
    expect(p.fresh()).toEqual([]);
    const edited = p.discord.messages.find((m) => m.id === live?.id);
    expect(edited?.editedAt).toBeDefined();
    expect(edited?.content).toMatch(/^Lantern Fields ended after /);
    // The edit keeps the mention as it was; an edit never pings again.
    expect(edited?.allowedUserIds).toEqual([OWNER]);
  });

  it('a podcast episode arrives once, as a Spotify card', async () => {
    await connectSpotify(p);
    await p.follow(
      'spotify',
      `https://open.spotify.com/show/${NIGHT_SIGNAL}`,
      PODCASTS,
    );
    p.spotify.publish(p.clock.now());
    await p.settle('spotify');
    await p.settle('spotify');
    const [episode, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(episode?.content).toBe(
      `Night Signal: The station that went quiet <@${OWNER}>`,
    );
    expect(episode?.linkButton?.label).toBe('Listen on Spotify');
  });

  it('two people following one channel get one message with two pings', async () => {
    await p.follow('youtube', '@tinyworkshop', YOUTUBE, [OWNER, FRIEND]);
    expect(p.store.listFollows()).toHaveLength(1);
    p.youtube.publish('twVideo0011', p.clock.now());
    await p.settle('youtube');
    const messages = p.fresh();
    expect(messages).toHaveLength(1);
    expect(messages[0]?.allowedUserIds).toEqual([OWNER, FRIEND]);
    expect(messages[0]?.content).toMatch(/<@\d+> <@\d+>$/);
  });

  it('with the YouTube API turned off, RSS takes over; with both off, the owner gets one DM', async () => {
    await p.follow('youtube', '@tinyworkshop', YOUTUBE);
    p.youtube.state.api = 'down';
    p.youtube.publish('twVideo0013', p.clock.now());
    await p.settle('youtube');
    const viaRss = p.fresh();
    expect(viaRss.map((m) => m.destination)).toEqual([
      channelDestination(YOUTUBE),
    ]);
    expect(viaRss[0]?.content).toMatch(/Two-minute tape loop/);

    p.youtube.state.rss = 'down';
    await p.settle('youtube', FAILURES_BEFORE_UNHEALTHY * 3);
    const outage = p.fresh();
    expect(outage).toHaveLength(1);
    expect(outage[0]?.destination).toBe(dmDestination(OWNER));
    expect(outage[0]?.content).toMatch(/\*\*YouTube\*\* has failed 5 checks/);

    const report = buildStatusReport(
      p.store,
      p.sources.providers,
      p.clock.now(),
      p.clock.now(),
      'test',
    );
    expect(report.services.map((s) => s.provider)).toEqual(['youtube']);

    p.youtube.state.api = 'ok';
    p.youtube.state.rss = 'ok';
    await p.settle('youtube', 3);
    const back = p.fresh();
    expect(back).toHaveLength(1);
    expect(back[0]?.content).toMatch(/YouTube\*\* is working again/);
  });
});

describe('YouTube rules', () => {
  it('skips Shorts by default, and says why', async () => {
    const source = await p.follow('youtube', '@tinyworkshop', YOUTUBE);
    p.youtube.publish('twVideo0012', p.clock.now());
    await p.settle('youtube');
    expect(p.fresh()).toEqual([]);
    const event = p.store.findEvent(source, 'upload', 'twVideo0012');
    const delivery = event && p.store.deliveriesForEvent(event.id)[0];
    expect(delivery?.status).toBe('skipped');
    expect(delivery?.lastError).toBe('Filtered out: Shorts are turned off');
  });

  it('a rejected key warns the owner once a day, not on every check', async () => {
    await p.follow('youtube', '@tinyworkshop', YOUTUBE);
    p.youtube.state.api = 'key';
    await p.settle('youtube', 5);
    const warnings = p.fresh();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.content).toMatch(/turned down the API key/);
    // Never the key itself.
    expect(warnings[0]?.content).not.toContain('fixture-key');
  });
});

describe('"While I was offline"', () => {
  it('gathers items more than 12 hours old into one message per channel', async () => {
    await p.follow('youtube', '@tinyworkshop', YOUTUBE, [OWNER, FRIEND]);
    const off = p.clock.now();
    p.youtube.publish('twVideo0016', off + 2 * HOUR);
    p.youtube.publish('twVideo0017', off + 5 * HOUR);
    p.clock.advance(20 * HOUR);
    await p.settle('youtube');
    const messages = p.fresh();
    expect(messages).toHaveLength(1);
    const [digest] = messages;
    expect(digest?.content.split('\n')).toEqual([
      `While I was offline: 2 new alerts (Tiny Workshop) <@${OWNER}> <@${FRIEND}>`,
      '- Tiny Workshop: Restoring a reel-to-reel deck <https://www.youtube.com/watch?v=twVideo0016>',
      '- Tiny Workshop: A spring reverb from a mattress coil <https://www.youtube.com/watch?v=twVideo0017>',
    ]);
    const alerts = p.store
      .recentDeliveries(20)
      .filter((delivery) => delivery.kind === 'alert');
    expect(alerts.map((delivery) => delivery.status)).toEqual([
      'skipped',
      'skipped',
    ]);
    expect(alerts.every((delivery) => delivery.digestId !== null)).toBe(true);
  });

  it('a single old item is sent as a normal alert', async () => {
    await p.follow('youtube', '@tinyworkshop', YOUTUBE);
    p.youtube.publish('twVideo0016', p.clock.now() + HOUR);
    p.clock.advance(20 * HOUR);
    await p.settle('youtube');
    const messages = p.fresh();
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toMatch(/^Tiny Workshop: Restoring/);
  });

  it('new items are not held back', async () => {
    await p.follow('youtube', '@tinyworkshop', YOUTUBE);
    p.youtube.publish('twVideo0011', p.clock.now());
    p.youtube.publish('twVideo0013', p.clock.now());
    await p.settle('youtube');
    expect(p.fresh()).toHaveLength(2);
  });
});

describe('follow settings', () => {
  it('a paused follow sends nothing until it resumes', async () => {
    const source = await p.follow('youtube', '@tinyworkshop', YOUTUBE);
    const follow = p.store.followsOf(source)[0];
    if (!follow) throw new Error('no follow');
    p.store.updateFollow(follow.id, { pausedUntil: p.clock.now() + 24 * HOUR });
    p.youtube.publish('twVideo0011', p.clock.now());
    await p.settle('youtube');
    expect(p.fresh()).toEqual([]);
  });

  it('title words decide what is sent', async () => {
    const source = await p.follow('youtube', '@tinyworkshop', YOUTUBE);
    const follow = p.store.followsOf(source)[0];
    if (!follow) throw new Error('no follow');
    p.store.updateFollow(follow.id, {
      filters: { include: [], exclude: ['drum'] },
    });
    p.youtube.publish('twVideo0011', p.clock.now());
    p.youtube.publish('twVideo0013', p.clock.now());
    await p.settle('youtube');
    const messages = p.fresh();
    expect(messages.map((m) => m.content)).toEqual([
      `Tiny Workshop: Two-minute tape loop <@${OWNER}>`,
    ]);
  });
});
