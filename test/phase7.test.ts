import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runBackupCli } from '../src/cli/backup.js';
import { runRestoreCli } from '../src/cli/restore.js';
import { activityEntry } from '../src/core/activity.js';
import { DAY, HOUR, MINUTE, ManualClock, SECOND } from '../src/core/clock.js';
import { createEngine } from '../src/core/engine.js';
import { followItem } from '../src/core/follows.js';
import {
  BACKUP_KEEP,
  backupStatus,
  Housekeeping,
  lastBeatBefore,
  listBackups,
  makeBackup,
  recordStart,
  removeLeftovers,
} from '../src/core/housekeeping.js';
import { silentLogger } from '../src/core/logger.js';
import {
  channelDestination,
  type Destination,
  dmDestination,
} from '../src/core/message.js';
import { Notices } from '../src/core/notices.js';
import { SendError } from '../src/core/deliveries.js';
import { openAtStart, restoreNotice } from '../src/core/restore.js';
import { runReport } from '../src/core/report.js';
import {
  applyPendingRestore,
  backupTo,
  restoreProblem,
  stageRestore,
} from '../src/db/backup.js';
import { OFFLINE_KEEP, OfflineDiscord } from '../src/discord/offline.js';
import { HEARTBEAT_KEY } from '../src/heartbeat.js';
import { FixtureWeb, fixtureSafeFetch } from '../src/providers/fixture-web.js';
import { createSources } from '../src/providers/index.js';
import type { Provider } from '../src/providers/types.js';
import { youtubeFixtures } from '../src/providers/youtube/fixtures.js';
import { createHarness, type Harness, OWNER } from './helpers.js';

// Phase 7 (PLAN.md section 10): nightly backups keeping 14, the restore
// tools, and a restore onto a clean folder that picks up where it left off
// with no repeats.

const YOUTUBE = '300000000000000002';
const LATER = '300000000000000005';
const START = Date.parse('2026-12-15T18:00:00Z');

const made: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of made.splice(0).reverse()) await close();
});

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ak-phase7-'));
  made.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function harness(options: { databasePath?: string } = {}): Harness {
  const h = createHarness(options);
  made.push(() => h.cleanup());
  return h;
}

function keeper(h: Harness, timeZone = 'UTC', notices?: Notices) {
  return new Housekeeping({
    store: h.store,
    dataDir: h.dataDir,
    timeZone,
    now: () => h.clock.now(),
    log: silentLogger,
    notices,
  });
}

