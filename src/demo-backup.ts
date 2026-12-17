import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runRestoreCli } from './cli/restore.js';
import { activityEntry } from './core/activity.js';
import { ManualClock, SECOND } from './core/clock.js';
import { createEngine } from './core/engine.js';
import { followItem } from './core/follows.js';
import {
  backupStatus,
  Housekeeping,
  lastBeatBefore,
  listBackups,
  recordStart,
} from './core/housekeeping.js';
import { silentLogger } from './core/logger.js';
import {
  channelDestination,
  type Destination,
  dmDestination,
} from './core/message.js';
import { openAtStart, restoreNotice } from './core/restore.js';
import { REPORT_DAYS, runReport } from './core/report.js';
import { OfflineDiscord, type OfflineMessage } from './discord/offline.js';
import { HEARTBEAT_KEY } from './heartbeat.js';
import { FixtureWeb, fixtureSafeFetch } from './providers/fixture-web.js';
import { createSources } from './providers/index.js';
import type { Provider } from './providers/types.js';
import { youtubeFixtures } from './providers/youtube/fixtures.js';

// The last part of npm run demo (Phase 7): the nightly backup, the server's
// disk failing, and last night's backup restored onto a clean folder. The
// bot picks up where it left off and posts nothing twice. Each copy of the
// bot keeps a real database file in a folder of its own, and starts as
// src/app.ts starts it. The clock starts on Wednesday 16 December 2026 at
// 10 PM in Chicago.

const OWNER = '200000000000000001';
const YOUTUBE = '300000000000000002';
const CATCH_UP = '300000000000000030';
const TIME_ZONE = 'America/Chicago';
/** Wednesday 16 December 2026, 10 PM in Chicago. */
const START = Date.parse('2026-12-17T04:00:00Z');

const names = new Map<Destination, string>([
  [channelDestination(YOUTUBE), '#youtube'],
  [channelDestination(CATCH_UP), '#catch-up'],
  [dmDestination(OWNER), 'DM to the owner'],
]);

const clockFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

/** Thursday's time of day, in Chicago, as UTC. */
const thursday = (hour: number, minute = 0): number =>
  Date.UTC(2026, 11, 17, hour + 6, minute);

