import { type FixtureWeb, image, json, loadJson } from './fixture-web.js';

// Game sources offline: IsThereAnyDeal (fixtures/itad), GamerPower
// (fixtures/gamerpower), Steam news (fixtures/steam), Mojang's version list
// (fixtures/mojang) and PaperMC's Fill (fixtures/paper). Lantern Harbour,
// Pocket Orchard and the rest are invented. Each switch moves a service to
// its next saved answer, such as a sale starting, or turns it off.

export const ITAD_HOST = 'api.isthereanydeal.com';
export const ITAD_ASSETS_HOST = 'assets.isthereanydeal.com';
export const GAMERPOWER_HOST = 'www.gamerpower.com';
export const STEAM_API_HOST = 'api.steampowered.com';
export const MOJANG_HOST = 'piston-meta.mojang.com';
export const FILL_HOST = 'fill.papermc.io';

export const LANTERN_HARBOUR = '01849f1a-5d2c-7c11-9a3e-2f6e2d4b8c10';
export const LANTERN_HARBOUR_APP = 4100010;

export interface GameFixtures {
  /** Which saved prices IsThereAnyDeal answers with. */
  prices: 'none' | 'sale' | 'low';
  itad: 'ok' | 'down' | 'rejected';
  giveaways: 'giveaways' | 'giveaways-new' | 'none';
  steamNews: 'news-4100010' | 'news-4100010-new';
  manifest: 'version_manifest_v2' | 'version_manifest_v2-new';
  paper263: 'builds-paper-26.3' | 'builds-paper-26.3-new';
}

export function gameFixtures(web: FixtureWeb): GameFixtures {
  const state: GameFixtures = {
    prices: 'none',
    itad: 'ok',
    giveaways: 'giveaways',
    steamNews: 'news-4100010',
    manifest: 'version_manifest_v2',
    paper263: 'builds-paper-26.3',
  };

  web.route(ITAD_HOST, (url, init) => {
    if (state.itad === 'down') return json({}, 503);
    const key =
      new Headers(init.headers).get('itad-api-key') ??
      url.searchParams.get('key');
    if (!key || state.itad === 'rejected')
      return json({ status_code: 403, reason_phrase: 'Forbidden' }, 403);
    switch (url.pathname) {
      case '/games/search/v1':
        return json(loadJson('itad', 'search-lantern-harbour.json'));
      case '/games/info/v2':
        return url.searchParams.get('id') === LANTERN_HARBOUR
          ? json(loadJson('itad', 'info-lantern-harbour.json'))
          : json({ status_code: 404, reason_phrase: 'Not Found' }, 404);
      case '/games/lookup/v1':
        return url.searchParams.get('appid') === String(LANTERN_HARBOUR_APP)
          ? json(loadJson('itad', `lookup-${LANTERN_HARBOUR_APP}.json`))
          : json({ found: false });
      case '/games/prices/v3': {
        const ids = JSON.parse(
          typeof init.body === 'string' ? init.body : '[]',
        ) as string[];
        const saved = loadJson<{ id: string }[]>(
          'itad',
          `prices-${state.prices}.json`,
        );
        return json(saved.filter((entry) => ids.includes(entry.id)));
      }
      default:
        return undefined;
    }
  });
  web.route(ITAD_ASSETS_HOST, () => image('scene.jpg'));

  web.route(GAMERPOWER_HOST, (url) => {
    if (url.pathname.startsWith('/offers/')) return image('orchard.jpg');
    if (url.pathname !== '/api/giveaways') return undefined;
    if (state.giveaways === 'none')
      return json({ status: 0, status_message: 'No active giveaways' }, 201);
    return json(loadJson('gamerpower', `${state.giveaways}.json`));
  });

  web.route(STEAM_API_HOST, (url) => {
    if (url.pathname !== '/ISteamNews/GetNewsForApp/v2/') return undefined;
    if (url.searchParams.get('appid') !== String(LANTERN_HARBOUR_APP))
      return new Response('<html><body>Forbidden</body></html>', {
        status: 403,
      });
    return json(loadJson('steam', `${state.steamNews}.json`));
  });

  web.route(MOJANG_HOST, (url, init) => {
    if (url.pathname !== '/mc/game/version_manifest_v2.json') return undefined;
    const etag = `"${state.manifest}"`;
    if (new Headers(init.headers).get('if-none-match') === etag)
      return new Response(null, { status: 304, headers: { etag } });
    return json(loadJson('mojang', `${state.manifest}.json`), 200, { etag });
  });

  web.route(FILL_HOST, (url) => {
    const builds = /^\/v3\/projects\/paper\/versions\/([^/]+)\/builds$/.exec(
      url.pathname,
    )?.[1];
    if (url.pathname === '/v3/projects/paper')
      return json(loadJson('paper', 'project-paper.json'));
    if (!builds)
      return json(
        {
          ok: false,
          error: 'project_not_found',
          message: 'No project was found with the given identifier.',
        },
        404,
      );
    const file =
      builds === '26.3'
        ? state.paper263
        : `builds-paper-${decodeURIComponent(builds)}`;
    try {
      return json(loadJson('paper', `${file}.json`));
    } catch {
      return json(
        {
          ok: false,
          error: 'version_not_found',
          message: 'No version was found with the given identifier.',
        },
        404,
      );
    }
  });

  return state;
}