describe('nightly backups', () => {
  it('backs up once a night after 3:30 AM, and makes up a missed night as soon as it runs', () => {
    const h = harness(); // Noon on 15 December.
    const nightly = keeper(h);
    // The bot was off at 3:30 this morning: today's is made now.
    expect(nightly.run().backup?.name).toBe('ak-notifier-2026-12-15.sqlite');
    expect(nightly.run().backup).toBeUndefined();

    h.clock.advance(15 * HOUR); // 3:00 AM on the 16th.
    expect(nightly.run().backup).toBeUndefined();
    h.clock.advance(31 * MINUTE);
    const backup = nightly.run().backup;
    expect(backup?.name).toBe('ak-notifier-2026-12-16.sqlite');
    expect(backupStatus(h.store)).toEqual({
      at: h.clock.now(),
      ok: true,
      name: 'ak-notifier-2026-12-16.sqlite',
      bytes: backup?.bytes,
    });
    // It opens, it is whole, and it is this bot's.
    const file = join(h.dataDir, 'backups', 'ak-notifier-2026-12-16.sqlite');
    expect(restoreProblem(file)).toBeUndefined();
    // Nothing half-written, and no journal, is left beside them.
    expect(readdirSync(join(h.dataDir, 'backups')).sort()).toEqual([
      'ak-notifier-2026-12-15.sqlite',
      'ak-notifier-2026-12-16.sqlite',
    ]);
  });

  it('runs at 3:30 AM in the server’s time zone', () => {
    const h = harness(); // 7:00 AM in New York.
    const nightly = keeper(h, 'America/New_York');
    expect(nightly.run().backup?.date).toBe('2026-12-15');
    h.clock.advance(20 * HOUR); // 3:00 AM in New York on the 16th.
    expect(nightly.run().backup).toBeUndefined();
    h.clock.advance(30 * MINUTE);
    expect(nightly.run().backup?.date).toBe('2026-12-16');
  });

  it('keeps the newest 14', () => {
    const h = harness();
    const nightly = keeper(h);
    for (let day = 0; day < 20; day++) {
      nightly.run();
      h.clock.advance(DAY);
    }
    const kept = listBackups(h.dataDir);
    expect(BACKUP_KEEP).toBe(14);
    expect(kept).toHaveLength(14);
    expect(kept[0]?.date).toBe('2027-01-03');
    expect(kept.at(-1)?.date).toBe('2026-12-21');
  });

  it('tries again an hour after a failure, and tells the owner', async () => {
    const h = harness();
    // Something is in the way of the backups folder.
    writeFileSync(join(h.dataDir, 'backups'), 'not a folder');
    const nightly = keeper(h, 'UTC', new Notices(h.store, OWNER, h.clock));
    expect(nightly.run().backup).toBeUndefined();
    const failed = backupStatus(h.store);
    expect(failed?.ok).toBe(false);
    expect(failed?.error).toBeTruthy();
    await h.engine.worker.runOnce();
    const [dm, ...more] = h.discord.messagesTo(dmDestination(OWNER));
    expect(more).toEqual([]);
    expect(dm?.content).toMatch(
      /^⚠️ Tonight’s backup of the bot’s database failed: .+\. I’ll try again in an hour\. The dashboard’s Settings can make one now\.$/,
    );

    // Not every five minutes: an hour later.
    h.clock.advance(30 * MINUTE);
    expect(nightly.run().backup).toBeUndefined();
    expect(backupStatus(h.store)?.at).toBe(failed?.at);
    rmSync(join(h.dataDir, 'backups'));
    h.clock.advance(31 * MINUTE);
    expect(nightly.run().backup?.name).toBe('ak-notifier-2026-12-15.sqlite');
    expect(backupStatus(h.store)?.ok).toBe(true);
  });

  it('removes half-written files a stop left behind, once they are an hour old', () => {
    const h = harness();
    const nightly = keeper(h);
    nightly.run();
    const dir = join(h.dataDir, 'backups');
    const partial = join(dir, '.ak-notifier-2026-12-16.sqlite.partial');
    const download = join(dir, '.download-1.sqlite');
    writeFileSync(partial, 'half');
    writeFileSync(download, 'half');
    const old = (h.clock.now() - 2 * HOUR) / 1000;
    utimesSync(download, old, old);
    expect(removeLeftovers(h.dataDir, h.clock.now())).toEqual([
      '.download-1.sqlite',
    ]);
    expect(existsSync(partial)).toBe(true);
    // The nightly backups themselves are never touched by this.
    expect(listBackups(h.dataDir)).toHaveLength(1);
  });

  it('cleans up old cards on the same rounds', () => {
    const h = harness();
    let pruned = 0;
    const nightly = new Housekeeping({
      store: h.store,
      dataDir: h.dataDir,
      timeZone: 'UTC',
      now: () => h.clock.now(),
      log: silentLogger,
      cards: { prune: () => pruned++ } as never,
    });
    nightly.run();
    nightly.run();
    expect(pruned).toBe(2);
  });
});

