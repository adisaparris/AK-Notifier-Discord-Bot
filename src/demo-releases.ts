import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArtLoader } from './core/art-loader.js';
import { CardMaker } from './core/cards.js';
import { DAY, HOUR, MINUTE, ManualClock, SECOND } from './core/clock.js';
import { createEngine } from './core/engine.js';
import { followItem } from './core/follows.js';
import { silentLogger } from './core/logger.js';
import { channelDestination, type Destination } from './core/message.js';
import { localDate, zonedTime } from './core/release.js';
import { upcomingLines } from './core/upcoming.js';
import { openDatabase } from './db/database.js';
import { Store } from './db/store.js';
import { OfflineDiscord, type OfflineMessage } from './discord/offline.js';
import { animeFixtures, STARFALL_COURIER } from './providers/anime/fixtures.js';
import { FixtureWeb, fixtureSafeFetch } from './providers/fixture-web.js';
import { createSources } from './providers/index.js';
import { IRON_LANTERN, mangaFixtures } from './providers/manga/fixtures.js';
import { LIGHTHOUSE_KEEPERS, tmdbFixtures } from './providers/tmdb-fixtures.js';
import {
  GLASS_ORCHARD,
  SALTWATER_KINGS,
  tvFixtures,
} from './providers/tv/fixtures.js';
import type { Provider } from './providers/types.js';
import type { Renderer } from './render/pool.js';

// The second half of npm run demo (Phase 4): TV from TVmaze and TMDB, anime
// from AniList, a movie from TMDB and manga from MangaDex, all from the saved
// responses in fixtures/. It has its own clock, starting on Tuesday 15
// December 2026 at noon in Chicago, so the saved schedules line up.

const OWNER = '200000000000000001';
const TV = '300000000000000010';
const ANIME = '300000000000000011';
const MOVIES = '300000000000000012';
const MANGA = '300000000000000013';
const START = Date.parse('2026-12-15T18:00:00Z');
const TIME_ZONE = 'America/Chicago';
/** Saltwater Kings S2 E15: Tuesday 15 December, 8 PM in Chicago. */
const E15 = Date.parse('2026-12-16T02:00:00Z');
/** Starfall Courier episode 11: Thursday midnight in Tokyo. */
const STARFALL_E11 = Date.parse('2026-12-16T15:00:00Z');

const names = new Map<Destination, string>([
  [channelDestination(TV), '#tv'],
  [channelDestination(ANIME), '#anime'],
  [channelDestination(MOVIES), '#movies'],
  [channelDestination(MANGA), '#manga'],
]);

