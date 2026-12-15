import { type Fetch, HttpError, query, requestJson } from './http.js';

// TMDB (themoviedb.org), shared by movies and by TV's artwork. TMDB_API_KEY
// may be either the "API Key" or the longer "API Read Access Token" from
// themoviedb.org's API settings: the token goes in a Bearer header, the key
// in the api_key parameter (developer.themoviedb.org, checked December 2026).
// Their limit is about 40 requests a second; a 429 says how long to wait.

export const TMDB_API = 'https://api.themoviedb.org/3';
export const TMDB_IMAGES = 'https://image.tmdb.org/t/p';
export const TMDB_ID = 'tmdb';

export const TMDB_NOT_SET_UP =
  "Movies need a TMDB key: the owner adds TMDB_API_KEY to .env (docs/SETUP.md, section 10). TV works without one, with TVmaze's artwork.";
export const TMDB_REJECTED =
  'TMDB turned down TMDB_API_KEY. Copy the API Read Access Token from themoviedb.org (Settings, API) into .env again, then run scripts/doctor.sh.';

export class TmdbKeyRejected extends Error {}

/** A picture's address. Backdrops at 1280 wide; posters at 500. */
export function tmdbImage(
  path: string | null | undefined,
  size: 'w1280' | 'w500' | 'w185' = 'w1280',
): string | undefined {
  return path ? `${TMDB_IMAGES}/${size}${path}` : undefined;
}

export class TmdbClient {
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

  /** GET a TMDB path. Rejects with TmdbKeyRejected for a 401, HttpError otherwise. */
  async get<T>(
    path: string,
    params: Record<string, string | number | undefined> = {},
    count?: (service: string, n?: number) => void,
  ): Promise<T> {
    if (!this.key) throw new TmdbKeyRejected(TMDB_NOT_SET_UP);
    // The read access token is a JWT: three dot-separated parts.
    const bearer = this.key.split('.').length === 3;
    const search = query({
      ...params,
      ...(bearer ? {} : { api_key: this.key }),
    });
    (count ?? this.countApiCall)?.(TMDB_ID);
    try {
      return await requestJson<T>(
        this.doFetch,
        'TMDB',
        `${TMDB_API}${path}${search ? `?${search}` : ''}`,
        bearer ? { headers: { Authorization: `Bearer ${this.key}` } } : {},
      );
    } catch (error) {
      if (error instanceof HttpError && error.status === 401)
        throw new TmdbKeyRejected(TMDB_REJECTED);
      throw error;
    }
  }
}