describe('the copy a restore sets aside', () => {
  it('is one whole file, even when the bot stopped without closing it', () => {
    const live = join(folder(), 'ak-notifier.db');
    const crashed = join(folder(), 'ak-notifier.db');
    const h = harness({ databasePath: live });
    h.follow();
    h.store.setSetting('marker', 'the last change before the crash');
    const backup = join(folder(), 'backup.sqlite');
    backupTo(h.store.db, backup, h.clock.now());
    // The files as a crash leaves them: the last change only in the journal.
    for (const extra of ['', '-wal', '-shm'])
      if (existsSync(live + extra)) copyFileSync(live + extra, crashed + extra);
    expect(existsSync(`${crashed}-wal`)).toBe(true);

    expect(stageRestore(crashed, readFileSync(backup))).toEqual({ ok: true });
    const kept = applyPendingRestore(crashed, h.clock.now()) ?? '';
    expect(existsSync(`${kept}-wal`)).toBe(false);
    const copy = new DatabaseSync(kept, { readOnly: true });
    expect(
      copy.prepare("SELECT value FROM settings WHERE key = 'marker'").get()
        ?.value,
    ).toBe('the last change before the crash');
    copy.close();
  });
});

describe('the backup and restore commands', () => {
  it('back up by hand, list the backups, and stage a checked restore', () => {
    const dataDir = folder();
    const h = harness({ databasePath: join(dataDir, 'ak-notifier.db') });
    h.follow();
    const env = { DATA_DIR: dataDir, DEFAULT_TIME_ZONE: 'UTC' };
    const lines: string[] = [];
    const write = (line: string) => lines.push(line);

    expect(runBackupCli([], env, write, h.clock.now())).toBe(0);
    expect(lines[0]).toMatch(
      /^Backed up to data\/backups\/ak-notifier-2026-12-15\.sqlite \(\d+ KB\)\.$/,
    );
    expect(lines[1]).toBe('It opens and is whole. 1 backup is kept there.');

    lines.length = 0;
    expect(runBackupCli(['--list'], env, write)).toBe(0);
    expect(lines).toEqual([
      expect.stringMatching(/^ak-notifier-2026-12-15\.sqlite {2}\d+ KB {2}/),
    ]);

    lines.length = 0;
    expect(runRestoreCli(['ak-notifier-2026-12-15.sqlite'], env, write)).toBe(
      0,
    );
    expect(lines).toEqual([
      'Checked ak-notifier-2026-12-15.sqlite: it opens and is whole.',
      'The backup was made Tue, Dec 15, 12:00 PM, with 1 follow.',
      'It is swapped in when the bot next starts.',
    ]);
    expect(existsSync(join(dataDir, 'ak-notifier.db.restore'))).toBe(true);

    lines.length = 0;
    writeFileSync(join(dataDir, 'junk.sqlite'), 'not a database');
    expect(runRestoreCli([join(dataDir, 'junk.sqlite')], env, write)).toBe(1);
    expect(lines).toEqual(['Not restored: It isn’t a database file.']);

    lines.length = 0;
    expect(runRestoreCli(['nothing.sqlite'], env, write)).toBe(1);
    expect(lines).toEqual([
      'There’s no backup at nothing.sqlite.',
      'The newest in data/backups is ak-notifier-2026-12-15.sqlite.',
    ]);
  });
});

// ---- A restore picks up where it left off ---------------------------------

/** What stays the same when the bot's folder is lost: YouTube, and Discord. */
interface World {
  clock: ManualClock;
  web: FixtureWeb;
  youtube: ReturnType<typeof youtubeFixtures>;
  discord: OfflineDiscord;
}

function world(): World {
  const clock = new ManualClock(START);
  const web = new FixtureWeb();
  return {
    clock,
    web,
    youtube: youtubeFixtures(web),
    discord: new OfflineDiscord({ now: () => clock.now() }),
  };
}

