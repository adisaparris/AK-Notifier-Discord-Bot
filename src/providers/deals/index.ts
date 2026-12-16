import { z } from 'zod';
import { DAY, HOUR } from '../../core/clock.js';
import { HttpError } from '../http.js';
import {
  dollars,
  type ItadClient,
  type ItadDeal,
  type ItadGame,
  itadArt,
  ItadKeyRejected,
  ITAD_NOT_SET_UP,
  type ItadPrices,
} from '../itad.js';
import { steamAppId } from '../steam.js';
import type {
  Candidate,
  CardData,
  CheckResult,
  Ctx,
  Event,
  FilterForm,
  FoundItem,
  Provider,
  Source,
  SourceResult,
} from '../types.js';

// Game deals (PLAN.md section 5): IsThereAnyDeal, every 2 hours, in US
// dollars. One request covers up to 200 games.
//
// Each check finds the game's best price now. A sale is that price at that
// store since that moment: while it lasts, every check finds the same sale,
// so it alerts once, not on every check. Each follow picks its rule: any
// sale, at least X% off, a new all-time low, or at or below a target price.

export const DEALS_ID = 'deals';
export const DEALS_INTERVAL_MS = 2 * HOUR;
/** Game info (title, banner) is read again after this long. */
const INFO_REFRESH_MS = 7 * DAY;
const PRICES_PER_REQUEST = 200;

/** The rules a follow can pick, in the order /edit lists them. */
export const DEAL_RULES = [
  { value: 'default', label: 'Any sale' },
  { value: 'cut25', label: 'At least 25% off' },
  { value: 'cut50', label: 'At least 50% off' },
  { value: 'cut75', label: 'At least 75% off' },
  { value: 'cut90', label: 'At least 90% off' },
  { value: 'low', label: 'An all-time low' },
  { value: 'target', label: 'At or below a price I set' },
] as const;

export const dealFilters = z.object({
  /** One of DEAL_RULES; left out: any sale. */
  alertWhen: z
    .enum(['cut25', 'cut50', 'cut75', 'cut90', 'low', 'target'])
    .optional()
    .catch(undefined),
  /** In cents, for the "target" rule. */
  target: z.number().int().min(1).max(100_000).optional().catch(undefined),
});
export type DealFilters = z.infer<typeof dealFilters>;

interface DealState {
  info?: { title: string; art?: string; link?: string; at: number };
  /** The lowest price known before this check, in cents. */
  low?: number;
}

export interface DealDetails {
  price: number;
  regular: number;
  cut: number;
  shop: string;
  /** The all-time low before this sale, in cents. */
  previousLow?: number;
  /** At or below the all-time low before it. */
  atLow: boolean;
  expiry?: string;
  voucher?: string;
  art?: string;
}

