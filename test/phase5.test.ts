import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOUR, MINUTE } from '../src/core/clock.js';
import { channelDestination } from '../src/core/message.js';
import { LANTERN_HARBOUR_APP } from '../src/providers/games-fixtures.js';
import {
  BLOG_URL,
  ROUTER_NAME,
  SHOP_URL,
  SHORT_LINK_HOST,
} from '../src/providers/sites/fixtures.js';
import { IGNORE_DATES, watchId } from '../src/providers/sites/page.js';
import {
  createPhase5,
  GAMES,
  OWNER,
  type Phase5,
  SITES,
  START,
} from './phase5-helpers.js';

const STEAM_LINK = `https://store.steampowered.com/app/${LANTERN_HARBOUR_APP}/Lantern_Harbour/`;

let p: Phase5;
beforeEach(() => {
  p = createPhase5();
});
afterEach(() => p.cleanup());

describe('Phase 5: done when', { timeout: 30_000 }, () => {
  it('a sale alerts once, not on every check', async () => {
    const { sourceId } = await p.follow('deals', 'Lantern Harbour', GAMES);
    expect(p.fresh()).toEqual([]);

    p.games.prices = 'sale';
    await p.runUntil(START + 2 * HOUR + MINUTE);
    const [sale, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(sale?.destination).toBe(channelDestination(GAMES));
    expect(sale?.content).toBe(
      `Lantern Harbour is $9.99 at Steam (60% off) · IsThereAnyDeal <@${OWNER}>`,
    );
    expect(sale?.linkButton?.label).toBe('View deal');

    // The same sale, check after check: nothing more.
    const checks = p.web.callsTo('api.isthereanydeal.com/games/prices').length;
    await p.runUntil(START + 12 * HOUR);
    expect(
      p.web.callsTo('api.isthereanydeal.com/games/prices').length,
    ).toBeGreaterThanOrEqual(checks + 4);
    expect(p.fresh()).toEqual([]);

    // A new, lower price is a new sale.
    p.games.prices = 'low';
    await p.runUntil(START + 14 * HOUR + MINUTE);
    const [low, ...more] = p.fresh();
    expect(more).toEqual([]);
    expect(low?.content).toBe(
      `Lantern Harbour is $6.24 at Steam (75% off) · IsThereAnyDeal <@${OWNER}>`,
    );
    expect(p.store.getSource(sourceId)?.title).toBe('Lantern Harbour');
  });

  it('refuses links to the home network, Tailscale and this machine', async () => {
    const feeds = p.provider('feed');
    // Jellyfin's port is refused before anything else is looked at.
    await expect(feeds.resolve('http://localhost:8096/')).rejects.toThrow(
      /Only links on the standard web ports/,
    );
    for (const link of [
      'http://localhost/',
      'http://127.0.0.1/',
      'http://192.168.1.1/',
      'http://10.0.0.2/',
      'http://100.101.102.103/',
      'http://[fd7a:115c:a1e0::1]/',
      `http://${ROUTER_NAME}/`,
      `https://${SHORT_LINK_HOST}/router`,
      `https://${SHORT_LINK_HOST}/jellyfin`,
      `https://${SHORT_LINK_HOST}/tailnet`,
      `https://${SHORT_LINK_HOST}/named`,
    ]) {
      await expect(feeds.resolve(link), link).rejects.toThrow(
        /so the bot won’t open it/,
      );
    }
    // Only the public short links were ever connected to.
    expect(
      p.safe.connections.every((line) => line.startsWith('93.184.215.14 ')),
    ).toBe(true);
    expect(p.safe.connections).toHaveLength(4);
  });

  it('a page with a changing clock does not alert when the clock is ignored', async () => {
    const watch = {
      url: SHOP_URL,
      ignore: [IGNORE_DATES, 'Visitors today: *'],
    };
    await p.follow(
      'page',
      {
        externalId: watchId(watch),
        title: 'Lantern Harbour Plush',
        link: SHOP_URL,
      },
      SITES,
    );
    await p.runUntil(START + 6 * HOUR);
    expect(p.sites.shop.visits).toBeGreaterThanOrEqual(10);
    expect(p.fresh()).toEqual([]);

    // A real change still alerts, and says what changed.
    p.sites.shop.price = '$19.00';
    await p.runUntil(START + 6 * HOUR + 31 * MINUTE);
    const [changed, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(changed?.content).toBe(
      `Lantern Harbour Plush changed: $19.00 <@${OWNER}>`,
    );
    const event = p.store.db
      .prepare(`SELECT details FROM events WHERE kind = 'change'`)
      .get();
    expect(JSON.parse(String(event?.details))).toMatchObject({
      added: ['$19.00'],
      removed: ['$24.00'],
    });
  });

  it('the same page alerts on every check when the clock is not ignored', async () => {
    await p.follow('page', SHOP_URL, SITES);
    await p.runUntil(START + 2 * HOUR + MINUTE);
    expect(p.fresh().length).toBeGreaterThanOrEqual(3);
  });
});

describe('Phase 5: deals', { timeout: 30_000 }, () => {
  it('finds a game by its Steam link', async () => {
    const [game] = await p.provider('deals').resolve(STEAM_LINK);
    expect(game?.title).toBe('Lantern Harbour');
  });

  it('a rule for 75% off skips the 60% sale and takes the next', async () => {
    await p.follow('deals', 'Lantern Harbour', GAMES, {
      filters: { alertWhen: 'cut75' },
    });
    p.games.prices = 'sale';
    await p.runUntil(START + 4 * HOUR);
    expect(p.fresh()).toEqual([]);
    p.games.prices = 'low';
    await p.runUntil(START + 6 * HOUR + MINUTE);
    expect(p.fresh().map((message) => message.content)).toEqual([
      `Lantern Harbour is $6.24 at Steam (75% off) · IsThereAnyDeal <@${OWNER}>`,
    ]);
  });

  it('a target price alerts only at or below it', async () => {
    await p.follow('deals', 'Lantern Harbour', GAMES, {
      filters: { alertWhen: 'target', target: 800 },
    });
    p.games.prices = 'sale';
    await p.runUntil(START + 4 * HOUR);
    expect(p.fresh()).toEqual([]);
    p.games.prices = 'low';
    await p.runUntil(START + 6 * HOUR + MINUTE);
    expect(p.fresh()).toHaveLength(1);
  });

  it('says plainly when the key is missing', () => {
    const q = createPhase5({ itadApiKey: undefined });
    try {
      expect(q.provider('deals').unavailable?.()).toMatch(/IsThereAnyDeal key/);
    } finally {
      q.cleanup();
    }
  });
});

describe('Phase 5: free games', { timeout: 30_000 }, () => {
  it('posts new giveaways, filtered by store and type', async () => {
    await p.follow('freegames', 'free games', GAMES, {
      filters: { games: true, loot: false, betas: false, stores: ['steam'] },
    });
    expect(p.fresh()).toEqual([]);
    p.games.giveaways = 'giveaways-new';
    await p.runUntil(START + 31 * MINUTE);
    expect(p.fresh().map((message) => message.content)).toEqual([
      expect.stringMatching(/^Lantern Harbour .*GamerPower/),
    ]);
  });

  it('takes in-game loot on any store when asked', async () => {
    await p.follow('freegames', 'free games', GAMES, {
      filters: { games: false, loot: true, betas: false, stores: [] },
    });
    p.games.giveaways = 'giveaways-new';
    await p.runUntil(START + 31 * MINUTE);
    expect(p.fresh().map((message) => message.content)).toEqual([
      expect.stringMatching(/^Tiny Workshop Toolkit /),
    ]);
  });
});

describe('Phase 5: patch notes', { timeout: 30_000 }, () => {
  it('posts a new patch from a Steam link', async () => {
    await p.follow('patches', STEAM_LINK, GAMES);
    p.games.steamNews = 'news-4100010-new';
    await p.runUntil(START + 31 * MINUTE);
    const [patch, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(patch?.content).toBe(
      `Lantern Harbour patch notes: Hotfix 1.4.3 <@${OWNER}>`,
    );
    expect(patch?.linkButton?.label).toBe('Read on Steam');
  });

  it('asks for a Steam link when searching by name needs a key it lacks', async () => {
    const q = createPhase5({ itadApiKey: undefined });
    try {
      await expect(
        q.provider('patches').resolve('Lantern Harbour'),
      ).rejects.toThrow(/Steam store link/);
    } finally {
      q.cleanup();
    }
  });
});

describe('Phase 5: Minecraft and Paper', { timeout: 30_000 }, () => {
  it('posts a new release, and skips snapshots unless asked', async () => {
    await p.follow('minecraft', 'Minecraft', GAMES);
    p.games.manifest = 'version_manifest_v2-new';
    await p.runUntil(START + 16 * MINUTE);
    expect(p.fresh().map((message) => message.content)).toEqual([
      expect.stringMatching(/Minecraft 26\.4\.1\b/),
    ]);
    // Unchanged since: Mojang answers 304.
    await p.runUntil(START + HOUR);
    expect(p.fresh()).toEqual([]);
  });

  it('posts stable Paper builds by default', async () => {
    await p.follow('paper', 'Paper', GAMES);
    p.games.paper263 = 'builds-paper-26.3-new';
    await p.runUntil(START + 16 * MINUTE);
    const [build, ...rest] = p.fresh();
    expect(rest).toEqual([]);
    expect(build?.content).toMatch(/Paper 26\.3 #278/);
  });
});

describe('Phase 5: websites', { timeout: 30_000 }, () => {
  it('finds the feed a page links to, and posts new items', async () => {
    const [feed] = await p.provider('feed').resolve(BLOG_URL);
    expect(feed?.externalId).toBe(
      'https://blog.tiny-workshop.example/feed.xml',
    );
    await p.follow('feed', BLOG_URL, SITES);
    p.sites.feed = 'feed-new';
    await p.runUntil(START + 16 * MINUTE);
    expect(p.fresh().map((message) => message.content)).toEqual([
      `Tiny Workshop: Postcards from the lantern festival <@${OWNER}>`,
    ]);
    // The feed's ETag means an unchanged feed is answered with 304.
    await p.runUntil(START + HOUR);
    expect(p.fresh()).toEqual([]);
  });

  it('reads JSON Feed', async () => {
    const [feed] = await p
      .provider('feed')
      .resolve('https://nightsignal.example/feed.json');
    expect(feed?.title).toBe('Night Signal');
  });

  it('offers to watch the page when there is no feed', async () => {
    const [offer] = await p.provider('feed').resolve(SHOP_URL);
    expect(offer).toMatchObject({
      provider: 'page',
      externalId: SHOP_URL,
      title: 'Lantern Harbour Plush · Tiny Workshop Shop',
    });
  });

  it('says plainly that Reddit is not supported', async () => {
    for (const link of [
      'https://www.reddit.com/r/selfhosted/',
      'old.reddit.com/r/minecraft/.rss',
      'https://redd.it/abc123',
    ])
      await expect(p.provider('feed').resolve(link), link).rejects.toThrow(
        /Reddit isn’t supported/,
      );
    expect(p.web.calls).toEqual([]);
  });

  it('respects robots.txt', async () => {
    p.sites.robots = 'robots-closed';
    await expect(p.provider('page').resolve(SHOP_URL)).rejects.toThrow(
      /robots\.txt asks bots not to read this page/,
    );
    expect(p.sites.shop.visits).toBe(0);
  });

  it('never checks a page within 15 minutes', async () => {
    const { sourceId } = await p.follow('page', SHOP_URL, SITES);
    const visits = p.sites.shop.visits;
    await p.engine.scheduler.checkNow(sourceId);
    await p.engine.scheduler.checkNow(sourceId);
    expect(p.sites.shop.visits).toBe(visits);
  });
});
