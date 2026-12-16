import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArtLoader } from './core/art-loader.js';
import { CardMaker } from './core/cards.js';
import { HOUR, MINUTE, ManualClock, SECOND } from './core/clock.js';
import { createEngine } from './core/engine.js';
import { findCandidates } from './core/find.js';
import { followItem } from './core/follows.js';
import { silentLogger } from './core/logger.js';
import { channelDestination, type Destination } from './core/message.js';
import { openDatabase } from './db/database.js';
import { Store } from './db/store.js';
import { OfflineDiscord, type OfflineMessage } from './discord/offline.js';
import {
  FIXTURE_PUBLIC_ADDRESS,
  FixtureWeb,
  fixtureSafeFetch,
} from './providers/fixture-web.js';
import {
  gameFixtures,
  LANTERN_HARBOUR_APP,
} from './providers/games-fixtures.js';
import { createSources } from './providers/index.js';
import {
  BLOG_URL,
  ROUTER_NAME,
  SHOP_URL,
  SHORT_LINK_HOST,
  SITE_DNS,
  siteFixtures,
} from './providers/sites/fixtures.js';
import { IGNORE_DATES, watchId } from './providers/sites/page.js';
import type { Candidate, Provider } from './providers/types.js';
import type { Renderer } from './render/pool.js';

// The third part of npm run demo (Phase 5): game deals from IsThereAnyDeal,
// free games from GamerPower, Steam patch notes, Minecraft and Paper, a
// blog's feed and a watched shop page, all from the saved responses in
// fixtures/. Links people give go through the real safe fetch, with a
// pretend DNS. Its clock starts on Wednesday 16 December 2026 at noon in
// Chicago.

const OWNER = '200000000000000001';
const GAMES = '300000000000000020';
const SITES = '300000000000000021';
const START = Date.parse('2026-12-16T18:00:00Z');
const TIME_ZONE = 'America/Chicago';

const names = new Map<Destination, string>([
  [channelDestination(GAMES), '#games'],
  [channelDestination(SITES), '#websites'],
]);

