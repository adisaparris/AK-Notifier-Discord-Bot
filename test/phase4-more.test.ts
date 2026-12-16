import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAY, HOUR, MINUTE } from '../src/core/clock.js';
import { loadConfig } from '../src/core/config.js';
import { listCardFor } from '../src/core/cards.js';
import {
  clockLabel,
  DROP_TIME_SETTING,
  formatClock,
  parseClock,
  rescheduleDrops,
  zonedTime,
} from '../src/core/release.js';
import { upcomingLines } from '../src/core/upcoming.js';
import { openDatabase } from '../src/db/database.js';
import { Store } from '../src/db/store.js';
import { upcomingView } from '../src/discord/upcoming-view.js';
import { BUILT_IN_THEME_OPTIONS, editView } from '../src/discord/views.js';
import { STARFALL_COURIER } from '../src/providers/anime/fixtures.js';
import { FixtureWeb } from '../src/providers/fixture-web.js';
import { filtersFor } from '../src/providers/filters.js';
import { IRON_LANTERN } from '../src/providers/manga/fixtures.js';
import { LIGHTHOUSE_KEEPERS } from '../src/providers/tmdb-fixtures.js';
import { TmdbClient, TmdbKeyRejected } from '../src/providers/tmdb.js';
import {
  GLASS_ORCHARD,
  SALTWATER_KINGS,
} from '../src/providers/tv/fixtures.js';
import {
  LANTERN_FIELDS,
  twitchFixtures,
} from '../src/providers/twitch/fixtures.js';
import { createTwitchProvider } from '../src/providers/twitch/index.js';
import {
  ANIME,
  createPhase4,
  MANGA,
  MOVIES,
  OWNER,
  type Phase4,
  START,
  TIME_ZONE,
  TV,
} from './phase4-helpers.js';
import { silentLogger } from '../src/core/logger.js';

const SHOW = (id: string) => `https://www.tvmaze.com/shows/${id}`;
const E15 = Date.parse('2026-12-16T02:00:00Z');
const OTHER = '300000000000000099';

let p: Phase4;
beforeEach(() => {
  p = createPhase4();
});
afterEach(() => p.cleanup());

describe('release times', () => {
  it('reads and writes clock times', () => {
    expect(parseClock('8:00')).toBe(480);
    expect(parseClock('20:30')).toBe(1230);
    expect(parseClock('24:00')).toBeUndefined();
    expect(parseClock('noon')).toBeUndefined();
    expect(formatClock(480)).toBe('08:00');
    expect(clockLabel(0)).toBe('12:00 AM');
    expect(clockLabel(13 * 60)).toBe('1:00 PM');
  });

  it('finds the moment a local time happens, across daylight saving', () => {
    expect(zonedTime('2026-12-18', 8 * 60, TIME_ZONE)).toBe(
      Date.parse('2026-12-18T14:00:00Z'),
    );
    expect(zonedTime('2026-07-01', 8 * 60, TIME_ZONE)).toBe(
      Date.parse('2026-07-01T13:00:00Z'),
    );
    // 2:30 AM doesn't happen on 8 March: it moves an hour later.
    expect(zonedTime('2026-03-08', 150, TIME_ZONE)).toBe(
      Date.parse('2026-03-08T08:30:00Z'),
    );
    // 1:30 AM happens twice on 1 November: the first one.
    expect(zonedTime('2026-11-01', 90, TIME_ZONE)).toBe(
      Date.parse('2026-11-01T06:30:00Z'),
    );
    expect(zonedTime('2026-12-18', 8 * 60, 'Asia/Tokyo')).toBe(
      Date.parse('2026-12-17T23:00:00Z'),
    );
  });
});