export function createDealsProvider(options: {
  itad: ItadClient;
  now?: () => number;
}): Provider {
  const { itad } = options;
  const now = options.now ?? (() => Date.now());

  const toCandidate = (game: ItadGame): Candidate => {
    const art = itadArt(game.assets);
    return {
      externalId: game.id,
      title: game.title,
      link: `https://isthereanydeal.com/game/${game.slug}/`,
      ...(art ? { art } : {}),
      ...(game.type && game.type !== 'game'
        ? { subtitle: game.type === 'dlc' ? 'DLC' : game.type }
        : {}),
    };
  };

  const targetForm: FilterForm = {
    key: 'target',
    button: 'Target price…',
    title: 'Alert at or below a price',
    fields: [
      {
        key: 'target',
        label: 'Price in US dollars',
        description: 'Alerts when the best price is this or lower',
        placeholder: '9.99',
        maxLength: 10,
        required: true,
      },
    ],
    values: (filters) => {
      const target = (filters as DealFilters).target;
      return { target: target ? (target / 100).toFixed(2) : '' };
    },
    parse: (values) => {
      const cents = parseDollars(values.target ?? '');
      if (cents === undefined)
        return { problem: 'Type a price in dollars, such as 9.99.' };
      return {
        filters: { alertWhen: 'target', target: cents },
        saved: `Alerts when it’s ${dollars(cents)} or less.`,
      };
    },
    opensFrom: { key: 'alertWhen', value: 'target' },
  };

  const info = async (
    source: Source,
    state: DealState,
    time: number,
  ): Promise<void> => {
    if (state.info && state.info.at > time - INFO_REFRESH_MS) return;
    try {
      const game = await itad.info(source.externalId);
      const art = itadArt(game.assets);
      state.info = {
        title: game.title,
        ...(art ? { art } : {}),
        ...(game.urls?.game ? { link: game.urls.game } : {}),
        at: time,
      };
    } catch (error) {
      // The prices still work without the banner; try again next time.
      if (error instanceof ItadKeyRejected) throw error;
    }
  };

  return {
    id: DEALS_ID,
    label: 'Game deals',
    category: 'games',
    mode: 'poll',
    filters: dealFilters,
    filterChoices: [
      {
        key: 'alertWhen',
        label: 'Alert for',
        options: DEAL_RULES.map((rule) => ({ ...rule })),
      },
    ],
    filterForms: [targetForm],
    batchSize: PRICES_PER_REQUEST,

    isLink: (input) => itadSlug(input) !== undefined,
    unavailable: () => (itad.configured ? undefined : ITAD_NOT_SET_UP),

    async resolve(input: string): Promise<Candidate[]> {
      const text = input.trim();
      const appid = steamAppId(text);
      if (appid !== undefined) {
        const game = await itad.byAppId(appid);
        return game ? [toCandidate(game)] : [];
      }
      const slug = itadSlug(text);
      const games = await itad.search(slug ? slug.replace(/-/g, ' ') : text);
      if (slug) {
        const exact = games.find((game) => game.slug === slug);
        return exact ? [toCandidate(exact)] : [];
      }
      return games
        .filter((game) => game.type === 'game' || game.type === 'dlc')
        .slice(0, 5)
        .map(toCandidate);
    },

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const time = now();
      const fail = (error: unknown): CheckResult => {
        const rejected = error instanceof ItadKeyRejected;
        const message = error instanceof Error ? error.message : String(error);
        return {
          results: sources.map((source) => ({
            sourceId: source.id,
            ok: false,
            error: rejected
              ? message
              : `IsThereAnyDeal can't be checked: ${message}`,
            scope: 'service',
            ...(error instanceof HttpError && error.retryAfterMs !== undefined
              ? { retryAfterMs: error.retryAfterMs }
              : {}),
          })),
        };
      };
      let prices: ItadPrices[];
      try {
        prices = await itad.prices(sources.map((source) => source.externalId));
      } catch (error) {
        return fail(error);
      }
      void ctx;
      const byId = new Map(prices.map((entry) => [entry.id, entry]));
      const results: SourceResult[] = [];
      for (const source of sources) {
        const state = readState(source.checkState);
        try {
          await info(source, state, time);
        } catch (error) {
          return fail(error);
        }
        const entry = byId.get(source.externalId);
        const item = entry ? saleItem(entry, state, time) : undefined;
        results.push({
          sourceId: source.id,
          ok: true,
          items: item ? [item] : [],
          checkState: state,
          ...(state.info ? { title: state.info.title } : {}),
          ...(state.info?.link ? { link: state.info.link } : {}),
          ...(state.info?.art ? { art: state.info.art } : {}),
        });
      }
      return { results };
    },

    intervalMs: () => DEALS_INTERVAL_MS,

    accepts(event: Event, saved: unknown): string | undefined {
      const filters = saved as DealFilters;
      const deal = dealOf(event);
      if (!deal) return undefined;
      switch (filters.alertWhen) {
        case undefined:
          return undefined;
        case 'low':
          return deal.atLow
            ? undefined
            : `${dollars(deal.price)} is not a new all-time low${deal.previousLow === undefined ? '' : ` (${dollars(deal.previousLow)})`}`;
        case 'target':
          if (filters.target === undefined) return undefined;
          return deal.price <= filters.target
            ? undefined
            : `${dollars(deal.price)} is above the target of ${dollars(filters.target)}`;
        default: {
          const wanted = Number(filters.alertWhen.slice(3));
          return deal.cut >= wanted
            ? undefined
            : `It's ${deal.cut}% off, and this follow wants at least ${wanted}%`;
        }
      }
    },

    card(event: Event, source, filters?: unknown): CardData {
      const deal = dealOf(event);
      const name = source.title;
      if (!deal)
        return {
          label: 'On sale',
          name,
          title: event.title,
          facts: [],
          linkLabel: 'View deal',
          ...(event.url ? { link: event.url } : {}),
        };
      const rule = (filters as DealFilters | undefined)?.alertWhen;
      const low = deal.atLow
        ? deal.previousLow !== undefined && deal.price < deal.previousLow
          ? 'New all-time low'
          : 'All-time low'
        : undefined;
      const label = rule === 'target' ? 'Price target hit' : (low ?? 'On sale');
      const ends = deal.expiry ? endsOn(deal.expiry) : undefined;
      const title = `${dollars(deal.price)} at ${deal.shop}`;
      return {
        label,
        name,
        title,
        facts: [
          `-${deal.cut}%`,
          `Was ${dollars(deal.regular)}`,
          ...(ends ? [ends] : low && label !== low ? [low] : []),
        ],
        ...(deal.art ? { art: deal.art } : {}),
        ...(event.url ? { link: event.url } : {}),
        linkLabel: 'View deal',
        text: `${name} is ${dollars(deal.price)} at ${deal.shop} (${deal.cut}% off) · IsThereAnyDeal`,
        // IsThereAnyDeal's terms: always credited.
        credit: '· IsThereAnyDeal',
        vars: { price: dollars(deal.price), discount: `${deal.cut}%` },
        row: { title: name, detail: `${title}, -${deal.cut}%` },
      };
    },
  };
}

