import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockedAddress, blockedHostname } from '../src/net/address.js';
import {
  type Address,
  createSafeFetch,
  linkProblem,
  nodeTransport,
  RefusedLinkError,
  type Resolve,
  SAFE_MAX_BYTES,
  SAFE_MAX_REDIRECTS,
  SAFE_TIMEOUT_MS,
  type Transport,
} from '../src/net/safe-fetch.js';

// PLAN.md section 5, "Security, required", and the Phase 5 done-when check:
// the bot refuses localhost, home-network addresses, Tailscale addresses, and
// a public link that redirects to any of them.

const PUBLIC = '93.184.215.14';

/** Names as a test DNS would answer them. Anything else is a public site. */
const DNS: Record<string, string[]> = {
  'router.example.com': ['192.168.1.1'],
  'jellyfin.example.com': ['192.168.1.20'],
  'my-server.tail1234.ts.net': ['100.101.102.103'],
  'six.tail1234.ts.net': ['fd7a:115c:a1e0::1'],
  'sneaky.example.com': [PUBLIC, '127.0.0.1'],
  'metadata.example.com': ['169.254.169.254'],
};

const resolve: Resolve = (hostname) =>
  Promise.resolve(
    (DNS[hostname] ?? [PUBLIC]).map((address) => ({
      address,
      family: address.includes(':') ? 6 : 4,
    })),
  );

/** A pretend internet: records every connection, answers from `pages`. */
function pretendWeb(pages: Record<string, () => Response>): {
  transport: Transport;
  connections: string[];
} {
  const connections: string[] = [];
  const transport: Transport = (url, address) => {
    connections.push(`${address.address} ${url.toString()}`);
    const page = pages[url.toString()];
    return Promise.resolve(
      page ? page() : new Response('Not here', { status: 404 }),
    );
  };
  return { transport, connections };
}

const redirect =
  (to: string, status = 302) =>
  () =>
    new Response(null, { status, headers: { location: to } });

async function refusal(promise: Promise<unknown>): Promise<RefusedLinkError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RefusedLinkError) return error;
    throw error;
  }
  throw new Error('The link was opened, but it should have been refused.');
}

describe('blocked addresses', () => {
  it.each([
    ['127.0.0.1', 'this machine'],
    ['127.8.8.8', 'this machine'],
    ['0.0.0.0', 'this machine'],
    ['10.0.0.5', 'a private network'],
    ['172.16.0.1', 'a private network'],
    ['172.31.255.255', 'a private network'],
    ['192.168.1.1', 'a private network'],
    ['169.254.169.254', 'a link-local address'],
    ['100.64.0.1', 'Tailscale or a carrier network'],
    ['100.100.100.100', 'Tailscale or a carrier network'],
    ['100.127.255.254', 'Tailscale or a carrier network'],
    ['224.0.0.1', 'a multicast address'],
    ['255.255.255.255', 'a reserved address'],
    ['::1', 'not a public internet address'],
    ['::', 'not a public internet address'],
    ['fe80::1', 'not a public internet address'],
    ['fc00::1', 'not a public internet address'],
    ['fd7a:115c:a1e0::1', 'Tailscale'],
    ['fd7a:115c:a1e0:ab12:4843:cd96:6258:b240', 'Tailscale'],
    ['ff02::1', 'not a public internet address'],
    ['::ffff:127.0.0.1', 'this machine'],
    ['::ffff:7f00:1', 'this machine'],
    ['::ffff:192.168.1.1', 'a private network'],
    ['::ffff:100.64.0.1', 'Tailscale or a carrier network'],
    ['64:ff9b::c0a8:101', 'a private network'],
    ['::127.0.0.1', 'not a public internet address'],
    ['2002:c0a8:101::', 'a 6to4 address'],
    ['2001:db8::1', 'a reserved address'],
    ['[::1]', 'not a public internet address'],
    ['fe80::1%eth0', 'not a public internet address'],
    ['not-an-address', 'not an internet address'],
  ])('refuses %s (%s)', (address, why) => {
    expect(blockedAddress(address)).toBe(why);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    PUBLIC,
    '100.63.255.255',
    '100.128.0.0',
    '172.32.0.1',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
  ])('allows the public address %s', (address) => {
    expect(blockedAddress(address)).toBeUndefined();
  });

  it('refuses names only the home network knows', () => {
    for (const name of [
      'localhost',
      'LOCALHOST.',
      'api.localhost',
      'router',
      'jellyfin',
      'printer.local',
      'nas.lan',
      'box.home.arpa',
      'db.internal',
    ])
      expect(blockedHostname(name), name).toBeDefined();
    expect(blockedHostname('example.com')).toBeUndefined();
    expect(blockedHostname('127.0.0.1')).toBeUndefined();
  });
});