describe('drop times', { timeout: 30_000 }, () => {
  it('a new server drop time moves what is saved, without a check', async () => {
    const { sourceId } = await p.follow('tv', SHOW(GLASS_ORCHARD), TV);
    const calls = p.web.calls.length;
    p.store.setSetting(DROP_TIME_SETTING, '06:00');
    rescheduleDrops(p.store, p.sources.providers, TIME_ZONE, p.clock.now());
    const six = zonedTime('2026-12-18', 6 * 60, TIME_ZONE);
    expect(p.store.upcomingOf(sourceId)[0]?.airsAt).toBe(six);
    expect(p.store.getSource(sourceId)?.nextCheckAt).toBeLessThanOrEqual(six);
    expect(p.web.calls.length).toBe(calls);

    await p.runUntil(six + 5 * MINUTE);
    const [alert] = p.fresh();
    expect(alert?.content).toMatch(/^The Glass Orchard season 1 is out/);
    expect(alert?.at).toBeLessThanOrEqual(six + 2 * MINUTE);
  });

  it('a follow’s own drop time wins over the server’s', async () => {
    const { sourceId, followId } = await p.follow(
      'movie',
      `https://www.themoviedb.org/movie/${LIGHTHOUSE_KEEPERS}`,
      MOVIES,
    );
    p.store.updateFollow(followId, { filters: { dropTime: '18:00' } });
    rescheduleDrops(
      p.store,
      p.sources.providers,
      TIME_ZONE,
      p.clock.now(),
      sourceId,
    );
    const evening = zonedTime('2026-12-18', 18 * 60, TIME_ZONE);
    await p.runUntil(evening - HOUR);
    expect(p.fresh()).toEqual([]);
    await p.runUntil(evening + 5 * MINUTE);
    const [alert] = p.fresh();
    expect(alert?.content).toMatch(/^The Lighthouse Keepers is in theaters/);
    expect(alert?.at).toBeLessThanOrEqual(evening + 2 * MINUTE);
  });
});

