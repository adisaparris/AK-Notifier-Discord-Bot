import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSafeFetch } from '../net/safe-fetch.js';
import type { Fetch } from './http.js';

// The web, offline: each source's saved sample responses (fixtures/<source>/)
// served from memory, for `npm run demo` and the tests. Hosts can be turned
// off to act out an outage, and every request is counted.

export const FIXTURES_DIR = fileURLToPath(
  new URL('../../fixtures/', import.meta.url),
);

export type Route = (
  url: URL,
  init: RequestInit,
) => Response | undefined | Promise<Response | undefined>;

export class FixtureWeb {
  /** Every request, as "GET host/path?query". */
  readonly calls: string[] = [];
  private readonly routes = new Map<string, Route>();
  private readonly off = new Set<string>();

  /** Answers requests to this host. A route that returns undefined gives a 404. */
  route(host: string, handler: Route): this {
    this.routes.set(host, handler);
    return this;
  }

  /** The host stops answering, as if it were down. */
  turnOff(...hosts: string[]): void {
    for (const host of hosts) this.off.add(host);
  }

  turnOn(...hosts: string[]): void {
    for (const host of hosts) this.off.delete(host);
  }

  callsTo(host: string): string[] {
    return this.calls.filter((call) => call.split(' ')[1]?.startsWith(host));
  }

  readonly fetch: Fetch = async (input, init = {}) => {
    const url = new URL(
      typeof input === 'string' || input instanceof URL ? input : input.url,
    );
    this.calls.push(
      `${init.method ?? 'GET'} ${url.host}${url.pathname}${url.search}`,
    );
    if (this.off.has(url.host)) {
      throw new TypeError('fetch failed', {
        cause: new Error(`getaddrinfo ENOTFOUND ${url.host}`),
      });
    }
    const route = this.routes.get(url.host);
    const response = route ? await route(url, init) : undefined;
    return response ?? json({ error: 'Not found in the fixtures' }, 404);
  };
}

/** An address on the public internet that fixture hosts pretend to have. */
export const FIXTURE_PUBLIC_ADDRESS = '93.184.215.14';

export interface FixtureSafeFetch {
  fetch: Fetch;
  /** Each connection: "<address> <url>". */
  connections: string[];
}

/**
 * The safe fetch over FixtureWeb: the real address checks and redirect
 * handling, with `dns` answering for host names (anything else is public)
 * and FixtureWeb answering the requests.
 */
export function fixtureSafeFetch(
  web: FixtureWeb,
  dns: Record<string, string[]> = {},
  options: { timeoutMs?: number } = {},
): FixtureSafeFetch {
  const connections: string[] = [];
  const fetch = createSafeFetch({
    ...options,
    resolve: (hostname) =>
      Promise.resolve(
        (dns[hostname] ?? [FIXTURE_PUBLIC_ADDRESS]).map((address) => ({
          address,
          family: address.includes(':') ? (6 as const) : (4 as const),
        })),
      ),
    transport: (url, address, init) => {
      connections.push(`${address.address} ${url.toString()}`);
      return web.fetch(url.toString(), {
        method: init.method,
        headers: init.headers,
        signal: init.signal,
      });
    },
  });
  return { fetch, connections };
}

export function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export function xml(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/atom+xml; charset=UTF-8' },
  });
}

/** A picture from fixtures/art/, as an image host would send it. */
export function image(file: string): Response {
  return new Response(readFileSync(join(FIXTURES_DIR, 'art', file)), {
    status: 200,
    headers: { 'content-type': 'image/jpeg' },
  });
}

/** A saved response: fixtures/<source>/<file>, parsed. */
export function loadJson<T>(source: string, file: string): T {
  return JSON.parse(
    readFileSync(join(FIXTURES_DIR, source, file), 'utf8'),
  ) as T;
}

export function loadText(source: string, file: string): string {
  return readFileSync(join(FIXTURES_DIR, source, file), 'utf8');
}
