import { z } from 'zod';
import { MINUTE } from '../../core/clock.js';
import { type Fetch, HttpError, request } from '../http.js';
import type {
  Candidate,
  CardData,
  CheckResult,
  Ctx,
  Event,
  FoundItem,
  Provider,
  Source,
} from '../types.js';

// Free games (PLAN.md section 5): GamerPower, every 30 minutes, no key. One
// request lists every active giveaway, and each follow keeps the stores and
// types it wants: full games, in-game loot, and betas.
//
// GamerPower asks for at most 10 requests a second and a link back to
// gamerpower.com, which the alert's button is. It turns away requests
// without a real User-Agent (gamerpower.com/api-read, checked December 2026).

export const FREE_GAMES_ID = 'freegames';
export const GAMERPOWER = 'https://www.gamerpower.com/api';
export const FREE_GAMES_INTERVAL_MS = 30 * MINUTE;
/** The one source every free-games follow shares. */
export const ALL_GIVEAWAYS = 'all';

export const STORES = [
  { value: 'steam', label: 'Steam' },
  { value: 'epic', label: 'Epic Games Store' },
  { value: 'gog', label: 'GOG' },
  { value: 'pc-other', label: 'Other PC stores (itch.io, DRM-free…)' },
  { value: 'playstation', label: 'PlayStation' },
  { value: 'xbox', label: 'Xbox' },
  { value: 'switch', label: 'Nintendo Switch' },
  { value: 'android', label: 'Android' },
  { value: 'ios', label: 'iOS' },
] as const;
export type Store = (typeof STORES)[number]['value'];

const storeValues = STORES.map((store) => store.value) as [Store, ...Store[]];

export const freeGameFilters = z.object({
  games: z.boolean().default(true).catch(true),
  loot: z.boolean().default(true).catch(true),
  betas: z.boolean().default(false).catch(false),
  /** None picked: any store. */
  stores: z.array(z.enum(storeValues)).default([]).catch([]),
});
export type FreeGameFilters = z.infer<typeof freeGameFilters>;

export interface Giveaway {
  id: number;
  title: string;
  worth?: string;
  thumbnail?: string;
  image?: string;
  description?: string;
  open_giveaway_url?: string;
  gamerpower_url?: string;
  published_date?: string;
  type?: string;
  platforms?: string;
  end_date?: string;
  status?: string;
}

type GiveawayType = 'game' | 'loot' | 'beta';

const TYPE_LABEL: Record<GiveawayType, string> = {
  game: 'Free to keep',
  loot: 'Free in-game loot',
  beta: 'Free beta access',
};

export function createFreeGamesProvider(
  options: {
    fetch?: Fetch;
    now?: () => number;
    countApiCall?: (service: string, count?: number) => void;
  } = {},
): Provider {
  const doFetch = options.fetch ?? fetch;

  const candidate: Candidate = {
    externalId: ALL_GIVEAWAYS,
    title: 'Free games',
    link: 'https://www.gamerpower.com/',
    subtitle: 'Giveaways from GamerPower. Pick stores and types with /edit.',
  };

  return {
    id: FREE_GAMES_ID,
    label: 'Free games',
    category: 'games',
    mode: 'poll',
    filters: freeGameFilters,
    filterToggles: [
      { key: 'games', label: 'Full games' },
      { key: 'loot', label: 'In-game loot and DLC' },
      { key: 'betas', label: 'Betas and playtests' },
    ],
    filterSets: [
      {
        key: 'stores',
        label: 'Stores',
        none: 'Any store',
        options: STORES.map((store) => ({ ...store })),
      },
    ],

    isLink: (input) =>
      /^(?:https?:\/\/)?(?:www\.)?gamerpower\.com(?:\/|$)/i.test(input.trim()),

    resolve: () => Promise.resolve([candidate]),

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      let giveaways: Giveaway[];
      try {
        ctx.countApiCall(FREE_GAMES_ID);
        const reply = await request(
          doFetch,
          'GamerPower',
          `${GAMERPOWER}/giveaways`,
          {
            headers: { Accept: 'application/json' },
          },
        );
        // 201: no active giveaways.
        if (reply.status === 201) giveaways = [];
        else if (reply.status < 200 || reply.status >= 300)
          throw new HttpError(`GamerPower answered ${reply.status}`, {
            status: reply.status,
          });
        else {
          const body: unknown = JSON.parse(reply.text);
          giveaways = Array.isArray(body) ? (body as Giveaway[]) : [];
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          results: sources.map((source) => ({
            sourceId: source.id,
            ok: false,
            error: `GamerPower can't be checked: ${message}`,
            scope: 'service',
          })),
        };
      }
      const items = giveaways
        .filter((giveaway) => (giveaway.status ?? 'Active') === 'Active')
        .map(giveawayItem)
        .filter((item) => item !== undefined);
      return {
        results: sources.map((source) => ({
          sourceId: source.id,
          ok: true,
          items,
          title: 'Free games',
          link: 'https://www.gamerpower.com/',
        })),
      };
    },

    intervalMs: () => FREE_GAMES_INTERVAL_MS,

    accepts(event: Event, saved: unknown): string | undefined {
      const filters = saved as FreeGameFilters;
      const type = event.details.type as GiveawayType | undefined;
      if (type === 'game' && !filters.games) return 'Full games are turned off';
      if (type === 'loot' && !filters.loot) return 'In-game loot is turned off';
      if (type === 'beta' && !filters.betas) return 'Betas are turned off';
      const stores = Array.isArray(event.details.stores)
        ? (event.details.stores as string[])
        : [];
      if (
        filters.stores.length > 0 &&
        !stores.some((store) => (filters.stores as string[]).includes(store))
      )
        return `It's on ${typeof event.details.platforms === 'string' ? event.details.platforms : 'another store'}, not a store this follow picked`;
      return undefined;
    },

    card(event: Event): CardData {
      const details = event.details;
      const type = (details.type as GiveawayType | undefined) ?? 'game';
      const where =
        typeof details.where === 'string' ? details.where : 'GamerPower';
      const worth =
        typeof details.worth === 'string' ? details.worth : undefined;
      const ends =
        typeof details.endsAt === 'number'
          ? shortDate(details.endsAt)
          : undefined;
      const art = typeof details.image === 'string' ? details.image : undefined;
      return {
        label: TYPE_LABEL[type],
        name: event.title,
        title: `Free on ${where}`,
        facts: [
          ...(worth ? [`Worth ${worth}`] : []),
          ...(ends ? [`Ends ${ends}`] : []),
          'GamerPower',
        ],
        ...(art ? { art } : {}),
        ...(event.url ? { link: event.url } : {}),
        linkLabel: 'Get it',
        text: `${event.title} is free on ${where}${ends ? ` until ${ends}` : ''} · via GamerPower`,
        // GamerPower asks for a link back.
        credit: '· via GamerPower',
        vars: { price: 'Free', discount: '100%' },
        row: { title: event.title, detail: `Free on ${where}` },
      };
    },
  };
}

