import type { Config } from './core/config.js';
import { HttpError, query, requestJson, type Fetch } from './providers/http.js';
import { ItadClient, ItadKeyRejected } from './providers/itad.js';
import { MetaForge, MetaForgeChanged } from './providers/robrun/api.js';
import { ACCOUNTS, CALLBACK_PATH } from './providers/spotify/auth.js';
import { TmdbClient, TmdbKeyRejected } from './providers/tmdb.js';
import { TOKEN_URL } from './providers/twitch/index.js';
import { API_BASE, classify } from './providers/youtube/api.js';

// The doctor's checks of the source settings. Each key is tried with the
// cheapest call its service has, and only "working", "missing" or "rejected"
// is printed, never the key. A missing source key is not a failure: that
// source just says it isn't set up.

export type Report = (
  status: 'ok' | 'warn' | 'fail' | 'info',
  name: string,
  text: string,
) => void;

/** Google's own developer channel: a channel that will always be there. */
const PROBE_CHANNEL = 'UC_x5XG1OV2P6uZZ5FSM9Ttw';

export async function checkSourceSettings(
  config: Config,
  doFetch: Fetch,
  report: Report,
): Promise<void> {
  await checkYouTube(config, doFetch, report);
  await checkTwitch(config, doFetch, report);
  await checkSpotifyApp(config, doFetch, report);
  await checkTmdb(config, doFetch, report);
  await checkItad(config, doFetch, report);
  await checkMetaForge(config, doFetch, report);
  report(
    'ok',
    'MANGA_LANGUAGES',
    `${config.mangaLanguages.join(', ')}: manga chapters in ${config.mangaLanguages.length === 1 ? 'this language' : 'these languages'} send alerts`,
  );
  checkWebSettings(config, report);
}

async function checkTmdb(
  config: Config,
  doFetch: Fetch,
  report: Report,
): Promise<void> {
  if (!config.tmdbApiKey) {
    report(
      'info',
      'TMDB_API_KEY',
      'not set: movies can’t be followed yet, and TV uses TVmaze’s artwork (docs/SETUP.md, section 10)',
    );
    return;
  }
  try {
    // The configuration call needs a key and nothing else.
    await new TmdbClient({ key: config.tmdbApiKey, fetch: doFetch }).get(
      '/configuration',
    );
    report('ok', 'TMDB_API_KEY', 'working');
  } catch (error) {
    if (error instanceof TmdbKeyRejected)
      report(
        'fail',
        'TMDB_API_KEY',
        'rejected: copy the API Read Access Token from themoviedb.org (Settings, API) again',
      );
    else
      report('fail', 'TMDB_API_KEY', `could not check: ${problemText(error)}`);
  }
}

async function checkItad(
  config: Config,
  doFetch: Fetch,
  report: Report,
): Promise<void> {
  if (!config.itadApiKey) {
    report(
      'info',
      'ITAD_API_KEY',
      'not set: game deals can’t be followed, and patch notes need a Steam link (docs/SETUP.md, section 12)',
    );
    return;
  }
  try {
    // A one-result search: the cheapest call that needs the key.
    await new ItadClient({ key: config.itadApiKey, fetch: doFetch }).search(
      'portal',
      1,
    );
    report('ok', 'ITAD_API_KEY', 'working');
  } catch (error) {
    if (error instanceof ItadKeyRejected)
      report(
        'fail',
        'ITAD_API_KEY',
        'rejected: copy the API key from isthereanydeal.com/apps/my/ again',
      );
    else
      report('fail', 'ITAD_API_KEY', `could not check: ${problemText(error)}`);
  }
}

/**
 * Rob Run's data. MetaForge needs no key, and answers a wrong key as if there
 * were none, so this checks that it answers in the shape the bot reads.
 */
async function checkMetaForge(
  config: Config,
  doFetch: Fetch,
  report: Report,
): Promise<void> {
  // Like the other services, MetaForge is called only when its key is set.
  // Rob Run works without one; the bot DMs the owner if MetaForge stops answering.
  if (!config.metaforgeApiKey) {
    report(
      'info',
      'METAFORGE_API_KEY',
      'not set: Rob Run uses MetaForge’s 20 requests a minute without a key (optional, docs/SETUP.md, section 18)',
    );
    return;
  }
  const keyNote =
    'key set (MetaForge doesn’t say whether a key is right: a wrong one counts as none)';
  try {
    const answer = await new MetaForge({
      fetch: doFetch,
      key: config.metaforgeApiKey,
      gapMs: 0,
    }).servers({ region: 'na', type: 'first-timers' });
    const missing = [
      answer.region.closed ? undefined : 'closed servers',
      answer.maintenance ? undefined : 'maintenance',
    ].filter((part) => part !== undefined);
    if (missing.length > 0)
      report(
        'warn',
        'METAFORGE_API_KEY',
        `MetaForge answers, without ${missing.join(' or ')}: Rob Run works with less (PLAN-ROBRUN.md section 3); ${keyNote}`,
      );
    else
      report(
        'ok',
        'METAFORGE_API_KEY',
        `MetaForge answers for Rob Run; ${keyNote}`,
      );
  } catch (error) {
    report(
      'fail',
      'METAFORGE_API_KEY',
      error instanceof MetaForgeChanged
        ? `${error.message}. Rob Run alerts stop until the bot is updated`
        : `could not check MetaForge: ${problemText(error)}`,
    );
  }
}

