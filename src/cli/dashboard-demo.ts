import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArtLoader } from '../core/art-loader.js';
import { CardMaker } from '../core/cards.js';
import { newThemeId, themeData } from '../core/custom-themes.js';
import { DAY, HOUR, ManualClock, MINUTE, SECOND } from '../core/clock.js';
import { createEngine } from '../core/engine.js';
import { followItem } from '../core/follows.js';
import { followServer, saveProfile } from '../core/robrun.js';
import { silentLogger } from '../core/logger.js';
import { DROP_TIME_SETTING } from '../core/release.js';
import { saveDigestTimes } from '../core/settings.js';
import { openDatabase } from '../db/database.js';
import { Store } from '../db/store.js';
import { OfflineDiscord } from '../discord/offline.js';
import {
  animeFixtures,
  STARFALL_COURIER,
} from '../providers/anime/fixtures.js';
import { FixtureWeb, fixtureSafeFetch } from '../providers/fixture-web.js';
import { createSources } from '../providers/index.js';
import { IRON_LANTERN, mangaFixtures } from '../providers/manga/fixtures.js';
import {
  ROBRUN_FIXTURE_TIME,
  RobRunWorld,
} from '../providers/robrun/fixtures.js';
import {
  getLatest,
  OPENINGS_ID,
  profileSchema,
} from '../providers/robrun/model.js';
import {
  LIGHTHOUSE_KEEPERS,
  tmdbFixtures,
} from '../providers/tmdb-fixtures.js';
import {
  GLASS_ORCHARD,
  SALTWATER_KINGS,
  tvFixtures,
} from '../providers/tv/fixtures.js';
import {
  LANTERN_FIELDS,
  twitchFixtures,
} from '../providers/twitch/fixtures.js';
import type { Provider } from '../providers/types.js';
import { youtubeFixtures } from '../providers/youtube/fixtures.js';
import { WorkerRenderer } from '../render/pool.js';
import { THEMES } from '../render/themes.js';
import { VERSION } from '../version.js';
import { buildWeb } from '../web/server.js';

// `npm run demo:dashboard`: the dashboard on saved fixtures, offline and with
// no keys, at http://127.0.0.1:8421. A throwaway database is filled with
// follows and a day of alerts (sent, filtered, held and waiting for a
// digest), then the real web server serves it. A small proxy in front adds
// the Tailscale login header, as `tailscale serve` does on the server. Ctrl+C
// stops it and deletes everything.

const PORT = Number(process.env.DEMO_PORT ?? 8421);
const PUBLIC_URL = `http://127.0.0.1:${PORT}`;
const LOGIN = 'owner@example.com';
const OWNER = '200000000000000001';
const FRIEND = '200000000000000002';
const CHANNELS = {
  tv: { id: '300000000000000010', name: 'tv' },
  anime: { id: '300000000000000011', name: 'anime' },
  movies: { id: '300000000000000012', name: 'movies' },
  manga: { id: '300000000000000013', name: 'manga' },
  youtube: { id: '300000000000000014', name: 'youtube' },
  twitch: { id: '300000000000000015', name: 'twitch' },
  games: { id: '300000000000000016', name: 'games' },
};
const PEOPLE = new Map([
  [OWNER, 'Owner'],
  [FRIEND, 'Friend'],
]);
const TIME_ZONE = 'America/Chicago';
const START = Date.parse('2026-12-15T18:00:00Z');

