import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArtLoader } from './core/art-loader.js';
import { CardMaker } from './core/cards.js';
import { HOUR, MINUTE, ManualClock, SECOND } from './core/clock.js';
import { createEngine } from './core/engine.js';
import { silentLogger } from './core/logger.js';
import { followServer, saveProfile, setRobRunChannel } from './core/robrun.js';
import { openDatabase } from './db/database.js';
import { Store } from './db/store.js';
import { OfflineDiscord, type OfflineMessage } from './discord/offline.js';
import { FixtureWeb } from './providers/fixture-web.js';
import type { Fetch } from './providers/http.js';
import { createRobRun } from './providers/robrun/index.js';
import {
  ROBRUN_FIXTURE_TIME,
  RobRunWorld,
} from './providers/robrun/fixtures.js';
import {
  DEFAULT_CYCLE_HOURS,
  profileSchema,
} from './providers/robrun/model.js';
import type { Renderer } from './render/pool.js';

// The Rob Run part of npm run demo (PLAN-ROBRUN.md): MetaForge's server lists
// as saved on Thursday 17 December 2026 at 21:11 UTC, on a clock starting
// then. The owner wants every new US Fresh Fish server, at most one alert an
// hour; a friend wants only the daily server, with a warning 15 minutes
// before. The owner follows their own server through its last hours.

const OWNER = '200000000000000001';
const FRIEND = '200000000000000002';
const GAMES = '300000000000000020';
const START = ROBRUN_FIXTURE_TIME;
const TIME_ZONE = 'America/Chicago';
const CYCLE = DEFAULT_CYCLE_HOURS * HOUR;

