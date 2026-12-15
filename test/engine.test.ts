import { afterEach, describe, expect, it } from 'vitest';
import { HOUR, MINUTE, SECOND } from '../src/core/clock.js';
import { composeMessage } from '../src/core/compose.js';
import { SendError } from '../src/core/deliveries.js';
import { channelDestination, dmDestination } from '../src/core/message.js';
import { FAILURES_BEFORE_UNHEALTHY } from '../src/core/scheduler.js';
import { setFakeFailures } from '../src/providers/fake/index.js';
import {
  CHANNEL,
  createHarness,
  type Harness,
  OWNER,
  SHOW,
} from './helpers.js';

const channel = channelDestination(CHANNEL);
const ownerDms = dmDestination(OWNER);
const FRIEND = '200000000000000002';
const OTHER_FRIEND = '200000000000000003';

class SimulatedCrash extends Error {}

let harness: Harness;
afterEach(() => harness.cleanup());

describe('Phase 1: done when', () => {
  it('following a source with 15 old items posts nothing', async () => {
    harness = createHarness();
    harness.follow();
    await harness.cycle();
    await harness.cycle();

    expect(harness.discord.messages).toEqual([]);
    const source = harness.store.followedSources()[0];
    expect(source?.seededAt).not.toBeNull();
    expect(harness.store.countEvents(source?.id ?? 0)).toEqual({
      total: 15,
      baseline: 15,
    });
  });

  it('a new event posts exactly once', async () => {
    harness = createHarness();
    harness.follow();
    await harness.cycle();
    harness.publish({ title: 'The Lantern Fleet' });
    await harness.cycle();
    await harness.cycle();
    await harness.cycle();

    const posted = harness.discord.messagesTo(channel);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.content).toBe(
      'Saltwater Kings S2 E8 is out now: The Lantern Fleet',
    );
    expect(posted[0]?.linkButton?.label).toBe('Watch');
  });

  it('a title containing @everyone pings nobody', async () => {
    harness = createHarness();
    harness.follow();
    await harness.cycle();
    harness.publish({ title: '@everyone @here <@&123456789012345678> look' });
    await harness.cycle();

    const [message] = harness.discord.messagesTo(channel);
    expect(message?.allowedUserIds).toEqual([]);
    expect(message?.content).not.toMatch(/@everyone|@here|<@&\d+>/);
    expect(message?.content).toContain('@​everyone');
  });

  it('a crash after Discord accepted the message, before it was recorded, gives exactly one message', async () => {
    harness = createHarness({
      afterSend: (_delivery, message) => {
        if (message.meta?.crashAfterSend) throw new SimulatedCrash('killed');
      },
    });
    harness.follow();
    await harness.cycle();
    harness.publish({ title: 'Kill me', crashAfterSend: true });
    await harness.check();
    await expect(harness.engine.worker.runOnce()).rejects.toThrow(
      SimulatedCrash,
    );
    expect(harness.store.inDoubtDeliveries()).toHaveLength(1);

    // Restart: a new engine on the same database and the same Discord.
    const engine = harness.restart();
    await engine.worker.recoverInDoubt();
    await harness.cycle();
    await harness.cycle();

    expect(harness.discord.messagesTo(channel)).toHaveLength(1);
    expect(harness.store.inDoubtDeliveries()).toEqual([]);
  });

  it('a crash after Discord accepted the message still gives one message after a long outage', async () => {
    harness = createHarness({
      afterSend: () => {
        throw new SimulatedCrash('killed');
      },
    });
    harness.follow();
    await harness.cycle();
    harness.publish();
    await harness.check();
    await expect(harness.engine.worker.runOnce()).rejects.toThrow(
      SimulatedCrash,
    );

    // Down for 3 hours: far past the few minutes Discord remembers a nonce.
    harness.clock.advance(3 * HOUR);
    const engine = harness.restart();
    await engine.worker.recoverInDoubt();
    await harness.cycle();

    expect(harness.discord.messagesTo(channel)).toHaveLength(1);
  });

  it('a crash before the message reached Discord sends it once after the restart', async () => {
    harness = createHarness();
    harness.follow();
    await harness.cycle();
    harness.publish();
    await harness.check();

    // The bot wrote "sending" and died before the request left.
    const [delivery] = harness.store.dueDeliveries(harness.clock.now(), 10);
    if (!delivery) throw new Error('expected a delivery');
    const message = await composeMessage(
      harness.store,
      harness.engine.providers,
      delivery,
    );
    if ('skip' in message) throw new Error(message.skip);
    harness.store.markSending(delivery.id, message, harness.clock.now());

    const engine = harness.restart();
    await engine.worker.recoverInDoubt();
    await harness.cycle();
    await harness.cycle();

    expect(harness.discord.messagesTo(channel)).toHaveLength(1);
  });

  it('when the history check itself fails, the nonce still stops a second message', async () => {
    harness = createHarness({
      afterSend: () => {
        throw new SimulatedCrash('killed');
      },
    });
    harness.follow();
    await harness.cycle();
    harness.publish();
    await harness.check();
    await expect(harness.engine.worker.runOnce()).rejects.toThrow(
      SimulatedCrash,
    );

    harness.discord.findSent = () =>
      Promise.reject(new Error('Missing Access'));
    const engine = harness.restart();
    await engine.worker.recoverInDoubt();
    await harness.cycle();

    expect(harness.discord.messagesTo(channel)).toHaveLength(1);
  });
});