describe('opening links', () => {
  it.each([
    ['http://localhost/', 'this machine'],
    ['http://LOCALHOST./admin', 'this machine'],
    ['http://127.0.0.1/', 'this machine'],
    ['http://2130706433/', 'this machine'],
    ['http://0x7f.0.0.1/', 'this machine'],
    ['http://[::1]/', 'not a public internet address'],
    ['http://[::ffff:127.0.0.1]/', 'this machine'],
    ['http://192.168.1.1/', 'a private network'],
    ['http://router/', 'a name only the home network knows'],
    ['http://jellyfin.local/', 'a name only the home network knows'],
    ['http://router.example.com/', 'a private network'],
    ['https://jellyfin.example.com/web/', 'a private network'],
    ['http://169.254.169.254/latest/meta-data/', 'a link-local address'],
    ['http://metadata.example.com/', 'a link-local address'],
    ['http://100.100.100.100/', 'Tailscale or a carrier network'],
    ['https://my-server.tail1234.ts.net/', 'Tailscale or a carrier network'],
    ['https://six.tail1234.ts.net/', 'Tailscale'],
    ['http://[fd7a:115c:a1e0::1]/', 'Tailscale'],
    ['https://sneaky.example.com/', 'this machine'],
  ])('refuses %s', async (link, why) => {
    const web = pretendWeb({});
    const safe = createSafeFetch({ resolve, transport: web.transport });
    const error = await refusal(safe(link));
    expect(error.refusal).toBe('address');
    expect(error.message).toBe(
      `That link leads to ${why}, so the bot won’t open it.`,
    );
    // Turned down before any connection was made.
    expect(web.connections).toEqual([]);
  });

  it.each([
    ['ftp://example.com/feed.xml', 'scheme'],
    ['file:///etc/passwd', 'scheme'],
    ['javascript:alert(1)', 'scheme'],
    ['not a link', 'scheme'],
    ['https://user:secret@example.com/', 'credentials'],
    ['http://example.com:8096/', 'port'],
    ['http://example.com:22/', 'port'],
  ])('refuses %s (%s)', async (link, why) => {
    const web = pretendWeb({});
    const safe = createSafeFetch({ resolve, transport: web.transport });
    expect((await refusal(safe(link))).refusal).toBe(why);
    expect(web.connections).toEqual([]);
  });

  it('only reads', async () => {
    const safe = createSafeFetch({
      resolve,
      transport: pretendWeb({}).transport,
    });
    expect(
      (await refusal(safe('https://example.com/', { method: 'POST' }))).refusal,
    ).toBe('method');
  });

  it('opens a public page, connecting to the address it checked', async () => {
    const web = pretendWeb({
      'https://blog.example.com/': () => new Response('<h1>Hello</h1>'),
    });
    const safe = createSafeFetch({ resolve, transport: web.transport });
    const response = await safe('https://blog.example.com/');
    expect(await response.text()).toBe('<h1>Hello</h1>');
    expect(response.url).toBe('https://blog.example.com/');
    expect(web.connections).toEqual([`${PUBLIC} https://blog.example.com/`]);
  });
});

describe('redirects', () => {
  it.each([
    ['http://127.0.0.1/', 'this machine'],
    ['http://localhost:80/', 'this machine'],
    ['http://[::1]/', 'not a public internet address'],
    ['http://192.168.1.1/admin', 'a private network'],
    ['http://10.0.0.1/', 'a private network'],
    ['http://router.example.com/', 'a private network'],
    ['http://169.254.169.254/latest/meta-data/', 'a link-local address'],
    ['http://100.64.0.1/', 'Tailscale or a carrier network'],
    ['https://my-server.tail1234.ts.net/', 'Tailscale or a carrier network'],
    ['http://[fd7a:115c:a1e0::1]/', 'Tailscale'],
  ])('refuses a public link that redirects to %s', async (target, why) => {
    for (const status of [301, 302, 303, 307, 308]) {
      const web = pretendWeb({
        'https://short.example.com/x': redirect(target, status),
      });
      const safe = createSafeFetch({ resolve, transport: web.transport });
      const error = await refusal(safe('https://short.example.com/x'));
      expect(error.message).toBe(
        `That link leads to ${why}, so the bot won’t open it.`,
      );
      // The public site was asked; the blocked one never was.
      expect(web.connections).toEqual([
        `${PUBLIC} https://short.example.com/x`,
      ]);
    }
  });

  it('checks every hop, not only the first', async () => {
    const web = pretendWeb({
      'https://a.example.com/': redirect('https://b.example.com/'),
      'https://b.example.com/': redirect('/next'),
      'https://b.example.com/next': redirect('http://192.168.0.1/'),
    });
    const safe = createSafeFetch({ resolve, transport: web.transport });
    expect((await refusal(safe('https://a.example.com/'))).refusal).toBe(
      'address',
    );
    expect(web.connections).toHaveLength(3);
  });

  it('refuses a redirect to another kind of link', async () => {
    const web = pretendWeb({
      'https://a.example.com/': redirect('file:///etc/passwd'),
    });
    const safe = createSafeFetch({ resolve, transport: web.transport });
    expect((await refusal(safe('https://a.example.com/'))).refusal).toBe(
      'scheme',
    );
  });

  it('follows public redirects, up to five', async () => {
    const pages: Record<string, () => Response> = {};
    for (let hop = 0; hop < SAFE_MAX_REDIRECTS; hop++)
      pages[`https://hop${hop}.example.com/`] = redirect(
        `https://hop${hop + 1}.example.com/`,
      );
    pages[`https://hop${SAFE_MAX_REDIRECTS}.example.com/`] = () =>
      new Response('arrived');
    const safe = createSafeFetch({
      resolve,
      transport: pretendWeb(pages).transport,
    });
    const response = await safe('https://hop0.example.com/');
    expect(await response.text()).toBe('arrived');
    expect(response.url).toBe(`https://hop${SAFE_MAX_REDIRECTS}.example.com/`);

    pages['https://hop-1.example.com/'] = redirect('https://hop0.example.com/');
    const tooMany = createSafeFetch({
      resolve,
      transport: pretendWeb(pages).transport,
    });
    expect((await refusal(tooMany('https://hop-1.example.com/'))).refusal).toBe(
      'redirects',
    );
  });
});