export async function runGamesSitesDemo(
  write: (line: string) => void,
  options: {
    renderer: Renderer;
    cardsOut: string;
    expect: (ok: boolean, what: string) => void;
    firstStep: number;
  },
): Promise<void> {
  const { expect } = options;
  const dataDir = mkdtempSync(join(tmpdir(), 'ak-demo-games-'));
  const clock = new ManualClock(START);
  const store = new Store(openDatabase(':memory:'));
  const discord = new OfflineDiscord({ now: () => clock.now() });
  const web = new FixtureWeb();
  const games = gameFixtures(web);
  const sites = siteFixtures(web);
  const safe = fixtureSafeFetch(web, SITE_DNS);
  const { providers } = createSources(
    {
      youtubeApiKey: undefined,
      twitchClientId: undefined,
      twitchClientSecret: undefined,
      spotifyClientId: undefined,
      spotifyClientSecret: undefined,
      appSecret: undefined,
      publicUrl: undefined,
      tmdbApiKey: undefined,
      itadApiKey: 'fixture-itad-key',
      mangaLanguages: ['en'],
    },
    {
      store,
      now: () => clock.now(),
      fetch: web.fetch,
      safeFetch: safe.fetch,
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
  const follow = async (
    id: string,
    input: string | Candidate,
    channelId: string,
  ) => {
    const source = provider(id);
    const candidate =
      typeof input === 'string' ? (await source.resolve(input))[0] : input;
    if (!candidate) throw new Error(`Demo check failed: nothing for ${id}`);
    const result = followItem(
      store,
      { provider: source, candidate, channelId, userId: OWNER, ownerId: OWNER },
      clock.now(),
    );
    if (!result.ok) throw new Error(`Demo check failed: ${result.reason}`);
    await engine.scheduler.checkNow(result.sourceId);
    await engine.worker.runOnce();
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
  const starting = (messages: OfflineMessage[], text: string) =>
    messages.find((message) => message.content.startsWith(text));

  try {
    step(
      'The owner follows Lantern Harbour (deals and Steam patch notes), free games, Minecraft and Paper in #games, and the Tiny Workshop blog and a shop page in #websites.',
    );
    await follow('deals', 'Lantern Harbour', GAMES);
    await follow(
      'patches',
      `https://store.steampowered.com/app/${LANTERN_HARBOUR_APP}/Lantern_Harbour/`,
      GAMES,
    );
    await follow('freegames', 'free games', GAMES);
    await follow('minecraft', 'Minecraft', GAMES);
    await follow('paper', 'Paper', GAMES);
    const [feed] = await provider('feed').resolve(BLOG_URL);
    write(
      `    ${BLOG_URL} is a page; the bot found its feed: ${feed?.externalId ?? 'none'}`,
    );
    await follow('feed', BLOG_URL, SITES);
    const [offer] = await provider('feed').resolve(SHOP_URL);
    write(
      `    ${SHOP_URL} has no feed, so the bot offers: ${offer?.subtitle ?? 'nothing'}`,
    );
    // Its clock and visitor count change on every visit: both are ignored.
    const watch = {
      url: SHOP_URL,
      ignore: [IGNORE_DATES, 'Visitors today: *'],
    };
    await follow(
      'page',
      {
        externalId: watchId(watch),
        title: 'Lantern Harbour Plush',
        link: SHOP_URL,
      },
      SITES,
    );
    expect(
      newMessages().length === 0,
      'nothing already out when followed posts',
    );

    step(
      'Within half an hour: two giveaways, a hotfix, Minecraft 26.4.1, Paper build 278 and a new blog post.',
    );
    games.giveaways = 'giveaways-new';
    games.steamNews = 'news-4100010-new';
    games.manifest = 'version_manifest_v2-new';
    games.paper263 = 'builds-paper-26.3-new';
    sites.feed = 'feed-new';
    await runUntil(START + 31 * MINUTE);
    const fresh = newMessages();
    show(fresh);
    keep(starting(fresh, 'Lantern Harbour is free'), 'free-game.png');
    keep(starting(fresh, 'Lantern Harbour patch notes'), 'patch.png');
    keep(starting(fresh, 'Minecraft'), 'minecraft.png');
    keep(starting(fresh, 'Paper'), 'paper.png');
    keep(starting(fresh, 'Tiny Workshop'), 'feed.png');
    expect(
      fresh.length === 6,
      'each new giveaway, patch, release, build and post posts once',
    );

    step(
      'Lantern Harbour goes on sale at Steam, 60% off. Prices are checked every 2 hours.',
    );
    games.prices = 'sale';
    await runUntil(START + 3 * HOUR);
    const sale = newMessages();
    show(sale);
    keep(starting(sale, 'Lantern Harbour is'), 'deal.png');
    const priceChecks = web.callsTo(
      'api.isthereanydeal.com/games/prices',
    ).length;
    await runUntil(START + 13 * HOUR);
    const later = newMessages();
    write(
      `    Then ${web.callsTo('api.isthereanydeal.com/games/prices').length - priceChecks} more price checks over 10 hours: ${later.length === 0 ? 'nothing more posted' : `${later.length} more posted`}.`,
    );
    expect(
      sale.length === 1 && later.length === 0,
      'a sale alerts once, not on every check',
    );

    step(
      `All this time the shop page’s clock and visitor count changed on every visit (${sites.shop.visits} visits so far). Then the plush drops to $19.00.`,
    );
    const quiet = discord.messages.filter(
      (message) =>
        message.destination === channelDestination(SITES) &&
        message.content.includes('changed'),
    ).length;
    expect(
      quiet === 0,
      'a page with a changing clock does not alert when the clock is ignored',
    );
    sites.shop.price = '$19.00';
    await runUntil(clock.now() + 31 * MINUTE);
    const changed = newMessages();
    show(changed);
    keep(changed[0], 'page.png');
    expect(
      changed.length === 1 &&
        changed[0]?.content.includes('changed: $19.00') === true,
      'a real change alerts, and says what changed',
    );

    step(
      'A friend pastes links that lead into the home network, to Tailscale, or to this machine.',
    );
    const before = safe.connections.length;
    const refused: string[] = [];
    for (const link of [
      'http://localhost:8096/',
      'http://192.168.1.1/',
      'http://100.101.102.103/',
      `http://${ROUTER_NAME}/`,
      `https://${SHORT_LINK_HOST}/router`,
      `https://${SHORT_LINK_HOST}/tailnet`,
    ]) {
      const found = await findCandidates(provider('feed'), link);
      const answer = found.kind === 'problem' ? found.text : 'followed!';
      if (found.kind === 'problem') refused.push(link);
      write(`    ${link}: ${answer}`);
    }
    const reached = safe.connections
      .slice(before)
      .map((line) => line.split(' ')[0]);
    expect(
      refused.length === 6 &&
        reached.every((address) => address === FIXTURE_PUBLIC_ADDRESS),
      'every one is refused, redirects included, and only the public short links were opened',
    );

    step('Someone pastes a Reddit link.');
    const reddit = await findCandidates(
      provider('feed'),
      'https://www.reddit.com/r/selfhosted/',
    );
    write(`    ${reddit.kind === 'problem' ? reddit.text : 'followed!'}`);
    expect(
      reddit.kind === 'problem' &&
        reddit.text.startsWith('Reddit isn’t supported.'),
      'Reddit gets a plain answer',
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