describe('shared follows', () => {
  it('three people following in one channel get one message that pings all three', async () => {
    harness = createHarness();
    harness.follow(CHANNEL, [OWNER, FRIEND, OTHER_FRIEND]);
    await harness.cycle();
    harness.publish({ title: 'Shared' });
    await harness.cycle();

    const posted = harness.discord.messagesTo(channel);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.allowedUserIds).toEqual([OWNER, FRIEND, OTHER_FRIEND]);
    expect(posted[0]?.content).toMatch(
      new RegExp(
        `^Saltwater Kings .*Shared <@${OWNER}> <@${FRIEND}> <@${OTHER_FRIEND}>$`,
      ),
    );
  });

  it('someone who chose DMs gets a DM instead of a ping', async () => {
    harness = createHarness();
    const followId = harness.follow(CHANNEL, [OWNER]);
    harness.store.upsertSubscriber(followId, FRIEND, 'dm', harness.clock.now());
    await harness.cycle();
    harness.publish();
    await harness.cycle();

    expect(harness.discord.messagesTo(channel)[0]?.allowedUserIds).toEqual([
      OWNER,
    ]);
    const dm = harness.discord.messagesTo(dmDestination(FRIEND));
    expect(dm).toHaveLength(1);
    expect(dm[0]?.allowedUserIds).toEqual([]);
  });

  it('following again after unfollowing does not post what was missed meanwhile', async () => {
    harness = createHarness();
    harness.follow();
    await harness.cycle();
    const sourceId = harness.store.followedSources()[0]?.id ?? 0;
    harness.store.deleteFollow(sourceId, CHANNEL);
    harness.publish();
    harness.publish();
    harness.follow();
    await harness.cycle();
    await harness.cycle();

    expect(harness.discord.messages).toEqual([]);
  });
});

describe('retries', () => {
  it('retries after a growing wait and honors Retry-After', async () => {
    harness = createHarness();
    harness.follow();
    await harness.cycle();
    harness.publish();
    harness.discord.failNext(
      new SendError('Discord is having trouble', { retryable: true }),
      new SendError('Rate limited', {
        retryable: true,
        retryAfterMs: 5 * MINUTE,
      }),
    );
    await harness.cycle();

    const [first] = harness.store.recentDeliveries(1);
    expect(first?.status).toBe('pending');
    expect(first?.nextAttemptAt).toBe(harness.clock.now() + 30 * SECOND);

    harness.clock.advance(30 * SECOND);
    await harness.engine.worker.runOnce();
    const [second] = harness.store.recentDeliveries(1);
    expect(second?.nextAttemptAt).toBe(harness.clock.now() + 5 * MINUTE);

    harness.clock.advance(5 * MINUTE);
    await harness.engine.worker.runOnce();
    expect(harness.store.recentDeliveries(1)[0]?.status).toBe('sent');
    expect(harness.discord.messagesTo(channel)).toHaveLength(1);
  });

  it('gives up on a permanent error and tells the owner once that day', async () => {
    harness = createHarness();
    harness.follow();
    await harness.cycle();
    harness.publish();
    harness.publish();
    const missingAccess = () =>
      new SendError('Missing Access', { retryable: false });
    harness.discord.failNext(missingAccess(), missingAccess());
    await harness.cycle();
    await harness.cycle();

    const statuses = harness.store
      .recentDeliveries(10)
      .filter((delivery) => delivery.kind === 'alert')
      .map((delivery) => delivery.status);
    expect(statuses).toEqual(['failed', 'failed']);
    const notices = harness.discord.messagesTo(ownerDms);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.content).toContain('Missing Access');
  });
});

describe('source health', () => {
  it('DMs the owner once after 5 failures in a row, and once when it recovers', async () => {
    harness = createHarness();
    harness.follow();
    await harness.cycle();
    setFakeFailures(harness.dataDir, SHOW, FAILURES_BEFORE_UNHEALTHY + 3);

    for (let i = 0; i < FAILURES_BEFORE_UNHEALTHY - 1; i++)
      await harness.cycle();
    expect(harness.discord.messagesTo(ownerDms)).toHaveLength(0);
    await harness.cycle();
    expect(harness.store.followedSources()[0]?.healthy).toBe(false);
    for (let i = 0; i < 3; i++) await harness.cycle();
    expect(harness.discord.messagesTo(ownerDms)).toHaveLength(1);

    await harness.cycle();
    const notices = harness.discord.messagesTo(ownerDms);
    expect(notices).toHaveLength(2);
    expect(notices[0]?.content).toContain('failed 5 checks in a row');
    expect(notices[1]?.content).toContain('working again');
    expect(harness.store.followedSources()[0]?.healthy).toBe(true);
  });
});
