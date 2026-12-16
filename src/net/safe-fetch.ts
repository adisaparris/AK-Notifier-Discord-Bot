import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { pipeline, Readable } from 'node:stream';
import zlib from 'node:zlib';
import type { Fetch } from '../providers/http.js';
import { blockedAddress, blockedHostname } from './address.js';

// Opens links that people typed: feeds and watched pages (PLAN.md section 5,
// "Security, required"). Before each connection the host name is looked up
// and every address it gives is checked, and the connection then goes to
// exactly the address that was checked, so a name can't change its answer
// between the check and the connection. Redirects are followed by hand,
// each one checked the same way. Only http and https on the standard ports,
// at most 5 MB, and 15 seconds for the whole thing, redirects included.

export const SAFE_MAX_BYTES = 5 * 1024 * 1024;
export const SAFE_TIMEOUT_MS = 15_000;
export const SAFE_MAX_REDIRECTS = 5;
/** The standard web ports. Anything else on a home server is not for friends' links. */
export const SAFE_PORTS: readonly number[] = [80, 443];

export type Refusal =
  | 'scheme'
  | 'credentials'
  | 'port'
  | 'address'
  | 'redirects'
  | 'size'
  | 'time'
  | 'method';

/** The link was turned down before or while it was opened. Not worth retrying. */
export class RefusedLinkError extends Error {
  readonly refusal: Refusal;

  constructor(refusal: Refusal, message: string) {
    super(message);
    this.name = 'RefusedLinkError';
    this.refusal = refusal;
  }
}

export interface Address {
  address: string;
  family: 4 | 6;
}

/** Looks up a host name: every address it has. */
export type Resolve = (hostname: string) => Promise<Address[]>;

/**
 * Sends one request to exactly `address` and returns the answer as it came,
 * never following a redirect. The real one is nodeTransport; the demo and
 * tests use FixtureWeb's.
 */
export type Transport = (
  url: URL,
  address: Address,
  init: { method: string; headers: Headers; signal: AbortSignal },
) => Promise<Response>;

export interface SafeFetchOptions {
  resolve?: Resolve;
  transport?: Transport;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  /** Ports links may use. Tests add their local server's port. */
  ports?: readonly number[];
}

export const systemResolve: Resolve = async (hostname) => {
  const found = await lookup(hostname, { all: true, verbatim: true });
  return found.map((each) => ({
    address: each.address,
    family: each.family === 6 ? 6 : 4,
  }));
};

/** A fetch that only reaches the public internet. Only GET and HEAD. */
export function createSafeFetch(options: SafeFetchOptions = {}): Fetch {
  const resolve = options.resolve ?? systemResolve;
  const transport = options.transport ?? nodeTransport;
  const maxBytes = options.maxBytes ?? SAFE_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? SAFE_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? SAFE_MAX_REDIRECTS;
  const ports = options.ports ?? SAFE_PORTS;

  return async (input, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD')
      throw new RefusedLinkError('method', 'Links are only ever read.');
    const timer = AbortSignal.timeout(timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timer]) : timer;
    const headers = new Headers(init.headers);
    let url = parseLink(
      typeof input === 'string' || input instanceof URL
        ? input.toString()
        : input.url,
      ports,
    );

    try {
      for (let hop = 0; ; hop++) {
        const address = await checkedAddress(url, resolve);
        signal.throwIfAborted();
        const response = await transport(url, address, {
          method,
          headers,
          signal,
        });
        const location = response.headers.get('location');
        if (REDIRECTS.has(response.status) && location) {
          await response.body?.cancel().catch(() => undefined);
          if (hop >= maxRedirects)
            throw new RefusedLinkError(
              'redirects',
              `The link redirected more than ${maxRedirects} times.`,
            );
          url = parseLink(new URL(location, url).toString(), ports);
          // A new site gets no conditional headers meant for the old one.
          headers.delete('if-none-match');
          headers.delete('if-modified-since');
          continue;
        }
        return capped(response, url, maxBytes);
      }
    } catch (error) {
      if (timer.aborted && !(error instanceof RefusedLinkError))
        throw new RefusedLinkError(
          'time',
          `The link took longer than ${Math.round(timeoutMs / 1000)} seconds.`,
        );
      throw error;
    }
  };
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** A link the bot may try: http or https, no password in it, a standard port. */
export function parseLink(
  text: string,
  ports: readonly number[] = SAFE_PORTS,
): URL {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new RefusedLinkError('scheme', 'That isn’t a web address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new RefusedLinkError(
      'scheme',
      'Only http and https links can be opened.',
    );
  if (url.username || url.password)
    throw new RefusedLinkError(
      'credentials',
      'Links with a user name or password in them can’t be opened.',
    );
  const port = url.port
    ? Number(url.port)
    : url.protocol === 'https:'
      ? 443
      : 80;
  if (!ports.includes(port))
    throw new RefusedLinkError(
      'port',
      'Only links on the standard web ports (80 and 443) can be opened.',
    );
  return url;
}

