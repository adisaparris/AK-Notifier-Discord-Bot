import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAY, HOUR, MINUTE } from '../src/core/clock.js';
import { channelDestination } from '../src/core/message.js';
import { zonedTime } from '../src/core/release.js';
import { STARFALL_COURIER } from '../src/providers/anime/fixtures.js';
import { IRON_LANTERN } from '../src/providers/manga/fixtures.js';
import { LIGHTHOUSE_KEEPERS } from '../src/providers/tmdb-fixtures.js';
import {
  GLASS_ORCHARD,
  SALTWATER_KINGS,
} from '../src/providers/tv/fixtures.js';
import {
  ANIME,
  createPhase4,
  MANGA,
  MOVIES,
  OWNER,
  type Phase4,
  TIME_ZONE,
  TV,
} from './phase4-helpers.js';

const SHOW = (id: string) => `https://www.tvmaze.com/shows/${id}`;
/** Saltwater Kings S2 E15: Tuesday 15 December, 8 PM in Chicago. */
const E15 = Date.parse('2026-12-16T02:00:00Z');
/** S2 E16, the finale: a week later. */
const E16 = Date.parse('2026-12-23T02:00:00Z');

let p: Phase4;
beforeEach(() => {
  p = createPhase4();
});
afterEach(() => p.cleanup());