const dataDir = mkdtempSync(join(tmpdir(), 'ak-dashboard-demo-'));
const clock = new ManualClock(START);
const databasePath = join(dataDir, 'ak-notifier.sqlite');
const store = new Store(openDatabase(databasePath));
const discord = new OfflineDiscord({ now: () => clock.now() });
const web = new FixtureWeb();
const youtube = youtubeFixtures(web);
const twitch = twitchFixtures(web);
tvFixtures(web);
tmdbFixtures(web);
animeFixtures(web);
mangaFixtures(web);
// MetaForge's saved lists, moved to line up with the demo's clock.
const robrun = new RobRunWorld(
  web,
  () => clock.now(),
  START - ROBRUN_FIXTURE_TIME,
);
const { providers, metaforge } = createSources(
  {
    youtubeApiKey: 'fixture-key',
    twitchClientId: 'fixture-id',
    twitchClientSecret: 'fixture-secret',
    spotifyClientId: undefined,
    spotifyClientSecret: undefined,
    appSecret: undefined,
    publicUrl: undefined,
    tmdbApiKey: 'fixture-tmdb-key',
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
const renderer = new WorkerRenderer();
const cards = new CardMaker({
  dataDir,
  renderer,
  loadArt: createArtLoader({ fetch: web.fetch }),
  log: silentLogger,
  now: () => clock.now(),
});
const engine = createEngine({
  store,
  providers,
  sender: discord,
  clock,
  log: silentLogger,
  ownerId: OWNER,
  dataDir,
  jitter: 0,
  cards,
  timeZone: TIME_ZONE,
});

const provider = (id: string): Provider => {
  const found = providers.find((each) => each.id === id);
  if (!found) throw new Error(`No ${id} source`);
  return found;
};
const follow = async (
  id: string,
  input: string,
  channelId: string,
  users: [string, 'ping' | 'dm' | 'silent'][] = [[OWNER, 'ping']],
): Promise<number> => {
  const source = provider(id);
  const [candidate] = await source.resolve(input);
  if (!candidate) throw new Error(`${input} not found`);
  let followId = 0;
  for (const [userId, mode] of users) {
    const result = followItem(
      store,
      { provider: source, candidate, channelId, userId, ownerId: OWNER },
      clock.now(),
    );
    if (!result.ok) throw new Error(result.reason);
    followId = result.followId;
    store.upsertSubscriber(followId, userId, mode, clock.now());
  }
  await engine.scheduler.checkNow(store.getFollow(followId)?.sourceId ?? 0);
  return followId;
};
/** Runs the engine to this moment, jumping to whatever is due next. */
const runUntil = async (time: number) => {
  while (clock.now() < time) {
    clock.advance(Math.min(time - clock.now(), 5 * MINUTE));
    await engine.scheduler.tick();
    await engine.worker.runOnce();
  }
};

async function fill(): Promise<void> {
  store.setSetting(DROP_TIME_SETTING, '08:00');
  saveDigestTimes(store, { daily: 18 * 60, weeklyDay: 0, weekly: 18 * 60 });
  store.updateUser(
    FRIEND,
    { timeZone: TIME_ZONE, quietStart: 9 * 60, quietEnd: 21 * 60 },
    clock.now(),
  );
  const cinematic = themeData(THEMES.cinematic);
  store.saveTheme(
    {
      id: newThemeId(store, 'Midnight Cinema'),
      name: 'Midnight Cinema',
      data: {
        ...cinematic,
        name: 'Midnight Cinema',
        colors: {
          ...cinematic.colors,
          background: '#0B1026',
          accent: '#7FB2FF',
        },
      },
    },
    clock.now(),
  );
  store.saveTemplate('Short and sweet', '{title} is out {when}', clock.now());

  await follow(
    'tv',
    `https://www.tvmaze.com/shows/${SALTWATER_KINGS}`,
    CHANNELS.tv.id,
  );
  const orchard = await follow(
    'tv',
    `https://www.tvmaze.com/shows/${GLASS_ORCHARD}`,
    CHANNELS.tv.id,
  );
  store.updateFollow(orchard, { deliveryMode: 'daily' });
  await follow(
    'anime',
    `https://anilist.co/anime/${STARFALL_COURIER}`,
    CHANNELS.anime.id,
  );
  const movie = await follow(
    'movie',
    `https://www.themoviedb.org/movie/${LIGHTHOUSE_KEEPERS}`,
    CHANNELS.movies.id,
  );
  store.updateFollow(movie, { pausedUntil: START + 10 * DAY });
  await follow(
    'manga',
    `https://mangadex.org/title/${IRON_LANTERN}`,
    CHANNELS.manga.id,
  );
  await follow('youtube', '@tinyworkshop', CHANNELS.youtube.id, [
    [OWNER, 'ping'],
    [FRIEND, 'dm'],
  ]);
  await follow(
    'twitch',
    'https://www.twitch.tv/lanternfields',
    CHANNELS.twitch.id,
  );
  await engine.worker.runOnce();

  // Rob Run in the games channel: the owner wants every new server, a friend
  // the daily one and a 15-minute warning; both follow a server of their own.
  store.setSetting('channel.games', CHANNELS.games.id);
  for (const [userId, profile] of [
    [OWNER, { on: true, every: true, limitMinutes: 60 }],
    [FRIEND, { on: true, soon: true, reminders: [360, 60] }],
  ] as const) {
    const saved = saveProfile(
      store,
      userId,
      profileSchema.parse(profile),
      clock.now(),
    );
    if (!saved.ok) throw new Error(saved.reason);
  }
  for (const source of store.followedSources(OPENINGS_ID))
    await engine.scheduler.checkNow(source.id);
  const mine = getLatest(store, 'na', 'first-timers')?.newest[2];
  if (mine)
    for (const userId of [OWNER, FRIEND]) {
      const followed = followServer(
        store,
        {
          region: 'na',
          type: 'first-timers',
          id: mine.id,
          startTs: mine.startTs,
          name: mine.name,
          userId,
          ownerId: OWNER,
        },
        clock.now(),
      );
      if (!followed.ok) throw new Error(followed.reason);
    }

  // A video, then a Short (filtered: Shorts are off), then a stream.
  clock.advance(HOUR);
  youtube.publish('twVideo0011', clock.now());
  youtube.publish('twVideo0012', clock.now());
  await runUntil(clock.now() + 30 * MINUTE);
  twitch.goLive(LANTERN_FIELDS, clock.now());
  await runUntil(clock.now() + 30 * MINUTE);
  // A new Rob Run server opens.
  robrun.open('na', 'first-timers', { id: 6402, name: 'Dos Pinos' });
  await runUntil(clock.now() + 10 * MINUTE);
  // A day goes by: TV and anime air on schedule.
  await runUntil(START + DAY - 3 * HOUR);
  // Friend's quiet hours have started again: their DM is held.
  youtube.publish('twVideo0013', clock.now());
  await runUntil(START + DAY - 2 * HOUR);
  clock.advance(SECOND);
}

/** Stands in for `tailscale serve`: adds the owner's login to each request. */
function proxyTo(port: number) {
  return createServer((incoming, outgoing) => {
    const forward = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: incoming.method,
        path: incoming.url,
        headers: { ...incoming.headers, 'tailscale-user-login': LOGIN },
      },
      (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(outgoing);
      },
    );
    forward.on('error', () => {
      outgoing.writeHead(502);
      outgoing.end();
    });
    incoming.pipe(forward);
  });
}

