import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOUR, ManualClock, SECOND } from './core/clock.js';
import { SendError } from './core/deliveries.js';
import { createEngine, type Engine } from './core/engine.js';
import { silentLogger } from './core/logger.js';
import {
  channelDestination,
  type Destination,
  dmDestination,
} from './core/message.js';
import { addFollow } from './core/rules.js';
import { FAILURES_BEFORE_UNHEALTHY } from './core/scheduler.js';
import { buildStatusReport } from './core/status.js';
import { openDatabase } from './db/database.js';
import { Store } from './db/store.js';
import { OfflineDiscord, type OfflineMessage } from './discord/offline.js';
import {
  createFakeProvider,
  publishFakeItem,
  setFakeFailures,
} from './providers/fake/index.js';
import { VERSION } from './version.js';

// `npm run demo`: drives the whole engine from fixtures, with no keys, no
// network and no Discord. Time is simulated, so it finishes in a second.
// Each step checks its own result, so a broken engine makes the demo fail.

const OWNER = '200000000000000001';
const FRIEND = '200000000000000002';
const SHOWS = '300000000000000001';
const SHOW = 'saltwater-kings';

const names = new Map<Destination, string>([
  [channelDestination(SHOWS), '#shows'],
  [dmDestination(OWNER), 'DM to the owner'],
  [dmDestination(FRIEND), 'DM to Friend'],
]);
const people = new Map([
  [OWNER, '@Owner'],
  [FRIEND, '@Friend'],
]);

class SimulatedCrash extends Error {}