export async function runReleaseDemo(
  write: (line: string) => void,
  options: {
    renderer: Renderer;
    cardsOut: string;
    expect: (ok: boolean, what: string) => void;
    firstStep: number;
  },
): Promise<void> {
  const { expect } = options;
  const dataDir = mkdtempSync(join(tmpdir(), 'ak-demo-releases-'));
  const clock = new ManualClock(START);
  const store = new Store(openDatabase(':memory:'));
  const discord = new OfflineDiscord({ now: () => clock.now() });
  const web = new FixtureWeb();
  const tv = tvFixtures(web);
  tmdbFixtures(web);
  const anime = animeFixtures(web);
  const manga = mangaFixtures(web);
  const { providers } = createSources(
    {
      youtubeApiKey: undefined,
      twitchClientId: undefined,
      twitchClientSecret: undefined,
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
  const cards = new CardMaker({
    dataDir,
    renderer: options.renderer,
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
      second: '2-digit',
    }).format(time);
  const show = (messages: OfflineMessage[]) => {
    if (messages.length === 0) write('    (nothing posted)');
    for (const message of messages) {
      write(
        `    ${names.get(message.destination) ?? message.destination}, ${clockText(message.sentAt)}:`,
      );
      write(`      ${message.content.replaceAll(`<@${OWNER}>`, '@Owner')}`);
      if (message.card) write(`      [card: ${message.card.alt}]`);
      if (message.linkButton) write(`      [${message.linkButton.label}]`);
    }
  };
  mkdirSync(options.cardsOut, { recursive: true });
  const keep = (message: OfflineMessage | undefined, name: string) => {
    if (!message?.card) return;
    copyFileSync(cards.path(message.card.file), join(options.cardsOut, name));
  };
  const provider = (id: string): Provider => {
    const found = providers.find((each) => each.id === id);
    if (!found) throw new Error(`Demo check failed: no ${id} source`);
    return found;
  };
  const follow = async (id: string, input: string, channelId: string) => {
    const source = provider(id);
    const [candidate] = await source.resolve(input);
    if (!candidate) throw new Error(`Demo check failed: ${input} not found`);
    const result = followItem(
      store,
      { provider: source, candidate, channelId, userId: OWNER, ownerId: OWNER },
      clock.now(),
    );
    if (!result.ok) throw new Error(`Demo check failed: ${result.reason}`);
    await engine.scheduler.checkNow(result.sourceId);
    await engine.worker.runOnce();
  };
  // The real loop looks every 2 seconds. Here time jumps to the next check
  // or delivery that is due, a second late at most.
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

  try {
    step(
      'The owner follows Saltwater Kings and The Glass Orchard (TVmaze) in #tv, Starfall Courier (AniList) in #anime, The Lighthouse Keepers (TMDB) in #movies and Iron Lantern (MangaDex) in #manga.',
    );
    await follow('tv', `https://www.tvmaze.com/shows/${SALTWATER_KINGS}`, TV);
    await follow('tv', `https://www.tvmaze.com/shows/${GLASS_ORCHARD}`, TV);
    await follow(
      'anime',
      `https://anilist.co/anime/${STARFALL_COURIER}`,
      ANIME,
    );
    await follow(
      'movie',
      `https://www.themoviedb.org/movie/${LIGHTHOUSE_KEEPERS}`,
      MOVIES,
    );
    await follow('manga', `https://mangadex.org/title/${IRON_LANTERN}`, MANGA);
    expect(
      newMessages().length === 0,
      'nothing that came out before the follows posts',
    );
    write('    /upcoming, as anyone in the server sees it:');
    const lines = upcomingLines(store, providers, TIME_ZONE, clock.now());
    let day = '';
    for (const line of lines) {
      const date = localDate(line.at, TIME_ZONE);
      if (date !== day) {
        day = date;
        write(
          `      ${new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, weekday: 'long', month: 'long', day: 'numeric' }).format(line.at)}`,
        );
      }
      const time = new Intl.DateTimeFormat('en-US', {
        timeZone: TIME_ZONE,
        hour: 'numeric',
        minute: '2-digit',
      }).format(line.at);
      const where = line.channelIds
        .map((id) => names.get(channelDestination(id)) ?? id)
        .join(' ');
      write(`        ${time} · ${line.name} · ${line.text} · ${where}`);
    }
    expect(
      lines.map((line) => line.name).join(', ') ===
        'Saltwater Kings, Starfall Courier, The Glass Orchard, The Lighthouse Keepers',
      '/upcoming lists the next 7 days: an episode, an anime, a season and a movie',
    );

    step('Tuesday, 8 PM in Chicago: Saltwater Kings S2 E15 airs.');
    await runUntil(E15 + 5 * MINUTE);
    const episode = newMessages();
    show(episode);
    expect(
      episode.length === 1 &&
        episode[0] !== undefined &&
        episode[0].sentAt >= E15 &&
        episode[0].sentAt <= E15 + 2 * MINUTE,
      'posted within 2 minutes of its listed air time',
    );
    keep(episode[0], 'tv-episode.png');

    step(
      'Wednesday: 10 minutes before Starfall Courier episode 11, AniList moves it a day later.',
    );
    await runUntil(STARFALL_E11 - 10 * MINUTE);
    newMessages();
    anime.delay(11, STARFALL_E11 + DAY);
    await runUntil(STARFALL_E11 + HOUR);
    const oldDay = newMessages();
    show(oldDay);
    expect(oldDay.length === 0, 'nothing posts at the old time');
    await runUntil(STARFALL_E11 + DAY + 5 * MINUTE);
    const moved = newMessages();
    show(moved);
    expect(
      moved.length === 1 &&
        moved[0] !== undefined &&
        moved[0].sentAt <= STARFALL_E11 + DAY + 2 * MINUTE &&
        moved[0].linkButton?.label === 'Watch on Streamline',
      'it posts at its new time instead, with a button to the stream',
    );
    keep(moved[0], 'anime.png');

    step(
      'Friday: The Glass Orchard’s first season comes out, 8 episodes listed with a date but no time. The Lighthouse Keepers opens in theaters.',
    );
    const dropAt = zonedTime('2026-12-18', 8 * 60, TIME_ZONE);
    await runUntil(dropAt + 10 * MINUTE);
    const friday = newMessages();
    show(friday);
    const drop = friday.find((message) =>
      message.content.startsWith('The Glass Orchard'),
    );
    const movie = friday.find((message) =>
      message.content.startsWith('The Lighthouse Keepers'),
    );
    expect(
      friday.filter((message) => message === drop).length === 1 &&
        drop?.card?.alt.includes('8 episodes') === true &&
        drop.sentAt <= dropAt + 2 * MINUTE,
      'one alert for the 8 episodes, at the 8:00 AM drop time, with a List card',
    );
    expect(
      movie !== undefined && movie.sentAt <= dropAt + 2 * MINUTE,
      'the movie posts on its US release date at the drop time',
    );
    keep(drop, 'tv-season.png');
    keep(movie, 'movie.png');

    step(
      'Two groups upload Iron Lantern chapter 113 a minute apart; one uploads it again later.',
    );
    manga.upload('113', 'lamplight', clock.now() + MINUTE);
    manga.upload('113', 'nightowl', clock.now() + 2 * MINUTE);
    await runUntil(clock.now() + 35 * MINUTE);
    manga.upload('113.0', 'nightowl', clock.now());
    await runUntil(clock.now() + 2 * HOUR);
    const chapters = newMessages();
    show(chapters);
    expect(chapters.length === 1, 'one alert for chapter 113');
    keep(chapters[0], 'manga.png');

    step(
      'TVmaze stops answering. Tuesday 22 December, 8 PM: the Saltwater Kings finale airs.',
    );
    tv.state.api = 'down';
    const finale = Date.parse('2026-12-23T02:00:00Z');
    await runUntil(finale + 5 * MINUTE);
    const fromSaved = newMessages().filter(
      (message) => message.destination === channelDestination(TV),
    );
    show(fromSaved);
    expect(
      fromSaved.length === 1 &&
        fromSaved[0] !== undefined &&
        fromSaved[0].sentAt <= finale + 2 * MINUTE,
      'the saved schedule still posts it on time',
    );
    write(`    Cards from these steps saved in ${options.cardsOut}`);
  } finally {
    store.db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

/** When the next followed source check or delivery attempt is due. */
function nextDue(store: Store): number | undefined {
  const row = store.db
    .prepare(
      `SELECT MIN(t) AS t FROM (
         SELECT MIN(next_check_at) AS t FROM sources s
           WHERE EXISTS (SELECT 1 FROM follows f WHERE f.source_id = s.id)
         UNION ALL
         SELECT MIN(next_attempt_at) FROM deliveries WHERE status = 'pending')`,
    )
    .get();
  return row?.t === null || row?.t === undefined ? undefined : Number(row.t);
}