/** A copy of the bot on a folder, started as src/app.ts starts it. */
function startBot(w: World, dataDir: string) {
  const { store, restored } = openAtStart(
    join(dataDir, 'ak-notifier.db'),
    w.clock.now(),
    'UTC',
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
      now: () => w.clock.now(),
      fetch: w.web.fetch,
      safeFetch: fixtureSafeFetch(w.web).fetch,
      gapMs: 0,
    },
  );
  const engine = createEngine({
    store,
    providers: sources.providers,
    sender: w.discord,
    clock: w.clock,
    log: silentLogger,
    ownerId: OWNER,
    dataDir,
    jitter: 0,
  });
  if (restored)
    engine.notices.notifyOwner(
      `restored:${restored.at}`,
      restoreNotice(restored, 'UTC'),
    );
  recordStart(store, w.clock.now(), lastBeatBefore(store, restored));
  const youtube = sources.providers.find(
    (provider) => provider.id === 'youtube',
  ) as Provider;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await engine.scheduler.stop();
    await engine.worker.stop();
    store.db.close();
  };
  made.push(stop);
  const beat = () => store.setSetting(HEARTBEAT_KEY, String(w.clock.now()));
  return {
    store,
    restored,
    stop,
    beat,
    async follow(channelId: string) {
      const [candidate] = await youtube.resolve('@tinyworkshop');
      if (!candidate) throw new Error('No channel');
      const result = followItem(
        store,
        {
          provider: youtube,
          candidate,
          channelId,
          userId: OWNER,
          ownerId: OWNER,
        },
        w.clock.now(),
      );
      if (!result.ok) throw new Error(result.reason);
      await engine.scheduler.checkNow(result.sourceId);
      return result.followId;
    },
    /** Waits one check interval `times` times, sending what is due. */
    async settle(times = 1) {
      for (let i = 0; i < times; i++) {
        w.clock.advance(youtube.intervalMs(1) + SECOND);
        beat();
        await engine.scheduler.tick();
        await engine.worker.runOnce();
      }
    },
  };
}

function posted(w: World, destination: Destination): string[] {
  return w.discord.messagesTo(destination).map((sent) => sent.content);
}

/** Nothing was posted twice in the same place. */
function expectNoRepeats(w: World): void {
  const seen = w.discord.messages.map(
    (sent) => `${sent.destination} ${sent.content}`,
  );
  expect(new Set(seen).size).toBe(seen.length);
}