describe('/upcoming', { timeout: 30_000 }, () => {
  it('lists each channel’s alerts with its filters and delay', async () => {
    await p.follow('tv', SHOW(SALTWATER_KINGS), TV);
    const { followId } = await p.follow('tv', SHOW(SALTWATER_KINGS), OTHER);
    p.store.updateFollow(followId, {
      delayMinutes: 30,
      filters: { spoilerSafe: true, specials: true },
    });
    await p.follow(
      'anime',
      `https://anilist.co/anime/${STARFALL_COURIER}`,
      ANIME,
    );

    const lines = upcomingLines(
      p.store,
      p.sources.providers,
      TIME_ZONE,
      p.clock.now(),
    );
    expect(
      lines.map((line) => [
        new Date(line.at).toISOString(),
        line.name,
        line.text,
        line.channelIds,
      ]),
    ).toEqual([
      [
        '2026-12-16T02:00:00.000Z',
        'Saltwater Kings',
        "S2 E15: The Kings' Crossing",
        [TV],
      ],
      // Spoiler-safe: no episode title. Its 30-minute delay shows.
      ['2026-12-16T02:30:00.000Z', 'Saltwater Kings', 'S2 E15', [OTHER]],
      [
        '2026-12-16T15:00:00.000Z',
        'Starfall Courier',
        'Episode 11 of 12',
        [ANIME],
      ],
      // Specials are on only in the other channel.
      ['2026-12-21T01:30:00.000Z', 'Saltwater Kings', 'Special', [OTHER]],
    ]);

    const view = upcomingView(lines, p.clock.now(), TIME_ZONE).toJSON();
    const text = JSON.stringify(view);
    expect(text).toContain('Today, Tuesday, December 15');
    expect(text).toContain('Wednesday, December 16');
    expect(text).toContain(`<t:${E15 / 1000}:t>`);
    expect(text).toContain(`<#${OTHER}>`);
  });

  it('stays inside Discord’s limits, and says when nothing is coming', () => {
    const many = Array.from({ length: 150 }, (_, index) => ({
      at: START + index * HOUR,
      name: `A show with quite a long name, number ${index}`,
      text: `S1 E${index}: An episode title that goes on for a while`,
      url: null,
      providerId: 'tv',
      dateOnly: false,
      channelIds: [TV, OTHER, ANIME, MANGA],
    }));
    const json = upcomingView(many, START, TIME_ZONE).toJSON();
    const texts = (json.components as { content?: string }[]).map(
      (component) => component.content ?? '',
    );
    expect(texts.join('').length).toBeLessThanOrEqual(4000);
    expect(json.components.length).toBeLessThanOrEqual(40);
    expect(texts.at(-1)).toMatch(/^-# And \d+ more/);
    expect(texts.join('')).toContain('+1');

    const empty = JSON.stringify(upcomingView([], START, TIME_ZONE).toJSON());
    expect(empty).toContain('Nothing in the next 7 days');
  });

  it('Twitch schedules, read every 6 hours, are listed too', async () => {
    const web = new FixtureWeb();
    twitchFixtures(web);
    let now = START;
    const twitch = createTwitchProvider({
      clientId: 'fixture-id',
      clientSecret: 'fixture-secret',
      fetch: web.fetch,
      now: () => now,
    });
    const ctx = {
      now: () => now,
      log: silentLogger,
      dataDir: '',
      countApiCall: () => undefined,
    };
    const source = {
      id: 1,
      externalId: LANTERN_FIELDS,
      title: 'Lantern Fields',
      checkState: null as unknown,
    };
    const first = await twitch.check([source], ctx);
    const result = first.results[0];
    if (!result?.ok) throw new Error('check failed');
    // The canceled stream and the one more than 8 days out are left out.
    expect(
      result.upcoming?.map((item) => [
        new Date(item.publishedAt).toISOString(),
        twitch.upcomingLine?.(
          {
            ...item,
            id: 0,
            url: item.url ?? null,
            details: item.details ?? {},
          },
          source,
          [],
        ).text,
      ]),
    ).toEqual([
      [
        '2026-12-16T01:00:00.000Z',
        'Stream: Night shift at the lighthouse (Just Chatting)',
      ],
      [
        '2026-12-19T01:00:00.000Z',
        'Stream: Night shift at the lighthouse (Just Chatting)',
      ],
    ]);
    expect(web.callsTo('api.twitch.tv/helix/schedule')).toHaveLength(1);

    // A minute later: the saved schedule, without asking again.
    source.checkState = result.checkState;
    now += MINUTE;
    const second = await twitch.check([source], ctx);
    expect(second.results[0]?.ok && second.results[0].upcoming).toHaveLength(2);
    expect(web.callsTo('api.twitch.tv/helix/schedule')).toHaveLength(1);
  });
});

describe('sources', { timeout: 30_000 }, () => {
  it('AniList rate limited at air time: the saved schedule still posts', async () => {
    await p.follow(
      'anime',
      `https://anilist.co/anime/${STARFALL_COURIER}`,
      ANIME,
    );
    const airs = Date.parse('2026-12-16T15:00:00Z');
    await p.runUntil(airs - 10 * MINUTE);
    p.anime.state.api = 'busy';
    await p.runUntil(airs + 5 * MINUTE);
    const [alert, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(alert?.content).toBe(
      `Starfall Courier episode 11 is out now <@${OWNER}>`,
    );
    expect(alert?.at).toBeLessThanOrEqual(airs + 2 * MINUTE);
  });

  it('a chapter with an official release links there', async () => {
    await p.follow(
      'manga',
      `https://mangadex.org/title/${IRON_LANTERN}`,
      MANGA,
    );
    p.manga.upload('113', 'lamplight', p.clock.now() + MINUTE, {
      externalUrl: 'https://mangaplus.shueisha.co.jp/viewer/1000113',
    });
    await p.runUntil(p.clock.now() + HOUR);
    const [alert] = p.fresh();
    expect(alert?.linkButton).toEqual({
      label: 'Read on MANGA Plus',
      url: 'https://mangaplus.shueisha.co.jp/viewer/1000113',
    });
  });

  it('a spoiler-safe card leaves out the episode’s title and scene', async () => {
    const { sourceId, followId } = await p.follow(
      'tv',
      SHOW(SALTWATER_KINGS),
      TV,
    );
    p.store.updateFollow(followId, { filters: { spoilerSafe: true } });
    await p.runUntil(E15 + 5 * MINUTE);
    const [alert] = p.fresh();
    expect(alert?.content).toBe(
      `Saltwater Kings S2 E15 is out now <@${OWNER}>`,
    );
    const event = p.store.latestEvent(sourceId);
    if (!event) throw new Error('no event');
    const tv = p.provider('tv');
    const safe = tv.card(
      event,
      { title: 'Saltwater Kings' },
      { spoilerSafe: true },
    );
    const full = tv.card(event, { title: 'Saltwater Kings' }, {});
    expect(safe.title).toBe('S2 E15');
    expect(full.title).toBe("S2 E15: The Kings' Crossing");
    expect(safe.art).toBe(event.details.backdrop);
  });
});

describe('without a TMDB key', { timeout: 30_000 }, () => {
  it('movies say so, and TV uses TVmaze’s artwork', async () => {
    const bare = createPhase4({ tmdbApiKey: undefined });
    try {
      expect(bare.provider('movie').unavailable?.()).toMatch(/TMDB_API_KEY/);
      const { sourceId } = await bare.follow('tv', SHOW(SALTWATER_KINGS), TV);
      expect(bare.web.callsTo('api.themoviedb.org')).toEqual([]);
      const row = bare.store.upcomingOf(sourceId)[0];
      expect(String(row?.details.backdrop)).toMatch(
        /^https:\/\/static\.tvmaze\.com\//,
      );
    } finally {
      bare.cleanup();
    }
  });

  it('the TMDB client sends a read token as Bearer and a short key as api_key', async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const answer =
      (status: number) =>
      (input: string | URL | Request, init?: RequestInit) => {
        seen.push({
          url: input instanceof Request ? input.url : input.toString(),
          auth: new Headers(init?.headers).get('authorization'),
        });
        return Promise.resolve(new Response('{}', { status }));
      };
    const token = 'FAKE-header.FAKE-payload.FAKE-signature';
    await new TmdbClient({ key: token, fetch: answer(200) }).get(
      '/configuration',
    );
    await new TmdbClient({ key: 'shortkey123', fetch: answer(200) }).get(
      '/configuration',
    );
    expect(seen[0]).toEqual({
      url: 'https://api.themoviedb.org/3/configuration',
      auth: `Bearer ${token}`,
    });
    expect(seen[1]).toEqual({
      url: 'https://api.themoviedb.org/3/configuration?api_key=shortkey123',
      auth: null,
    });
    await expect(
      new TmdbClient({ key: 'bad', fetch: answer(401) }).get('/configuration'),
    ).rejects.toBeInstanceOf(TmdbKeyRejected);
  });
});

describe('settings and menus', () => {
  it('MANGA_LANGUAGES takes a list of codes', () => {
    const languages = (value?: string) =>
      loadConfig({
        DISCORD_MODE: 'offline',
        ...(value === undefined ? {} : { MANGA_LANGUAGES: value }),
      }).mangaLanguages;
    expect(languages()).toEqual(['en']);
    expect(languages('')).toEqual(['en']);
    expect(languages('EN, pt-BR,es-la')).toEqual(['en', 'pt-br', 'es-la']);
    expect(() => languages('english')).toThrow(/MANGA_LANGUAGES/);
  });

  it('/edit shows each source’s own menus', async () => {
    const tvFollow = await p.follow('tv', SHOW(SALTWATER_KINGS), TV);
    const mangaFollow = await p.follow(
      'manga',
      `https://mangadex.org/title/${IRON_LANTERN}`,
      MANGA,
    );
    const animeFollow = await p.follow(
      'anime',
      `https://anilist.co/anime/${STARFALL_COURIER}`,
      ANIME,
    );
    const view = (id: string, followId: number) => {
      const follow = p.store.getFollow(followId);
      const source = follow && p.store.getSource(follow.sourceId);
      if (!follow || !source) throw new Error('missing');
      const provider = p.provider(id);
      const json = editView({
        follow,
        source,
        provider,
        filters: filtersFor(provider, follow.filters) as Record<
          string,
          unknown
        >,
        inheritedTheme: 'Cinematic',
        themes: BUILT_IN_THEME_OPTIONS,
        serverDropTime: 8 * 60,
        subscribers: 1,
        now: p.clock.now(),
      }).toJSON();
      const all: Record<string, unknown>[] = [];
      const walk = (node: unknown) => {
        if (Array.isArray(node)) node.forEach(walk);
        else if (node && typeof node === 'object') {
          const object = node as Record<string, unknown>;
          if (typeof object.type === 'number') all.push(object);
          walk(object.components);
        }
      };
      walk([json]);
      return all;
    };
    const tv = view('tv', tvFollow.followId);
    const drop = tv.find(
      (component) =>
        component.custom_id === `ed:choice-dropTime:${tvFollow.followId}`,
    );
    const options = drop?.options as {
      label: string;
      value: string;
      default?: boolean;
    }[];
    expect(options).toHaveLength(25);
    expect(options[0]).toMatchObject({
      label: 'No time listed: post at the server time (8:00 AM)',
      value: 'default',
      default: true,
    });
    expect(options[19]).toMatchObject({
      label: 'No time listed: post at 6:00 PM',
      value: '18:00',
    });
    const toggles = tv.find(
      (component) => component.custom_id === `ed:toggles:${tvFollow.followId}`,
    )?.options as { label: string }[];
    expect(toggles.map((option) => option.label)).toContain(
      'Spoiler-safe: no episode titles',
    );

    const anime = view('anime', animeFollow.followId);
    expect(
      (
        anime.find(
          (component) =>
            component.custom_id ===
            `ed:choice-titleLanguage:${animeFollow.followId}`,
        )?.options as { label: string }[]
      ).map((option) => option.label),
    ).toEqual([
      'Titles in: English',
      'Titles in: Romaji',
      'Titles in: Japanese',
    ]);

    // Manga has no title words to filter by.
    const ids = view('manga', mangaFollow.followId).map((c) => c.custom_id);
    expect(ids).not.toContain(`ed:words:${mangaFollow.followId}`);
    expect(ids).toContain(`ed:pause:${mangaFollow.followId}`);
  });

  it('a season out at once draws as a List card', () => {
    const card = listCardFor(
      {
        label: 'Season 1 is out',
        name: 'The Glass Orchard',
        title: 'Season 1: 8 episodes',
        facts: ['8 episodes'],
        linkLabel: 'TVmaze',
        list: [
          { title: 'E1: Seedlings', detail: '55 min' },
          { title: 'E2: Graft', detail: '48 min' },
        ],
      },
      { category: 'shows', theme: 'cinematic', soundEffects: true },
    );
    expect(card).toMatchObject({
      label: 'Season 1 is out',
      heading: 'The Glass Orchard',
      facts: ['8 episodes'],
      items: [
        { title: 'E1: Seedlings', detail: '55 min', category: 'shows' },
        { title: 'E2: Graft', detail: '48 min', category: 'shows' },
      ],
    });
  });

  it('the upcoming table is part of the schema', () => {
    const store = new Store(openDatabase(':memory:'));
    expect(store.upcomingBetween(0, Number.MAX_SAFE_INTEGER)).toEqual([]);
    expect(DAY).toBe(24 * HOUR);
    store.db.close();
  });
});