/** The one address to connect to, after checking every address the name has. */
async function checkedAddress(url: URL, resolve: Resolve): Promise<Address> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const refuse = (what: string) =>
    new RefusedLinkError(
      'address',
      `That link leads to ${what}, so the bot won’t open it.`,
    );
  const named = blockedHostname(host);
  if (named) throw refuse(named);
  const family = isIP(host);
  if (family !== 0) {
    const blocked = blockedAddress(host);
    if (blocked) throw refuse(blocked);
    return { address: host, family: family === 6 ? 6 : 4 };
  }
  let found: Address[];
  try {
    found = await resolve(host);
  } catch {
    throw new Error(`Couldn’t find ${host}.`);
  }
  if (found.length === 0) throw new Error(`Couldn’t find ${host}.`);
  // One private answer is enough to refuse: a name that points partly at the
  // home network is not a public site.
  for (const each of found) {
    const blocked = blockedAddress(each.address);
    if (blocked) throw refuse(blocked);
  }
  const [first] = found;
  if (!first) throw new Error(`Couldn’t find ${host}.`);
  return first;
}

/** The answer, its body cut off with an error past `maxBytes`. */
function capped(response: Response, url: URL, maxBytes: number): Response {
  const tooLarge = () =>
    new RefusedLinkError(
      'size',
      `The page is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`,
    );
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) {
    void response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  let seen = 0;
  const body = response.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > maxBytes) controller.error(tooLarge());
        else controller.enqueue(chunk);
      },
    }),
  );
  const result = new Response(body ?? null, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  Object.defineProperty(result, 'url', { value: url.toString() });
  return result;
}

/**
 * The real transport: Node's http and https, connecting to the checked
 * address and no other. The name still goes in the Host header and the TLS
 * check, so the certificate must match the site.
 */
export const nodeTransport: Transport = (url, address, init) =>
  new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const headers: Record<string, string> = {};
    init.headers.forEach((value, key) => {
      headers[key] = value;
    });
    headers['accept-encoding'] = 'gzip, deflate, br';
    const pinned = ((
      _hostname: string,
      options: { all?: boolean },
      callback: (...args: unknown[]) => void,
    ) => {
      if (options.all) callback(null, [address]);
      else callback(null, address.address, address.family);
    }) as unknown as LookupFunction;

    const request = (secure ? https : http).request(
      {
        method: init.method,
        host,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        headers,
        signal: init.signal,
        agent: false,
        lookup: pinned,
        ...(secure && isIP(host) === 0 ? { servername: host } : {}),
      },
      (reply) => {
        const status = reply.statusCode ?? 502;
        const out = new Headers();
        for (const [key, value] of Object.entries(reply.headers)) {
          if (value === undefined) continue;
          for (const each of Array.isArray(value) ? value : [value])
            out.append(key, each);
        }
        const empty =
          init.method === 'HEAD' ||
          status === 204 ||
          status === 205 ||
          status === 304 ||
          status < 200;
        if (empty) {
          reply.resume();
          resolve(
            new Response(null, { status: Math.max(status, 200), headers: out }),
          );
          return;
        }
        const unpack = decompressor(reply.headers['content-encoding']);
        let body: Readable = reply;
        if (unpack) {
          body = pipeline(reply, unpack, () => undefined);
          out.delete('content-encoding');
          out.delete('content-length');
        }
        resolve(
          new Response(
            Readable.toWeb(body) as unknown as ReadableStream<Uint8Array>,
            { status, headers: out },
          ),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });

function decompressor(
  encoding: string | undefined,
): zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | undefined {
  switch (encoding?.trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return zlib.createGunzip();
    case 'deflate':
      return zlib.createInflate();
    case 'br':
      return zlib.createBrotliDecompress();
    default:
      return undefined;
  }
}

/** A short reason a link couldn't be opened, for people and the log. */
export function linkProblem(error: unknown): string {
  if (error instanceof RefusedLinkError) return error.message;
  if (error instanceof Error && error.cause instanceof RefusedLinkError)
    return error.cause.message;
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError')
      return 'The link took too long to answer.';
    return error.message;
  }
  return String(error);
}