async function main(): Promise<void> {
  process.stdout.write('Filling a demo database from fixtures…\n');
  await fill();
  const app = buildWeb({
    ownerLogin: LOGIN,
    publicUrl: PUBLIC_URL,
    appSecret: undefined,
    spotify: undefined,
    log: silentLogger,
    now: () => clock.now(),
    version: `${VERSION} (demo)`,
    timeZone: TIME_ZONE,
    appDir: fileURLToPath(new URL('../dashboard/', import.meta.url)),
    dashboard: {
      store,
      providers,
      now: () => clock.now(),
      timeZone: TIME_ZONE,
      ownerId: OWNER,
      version: `${VERSION} (demo)`,
      startedAt: START,
      log: silentLogger,
      databasePath,
      dataDir,
      cards,
      send: async (destination, message) => {
        await discord.send(destination, message, `demo-${Date.now()}`);
      },
      directory: {
        channels: () => Object.values(CHANNELS),
        names: (ids) =>
          Promise.resolve(
            new Map(
              ids.flatMap((id) => {
                const name = PEOPLE.get(id);
                return name ? [[id, name] as const] : [];
              }),
            ),
          ),
      },
      checkNow: (sourceId) => engine.scheduler.checkNow(sourceId),
      metaforge,
      robrunCycleHours: 168,
    },
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  const appPort = typeof address === 'object' && address ? address.port : 0;
  const proxy = proxyTo(appPort);
  await new Promise<void>((resolve) =>
    proxy.listen(PORT, '127.0.0.1', resolve),
  );
  process.stdout.write(
    `The dashboard, on fixtures: ${PUBLIC_URL}\nTimes are frozen at the demo's clock. Ctrl+C stops it and deletes the demo data.\n`,
  );

  const stop = () => {
    proxy.close();
    void app
      .close()
      .then(() => renderer.close())
      .finally(() => {
        store.db.close();
        rmSync(dataDir, { recursive: true, force: true });
        process.exit(0);
      });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(1);
});
