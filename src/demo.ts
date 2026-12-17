import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArtLoader } from './core/art-loader.js';
import { runBackupDemo } from './demo-backup.js';
import { runGamesSitesDemo } from './demo-games-sites.js';
import { runRobRunDemo } from './demo-robrun.js';
import { runReleaseDemo } from './demo-releases.js';
import { CardMaker, resolveTheme, SETTINGS } from './core/cards.js';
import { HOUR, MINUTE, ManualClock, SECOND } from './core/clock.js';
import { SendError } from './core/deliveries.js';
import { createEngine, type Engine } from './core/engine.js';
import { silentLogger } from './core/logger.js';
import {
  channelDestination,
  type Destination,
  dmDestination,
} from './core/message.js';
import { followItem } from './core/follows.js';
import { addFollow } from './core/rules.js';
import { FAILURES_BEFORE_UNHEALTHY } from './core/scheduler.js';
import { buildStatusReport } from './core/status.js';
import { openDatabase } from './db/database.js';
import { Store } from './db/store.js';
import { OfflineDiscord, type OfflineMessage } from './discord/offline.js';
import { publishFakeItem, setFakeFailures } from './providers/fake/index.js';
import { FixtureWeb, fixtureSafeFetch } from './providers/fixture-web.js';
import { createSources } from './providers/index.js';
import { NIGHT_SIGNAL, spotifyFixtures } from './providers/spotify/fixtures.js';
import { LANTERN_FIELDS, twitchFixtures } from './providers/twitch/fixtures.js';
import { RETURN_GRACE_MS } from './providers/twitch/index.js';
import type { Provider } from './providers/types.js';
import { youtubeFixtures } from './providers/youtube/fixtures.js';
import { buildWeb } from './web/server.js';
import type { Renderer } from './render/pool.js';
import { WorkerRenderer } from './render/pool.js';
import { THEME_IDS, THEMES } from './render/themes.js';
import { VERSION } from './version.js';

// `npm run demo`: drives the whole engine from fixtures, with no keys, no
// network and no Discord. Time is simulated, so it finishes in a second.
// Each step checks its own result, so a broken engine makes the demo fail.

const OWNER = '200000000000000001';
const FRIEND = '200000000000000002';
const SHOWS = '300000000000000001';
const YOUTUBE = '300000000000000002';
const TWITCH = '300000000000000003';
const PODCASTS = '300000000000000004';
const SHOW = 'saltwater-kings';
const PUBLIC_URL = 'https://ak-server.example.ts.net:8443';
const TAILSCALE_LOGIN = 'owner@example.com';

const names = new Map<Destination, string>([
  [channelDestination(SHOWS), '#shows'],
  [channelDestination(YOUTUBE), '#youtube'],
  [channelDestination(TWITCH), '#twitch'],
  [channelDestination(PODCASTS), '#podcasts'],
  [dmDestination(OWNER), 'DM to the owner'],
  [dmDestination(FRIEND), 'DM to Friend'],
]);
const people = new Map([
  [OWNER, '@Owner'],
  [FRIEND, '@Friend'],
]);

class SimulatedCrash extends Error {}

/** Where the demo leaves the cards it drew, for a look. */
export const DEMO_CARDS_DIR = join(tmpdir(), 'ak-notifier-demo-cards');