async function checkYouTube(
  config: Config,
  doFetch: Fetch,
  report: Report,
): Promise<void> {
  const key = config.youtubeApiKey;
  if (!key) {
    report(
      'info',
      'YOUTUBE_API_KEY',
      'not set: only /channel/UC… links can be followed, and they are checked by RSS (docs/SETUP.md, section 8)',
    );
    return;
  }
  try {
    // channels.list costs 1 unit of the 10,000 a day.
    await requestJson(
      doFetch,
      'YouTube',
      `${API_BASE}/channels?${query({ part: 'id', id: PROBE_CHANNEL, key })}`,
    );
    report('ok', 'YOUTUBE_API_KEY', 'working');
  } catch (error) {
    const problem = classify(error);
    if (problem === 'quota')
      report(
        'warn',
        'YOUTUBE_API_KEY',
        "accepted, but today's quota is used up: RSS covers until midnight Pacific",
      );
    else if (problem === 'key')
      report(
        'fail',
        'YOUTUBE_API_KEY',
        'rejected: check the key, and that YouTube Data API v3 is enabled for its project',
      );
    else
      report(
        'fail',
        'YOUTUBE_API_KEY',
        `could not check: ${problemText(error)}`,
      );
  }
}

async function checkTwitch(
  config: Config,
  doFetch: Fetch,
  report: Report,
): Promise<void> {
  const { twitchClientId: id, twitchClientSecret: secret } = config;
  if (!id && !secret) {
    report('info', 'TWITCH_CLIENT_ID', 'not set: Twitch can’t be followed yet');
    return;
  }
  if (!id || !secret) {
    report(
      'fail',
      id ? 'TWITCH_CLIENT_SECRET' : 'TWITCH_CLIENT_ID',
      'missing: Twitch needs both the client ID and the secret',
    );
    return;
  }
  try {
    await requestJson(doFetch, 'Twitch', TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: query({
        client_id: id,
        client_secret: secret,
        grant_type: 'client_credentials',
      }),
    });
    report('ok', 'TWITCH_CLIENT_ID', 'working, with the secret');
  } catch (error) {
    if (error instanceof HttpError && [400, 401, 403].includes(error.status))
      report(
        'fail',
        'TWITCH_CLIENT_ID',
        'rejected: check the client ID and secret in the Twitch Developer Console',
      );
    else
      report(
        'fail',
        'TWITCH_CLIENT_ID',
        `could not check: ${problemText(error)}`,
      );
  }
}

async function checkSpotifyApp(
  config: Config,
  doFetch: Fetch,
  report: Report,
): Promise<void> {
  const { spotifyClientId: id, spotifyClientSecret: secret } = config;
  if (!id && !secret) {
    report(
      'info',
      'SPOTIFY_CLIENT_ID',
      'not set: podcasts can’t be followed yet',
    );
    return;
  }
  if (!id || !secret) {
    report(
      'fail',
      id ? 'SPOTIFY_CLIENT_SECRET' : 'SPOTIFY_CLIENT_ID',
      'missing: Spotify needs both the client ID and the secret',
    );
    return;
  }
  try {
    // An app-only token: proves the ID and secret without anyone logging in.
    await requestJson(doFetch, 'Spotify', `${ACCOUNTS}/api/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      },
      body: query({ grant_type: 'client_credentials' }),
    });
    report('ok', 'SPOTIFY_CLIENT_ID', 'working, with the secret');
  } catch (error) {
    if (error instanceof HttpError && [400, 401, 403].includes(error.status))
      report(
        'fail',
        'SPOTIFY_CLIENT_ID',
        'rejected: check the client ID and secret in the Spotify Developer Dashboard',
      );
    else
      report(
        'fail',
        'SPOTIFY_CLIENT_ID',
        `could not check: ${problemText(error)}`,
      );
  }
}

function checkWebSettings(config: Config, report: Report): void {
  if (!config.publicUrl) {
    report(
      'info',
      'PUBLIC_URL',
      'not set: needed for the Spotify login (docs/SETUP.md, section 8)',
    );
  } else {
    report(
      'ok',
      'PUBLIC_URL',
      `${config.publicUrl} (Spotify's Redirect URI: ${config.publicUrl}${CALLBACK_PATH})`,
    );
  }
  if (!config.ownerTailscaleLogin) {
    report(
      config.publicUrl ? 'fail' : 'info',
      'OWNER_TAILSCALE_LOGIN',
      config.publicUrl
        ? 'missing: the web pages refuse everyone until it is set'
        : 'not set: needed with PUBLIC_URL',
    );
  } else {
    report('ok', 'OWNER_TAILSCALE_LOGIN', 'set');
  }
  report(
    config.appSecret ? 'ok' : 'warn',
    'APP_SECRET',
    config.appSecret
      ? 'set (not shown)'
      : 'missing: scripts/deploy.sh makes it. The Spotify login can’t be saved without it',
  );
}

function problemText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
