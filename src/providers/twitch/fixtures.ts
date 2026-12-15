import { type FixtureWeb, image, json, loadJson } from '../fixture-web.js';
import type {
  ChannelSearchResult,
  StreamResource,
  UserResource,
} from './index.js';

// Twitch offline, from fixtures/twitch/: Lantern Fields and QuietHarbor.
// goLive() and goOffline() act out a stream; the switches act out a
// rejected key or Twitch being down.

export const LANTERN_FIELDS = '510000001';
export const HELIX_HOST = 'api.twitch.tv';
export const ID_HOST = 'id.twitch.tv';

export interface TwitchFixture {
  /** ok, or how it fails. */
  api: 'ok' | 'key' | 'down';
  /** Live streams by user ID. */
  live: Map<string, StreamResource>;
}

export function twitchFixtures(web: FixtureWeb): {
  state: TwitchFixture;
  /** The saved stream, starting at this time, with this game. */
  goLive(userId: string, at: number, changes?: Partial<StreamResource>): void;
  goOffline(userId: string): void;
} {
  const state: TwitchFixture = { api: 'ok', live: new Map() };
  const users = loadJson<{ data: UserResource[] }>('twitch', 'users.json').data;
  const saved = loadJson<{ data: StreamResource[] }>('twitch', 'streams.json')
    .data[0];

  web.route(ID_HOST, (url) => {
    if (url.pathname !== '/oauth2/token') return undefined;
    if (state.api === 'down') return json({}, 503);
    if (state.api === 'key')
      return json(loadJson('twitch', 'error-token.json'), 403);
    return json(loadJson('twitch', 'token.json'));
  });

  web.route(HELIX_HOST, (url, init) => {
    if (state.api === 'down') return json({}, 503);
    const headers = new Headers(init.headers);
    if (headers.get('authorization') !== 'Bearer fixture-app-token')
      return json(loadJson('twitch', 'error-unauthorized.json'), 401);
    const params = url.searchParams;
    if (url.pathname === '/helix/streams') {
      const ids = params.getAll('user_id');
      return json({
        data: ids
          .map((id) => state.live.get(id))
          .filter((stream) => stream !== undefined),
        pagination: {},
      });
    }
    if (url.pathname === '/helix/users') {
      const ids = params.getAll('id');
      const logins = params.getAll('login');
      return json({
        data: users.filter(
          (user) => ids.includes(user.id) || logins.includes(user.login),
        ),
      });
    }
    if (url.pathname === '/helix/schedule') {
      const id = params.get('broadcaster_id') ?? '';
      if (!/^\d+$/.test(id)) return json({}, 400);
      let schedule: {
        data: { segments: { end_time: string | null; start_time: string }[] };
      };
      try {
        schedule = loadJson('twitch', `schedule-${id}.json`);
      } catch {
        return json(loadJson('twitch', 'error-no-schedule.json'), 404);
      }
      // Segments that end after start_time, as Twitch does.
      const from = Date.parse(params.get('start_time') ?? '') || 0;
      const segments = schedule.data.segments.filter(
        (segment) => Date.parse(segment.end_time ?? segment.start_time) > from,
      );
      return json({ ...schedule, data: { ...schedule.data, segments } });
    }
    if (url.pathname === '/helix/search/channels') {
      const query = (params.get('query') ?? '').toLowerCase();
      const found = loadJson<{ data: ChannelSearchResult[] }>(
        'twitch',
        'search-channels.json',
      ).data.filter(
        (channel) =>
          channel.broadcaster_login.startsWith(query.replace(/\s+/g, '')) ||
          channel.display_name.toLowerCase().startsWith(query),
      );
      return json({ data: found, pagination: {} });
    }
    return undefined;
  });

  web.route('static-cdn.jtvnw.net', () => image('thumb.jpg'));

  return {
    state,
    goLive(userId, at, changes = {}) {
      if (!saved) return;
      state.live.set(userId, {
        ...saved,
        started_at: new Date(at).toISOString(),
        ...changes,
      });
    },
    goOffline(userId) {
      state.live.delete(userId);
    },
  };
}
