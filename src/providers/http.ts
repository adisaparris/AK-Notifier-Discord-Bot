import { VERSION } from '../version.js';

// One way for every source to call a web API: a time limit, a clear error
// that never contains the request's keys, and Retry-After read for us.

export type Fetch = typeof fetch;

export const HTTP_TIMEOUT_MS = 15_000;
/**
 * Names the software and where to find it, as PaperMC and MangaDex ask. Its
 * first word is the product token that robots.txt files can name.
 */
export const USER_AGENT = `AK-Notifier/${VERSION} (self-hosted Discord bot; +https://github.com/adisaparris/AK-Notifier-Discord-Bot)`;

export class HttpError extends Error {
  /** 0 when the service could not be reached at all. */
  readonly status: number;
  readonly retryAfterMs: number | undefined;
  /** The parsed JSON error body, when there is one. */
  readonly body: unknown;

  constructor(
    message: string,
    options: {
      status: number;
      retryAfterMs?: number;
      body?: unknown;
      cause?: unknown;
    },
  ) {
    super(message, { cause: options.cause });
    this.name = 'HttpError';
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    this.body = options.body;
  }

  /** The service is down or unreachable, rather than turning this request down. */
  get serviceDown(): boolean {
    return this.status === 0 || this.status >= 500;
  }
}

export interface Reply {
  status: number;
  headers: Headers;
  text: string;
}

/**
 * Sends a request. Resolves for any HTTP answer; rejects with an HttpError
 * (status 0) only when the service can't be reached. `name` says which
 * service in error messages, so the URL (which may hold a key) never does.
 */
export async function request(
  doFetch: Fetch,
  name: string,
  url: string,
  init: RequestInit = {},
): Promise<Reply> {
  let response: Response;
  try {
    response = await doFetch(url, {
      ...init,
      headers: { 'User-Agent': USER_AGENT, ...init.headers },
      signal: init.signal ?? AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    throw new HttpError(`Could not reach ${name}: ${reachProblem(error)}`, {
      status: 0,
      cause: error,
    });
  }
  return {
    status: response.status,
    headers: response.headers,
    text: await response.text(),
  };
}

/** Sends a request and parses the JSON answer. Rejects with an HttpError for anything but 2xx. */
export async function requestJson<T>(
  doFetch: Fetch,
  name: string,
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const reply = await request(doFetch, name, url, {
    ...init,
    headers: { Accept: 'application/json', ...init.headers },
  });
  let body: unknown;
  try {
    body = reply.text ? JSON.parse(reply.text) : undefined;
  } catch {
    body = undefined;
  }
  if (reply.status < 200 || reply.status >= 300) {
    const retryAfterMs = retryAfter(reply.headers);
    throw new HttpError(`${name} answered ${reply.status}`, {
      status: reply.status,
      body,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    });
  }
  if (body === undefined)
    throw new HttpError(`${name} sent something that is not JSON`, {
      status: reply.status,
    });
  return body as T;
}

/** Retry-After (seconds or a date) or Ratelimit-Reset, in milliseconds from now. */
export function retryAfter(
  headers: Headers,
  now = Date.now(),
): number | undefined {
  const value = headers.get('retry-after');
  if (!value) {
    // Twitch: when the rate limit bucket is full again, in Unix seconds.
    const reset = Number(headers.get('ratelimit-reset') ?? Number.NaN);
    return Number.isFinite(reset) ? Math.max(0, reset * 1000 - now) : undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

function reachProblem(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === 'TimeoutError') return 'timed out';
  const cause = error.cause instanceof Error ? error.cause.message : undefined;
  return cause ?? error.message;
}

/** Repeats a query parameter for each value, as Twitch wants: id=1&id=2. */
export function query(
  params: Record<string, string | number | readonly string[] | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (Array.isArray(value))
      for (const item of value) search.append(key, String(item));
    else search.append(key, String(value));
  }
  return search.toString();
}