export async function runDemo(write: (line: string) => void): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'ak-demo-'));
  const clock = new ManualClock(Date.parse('2026-12-15T18:00:00Z'));
  const store = new Store(openDatabase(':memory:'));
  const discord = new OfflineDiscord({ now: () => clock.now() });
  const providers = [createFakeProvider({ intervalMs: 10 * SECOND })];
  let crashNextSend = false;
  const build = (): Engine =>
    createEngine({
      store,
      providers,
      sender: discord,
      clock,
      log: silentLogger,
      ownerId: OWNER,
      dataDir,
      jitter: 0,
      afterSend: () => {
        if (!crashNextSend) return;
        crashNextSend = false;
        throw new SimulatedCrash('Simulated crash');
      },
    });
  let engine = build();

  let shown = 0;
  const cycle = async () => {
    clock.advance(10 * SECOND);
    await engine.scheduler.tick();
    await engine.worker.runOnce();
  };
  const newMessages = (): OfflineMessage[] => {
    const fresh = discord.messages.slice(shown);
    shown = discord.messages.length;
    return fresh;
  };
  const show = (messages: OfflineMessage[]) => {
    if (messages.length === 0) write('    (nothing posted)');
    for (const message of messages) {
      const pings = message.allowedUserIds
        .map((id) => people.get(id) ?? id)
        .join(' ');
      let content = message.content;
      for (const [id, name] of people)
        content = content.replaceAll(`<@${id}>`, name);
      write(`    ${names.get(message.destination) ?? message.destination}:`);
      write(`      ${content.replaceAll('\n', '\n      ')}`);
      if (message.linkButton) write(`      [${message.linkButton.label}]`);
      write(`      can ping: ${pings || 'nobody'}`);
    }
  };
  const step = (title: string) => write(`\n${title}`);
  const expect = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`Demo check failed: ${what}`);
    write(`    ✓ ${what}`);
  };
  const publish = (title: string) =>
    publishFakeItem({ dataDir, externalId: SHOW, title }, clock.now());

  try {
    write('AK Notifier demo: the engine running on saved fixtures, offline.');

    step(
      '1. The owner follows "Saltwater Kings" in #shows. It already has 15 episodes.',
    );
    const source = store.upsertSource(
      { provider: 'fake', externalId: SHOW, title: 'Saltwater Kings' },
      clock.now(),
    );
    const { followId } = addFollow(
      store,
      { sourceId: source.id, channelId: SHOWS, createdBy: OWNER },
      clock.now(),
    );
    store.upsertSubscriber(followId, OWNER, 'ping', clock.now());
    await cycle();
    await cycle();
    show(newMessages());
    const counts = store.countEvents(source.id);
    expect(
      discord.messages.length === 0 && counts.baseline === 15,
      'the 15 old episodes were recorded as already out, and nothing posted',
    );

    step('2. A new episode comes out.');
    publish('The Lantern Fleet');
    await cycle();
    await cycle();
    const first = newMessages();
    show(first);
    expect(first.length === 1, 'posted once, even after more checks');

    step(
      '3. Friend follows the same show in the same channel and asks for pings.',
    );
    store.upsertSubscriber(followId, FRIEND, 'ping', clock.now());
    publish('Brine and Bone');
    await cycle();
    const shared = newMessages();
    show(shared);
    expect(
      shared.length === 1 && shared[0]?.allowedUserIds.length === 2,
      'one message, two pings',
    );

    step('4. An episode title tries to ping everyone.');
    publish('@everyone @here <@&123456789012345678> come watch');
    await cycle();
    const sneaky = newMessages();
    show(sneaky);
    expect(
      sneaky.length === 1 &&
        !/@everyone|@here|<@&\d+>/.test(sneaky[0]?.content ?? '') &&
        sneaky[0]?.allowedUserIds.every(
          (id) => id === OWNER || id === FRIEND,
        ) === true,
      'the text is shown, but only the two followers can be pinged',
    );

    step(
      '5. The bot crashes right after Discord accepts a message, before it saves that.',
    );
    publish('Undertow');
    crashNextSend = true;
    clock.advance(10 * SECOND);
    await engine.scheduler.tick();
    try {
      await engine.worker.runOnce();
    } catch (error) {
      if (!(error instanceof SimulatedCrash)) throw error;
      write('    (crashed)');
    }
    write('    ... restarting an hour later ...');
    clock.advance(HOUR);
    engine = build();
    await engine.worker.recoverInDoubt();
    await cycle();
    await cycle();
    const afterCrash = newMessages();
    show(afterCrash);
    expect(
      afterCrash.length === 1 && store.inDoubtDeliveries().length === 0,
      'exactly one message: the restart found it in the channel and did not post it again',
    );

    step('6. Discord has an outage and turns the next two sends away.');
    discord.failNext(
      new SendError('503 Service Unavailable', { retryable: true }),
      new SendError('429 Too Many Requests', {
        retryable: true,
        retryAfterMs: 5 * SECOND,
      }),
    );
    publish('Low Water');
    for (let i = 0; i < 4; i++) {
      await cycle();
      clock.advance(2 * 60 * SECOND);
    }
    const retried = newMessages();
    show(retried);
    expect(retried.length === 1, 'retried later and posted once');

    step(
      `7. The source fails ${FAILURES_BEFORE_UNHEALTHY} checks in a row, then recovers.`,
    );
    setFakeFailures(dataDir, SHOW, FAILURES_BEFORE_UNHEALTHY);
    for (let i = 0; i < FAILURES_BEFORE_UNHEALTHY + 2; i++) await cycle();
    const health = newMessages();
    show(health);
    expect(
      health.length === 2 &&
        health.every((message) => message.destination === dmDestination(OWNER)),
      'one DM to the owner when it broke, one when it came back',
    );

    step('8. /status, as the owner would see it.');
    const report = buildStatusReport(
      store,
      providers,
      clock.now(),
      clock.now() - HOUR,
      VERSION,
    );
    for (const row of report.sources) {
      write(
        `    ${row.title}: ${row.healthy ? 'working' : 'failing'}, ${row.failuresInARow} failures in a row`,
      );
    }
    const today = report.deliveriesToday;
    write(
      `    Today: ${today.sent} sent, ${today.pending + today.sending} waiting, ${today.failed} failed`,
    );
    write(`    Test source checks today: ${report.apiUsageToday.fake ?? 0}`);

    write('\nDemo finished: every check passed.');
  } finally {
    store.db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  runDemo((line) => process.stdout.write(`${line}\n`)).catch(
    (error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    },
  );
}