/**
 * The game's best price now, as one item, or undefined if it isn't on sale.
 * The item's ID is the store, the moment the price began and the price, so
 * a sale keeps one ID for as long as it lasts.
 */
export function saleItem(
  entry: ItadPrices,
  state: DealState,
  time: number,
): FoundItem | undefined {
  const historyLow = entry.historyLow?.all?.amountInt;
  const previousLow = state.low ?? historyLow;
  const best = bestDeal(entry.deals);
  const lowest = [previousLow, historyLow, best?.price.amountInt].filter(
    (value): value is number => value !== undefined,
  );
  if (lowest.length > 0) state.low = Math.min(...lowest);
  if (!best) return undefined;
  const price = best.price.amountInt;
  const details: DealDetails = {
    price,
    regular: best.regular.amountInt,
    cut: best.cut,
    shop: best.shop.name,
    ...(previousLow === undefined ? {} : { previousLow }),
    atLow: previousLow === undefined || price <= previousLow,
    ...(best.expiry ? { expiry: best.expiry } : {}),
    ...(best.voucher ? { voucher: best.voucher } : {}),
    ...(state.info?.art ? { art: state.info.art } : {}),
  };
  return {
    kind: 'deal',
    externalId: `${best.shop.id}:${best.timestamp}:${price}`,
    title: `${dollars(price)} at ${best.shop.name}`,
    url: best.url,
    // When it was noticed: the store may have started it earlier.
    publishedAt: time,
    details: { ...details },
  };
}

/** The lowest price with a cut; on a tie, the sale that began first. */
export function bestDeal(deals: ItadDeal[]): ItadDeal | undefined {
  return deals
    .filter((deal) => deal.cut > 0 && deal.price.amountInt > 0)
    .sort(
      (a, b) =>
        a.price.amountInt - b.price.amountInt ||
        Date.parse(a.timestamp) - Date.parse(b.timestamp) ||
        a.shop.id - b.shop.id,
    )[0];
}

function dealOf(event: Event): DealDetails | undefined {
  const details = event.details;
  if (typeof details.price !== 'number' || typeof details.cut !== 'number')
    return undefined;
  return {
    price: details.price,
    regular: typeof details.regular === 'number' ? details.regular : 0,
    cut: details.cut,
    shop: typeof details.shop === 'string' ? details.shop : 'a store',
    ...(typeof details.previousLow === 'number'
      ? { previousLow: details.previousLow }
      : {}),
    atLow: details.atLow === true,
    ...(typeof details.expiry === 'string' ? { expiry: details.expiry } : {}),
    ...(typeof details.art === 'string' ? { art: details.art } : {}),
  };
}

/** "Ends Jan 2". */
function endsOn(expiry: string): string | undefined {
  const time = Date.parse(expiry);
  if (Number.isNaN(time)) return undefined;
  return `Ends ${new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
}

/** "9.99", "$9.99" or "10" as cents. */
export function parseDollars(text: string): number | undefined {
  const match = /^\s*\$?\s*(\d{1,4})(?:\.(\d{1,2}))?\s*$/.exec(text);
  if (!match?.[1]) return undefined;
  const cents =
    Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
  return cents > 0 ? cents : undefined;
}

/** The slug from isthereanydeal.com/game/<slug>/. */
export function itadSlug(input: string): string | undefined {
  return /^(?:https?:\/\/)?(?:www\.)?isthereanydeal\.com\/game\/([a-z0-9-]+)/i.exec(
    input.trim(),
  )?.[1];
}

function readState(value: unknown): DealState {
  if (!value || typeof value !== 'object') return {};
  const state = value as DealState;
  return {
    ...(state.info && typeof state.info.title === 'string'
      ? { info: state.info }
      : {}),
    ...(typeof state.low === 'number' ? { low: state.low } : {}),
  };
}