describe('size and time', () => {
  it('caps a page at 5 MB', async () => {
    expect(SAFE_MAX_BYTES).toBe(5 * 1024 * 1024);
    const declared = pretendWeb({
      'https://big.example.com/': () =>
        new Response('x', {
          headers: { 'content-length': String(SAFE_MAX_BYTES + 1) },
        }),
    });
    let safe = createSafeFetch({ resolve, transport: declared.transport });
    expect((await refusal(safe('https://big.example.com/'))).refusal).toBe(
      'size',
    );

    // No length given: cut off while reading.
    const streamed = pretendWeb({
      'https://big.example.com/': () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (let sent = 0; sent <= SAFE_MAX_BYTES; sent += 65_536)
                controller.enqueue(new Uint8Array(65_536));
              controller.close();
            },
          }),
        ),
    });
    safe = createSafeFetch({ resolve, transport: streamed.transport });
    const response = await safe('https://big.example.com/');
    const error = await refusal(response.text());
    expect(error.refusal).toBe('size');
    expect(linkProblem(error)).toBe('The page is larger than 5 MB.');

    // Just under is fine.
    const fits = pretendWeb({
      'https://ok.example.com/': () =>
        new Response(new Uint8Array(SAFE_MAX_BYTES)),
    });
    safe = createSafeFetch({ resolve, transport: fits.transport });
    expect(
      (await (await safe('https://ok.example.com/')).arrayBuffer()).byteLength,
    ).toBe(SAFE_MAX_BYTES);
  });

  it('gives up after 15 seconds, redirects included', async () => {
    expect(SAFE_TIMEOUT_MS).toBe(15_000);
    const never: Transport = (_url, _address, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () =>
          reject(init.signal.reason as Error),
        );
      });
    const safe = createSafeFetch({ resolve, transport: never, timeoutMs: 50 });
    const error = await refusal(safe('https://slow.example.com/'));
    expect(error.refusal).toBe('time');
    expect(error.message).toMatch(/^The link took longer than/);
  });
});

describe('real connections', { timeout: 10_000 }, () => {
  let server: Server;
  let port: number;
  const seen: { host: string | undefined; url: string | undefined }[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      seen.push({ host: request.headers.host, url: request.url });
      if (request.url === '/zipped') {
        response.writeHead(200, { 'content-encoding': 'gzip' });
        response.end(gzipSync('unzipped text'));
        return;
      }
      response.end('local secret');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise((done) => server.close(done));
  });

  it('never connects to this machine, however it is named', async () => {
    // The test server's port is allowed, so only the address check can stop it.
    const safe = createSafeFetch({
      ports: [port],
      resolve: (hostname) =>
        hostname === 'public.example.com'
          ? Promise.resolve([{ address: '127.0.0.1', family: 4 }])
          : Promise.reject(new Error('no such name')),
    });
    for (const link of [
      `http://127.0.0.1:${port}/`,
      `http://localhost:${port}/`,
      `http://[::ffff:127.0.0.1]:${port}/`,
      `http://public.example.com:${port}/`,
    ])
      expect((await refusal(safe(link))).refusal, link).toBe('address');
    expect(seen).toEqual([]);
  });

  it('connects to the checked address, never looking the name up again', async () => {
    // "pinned.invalid" can't be found in any DNS, so reaching the server
    // proves the connection went to the address it was handed.
    const address: Address = { address: '127.0.0.1', family: 4 };
    const response = await nodeTransport(
      new URL(`http://pinned.invalid:${port}/zipped`),
      address,
      {
        method: 'GET',
        headers: new Headers({ 'user-agent': 'test' }),
        signal: AbortSignal.timeout(5000),
      },
    );
    expect(await response.text()).toBe('unzipped text');
    expect(seen.at(-1)).toEqual({
      host: `pinned.invalid:${port}`,
      url: '/zipped',
    });
  });
});