export function giveawayItem(giveaway: Giveaway): FoundItem | undefined {
  if (!Number.isInteger(giveaway.id) || !giveaway.title) return undefined;
  const platforms = (giveaway.platforms ?? '')
    .split(',')
    .map((each) => each.trim())
    .filter(Boolean);
  const stores = storesOf(platforms);
  const published = gamerPowerTime(giveaway.published_date);
  const ends = gamerPowerTime(giveaway.end_date);
  const worth =
    giveaway.worth && /\d/.test(giveaway.worth) ? giveaway.worth : undefined;
  return {
    kind: 'giveaway',
    externalId: String(giveaway.id),
    title: giveawayName(giveaway.title),
    url:
      giveaway.open_giveaway_url ??
      giveaway.gamerpower_url ??
      'https://www.gamerpower.com/',
    publishedAt: published ?? 0,
    details: {
      type: giveawayType(giveaway.type),
      stores,
      platforms: platforms.join(', '),
      where: whereOf(platforms),
      ...(worth ? { worth } : {}),
      ...(ends === undefined ? {} : { endsAt: ends }),
      ...(giveaway.image ? { image: giveaway.image } : {}),
    },
  };
}

/** GamerPower's "Game", "DLC", "Early Access" and "Other". */
function giveawayType(type: string | undefined): GiveawayType {
  const text = (type ?? '').toLowerCase();
  if (text === 'game') return 'game';
  if (text.includes('early') || text.includes('beta')) return 'beta';
  return 'loot';
}

/** The stores a giveaway is on, as STORES values. */
export function storesOf(platforms: string[]): Store[] {
  const found = new Set<Store>();
  for (const platform of platforms) {
    const name = platform.toLowerCase();
    if (name === 'steam') found.add('steam');
    else if (name.startsWith('epic')) found.add('epic');
    else if (name === 'gog') found.add('gog');
    else if (name.startsWith('playstation')) found.add('playstation');
    else if (name.startsWith('xbox')) found.add('xbox');
    else if (name.includes('switch')) found.add('switch');
    else if (name === 'android') found.add('android');
    else if (name === 'ios') found.add('ios');
    else if (name !== 'pc') found.add('pc-other');
  }
  // "PC" alone, with no named store: some other PC store.
  if (
    platforms.some((platform) => platform.toLowerCase() === 'pc') &&
    !found.has('steam') &&
    !found.has('epic') &&
    !found.has('gog')
  )
    found.add('pc-other');
  return [...found];
}

/** "Epic Games Store", or "Steam and GOG": the stores, not the bare "PC". */
function whereOf(platforms: string[]): string {
  const named = platforms.filter((platform) => platform.toLowerCase() !== 'pc');
  const list = named.length > 0 ? named : platforms;
  if (list.length === 0) return 'GamerPower';
  if (list.length <= 2) return list.join(' and ');
  return `${list.slice(0, 2).join(', ')} and more`;
}

/** "Bunnyhop (Epic Games) Giveaway" gives "Bunnyhop". */
export function giveawayName(title: string): string {
  const name = title
    .replace(/\s+giveaway$/i, '')
    .replace(/\s*\([^()]*\)\s*$/, '')
    .trim();
  return name || title.trim();
}

/** "2026-12-31 23:59:00" (GamerPower gives no time zone: read as UTC). */
function gamerPowerTime(text: string | undefined): number | undefined {
  if (!text || !/^\d{4}-\d\d-\d\d/.test(text)) return undefined;
  const time = Date.parse(`${text.replace(' ', 'T')}Z`);
  return Number.isNaN(time) ? undefined : time;
}

function shortDate(time: number): string {
  return new Date(time).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