export async function runBackupDemo(
  write: (line: string) => void,
  options: {
    expect: (ok: boolean, what: string) => void;
    firstStep: number;
  },
): Promise<void> {
  const { expect } = options;
  let number = options.firstStep;
  const step = (title: string) => write(`\n${number++}. ${title}`);
  const clock = new ManualClock(START);
  const when = (time: number) => clockFormat.format(time).replace(',', '');
  // What outlives the server: YouTube, and Discord.
  const web = new FixtureWeb();
  const youtube = youtubeFixtures(web);
  const discord = new OfflineDiscord({ now: () => clock.now() });
  const folders: string[] = [];
  const stops: (() => Promise<void>)[] = [];
  const folder = (label: string) => {
    const dir = mkdtempSync(join(tmpdir(), `ak-demo-${label}-`));
    folders.push(dir);
    return dir;
  };

  let shown = 0;
  const newMessages = (): OfflineMessage[] => {
    const fresh = discord.messages.slice(shown);
    shown = discord.messages.length;
    return fresh;
  };
  const show = (messages: OfflineMessage[]) => {
    if (messages.length === 0) write('    (nothing posted)');
    for (const message of messages)
      write(
        `    ${names.get(message.destination) ?? message.destination}, ${when(message.sentAt)}: ${message.content.replaceAll(`<@${OWNER}>`, '@Owner').replaceAll('\n', '\n      ')}`,
      );
  };
  const postedTo = (channelId: string) =>
    discord.messagesTo(channelDestination(channelId)).length;

  /** A copy of the bot on a folder, started as src/app.ts starts it. */
  const startBot = (dataDir: string) => {
    const { store, restored } = openAtStart(
      join(dataDir, 'ak-notifier.db'),
      clock.now(),
      TIME_ZONE,
    );
    const sources = createSources(
      {
        youtubeApiKey: 'fixture-key',
        twitchClientId: undefined,
        twitchClientSecret: undefined,
        spotifyClientId: undefined,
        spotifyClientSecret: undefined,
        appSecret: undefined,
        publicUrl: undefined,
        tmdbApiKey: undefined,
        itadApiKey: undefined,
        mangaLanguages: ['en'],
      },
      {
        store,
        now: () => clock.now(),
        fetch: web.fetch,
        safeFetch: fixtureSafeFetch(web).fetch,
        gapMs: 0,
      },
    );
    const engine = createEngine({
      store,
      providers: sources.providers,
      sender: discord,
      clock,
      log: silentLogger,
      ownerId: OWNER,
      dataDir,
      jitter: 0,
      timeZone: TIME_ZONE,
    });
    if (restored)
      engine.notices.notifyOwner(
        `restored:${restored.at}`,
        restoreNotice(restored, TIME_ZONE),
      );
    recordStart(store, clock.now(), lastBeatBefore(store, restored));
    const housekeeping = new Housekeeping({
      store,
      dataDir,
      timeZone: TIME_ZONE,
      now: () => clock.now(),
      log: silentLogger,
      notices: engine.notices,
    });
    const provider = sources.providers.find(
      (each) => each.id === 'youtube',
    ) as Provider;
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      await engine.scheduler.stop();
      await engine.worker.stop();
      store.db.close();
    };
    stops.push(stop);
    return {
      store,
      restored,
      stop,
      backups: () => listBackups(dataDir),
      async follow(channelId: string, delayMinutes = 0) {
        const [candidate] = await provider.resolve('@tinyworkshop');
        if (!candidate) throw new Error('Demo check failed: no channel');
        const result = followItem(
          store,
          {
            provider,
            candidate,
            channelId,
            userId: OWNER,
            ownerId: OWNER,
          },
          clock.now(),
        );
        if (!result.ok) throw new Error(`Demo check failed: ${result.reason}`);
        if (delayMinutes) store.updateFollow(result.followId, { delayMinutes });
        await engine.scheduler.checkNow(result.sourceId);
      },
      /** Runs as the bot does until then: checks, sends, housekeeping. */
      async runUntil(until: number) {
        const run = async () => {
          store.setSetting(HEARTBEAT_KEY, String(clock.now()));
          await engine.scheduler.tick();
          await engine.worker.runOnce();
          housekeeping.run();
        };
        await run();
        while (clock.now() < until) {
          clock.advance(Math.min(provider.intervalMs(1), until - clock.now()));
          await run();
        }
      },
    };
  };

  try {
    step(
      `${when(clock.now())}: the owner follows @tinyworkshop in #youtube, and in #catch-up two hours late. It's the bot's first night.`,
    );
    const server = folder('server');
    const first = startBot(server);
    await first.follow(YOUTUBE);
    await first.follow(CATCH_UP, 120);
    await first.runUntil(clock.now() + SECOND);
    const [tonight] = first.backups();
    write(
      `    No backup yet, so one is made now: data/backups/${tonight?.name ?? '?'}`,
    );
    expect(
      tonight?.name === 'ak-notifier-2026-12-16.sqlite' &&
        discord.messages.length === 0,
      'backed up at once, and the 10 videos already out posted nothing',
    );

    step('Thu 2:00 AM: a video comes out. 3:30 AM: the nightly backup.');
    await first.runUntil(thursday(2));
    youtube.publish('twVideo0011', clock.now());
    await first.runUntil(thursday(3, 45));
    show(newMessages());
    const nightly = first.backups();
    const made = backupStatus(first.store);
    write(
      `    Backed up at ${made ? when(made.at) : '?'}. data/backups: ${nightly.map((each) => each.name).join(', ')}`,
    );
    expect(
      made?.name === 'ak-notifier-2026-12-17.sqlite' &&
        made.ok &&
        made.at >= thursday(3, 30) &&
        made.at < thursday(3, 35) &&
        postedTo(YOUTUBE) === 1 &&
        postedTo(CATCH_UP) === 0,
      'the backup was made at 3:30 AM, with #catch-up’s copy of the video still waiting in it',
    );

    step(
      'The bot carries on. At 5:00 AM another video comes out. At 5:30 AM the server’s disk fails.',
    );
    await first.runUntil(thursday(5));
    youtube.publish('twVideo0013', clock.now());
    await first.runUntil(thursday(5, 30));
    show(newMessages());
    await first.stop();
    expect(
      postedTo(YOUTUBE) === 2 && postedTo(CATCH_UP) === 1,
      'both videos posted in #youtube, and the first in #catch-up at 4 AM; the second’s is due at 7 AM',
    );

    step(
      '6:15 AM: on a new disk, the owner restores last night’s backup onto a clean folder, with scripts/restore.sh, and starts the bot.',
    );
    clock.advance(thursday(6, 15) - clock.now());
    const clean = folder('clean');
    mkdirSync(join(clean, 'backups'));
    const name = nightly[0]?.name ?? '';
    copyFileSync(join(server, 'backups', name), join(clean, 'backups', name));
    write(`    scripts/restore.sh ${name}`);
    const restoreExit = runRestoreCli(
      [name],
      { DATA_DIR: clean, DEFAULT_TIME_ZONE: TIME_ZONE },
      (line) => write(`      ${line}`),
    );
    const second = startBot(clean);
    await second.runUntil(thursday(6, 45));
    const afterRestore = newMessages();
    show(afterRestore);
    expect(
      restoreExit === 0 &&
        second.restored !== undefined &&
        afterRestore.length === 1 &&
        afterRestore[0]?.destination === dmDestination(OWNER) &&
        postedTo(YOUTUBE) === 2 &&
        postedTo(CATCH_UP) === 1,
      'one DM to the owner, and nothing posted again: not the 4 AM #catch-up alert waiting in the backup, nor the 5 AM video it found again',
    );
    const notSent = second.store
      .activity({ limit: 20, status: ['skipped'] })
      .map((row) => activityEntry(row, clock.now(), TIME_ZONE))
      .filter((entry) => entry.reason.startsWith('Not sent: it was due'));
    write('    Activity:');
    for (const entry of notSent)
      write(
        `      ${names.get(channelDestination(entry.destination.id)) ?? entry.destination.id}: ${entry.title}. ${entry.reason}${entry.canResend ? ' [Resend]' : ''}`,
      );
    expect(
      notSent.length === 2 && notSent.every((entry) => entry.canResend),
      'Activity lists each one not sent again, with why and Resend',
    );

    step(
      '7:00 AM: the 5 AM video’s #catch-up alert is due, after the restore. At 8:00 AM a new video comes out.',
    );
    await second.runUntil(thursday(8));
    youtube.publish('twVideo0016', clock.now());
    await second.runUntil(thursday(10, 15));
    show(newMessages());
    const seen = discord.messages.map(
      (sent) => `${sent.destination} ${sent.content}`,
    );
    expect(
      postedTo(YOUTUBE) === 3 &&
        postedTo(CATCH_UP) === 3 &&
        new Set(seen).size === seen.length,
      'each video once in #youtube and once in #catch-up: the bot picked up where it left off, with no repeats',
    );

    step(`Activity's Last ${REPORT_DAYS} days.`);
    const report = runReport(second.store, clock.now(), REPORT_DAYS, TIME_ZONE);
    const { counts } = report;
    write(
      `    ${counts.sent} sent, ${counts.filtered} filtered, ${counts.failed} failed; started ${report.starts} times.`,
    );
    const clear = report.repeats.length === 0 && report.missed.length === 0;
    write(
      `    ${clear ? 'Nothing missed or posted twice.' : `${report.repeats.length + report.missed.length} things to check.`}`,
    );
    expect(clear, 'nothing missed or posted twice');
  } finally {
    for (const stop of stops.reverse()) await stop();
    for (const dir of folders) rmSync(dir, { recursive: true, force: true });
  }
}