export async function runRobRunDemo(
  write: (line: string) => void,
  options: {
    renderer: Renderer;
    cardsOut: string;
    expect: (ok: boolean, what: string) => void;
    firstStep: number;
  },
): Promise<void> {
  const { expect } = options;
  const dataDir = mkdtempSync(join(tmpdir(), 'ak-demo-robrun-'));
  const clock = new ManualClock(START);
  const store = new Store(openDatabase(':memory:'));
  const discord = new OfflineDiscord({ now: () => clock.now() });
  const web = new FixtureWeb();
  const world = new RobRunWorld(web, () => clock.now());
  // When each MetaForge request went out, on the demo's clock.
  const asked: { at: number; url: string }[] = [];
  const logged: Fetch = (input, init) => {
    asked.push({
      at: clock.now(),
      url: input instanceof Request ? input.url : String(input),
    });
    return web.fetch(input, init);
  };
  const robrun = createRobRun({
    store,
    now: () => clock.now(),
    fetch: logged,
    gapMs: 0,
    countApiCall: (service, count = 1) =>
      store.countApiCall(service, '2026-12-17', count),
  });
  const cards = new CardMaker({
    dataDir,
    renderer: options.renderer,
    loadArt: createArtLoader({ fetch: web.fetch }),
    log: silentLogger,
    now: () => clock.now(),
  });
  const engine = createEngine({
    store,
    providers: [robrun.openings, robrun.server],
    sender: discord,
    clock,
    log: silentLogger,
    ownerId: OWNER,
    dataDir,
    jitter: 0,
    cards,
    timeZone: TIME_ZONE,
  });

  let number = options.firstStep;
  const step = (title: string) => write(`\n${number++}. ${title}`);
  let shown = 0;
  const newMessages = (): OfflineMessage[] => {
    const fresh = discord.messages.slice(shown);
    shown = discord.messages.length;
    return fresh;
  };
  const clockText = (time: number) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: TIME_ZONE,
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
    }).format(time);
  const show = (messages: OfflineMessage[]) => {
    if (messages.length === 0) write('    (nothing posted)');
    for (const message of messages) {
      write(
        `    ${message.destination === `channel:${GAMES}` ? '#games' : message.destination}, ${clockText(message.sentAt)}:`,
      );
      write(
        `      ${message.content
          .replaceAll(`<@${OWNER}>`, '@Owner')
          .replaceAll(`<@${FRIEND}>`, '@Friend')}`,
      );
      if (message.card) write(`      [card: ${message.card.alt}]`);
      if (message.linkButton) write(`      [${message.linkButton.label}]`);
    }
  };
  mkdirSync(options.cardsOut, { recursive: true });
  const keep = (message: OfflineMessage | undefined, name: string) => {
    if (!message?.card) return;
    copyFileSync(cards.path(message.card.file), join(options.cardsOut, name));
  };
  const runUntil = async (time: number) => {
    while (clock.now() < time) {
      const due = nextDue(store) ?? time;
      clock.advance(
        Math.min(time, Math.max(clock.now() + SECOND, due)) - clock.now(),
      );
      await engine.scheduler.tick();
      await engine.worker.runOnce();
    }
  };
  const pings = (message: OfflineMessage | undefined) =>
    [OWNER, FRIEND].filter((id) => message?.content.includes(`<@${id}>`));

  try {
    step(
      'The owner turns on Rob Run in #games: every new US Fresh Fish server, at most one alert an hour. A friend wants only the daily server, and a warning 15 minutes before.',
    );
    setRobRunChannel(store, GAMES);
    for (const [userId, profile] of [
      [OWNER, { on: true, every: true, limitMinutes: 60 }],
      [FRIEND, { on: true, soon: true }],
    ] as const) {
      const saved = saveProfile(
        store,
        userId,
        profileSchema.parse(profile),
        clock.now(),
      );
      if (!saved.ok) throw new Error(`Demo check failed: ${saved.reason}`);
    }
    await runUntil(START + MINUTE);
    const seeded = newMessages();
    show(seeded);
    expect(
      seeded.length === 0,
      'the first check records the 25 servers listed and posts nothing',
    );

    step(
      'A new server opens. MetaForge also lists, late, one that opened almost a week ago.',
    );
    const old = { id: 1907, name: 'Old Mesa', startTs: START - 166 * HOUR };
    world.open('na', 'first-timers', old);
    world.open('na', 'first-timers', { id: 6501, name: 'Pine Laguna' });
    await runUntil(START + 15 * MINUTE);
    const opened = newMessages();
    show(opened);
    keep(opened[0], 'robrun-open.png');
    expect(
      opened.length === 1 &&
        opened[0]?.content.includes('6501 Pine Laguna') === true &&
        pings(opened[0]).join() === OWNER,
      'one message, pinging only the owner; the late listing is recorded quietly',
    );

    step(
      'Old Mesa is the owner’s server: “This is my server”. It wipes in 2 hours; the 24-hour reminder has passed, so it is skipped.',
    );
    const followed = followServer(
      store,
      {
        region: 'na',
        type: 'first-timers',
        ...old,
        userId: OWNER,
        ownerId: OWNER,
      },
      clock.now(),
    );
    if (!followed.ok) throw new Error(`Demo check failed: ${followed.reason}`);
    const wipe = old.startTs + CYCLE;
    await runUntil(wipe);
    world.close('na', 'first-timers', old.id);
    await runUntil(wipe + 10 * MINUTE);
    const mine = newMessages();
    show(mine);
    const reminder = mine.find((message) =>
      message.content.startsWith('Your server wipes in 1 hour'),
    );
    const wiped = mine.find((message) =>
      message.content.startsWith('Your server wiped'),
    );
    keep(wiped, 'robrun-wiped.png');
    expect(
      mine.length === 2 &&
        reminder !== undefined &&
        wiped !== undefined &&
        pings(reminder).join() === OWNER &&
        store.getFollow(followed.follow.id)?.endedAt !== null,
      'the 1-hour reminder, then “wiped” once it closed; the follow is finished',
    );

    step(
      'The US daily server opens at 7:00 PM Chicago time (01:00 UTC). The friend hears 15 minutes before.',
    );
    const daily = world.nextDaily('na');
    await runUntil(daily);
    world.open('na', 'first-timers', {
      id: 6620,
      name: 'Nuevo Cerro',
      scheduled: true,
    });
    await runUntil(daily + 10 * MINUTE);
    const evening = newMessages();
    show(evening);
    const soon = evening.find((message) => message.content.includes('opens'));
    const open = evening.find((message) =>
      message.content.includes('6620 Nuevo Cerro'),
    );
    expect(
      evening.length === 2 &&
        pings(soon).join() === FRIEND &&
        pings(open).join() === [OWNER, FRIEND].join() &&
        open !== undefined &&
        open.sentAt - daily <= 10 * MINUTE,
      'the warning for the friend, then the daily server within 10 minutes for both: the daily server skips the owner’s hourly limit',
    );

    step('MetaForge, the whole time.');
    const requests = asked;
    const perMinute = new Map<number, number>();
    for (const request of requests) {
      const minute = Math.floor(request.at / MINUTE);
      perMinute.set(minute, (perMinute.get(minute) ?? 0) + 1);
    }
    const most = Math.max(0, ...perMinute.values());
    write(
      `    ${requests.length} requests over ${Math.round((clock.now() - START) / HOUR)} hours, at most ${most} in a minute; only US Fresh Fish was asked for.`,
    );
    expect(
      most <= 10 &&
        requests.every((request) =>
          request.url.includes('region=na&type=first-timers'),
        ),
      'under 10 requests a minute, and only for what someone switched on',
    );
  } finally {
    store.db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

/** When the next running source check or delivery attempt is due. */
function nextDue(store: Store): number | undefined {
  const row = store.db
    .prepare(
      `SELECT MIN(t) AS t FROM (
         SELECT MIN(next_check_at) AS t FROM sources s
           WHERE EXISTS (SELECT 1 FROM follows f WHERE f.source_id = s.id AND f.ended_at IS NULL)
         UNION ALL
         SELECT MIN(next_attempt_at) FROM deliveries WHERE status = 'pending')`,
    )
    .get();
  return row?.t === null || row?.t === undefined ? undefined : Number(row.t);
}