export async function runDemo(
  write: (line: string) => void,
  options: { renderer?: Renderer; cardsOut?: string } = {},
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'ak-demo-'));
  const clock = new ManualClock(Date.parse('2026-12-15T18:00:00Z'));
  const store = new Store(openDatabase(':memory:'));
  const discord = new OfflineDiscord({ now: () => clock.now() });
  // The real YouTube, Twitch and Spotify code, talking to saved responses.
  const web = new FixtureWeb();
  const youtube = youtubeFixtures(web);
  const twitch = twitchFixtures(web);
  const spotify = spotifyFixtures(web);
  const sources = createSources(
    {
      youtubeApiKey: 'fixture-key',
      twitchClientId: 'fixture-id',
      twitchClientSecret: 'fixture-secret',
      spotifyClientId: 'fixture-id',
      spotifyClientSecret: 'fixture-secret',
      appSecret: 'demo-app-secret-0123456789abcdef0123',
      publicUrl: PUBLIC_URL,
      tmdbApiKey: 'fixture-tmdb-key',
      itadApiKey: undefined,
      mangaLanguages: ['en'],
    },
    {
      store,
      now: () => clock.now(),
      fetch: web.fetch,
      safeFetch: fixtureSafeFetch(web).fetch,
      fakeIntervalMs: 10 * SECOND,
      gapMs: 0,
    },
  );
  const { providers } = sources;
  const source_ = (id: string): Provider => {
    const found = providers.find((provider) => provider.id === id);
    if (!found) throw new Error(`Demo check failed: no ${id} source`);
    return found;
  };
  const renderer = options.renderer ?? new WorkerRenderer();
  const cardsOut = options.cardsOut ?? DEMO_CARDS_DIR;
  const cards = new CardMaker({
    dataDir,
    renderer,
    // Thumbnails and covers come from the saved responses too.
    loadArt: createArtLoader({ fetch: web.fetch }),
    log: silentLogger,
    now: () => clock.now(),
  });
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
      cards,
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
      write(
        `      ${content.replaceAll('\n', '\n      ')}${message.editedAt ? '  (edited)' : ''}`,
      );
      if (message.card) write(`      [card: ${message.card.alt}]`);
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
    const card = first[0]?.card;
    expect(
      card !== undefined && existsSync(cards.path(card.file)),
      'with its card attached, and alt text describing it',
    );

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

    mkdirSync(cardsOut, { recursive: true });
    const keep = (message: OfflineMessage | undefined, name: string) => {
      if (!message?.card) return;
      copyFileSync(cards.path(message.card.file), join(cardsOut, name));
    };
    // Waits one check interval of a source, then lets deliveries go out.
    const settle = async (provider: Provider, times = 1) => {
      for (let i = 0; i < times; i++) {
        clock.advance(provider.intervalMs(1) + SECOND);
        await engine.scheduler.tick();
        await engine.worker.runOnce();
      }
      // Stale items wait 2 minutes, to be gathered into one digest.
      clock.advance(2 * MINUTE + SECOND);
      await engine.worker.runOnce();
    };
    const follow = async (
      provider: Provider,
      input: string,
      channelId: string,
      users: string[],
    ) => {
      const [candidate] = await provider.resolve(input);
      if (!candidate) throw new Error(`Demo check failed: ${input} not found`);
      let sourceId = 0;
      for (const userId of users) {
        const result = followItem(
          store,
          { provider, candidate, channelId, userId, ownerId: OWNER },
          clock.now(),
        );
        if (!result.ok) throw new Error(`Demo check failed: ${result.reason}`);
        sourceId = result.sourceId;
      }
      await engine.scheduler.checkNow(sourceId);
      return sourceId;
    };

    step(
      '8. YouTube: the owner and Friend /follow @tinyworkshop in #youtube. It has 10 videos.',
    );
    const yt = source_('youtube');
    const tiny = await follow(yt, '@tinyworkshop', YOUTUBE, [OWNER, FRIEND]);
    show(newMessages());
    expect(
      store.countEvents(tiny).baseline === 10 &&
        discord.messages.length === shown,
      'the 10 videos already out were recorded, and nothing posted',
    );
    write('    ... a video and a Short come out ...');
    youtube.publish('twVideo0011', clock.now());
    youtube.publish('twVideo0012', clock.now());
    await settle(yt);
    const upload = newMessages();
    show(upload);
    const short = store.findEvent(tiny, 'upload', 'twVideo0012');
    const shortDelivery = short
      ? store.deliveriesForEvent(short.id)[0]
      : undefined;
    expect(
      upload.length === 1 &&
        upload[0]?.allowedUserIds.length === 2 &&
        upload[0].card !== undefined,
      'the video: one message with its card, two pings',
    );
    keep(upload[0], 'youtube-video.png');
    expect(
      shortDelivery?.status === 'skipped' &&
        /Shorts/.test(shortDelivery.lastError ?? ''),
      `the Short: not posted (${shortDelivery?.lastError ?? '?'})`,
    );

    step('9. YouTube turns the API key down. Another video comes out.');
    youtube.state.api = 'key';
    youtube.publish('twVideo0013', clock.now());
    await settle(yt);
    const viaRss = newMessages();
    show(viaRss);
    expect(
      viaRss.filter((m) => m.destination === channelDestination(YOUTUBE))
        .length === 1 &&
        viaRss.filter((m) => m.destination === dmDestination(OWNER)).length ===
          1,
      'RSS took over: the video still posted, and the owner got one warning',
    );

    step(
      `10. YouTube's API and its RSS backup both go down for ${FAILURES_BEFORE_UNHEALTHY + 3} checks, then come back.`,
    );
    youtube.state.api = 'down';
    youtube.state.rss = 'down';
    await settle(yt, FAILURES_BEFORE_UNHEALTHY + 3);
    const down = newMessages();
    youtube.state.api = 'ok';
    youtube.state.rss = 'ok';
    await settle(yt);
    const up = newMessages();
    show([...down, ...up]);
    expect(
      down.length === 1 &&
        down[0]?.destination === dmDestination(OWNER) &&
        up.length === 1 &&
        up[0]?.destination === dmDestination(OWNER),
      'one DM to the owner when YouTube went down, one when it came back',
    );

    step(
      '11. Twitch: the owner follows Lantern Fields in #twitch. It goes live.',
    );
    const tw = source_('twitch');
    await follow(tw, 'https://www.twitch.tv/lanternfields', TWITCH, [OWNER]);
    twitch.goLive(LANTERN_FIELDS, clock.now());
    await settle(tw);
    const live = newMessages();
    show(live);
    expect(
      live.length === 1 && live[0]?.card !== undefined,
      'one "Live now" alert, with its card',
    );
    keep(live[0], 'twitch-live.png');
    write(
      '    ... 45 minutes later the stream ends, and 16 minutes after that it has not come back ...',
    );
    await settle(tw, 45);
    const wentOffline = clock.now();
    twitch.goOffline(LANTERN_FIELDS);
    await settle(tw, 17);
    const after = newMessages();
    const edited = discord.messages.find(
      (message) => message.id === live[0]?.id,
    );
    show(edited ? [edited] : []);
    keep(edited, 'twitch-ended.png');
    expect(
      after.length === 0 &&
        edited?.editedAt !== undefined &&
        /ended/.test(edited.content),
      `no new message: the alert was changed to say it ended, once the stream had stayed off ${RETURN_GRACE_MS / MINUTE} minutes (checked ${Math.round((clock.now() - wentOffline) / MINUTE)} minutes after it stopped)`,
    );

    step(
      '12. Spotify: the owner presses Connect Spotify in /setup, on their phone with Tailscale on.',
    );
    const page = buildWeb({
      ownerLogin: TAILSCALE_LOGIN,
      publicUrl: PUBLIC_URL,
      appSecret: 'demo-app-secret-0123456789abcdef0123',
      spotify: sources.spotify.auth,
      log: silentLogger,
      now: () => clock.now(),
      version: VERSION,
      timeZone: 'America/Chicago',
    });
    const asOwner = { 'tailscale-user-login': TAILSCALE_LOGIN };
    const stranger = await page.inject({ url: '/auth/spotify/start' });
    const start = await page.inject({
      url: '/auth/spotify/start',
      headers: asOwner,
    });
    const state = new URL(String(start.headers.location)).searchParams.get(
      'state',
    );
    write('    (Spotify asks the owner to allow access, then sends them back)');
    const back = await page.inject({
      url: `/auth/spotify/callback?code=fixture-code&state=${state ?? ''}`,
      headers: asOwner,
    });
    await page.close();
    const connection = store.getConnection('spotify');
    write(
      `    The page says: ${/<h1>([^<]*)<\/h1>/.exec(back.body)?.[1] ?? '?'}`,
    );
    expect(
      stranger.statusCode === 403 &&
        back.statusCode === 200 &&
        connection?.secret.startsWith('v1:') === true,
      'only the owner gets in; the login is saved encrypted',
    );
    write(
      '    ... the owner follows Night Signal in #podcasts, and an episode comes out ...',
    );
    const sp = source_('spotify');
    await follow(
      sp,
      `https://open.spotify.com/show/${NIGHT_SIGNAL}`,
      PODCASTS,
      [OWNER],
    );
    spotify.publish(clock.now());
    await settle(sp);
    const episode = newMessages();
    show(episode);
    expect(
      episode.length === 1 &&
        episode[0]?.linkButton?.label === 'Listen on Spotify' &&
        episode[0].card !== undefined,
      'one alert, with the cover, Spotify logo and Listen on Spotify',
    );
    keep(episode[0], 'podcast-episode.png');

    step(
      '13. The server is off for 20 hours. Tiny Workshop posts two videos meanwhile.',
    );
    const off = clock.now();
    youtube.publish('twVideo0016', off + 2 * HOUR);
    youtube.publish('twVideo0017', off + 5 * HOUR);
    clock.advance(20 * HOUR);
    write('    ... back on ...');
    await settle(yt);
    const digest = newMessages();
    show(digest);
    expect(
      digest.length === 1 &&
        digest[0]?.content.startsWith('While I was offline') === true &&
        digest[0].card !== undefined &&
        digest[0].allowedUserIds.length === 2,
      'one "While I was offline" message with a List card, instead of two old alerts',
    );
    keep(digest[0], 'offline-digest.png');
    write(`    Cards from steps 8 to 13 saved in ${cardsOut}`);

    step('14. /status, as the owner would see it.');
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
    for (const [service, calls] of Object.entries(report.apiUsageToday))
      write(`    ${service} calls today: ${calls}`);

    step('15. The same alert in each theme, as the server default.');
    const latest = store.latestEvent(source.id);
    if (!latest) throw new Error('Demo check failed: no event to draw');
    const data = source_('fake').card(latest, source);
    for (const theme of THEME_IDS) {
      store.setSetting(SETTINGS.defaultTheme, theme);
      const started = performance.now();
      const before = discord.messages.findLast((sent) => sent.card)?.card?.file;
      const drawn = await cards.make(data, {
        category: 'shows',
        theme: resolveTheme(store, null, 'shows'),
        soundEffects: true,
      });
      if (!drawn) throw new Error(`Demo check failed: no ${theme} card`);
      const saved = join(cardsOut, `${theme}.png`);
      copyFileSync(cards.path(drawn.file), saved);
      const time =
        drawn.file === before
          ? 'drawn already for the alert above'
          : `${Math.round(performance.now() - started)} ms`;
      write(`    ${THEMES[theme].name}: ${time}, saved as ${saved}`);
    }

    write('\nTV, anime, movies and manga, on a clock of their own:');
    await runReleaseDemo(write, { renderer, cardsOut, expect, firstStep: 16 });

    write(
      '\nGame deals, free games, patch notes, Minecraft, Paper and websites:',
    );
    await runGamesSitesDemo(write, {
      renderer,
      cardsOut,
      expect,
      firstStep: 22,
    });

    write('\nRob Run, from MetaForge’s saved server lists:');
    await runRobRunDemo(write, {
      renderer,
      cardsOut,
      expect,
      firstStep: 28,
    });

    write(
      '\nThe nightly backup, a failed disk, and a restore onto a clean folder:',
    );
    await runBackupDemo(write, { expect, firstStep: 33 });

    write('\nDemo finished: every check passed.');
  } finally {
    if (!options.renderer) await renderer.close();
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
