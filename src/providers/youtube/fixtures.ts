import {
  type FixtureWeb,
  image,
  json,
  loadJson,
  loadText,
  xml,
} from '../fixture-web.js';
import type {
  ChannelResource,
  ListResponse,
  PlaylistItemResource,
  VideoResource,
} from './api.js';

// YouTube offline, from fixtures/youtube/: one channel, Tiny Workshop, with
// ten uploads. publish() adds one of the later videos (videos.json has them),
// and the switches act out outages: the API out of quota, its key rejected,
// or down, and the RSS feed down or answering 404.

export const TINY_WORKSHOP = 'UCTinyWorkshop0000000001';
export const TINY_WORKSHOP_HANDLE = '@tinyworkshop';
export const API_HOST = 'youtube.googleapis.com';
export const RSS_HOST = 'www.youtube.com';

export interface YouTubeFixture {
  /** ok, or how the API fails. down: no answer at all. */
  api: 'ok' | 'quota' | 'key' | 'down';
  rss: 'ok' | '404' | 'down';
  /** Videos published since the saved responses, oldest first. */
  published: string[];
  /** Live status to report instead of the saved one. */
  live: Record<string, 'none' | 'upcoming' | 'live'>;
  /** Moves the clock of published videos: when publish() happened. */
  publishedAt: Record<string, string>;
}

export function youtubeFixtures(web: FixtureWeb): {
  state: YouTubeFixture;
  publish(videoId: string, at: number): void;
} {
  const state: YouTubeFixture = {
    api: 'ok',
    rss: 'ok',
    published: [],
    live: {},
    publishedAt: {},
  };
  const channels = loadJson<ListResponse<ChannelResource>>(
    'youtube',
    'channels.json',
  );
  const uploads = loadJson<ListResponse<PlaylistItemResource>>(
    'youtube',
    'uploads.json',
  );
  const videos = loadJson<ListResponse<VideoResource>>(
    'youtube',
    'videos.json',
  );
  const shorts = new Set(
    loadJson<{ shorts: string[] }>('youtube', 'shorts.json').shorts,
  );
  const feed = loadText('youtube', 'feed.xml');

  const video = (id: string): VideoResource | undefined => {
    const saved = videos.items?.find((candidate) => candidate.id === id);
    if (!saved) return undefined;
    const live = state.live[id];
    const published = state.publishedAt[id];
    return {
      ...saved,
      snippet: {
        ...saved.snippet,
        ...(live ? { liveBroadcastContent: live } : {}),
        ...(published ? { publishedAt: published } : {}),
      },
      ...(live === 'live' && published
        ? {
            liveStreamingDetails: {
              ...saved.liveStreamingDetails,
              actualStartTime: published,
            },
          }
        : {}),
    };
  };

  const playlist = (): PlaylistItemResource[] => {
    const added = state.published.map((id): PlaylistItemResource => {
      const resource = video(id);
      const published = state.publishedAt[id] ?? resource?.snippet?.publishedAt;
      return {
        snippet: {
          ...(published ? { publishedAt: published } : {}),
          title: resource?.snippet?.title ?? id,
          channelTitle: 'Tiny Workshop',
          ...(resource?.snippet?.thumbnails
            ? { thumbnails: resource.snippet.thumbnails }
            : {}),
          resourceId: { videoId: id },
        },
        contentDetails: {
          videoId: id,
          ...(published ? { videoPublishedAt: published } : {}),
        },
        status: { privacyStatus: 'public' },
      };
    });
    return [...added.reverse(), ...(uploads.items ?? [])];
  };

  const apiError = (): Response | undefined => {
    if (state.api === 'quota')
      return json(loadJson('youtube', 'error-quota.json'), 403);
    if (state.api === 'key')
      return json(loadJson('youtube', 'error-key.json'), 400);
    return undefined;
  };

  web.route(API_HOST, (url) => {
    if (state.api === 'down') return json({}, 503);
    const failed = apiError();
    if (failed) return failed;
    const params = url.searchParams;
    const resource = url.pathname.replace('/youtube/v3/', '');
    if (resource === 'channels') {
      const channel = channels.items?.[0];
      const id = params.get('id');
      const handle = params.get('forHandle')?.replace(/^@/, '').toLowerCase();
      const matches =
        (id !== null && id.split(',').includes(TINY_WORKSHOP)) ||
        handle === 'tinyworkshop';
      return json({ ...channels, items: matches && channel ? [channel] : [] });
    }
    if (resource === 'playlistItems') {
      const playlistId = params.get('playlistId');
      const max = Number(params.get('maxResults') ?? 5);
      if (playlistId === `UU${TINY_WORKSHOP.slice(2)}`)
        return json({ ...uploads, items: playlist().slice(0, max) });
      if (playlistId === `UUSH${TINY_WORKSHOP.slice(2)}`) {
        const id = params.get('videoId');
        return json({
          items: id && shorts.has(id) ? [{ id: `short-${id}` }] : [],
        });
      }
      return json(loadJson('youtube', 'error-playlist-not-found.json'), 404);
    }
    if (resource === 'videos') {
      const ids = (params.get('id') ?? '').split(',');
      return json({
        ...videos,
        items: ids.map(video).filter((found) => found !== undefined),
      });
    }
    if (resource === 'search') return json(loadJson('youtube', 'search.json'));
    return undefined;
  });

  web.route(RSS_HOST, (url) => {
    if (url.pathname !== '/feeds/videos.xml') return undefined;
    if (state.rss === 'down') return json({}, 503);
    if (
      state.rss === '404' ||
      url.searchParams.get('channel_id') !== TINY_WORKSHOP
    )
      return new Response('<html>404</html>', { status: 404 });
    const added = [...state.published]
      .reverse()
      .map((id) => {
        const resource = video(id);
        const link = shorts.has(id)
          ? `https://www.youtube.com/shorts/${id}`
          : `https://www.youtube.com/watch?v=${id}`;
        const published =
          state.publishedAt[id] ?? resource?.snippet?.publishedAt ?? '';
        return ` <entry>
  <id>yt:video:${id}</id>
  <yt:videoId>${id}</yt:videoId>
  <title>${escapeXml(resource?.snippet?.title ?? id)}</title>
  <link rel="alternate" href="${link}"/>
  <published>${published}</published>
  <media:group>
   <media:thumbnail url="https://i2.ytimg.com/vi/${id}/hqdefault.jpg" width="480" height="360"/>
  </media:group>
 </entry>
`;
      })
      .join('');
    return xml(feed.replace(/(<published>[^<]*<\/published>\n)/, `$1${added}`));
  });

  for (const host of ['i.ytimg.com', 'i2.ytimg.com', 'yt3.ggpht.com']) {
    web.route(host, () => image('thumb.jpg'));
  }

  return {
    state,
    publish(videoId, at) {
      state.published.push(videoId);
      state.publishedAt[videoId] = new Date(at).toISOString();
    },
  };
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