describe('Phase 7: done when', () => {
  it('a backup restores onto a clean folder and the bot picks up where it left off with no repeats', async () => {
    const w = world();
    const first = folder();
    const a = startBot(w, first);
    await a.follow(YOUTUBE);
    // A second channel gets each upload two hours late.
    a.store.updateFollow(await a.follow(LATER), { delayMinutes: 120 });
    expect(w.discord.messages).toEqual([]);

    w.youtube.publish('twVideo0011', w.clock.now());
    await a.settle(2);
    expect(posted(w, channelDestination(YOUTUBE))).toEqual([
      expect.stringContaining('Rebuilding a 1970s drum machine'),
    ]);
    expect(posted(w, channelDestination(LATER))).toEqual([]);

    // The backup, then the server is lost.
    const madeAt = w.clock.now();
    const backup = makeBackup(a.store, first, madeAt, 'UTC');
    await a.stop();

    // A clean folder on a new server: the backup copied over and restored
    // with scripts/restore.sh's command, then the bot started.
    w.clock.advance(20 * MINUTE);
    const second = folder();
    mkdirSync(join(second, 'backups'));
    copyFileSync(
      join(first, 'backups', backup.name),
      join(second, 'backups', backup.name),
    );
    expect(runRestoreCli([backup.name], { DATA_DIR: second }, () => {})).toBe(
      0,
    );
    const b = startBot(w, second);
    expect(b.restored?.backupMadeAt).toBe(madeAt);
    expect(b.restored?.skipped).toBe(0);
    await b.settle(3);

    // Nothing again: not the upload already posted, nor the ten before it.
    expect(posted(w, channelDestination(YOUTUBE))).toHaveLength(1);
    expect(posted(w, channelDestination(LATER))).toEqual([]);
    const [notice, ...more] = posted(w, dmDestination(OWNER));
    expect(more).toEqual([]);
    expect(notice).toMatch(
      /^♻️ Restored the bot’s data from the backup made .+, and picked up from there\./,
    );

    // The late channel's alert, still waiting in the backup, goes out once.
    w.clock.advance(2 * HOUR);
    await b.settle();
    expect(posted(w, channelDestination(LATER))).toEqual([
      expect.stringContaining('Rebuilding a 1970s drum machine'),
    ]);

    // And a new upload posts once in each channel.
    w.youtube.publish('twVideo0013', w.clock.now());
    await b.settle(2);
    w.clock.advance(2 * HOUR);
    await b.settle(2);
    expect(posted(w, channelDestination(YOUTUBE))).toHaveLength(2);
    expect(posted(w, channelDestination(LATER))).toHaveLength(2);
    expectNoRepeats(w);
  });

  it('restoring an older backup in place sends nothing the copy before already sent', async () => {
    const w = world();
    const dir = folder();
    const a = startBot(w, dir);
    a.beat();
    await a.follow(YOUTUBE);
    a.store.updateFollow(await a.follow(LATER), { delayMinutes: 120 });
    w.youtube.publish('twVideo0011', w.clock.now());
    await a.settle(2);
    const backup = makeBackup(a.store, dir, w.clock.now(), 'UTC');

    // The bot carries on after the backup: the late alert goes out, and a
    // new upload posts (its late alert still waiting).
    w.clock.advance(2 * HOUR);
    await a.settle();
    w.youtube.publish('twVideo0013', w.clock.now());
    await a.settle(2);
    expect(posted(w, channelDestination(YOUTUBE))).toHaveLength(2);
    expect(posted(w, channelDestination(LATER))).toHaveLength(1);
    const lastAlive = w.clock.now();

    // The owner restores the backup from the dashboard; the bot restarts.
    const file = join(dir, 'backups', backup.name);
    expect(
      stageRestore(join(dir, 'ak-notifier.db'), readFileSync(file)),
    ).toEqual({ ok: true });
    await a.stop();
    w.clock.advance(MINUTE);
    const b = startBot(w, dir);
    expect(b.restored?.cut).toBe(lastAlive);
    // The late alert for the first upload was waiting in the backup, but
    // the copy before sent it.
    expect(b.restored?.skipped).toBe(1);
    expect(existsSync(b.restored?.kept ?? '')).toBe(true);
    await b.settle(3);
    expect(posted(w, channelDestination(YOUTUBE))).toHaveLength(2);
    expect(posted(w, channelDestination(LATER))).toHaveLength(1);

    // Each one not sent again is in Activity with why, and can be resent.
    const notSent = b.store
      .activity({ limit: 20, status: ['skipped'] })
      .map((row) => activityEntry(row, w.clock.now(), 'UTC'));
    expect(notSent.map((entry) => [entry.destination.id, entry.title])).toEqual(
      [
        [YOUTUBE, expect.stringContaining('tape loop') as unknown],
        [LATER, expect.stringContaining('drum machine') as unknown],
      ],
    );
    for (const entry of notSent) {
      expect(entry.state).toBe('filtered');
      expect(entry.reason).toMatch(
        /^Not sent: it was due before the restore on .+, so the copy of the bot before the restore sent it\. Resend it if it didn’t\.$/,
      );
      expect(entry.canResend).toBe(true);
    }

    // The second upload's late alert was due after the restore: it goes out
    // once, as the copy before would have sent it.
    w.clock.advance(2 * HOUR);
    await b.settle();
    expect(posted(w, channelDestination(LATER))).toHaveLength(2);

    // Uploads after the restore post as usual.
    w.youtube.publish('twVideo0016', w.clock.now());
    await b.settle(2);
    expect(posted(w, channelDestination(YOUTUBE))).toHaveLength(3);
    expectNoRepeats(w);

    // Activity's report counts the minute the restart took as time off, not
    // the hours since the backup.
    const report = runReport(b.store, w.clock.now(), 7, 'UTC');
    expect(report.starts).toBe(2);
    expect(report.longestGap?.minutes).toBe(1);
  });
});