describe('Phase 4: done when', { timeout: 30_000 }, () => {
  it('an episode posts within 2 minutes of its listed air time', async () => {
    const { sourceId } = await p.follow('tv', SHOW(SALTWATER_KINGS), TV);
    expect(p.fresh()).toEqual([]);
    // What is still ahead is saved for /upcoming; nothing that aired posts.
    expect(p.store.upcomingOf(sourceId).map((row) => row.title)).toEqual([
      "The Kings' Crossing",
      'Behind the Tide',
      'High Water',
    ]);

    await p.runUntil(E15 - MINUTE);
    expect(p.fresh()).toEqual([]);
    await p.runUntil(E15 + 5 * MINUTE);
    const [alert, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(alert?.destination).toBe(channelDestination(TV));
    expect(alert?.content).toBe(
      `Saltwater Kings S2 E15 is out now: The Kings' Crossing <@${OWNER}>`,
    );
    expect(alert?.at).toBeGreaterThanOrEqual(E15);
    expect(alert?.at).toBeLessThanOrEqual(E15 + 2 * MINUTE);
  });

  it('an episode moved to another day does not post on the old one', async () => {
    await p.follow('tv', SHOW(SALTWATER_KINGS), TV);
    await p.runUntil(E15 + 5 * MINUTE);
    p.fresh();

    // Moved two days later, a minute before it was due: only the check at
    // air time can see it.
    await p.runUntil(E16 - MINUTE);
    const calls = p.web.callsTo('api.tvmaze.com').length;
    const moved = E16 + 2 * DAY;
    p.tv.move(SALTWATER_KINGS, 2, 16, {
      airdate: '2026-12-24',
      airtime: '20:00',
      airstamp: new Date(moved).toISOString(),
    });
    await p.runUntil(E16 + MINUTE);
    expect(p.web.callsTo('api.tvmaze.com').length).toBe(calls + 1);
    await p.runUntil(E16 + DAY);
    expect(p.fresh()).toEqual([]);

    await p.runUntil(moved + 5 * MINUTE);
    const [finale, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(finale?.content).toBe(
      `Saltwater Kings S2 E16 is out now: High Water <@${OWNER}>`,
    );
    expect(finale?.at).toBeLessThanOrEqual(moved + 2 * MINUTE);
  });

  it('an 8-episode drop makes one card', async () => {
    const { sourceId } = await p.follow('tv', SHOW(GLASS_ORCHARD), TV);
    // No air time: the drop goes out at the default drop time, 8 AM.
    const dropAt = zonedTime('2026-12-18', 8 * 60, TIME_ZONE);
    expect(p.store.upcomingOf(sourceId)).toMatchObject([
      { kind: 'drop', airsAt: dropAt, releaseDate: '2026-12-18' },
    ]);

    await p.runUntil(dropAt + 10 * MINUTE);
    const [alert, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(alert?.content).toBe(
      `The Glass Orchard season 1 is out: 8 episodes <@${OWNER}>`,
    );
    expect(alert?.at).toBeLessThanOrEqual(dropAt + 2 * MINUTE);

    const event = p.store.latestEvent(sourceId);
    if (!event) throw new Error('no event');
    const card = p.provider('tv').card(event, { title: 'The Glass Orchard' });
    expect(card.label).toBe('Season 1 is out');
    expect(card.facts).toEqual(['8 episodes']);
    expect(card.list?.map((row) => row.title)).toEqual([
      'E1: Seedlings',
      'E2: Graft',
      'E3: The Pruning',
      'E4: Glasshouse Rules',
      'E5: Frost Warning',
      'E6: Windfall',
      'E7: The Harvest Moon',
      'E8: Orchard Light',
    ]);
  });

  it('two groups uploading the same chapter make one alert', async () => {
    const { sourceId } = await p.follow(
      'manga',
      `https://mangadex.org/title/${IRON_LANTERN}/iron-lantern`,
      MANGA,
    );
    expect(p.store.countEvents(sourceId)).toEqual({ total: 2, baseline: 2 });

    // Both groups upload chapter 113 between two checks...
    p.manga.upload('113', 'lamplight', p.clock.now() + MINUTE);
    p.manga.upload('113', 'nightowl', p.clock.now() + 2 * MINUTE);
    await p.runUntil(p.clock.now() + 35 * MINUTE);
    // ...and a third upload of it comes in after the alert went out.
    p.manga.upload('113.0', 'nightowl', p.clock.now());
    await p.runUntil(p.clock.now() + 2 * HOUR);

    const alerts = p.fresh();
    expect(alerts.map((alert) => alert.content)).toEqual([
      `Iron Lantern chapter 113 is out <@${OWNER}>`,
    ]);
    expect(alerts[0]?.linkButton?.url).toMatch(
      /^https:\/\/mangadex\.org\/chapter\//,
    );
  });
});

describe('Phase 4: sources', { timeout: 30_000 }, () => {
  it('anime posts at broadcast time, and a follow’s delay holds it back', async () => {
    const delayed = 'Starfall Courier';
    const { followId } = await p.follow(
      'anime',
      `https://anilist.co/anime/${STARFALL_COURIER}`,
      ANIME,
    );
    p.store.updateFollow(followId, { delayMinutes: 30 });
    // Episode 11: Thursday 17 December, midnight in Tokyo.
    const airs = Date.parse('2026-12-16T15:00:00Z');
    await p.runUntil(airs + 20 * MINUTE);
    expect(p.fresh()).toEqual([]);
    await p.runUntil(airs + 35 * MINUTE);
    const [alert] = p.fresh();
    expect(alert?.content).toBe(`${delayed} episode 11 is out now <@${OWNER}>`);
    expect(alert?.linkButton).toEqual({
      label: 'Watch on Streamline',
      url: 'https://www.example-stream.com/series/starfall-courier',
    });
  });

  it('a movie posts on its date at the drop time, with digital as a separate switch', async () => {
    const { sourceId, followId } = await p.follow(
      'movie',
      `https://www.themoviedb.org/movie/${LIGHTHOUSE_KEEPERS}`,
      MOVIES,
    );
    p.store.updateFollow(followId, {
      filters: { theatrical: true, digital: false },
    });
    expect(p.store.upcomingOf(sourceId).map((row) => row.kind)).toEqual([
      'theatrical',
      'digital',
    ]);
    const opens = zonedTime('2026-12-18', 8 * 60, TIME_ZONE);
    await p.runUntil(opens + 5 * MINUTE);
    const [alert] = p.fresh();
    expect(alert?.content).toBe(
      `The Lighthouse Keepers is in theaters today <@${OWNER}>`,
    );
    expect(alert?.at).toBeLessThanOrEqual(opens + 2 * MINUTE);

    const digital = zonedTime('2027-01-29', 8 * 60, TIME_ZONE);
    await p.runUntil(digital + HOUR);
    expect(p.fresh()).toEqual([]);
  });

  it('a saved schedule still posts when the service is down at air time', async () => {
    await p.follow('tv', SHOW(SALTWATER_KINGS), TV);
    await p.runUntil(E15 - 10 * MINUTE);
    p.tv.state.api = 'down';
    await p.runUntil(E15 + 5 * MINUTE);
    const [alert, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(alert?.content).toBe(
      `Saltwater Kings S2 E15 is out now: The Kings' Crossing <@${OWNER}>`,
    );
    expect(alert?.at).toBeLessThanOrEqual(E15 + 2 * MINUTE);
  });
});
