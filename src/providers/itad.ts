import { type Fetch, HttpError, query, requestJson } from './http.js';

// IsThereAnyDeal, for game deals and for finding a game's Steam app by name.
// The key goes in the ITAD-API-Key header, so it is never part of a URL. The
// limit is 1000 requests in 5 minutes, and a 429 says when to try again
// (docs.isthereanydeal.com, API 2.11, checked December 2026). The terms ask
// for prices and links exactly as given, affiliate tags included, and a
// mention of IsThereAnyDeal.

export const ITAD_API = 'https://api.isthereanydeal.com';
export const ITAD_ID = 'itad';
/** Prices are in US dollars (PLAN.md section 2). */
export const ITAD_COUNTRY = 'US';

export const ITAD_NOT_SET_UP =
  'Game deals need an IsThereAnyDeal key: the owner adds ITAD_API_KEY to .env (docs/SETUP.md, section 12).';
export const ITAD_REJECTED =
  'IsThereAnyDeal turned down ITAD_API_KEY. Copy the API key from isthereanydeal.com/apps/my/ into .env again, then run scripts/doctor.sh.';

export interface ItadPrice {
  amount: number;
  amountInt: number;
  currency: string;
}

export interface ItadDeal {
  shop: { id: number; name: string };
  price: ItadPrice;
  regular: ItadPrice;
  cut: number;
  voucher?: string | null;
  storeLow?: ItadPrice | null;
  timestamp: string;
  expiry?: string | null;
  url: string;
}

export interface ItadPrices {
  id: string;
  historyLow?: {
    all?: ItadPrice | null;
    y1?: ItadPrice | null;
    m3?: ItadPrice | null;
  } | null;
  deals: ItadDeal[];
}

export interface ItadAssets {
  boxart?: string;
  banner145?: string;
  banner300?: string;
  banner400?: string;
  banner600?: string;
}

export interface ItadGame {
  id: string;
  slug: string;
  title: string;
  type: string | null;
  mature: boolean;
  assets?: ItadAssets | null;
}

export interface ItadInfo extends ItadGame {
  appid?: number | null;
  releaseDate?: string | null;
  urls?: { game?: string } | null;
}

export class ItadKeyRejected extends Error {}

export class ItadClient {
  private readonly key: string | undefined;
  private readonly doFetch: Fetch;
  private readonly countApiCall:
    ((service: string, count?: number) => void) | undefined;

  constructor(options: {
    key?: string | undefined;
    fetch?: Fetch;
    countApiCall?: (service: string, count?: number) => void;
  }) {
    this.key = options.key?.trim() || undefined;
    this.doFetch = options.fetch ?? fetch;
    this.countApiCall = options.countApiCall;
  }

  get configured(): boolean {
    return this.key !== undefined;
  }

  async get<T>(
    path: string,
    params: Record<string, string | number | undefined> = {},
  ): Promise<T> {
    return this.send<T>(path, params);
  }

  async post<T>(
    path: string,
    params: Record<string, string | number | undefined>,
    body: unknown,
  ): Promise<T> {
    return this.send<T>(path, params, body);
  }

  private async send<T>(
    path: string,
    params: Record<string, string | number | undefined>,
    body?: unknown,
  ): Promise<T> {
    if (!this.key) throw new ItadKeyRejected(ITAD_NOT_SET_UP);
    this.countApiCall?.(ITAD_ID);
    const search = query(params);
    try {
      return await requestJson<T>(
        this.doFetch,
        'IsThereAnyDeal',
        `${ITAD_API}${path}${search ? `?${search}` : ''}`,
        {
          headers: {
            'ITAD-API-Key': this.key,
            ...(body === undefined
              ? {}
              : { 'Content-Type': 'application/json' }),
          },
          ...(body === undefined
            ? {}
            : { method: 'POST', body: JSON.stringify(body) }),
        },
      );
    } catch (error) {
      if (
        error instanceof HttpError &&
        (error.status === 401 || error.status === 403)
      )
        throw new ItadKeyRejected(ITAD_REJECTED);
      throw error;
    }
  }

  /** Games whose title matches, best first. */
  search(title: string, results = 10): Promise<ItadGame[]> {
    return this.get<ItadGame[]>('/games/search/v1', {
      title: title.slice(0, 100),
      results,
    });
  }

  /** The game sold on Steam as this app, if IsThereAnyDeal knows it. */
  async byAppId(appid: number): Promise<ItadGame | undefined> {
    const reply = await this.get<{ found: boolean; game?: ItadGame }>(
      '/games/lookup/v1',
      { appid },
    );
    return reply.found ? reply.game : undefined;
  }

  info(id: string): Promise<ItadInfo> {
    return this.get<ItadInfo>('/games/info/v2', { id });
  }

  /** Current deals and the all-time low, for up to 200 games in one request. */
  prices(ids: string[]): Promise<ItadPrices[]> {
    return this.post<ItadPrices[]>(
      '/games/prices/v3',
      { country: ITAD_COUNTRY, deals: 'true' },
      ids,
    );
  }
}

/** The widest banner a game has, for the card. */
export function itadArt(
  assets: ItadAssets | null | undefined,
): string | undefined {
  return (
    assets?.banner600 ??
    assets?.banner400 ??
    assets?.banner300 ??
    assets?.boxart ??
    undefined
  );
}

/** "$9.99". */
export function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