describe('the last 7 days on Activity', () => {
  it('says nothing was missed or posted twice, with what went out and when the bot was off', async () => {
    const h = harness();
    h.follow();
    await h.cycle();
    h.publish({ title: 'Episode one' });
    await h.cycle();
    h.publish({ title: 'Episode two' });
    await h.cycle();
    // Two starts: a reboot that kept the bot off for 12 minutes.
    recordStart(h.store, h.clock.now() - 3 * DAY, null);
    recordStart(
      h.store,
      h.clock.now() - DAY,
      h.clock.now() - DAY - 12 * MINUTE,
    );

    const report = runReport(h.store, h.clock.now(), 7, 'UTC');
    expect(report.counts).toEqual({
      sent: 2,
      digests: 0,
      filtered: 0,
      held: 0,
      failed: 0,
    });
    expect(report.repeats).toEqual([]);
    expect(report.missed).toEqual([]);
    expect(report.starts).toBe(2);
    expect(report.longestGap).toEqual({
      minutes: 12,
      at: h.clock.now() - DAY,
    });
  });

  it('lists repeats, failures, stuck retries and releases that never posted', async () => {
    const h = harness();
    const followId = h.follow();
    await h.cycle();
    // The source lists the same episode again under a new ID.
    h.publish({ title: 'The Lantern Fleet' });
    await h.cycle();
    h.publish({ title: 'The Lantern Fleet' });
    await h.cycle();
    // Discord turns one down for good, and keeps failing another.
    h.publish({ title: 'Refused' });
    h.discord.failNext(new SendError('Missing Access', { retryable: false }));
    await h.cycle();
    h.publish({ title: 'Still trying' });
    for (let i = 0; i < 8; i++)
      h.discord.failNext(new SendError('Discord is down', { retryable: true }));
    await h.cycle();
    h.clock.advance(2 * HOUR);
    await h.engine.worker.runOnce();
    // A release that was due three hours ago is still waiting.
    const source = h.store.getFollow(followId)?.sourceId ?? 0;
    h.store.replaceUpcoming(
      source,
      [
        {
          kind: 'episode',
          externalId: 'later',
          title: 'The Last Harbour',
          airsAt: h.clock.now() - 3 * HOUR,
        },
      ],
      h.clock.now(),
    );

    const report = runReport(h.store, h.clock.now(), 7, 'UTC');
    expect(report.repeats).toEqual([
      expect.objectContaining({
        kind: 'repeat',
        title: 'Saltwater Kings: The Lantern Fleet',
        times: 2,
        followId,
      }),
    ]);
    expect(report.missed.map((each) => [each.kind, each.title])).toEqual([
      ['failed', 'Saltwater Kings: Refused'],
      ['stuck', 'Saltwater Kings: Still trying'],
      ['overdue', 'Saltwater Kings: The Last Harbour'],
    ]);
    expect(report.missed[2]?.why).toMatch(
      /^It was due .+ and hasn’t posted yet\. Its source is checked until it does\.$/,
    );
    expect(report.counts.failed).toBe(1);
  });
});

describe('offline mode', () => {
  it('keeps only the newest messages in its file', async () => {
    const dir = folder();
    const file = join(dir, 'offline-discord.json');
    const discord = new OfflineDiscord({ file });
    for (let i = 0; i < OFFLINE_KEEP + 20; i++)
      await discord.send(
        channelDestination(YOUTUBE),
        { content: `Message ${i}`, allowedUserIds: [] },
        `nonce-${i}`,
      );
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { id: string }[];
    expect(saved).toHaveLength(OFFLINE_KEEP);
    // After a restart, numbering carries on from the newest.
    const again = new OfflineDiscord({ file });
    const { messageId } = await again.send(
      channelDestination(YOUTUBE),
      { content: 'After', allowedUserIds: [] },
      'nonce-after',
    );
    expect(messageId).toBe(`offline-${OFFLINE_KEEP + 21}`);
  });
});
