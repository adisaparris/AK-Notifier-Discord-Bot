import { type FixtureWeb, loadText } from '../fixture-web.js';

// Websites offline, from fixtures/sites/: the Tiny Workshop blog (an RSS
// feed linked from its page), Night Signal (a JSON Feed), and a shop page
// with no feed, whose clock and visitor count change on every visit.
// Two more hosts redirect to places the bot must never go.

export const BLOG_HOST = 'blog.tiny-workshop.example';
export const SHOP_HOST = 'shop.tiny-workshop.example';
export const NIGHT_SIGNAL_HOST = 'nightsignal.example';
/** A public short link that redirects to the home network. */
export const SHORT_LINK_HOST = 'go.example';
/** A public name whose address is on the home network. */
export const ROUTER_NAME = 'router.tiny-workshop.example';

export const BLOG_URL = `https://${BLOG_HOST}/`;
export const SHOP_URL = `https://${SHOP_HOST}/plush`;

/** Names the fixture DNS answers with a home-network address. */
export const SITE_DNS: Record<string, string[]> = {
  [ROUTER_NAME]: ['192.168.1.1'],
};

export interface SiteFixtures {
  feed: 'feed' | 'feed-new';
  shop: {
    price: string;
    stock: string;
    /** Each visit's time, so the clock changes every time. */
    visits: number;
  };
  robots: 'robots' | 'robots-closed' | 'none' | 'down';
}

export function siteFixtures(web: FixtureWeb): SiteFixtures {
  const state: SiteFixtures = {
    feed: 'feed',
    shop: { price: '$24.00', stock: 'In stock', visits: 0 },
    robots: 'robots',
  };

  const robots = (): Response => {
    if (state.robots === 'none')
      return new Response('Not found', { status: 404 });
    if (state.robots === 'down') return new Response('Oops', { status: 503 });
    return new Response(loadText('sites', `${state.robots}.txt`), {
      headers: { 'content-type': 'text/plain' },
    });
  };

  web.route(BLOG_HOST, (url, init) => {
    if (url.pathname === '/robots.txt') return robots();
    if (url.pathname === '/')
      return new Response(loadText('sites', 'blog.html'), {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    if (url.pathname !== '/feed.xml') return undefined;
    const etag = `"${state.feed}"`;
    if (new Headers(init.headers).get('if-none-match') === etag)
      return new Response(null, { status: 304, headers: { etag } });
    return new Response(loadText('sites', `${state.feed}.xml`), {
      headers: { 'content-type': 'application/rss+xml; charset=utf-8', etag },
    });
  });

  web.route(NIGHT_SIGNAL_HOST, (url) => {
    if (url.pathname !== '/feed.json') return undefined;
    return new Response(loadText('sites', 'night-signal.json'), {
      headers: { 'content-type': 'application/feed+json' },
    });
  });

  web.route(SHOP_HOST, (url) => {
    if (url.pathname === '/robots.txt') return robots();
    if (url.pathname !== '/plush') return undefined;
    state.shop.visits++;
    const minutes = 14 * 60 + 5 + state.shop.visits * 17;
    const clock = `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:${String((state.shop.visits * 13) % 60).padStart(2, '0')}`;
    const page = loadText('sites', 'shop.html')
      .replace('{{clock}}', clock)
      .replace('{{day}}', String(15 + Math.floor(minutes / (24 * 60))))
      .replace('{{price}}', state.shop.price)
      .replace('{{stock}}', state.shop.stock)
      .replace('{{visitors}}', String(1200 + state.shop.visits * 7));
    return new Response(page, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  });

  web.route(SHORT_LINK_HOST, (url) => {
    const to: Record<string, string> = {
      '/router': 'http://192.168.1.1/',
      '/jellyfin': 'http://localhost:80/web/',
      '/tailnet': 'http://100.101.102.103/',
      '/named': `http://${ROUTER_NAME}/`,
    };
    const target = to[url.pathname];
    return target
      ? new Response(null, { status: 302, headers: { location: target } })
      : undefined;
  });

  return state;
}
