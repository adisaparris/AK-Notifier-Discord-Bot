import { z } from 'zod';
import { MINUTE } from '../../core/clock.js';
import { checkWords, wordFilters } from '../filters.js';
import { type Fetch, HttpError, query, request, requestJson } from '../http.js';
import type {
  Candidate,
  CardData,
  CheckResult,
  Ctx,
  Event,
  FoundItem,
  Provider,
  Source,
  SourceResult,
} from '../types.js';
import {
  API_BASE,
  bestThumbnail,
  type ChannelResource,
  classify,
  clockDuration,
  durationSeconds,
  errorText,
  isYouTubeLink,
  type ListResponse,
  nextQuotaReset,
  parseYouTubeLink,
  type PlaylistItemResource,
  RSS_BASE,
  type SearchResult,
  shortsPlaylist,
  uploadsPlaylist,
  type VideoResource,
} from './api.js';
import { parseFeed } from './rss.js';

// YouTube (PLAN.md section 5). The Data API is the main way in: each
// channel's uploads playlist (1 unit), then one videos.list call for the new
// videos' length and live status. When the API is down, out of quota or its
// key is rejected, the channel's RSS feed takes over. An RSS 404 never means
// the channel is gone: the feed has had outages that answer 404.

export const YOUTUBE_ID = 'youtube';
/** A Short is at most this long. Longer videos are never Shorts. */
export const SHORT_MAX_SECONDS = 180;
/** Upcoming streams and premieres are looked at again until they start, for at most this long. */
const WAIT_LIMIT_MS = 14 * 24 * 60 * MINUTE;
const SEEN_LIMIT = 100;
const PLAYLIST_PAGE = 10;
const MAX_WAITING = 25;

export const youtubeFilters = wordFilters.extend({
  videos: z.boolean().default(true).catch(true),
  shorts: z.boolean().default(false).catch(false),
  live: z.boolean().default(true).catch(true),
  premieres: z.boolean().default(true).catch(true),
  /** Videos shorter than this are skipped. 0: any length. */
  minMinutes: z.number().int().min(0).max(600).default(0).catch(0),
});
export type YouTubeFilters = z.infer<typeof youtubeFilters>;

export type VideoType = 'video' | 'short' | 'live' | 'premiere';

interface ChannelState {
  /** Video IDs already handed to the engine, newest last. */
  seen: string[];
  /** Upcoming streams and premieres, looked at again until they start. */
  waiting?: { id: string; since: number }[];
}

export interface YouTubeOptions {
  apiKey?: string | undefined;
  fetch?: Fetch;
  now?: () => number;
  /** Counts quota for /status; resolve() has no Ctx of its own. */
  countApiCall?: (service: string, count?: number) => void;
}

export function createYouTubeProvider(options: YouTubeOptions = {}): Provider {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  const apiKey = options.apiKey?.trim() || undefined;
  /** No API calls before this: the quota is used up until midnight Pacific. */
  let apiPausedUntil = 0;

  const api = async <T>(
    path: string,
    params: Record<string, string | number | undefined>,
    count?: (service: string, n?: number) => void,
  ): Promise<T> => {
    if (!apiKey) throw new Error('No YouTube API key.');
    (count ?? options.countApiCall)?.(
      path === 'search' ? 'youtube-search' : 'youtube',
    );
    return requestJson<T>(
      doFetch,
      'The YouTube API',
      `${API_BASE}/${path}?${query({ ...params, key: apiKey })}`,
    );
  };

  const channelsBy = async (
    params: Record<string, string>,
  ): Promise<ChannelResource[]> => {
    const reply = await api<ListResponse<ChannelResource>>('channels', {
      part: 'snippet,contentDetails,statistics',
      maxResults: 50,
      ...params,
    });
    return reply.items ?? [];
  };

  const toCandidate = (channel: ChannelResource): Candidate => {
    const handle = channel.snippet?.customUrl;
    const subscribers = channel.statistics?.hiddenSubscriberCount
      ? undefined
      : Number(channel.statistics?.subscriberCount ?? Number.NaN);
    const art = bestThumbnail(channel.snippet?.thumbnails);
    const facts = [
      handle,
      subscribers !== undefined && Number.isFinite(subscribers)
        ? `${compactNumber(subscribers)} subscribers`
        : undefined,
    ].filter((fact) => fact !== undefined);
    return {
      externalId: channel.id,
      title: channel.snippet?.title ?? channel.id,
      link: handle
        ? `https://www.youtube.com/${handle}`
        : `https://www.youtube.com/channel/${channel.id}`,
      ...(art ? { art } : {}),
      ...(facts.length ? { subtitle: facts.join(' · ') } : {}),
    };
  };

  /** A channel from its feed alone, for following by /channel/ link without a key. */
  const candidateFromFeed = async (channelId: string): Promise<Candidate[]> => {
    const feed = await fetchFeed(channelId);
    return [
      {
        externalId: channelId,
        title: feed.title ?? channelId,
        link: `https://www.youtube.com/channel/${channelId}`,
      },
    ];
  };

  const fetchFeed = async (channelId: string) => {
    const reply = await request(
      doFetch,
      'The YouTube RSS feed',
      `${RSS_BASE}?${query({ channel_id: channelId })}`,
    );
    if (reply.status !== 200) {
      throw new HttpError(`The YouTube RSS feed answered ${reply.status}`, {
        status: reply.status,
      });
    }
    return parseFeed(reply.text);
  };

  const provider: Provider = {
    id: YOUTUBE_ID,
    label: 'YouTube',
    category: 'youtube',
    mode: 'poll',
    filters: youtubeFilters,
    filterToggles: [
      { key: 'videos', label: 'Videos' },
      { key: 'shorts', label: 'Shorts' },
      { key: 'live', label: 'Live streams' },
      { key: 'premieres', label: 'Premieres' },
    ],
    hasMinLength: true,
    batchSize: 50,

    isLink: isYouTubeLink,

    unavailable: () => undefined,

    accepts(event: Event, saved: unknown): string | undefined {
      const filters = youtubeFilters.parse(saved);
      const type = videoType(event);
      const allowed: Record<VideoType, boolean> = {
        video: filters.videos,
        short: filters.shorts,
        live: filters.live,
        premiere: filters.premieres,
      };
      if (!allowed[type]) return `${TYPE_NAMES[type]} are turned off`;
      const seconds = Number(event.details.durationSeconds);
      if (
        filters.minMinutes > 0 &&
        type === 'video' &&
        Number.isFinite(seconds) &&
        seconds < filters.minMinutes * 60
      ) {
        return `It is shorter than ${filters.minMinutes} min`;
      }
      return checkWords(event.title, filters);
    },

    async resolve(input: string): Promise<Candidate[]> {
      const text = input.trim();
      const link = parseYouTubeLink(text);
      if (!apiKey) {
        if (link && 'channelId' in link)
          return candidateFromFeed(link.channelId);
        throw new Error(
          'Following by @handle, name or video link needs YOUTUBE_API_KEY. A channel link with /channel/UC… works without it.',
        );
      }
      if (link && 'channelId' in link)
        return (await channelsBy({ id: link.channelId })).map(toCandidate);
      if (link && 'username' in link)
        return (await channelsBy({ forUsername: link.username })).map(
          toCandidate,
        );
      if (link && 'videoId' in link) {
        const videos = await api<ListResponse<VideoResource>>('videos', {
          part: 'snippet',
          id: link.videoId,
        });
        const channelId = videos.items?.[0]?.snippet?.channelId;
        return channelId
          ? (await channelsBy({ id: channelId })).map(toCandidate)
          : [];
      }
      const handle =
        link && 'handle' in link
          ? link.handle
          : link && 'custom' in link
            ? link.custom
            : /^@[\w.\-·]{3,30}$/.test(text)
              ? text
              : undefined;
      if (handle) {
        const found = await channelsBy({ forHandle: handle });
        if (
          found.length > 0 ||
          (link && 'handle' in link) ||
          text.startsWith('@')
        )
          return found.map(toCandidate);
      }
      // A plain name: one search (its own limit: 100 a day), then the details.
      const search = await api<ListResponse<SearchResult>>('search', {
        part: 'snippet',
        type: 'channel',
        q: text.slice(0, 100),
        maxResults: 5,
      });
      const ids = (search.items ?? [])
        .map((item) => item.id?.channelId)
        .filter((id) => id !== undefined);
      if (ids.length === 0) return [];
      const channels = await channelsBy({ id: ids.join(',') });
      return ids
        .map((id) => channels.find((channel) => channel.id === id))
        .filter((channel) => channel !== undefined)
        .map(toCandidate);
    },

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const time = now();
      let apiFailure:
        { problem: 'quota' | 'key' | 'down'; error: unknown } | undefined;
      if (!apiKey) apiFailure = undefined;
      else if (time < apiPausedUntil)
        apiFailure = {
          problem: 'quota',
          error: new Error('The daily quota is used up'),
        };

      const results = new Map<number, SourceResult>();
      const states = new Map(
        sources.map((source) => [source.id, readState(source.checkState)]),
      );

      // 1. Each channel's latest uploads, from the API while it works.
      const fresh = new Map<number, PlaylistItemResource[]>();
      if (apiKey && !apiFailure) {
        for (const source of sources) {
          try {
            const reply = await api<ListResponse<PlaylistItemResource>>(
              'playlistItems',
              {
                part: 'snippet,contentDetails,status',
                playlistId: uploadsPlaylist(source.externalId),
                maxResults: PLAYLIST_PAGE,
              },
              ctx.countApiCall,
            );
            fresh.set(source.id, reply.items ?? []);
          } catch (error) {
            const problem = classify(error);
            if (problem === 'notFound') {
              results.set(source.id, {
                sourceId: source.id,
                ok: false,
                notFound: true,
                error:
                  "YouTube can't find this channel's uploads: it may have been deleted, closed or made private.",
              });
            } else if (problem === 'other') {
              results.set(source.id, {
                sourceId: source.id,
                ok: false,
                error: errorText(error),
              });
            } else {
              apiFailure = { problem, error };
              break;
            }
          }
        }
      }

      // 2. One call for the length and live status of everything new.
      const details = new Map<string, VideoResource>();
      if (!apiFailure) {
        const wanted = new Set<string>();
        for (const source of sources) {
          const state = states.get(source.id);
          for (const item of fresh.get(source.id) ?? []) {
            const id = videoIdOf(item);
            if (
              id &&
              item.status?.privacyStatus !== 'private' &&
              !state?.seen.includes(id)
            )
              wanted.add(id);
          }
          for (const waiting of state?.waiting ?? []) wanted.add(waiting.id);
        }
        try {
          for (const ids of chunks([...wanted], 50)) {
            const reply = await api<ListResponse<VideoResource>>(
              'videos',
              {
                part: 'snippet,contentDetails,liveStreamingDetails',
                id: ids.join(','),
              },
              ctx.countApiCall,
            );
            for (const video of reply.items ?? []) details.set(video.id, video);
          }
        } catch (error) {
          const problem = classify(error);
          apiFailure = {
            problem:
              problem === 'other' || problem === 'notFound' ? 'down' : problem,
            error,
          };
        }
      }

      if (apiFailure?.problem === 'quota' && time >= apiPausedUntil) {
        apiPausedUntil = nextQuotaReset(time);
      }

      // 3a. With the API working: classify each new video.
      if (apiKey && !apiFailure) {
        for (const source of sources) {
          if (results.has(source.id)) continue;
          const state = states.get(source.id) ?? { seen: [] };
          const first =
            source.checkState === null || source.checkState === undefined;
          const items: FoundItem[] = [];
          const waiting = new Map(
            (state.waiting ?? []).map((entry) => [entry.id, entry]),
          );

          const consider = async (id: string, fallbackPublished?: string) => {
            const video = details.get(id);
            if (!video) {
              waiting.delete(id);
              return;
            }
            const live = video.snippet?.liveBroadcastContent;
            if (live === 'upcoming') {
              if (!waiting.has(id)) waiting.set(id, { id, since: time });
              return;
            }
            waiting.delete(id);
            const seconds = durationSeconds(video.contentDetails?.duration);
            let type: VideoType;
            if (live === 'live') type = seconds ? 'premiere' : 'live';
            else if (
              seconds !== undefined &&
              seconds <= SHORT_MAX_SECONDS &&
              seconds > 0
            )
              type = first
                ? 'short'
                : (await isShort(source.externalId, id, ctx))
                  ? 'short'
                  : 'video';
            else type = 'video';
            items.push(
              videoItem(video, type, seconds, fallbackPublished, time),
            );
          };

          for (const item of [...(fresh.get(source.id) ?? [])].reverse()) {
            const id = videoIdOf(item);
            if (
              !id ||
              state.seen.includes(id) ||
              item.status?.privacyStatus === 'private'
            )
              continue;
            await consider(
              id,
              item.contentDetails?.videoPublishedAt ??
                item.snippet?.publishedAt,
            );
            state.seen = remember(state.seen, id);
          }
          for (const entry of state.waiting ?? []) {
            if (
              fresh
                .get(source.id)
                ?.some((item) => videoIdOf(item) === entry.id) &&
              !waiting.has(entry.id)
            )
              continue;
            if (time - entry.since > WAIT_LIMIT_MS) {
              waiting.delete(entry.id);
              continue;
            }
            if (waiting.has(entry.id)) await consider(entry.id);
          }
          const nextState: ChannelState = {
            seen: state.seen,
            ...(waiting.size
              ? { waiting: [...waiting.values()].slice(-MAX_WAITING) }
              : {}),
          };
          const title = fresh.get(source.id)?.[0]?.snippet?.channelTitle;
          results.set(source.id, {
            sourceId: source.id,
            ok: true,
            items,
            // Streams and premieres still waiting to start, for /upcoming.
            upcoming: [...waiting.values()].flatMap((entry) => {
              const video = details.get(entry.id);
              return video ? scheduledItem(video) : [];
            }),
            checkState: nextState,
            ...(title ? { title } : {}),
          });
        }
        return {
          results: sources.map((source) =>
            must(results.get(source.id), source.id),
          ),
        };
      }

      // 3b. The API is out: each channel's RSS feed instead.
      for (const source of sources) {
        if (results.has(source.id)) continue;
        const state = states.get(source.id) ?? { seen: [] };
        try {
          const feed = await fetchFeed(source.externalId);
          const items: FoundItem[] = [];
          for (const entry of [...feed.entries].reverse()) {
            if (state.seen.includes(entry.videoId)) continue;
            state.seen = remember(state.seen, entry.videoId);
            items.push({
              kind: 'upload',
              externalId: entry.videoId,
              title: entry.title,
              url: entry.short
                ? `https://www.youtube.com/shorts/${entry.videoId}`
                : `https://www.youtube.com/watch?v=${entry.videoId}`,
              publishedAt: Math.min(entry.published, time),
              details: {
                type: entry.short ? 'short' : 'video',
                viaRss: true,
                ...(entry.thumbnail ? { art: entry.thumbnail } : {}),
              },
            });
          }
          results.set(source.id, {
            sourceId: source.id,
            ok: true,
            items,
            checkState: { ...state },
            ...(feed.title ? { title: feed.title } : {}),
          });
        } catch (error) {
          const apiPart = apiFailure
            ? `the API failed (${errorText(apiFailure.error)}) and `
            : '';
          results.set(source.id, {
            sourceId: source.id,
            ok: false,
            scope: 'service',
            error: `YouTube can't be checked: ${apiPart}the RSS backup failed (${errorText(error)}).`,
          });
        }
      }

      const warning =
        apiFailure?.problem === 'key'
          ? {
              key: 'key',
              text: `⚠️ YouTube turned down the API key (${errorText(apiFailure.error)}).\nI'm using the RSS backup meanwhile, which can't tell live streams apart and has no video lengths. Check YOUTUBE_API_KEY and that the YouTube Data API is turned on for it, then run scripts/doctor.sh.`,
            }
          : apiFailure?.problem === 'quota'
            ? {
                key: 'quota',
                text: "⚠️ YouTube's daily API quota is used up. I'm using the RSS backup until it resets at midnight Pacific time.",
              }
            : undefined;
      return {
        results: sources.map((source) =>
          must(results.get(source.id), source.id),
        ),
        ...(warning ? { warning } : {}),
      };
    },

    intervalMs(sourceCount: number): number {
      // 8,000 of the 10,000 daily units for checks (PLAN.md section 5).
      return Math.max(5, sourceCount * 0.18) * MINUTE;
    },

    upcomingLine(event) {
      return {
        text: `${event.details.type === 'premiere' ? 'Premiere' : 'Live stream'}: ${event.title}`,
      };
    },

    card(event: Event, source): CardData {
      const type = videoType(event);
      const seconds = Number(event.details.durationSeconds);
      const length =
        Number.isFinite(seconds) && seconds > 0
          ? clockDuration(seconds)
          : undefined;
      const art =
        typeof event.details.art === 'string' ? event.details.art : undefined;
      const labels: Record<VideoType, string> = {
        video: 'New video',
        short: 'New Short',
        live: 'Live now',
        premiere: 'Premiere',
      };
      const texts: Record<VideoType, string> = {
        video: `${source.title}: ${event.title}`,
        short: `${source.title} posted a Short: ${event.title}`,
        live: `${source.title} is live: ${event.title}`,
        premiere: `${source.title} premiere: ${event.title}`,
      };
      return {
        label: labels[type],
        name: source.title,
        title: event.title,
        facts: type === 'live' ? [] : length ? [length] : [],
        linkLabel: 'Watch',
        ...(event.url ? { link: event.url } : {}),
        ...(art ? { art } : {}),
        text: texts[type],
        row: { title: event.title, ...(length ? { detail: length } : {}) },
        ...(length && type !== 'live' ? { vars: { duration: length } } : {}),
      };
    },
  };

  /**
   * Whether a short video is a Short: it is in the channel's Shorts playlist.
   * If that undocumented playlist doesn't answer, its length decides.
   */
  async function isShort(
    channelId: string,
    videoId: string,
    ctx: Ctx,
  ): Promise<boolean> {
    const playlist = shortsPlaylist(channelId);
    if (!playlist) return true;
    try {
      const reply = await api<ListResponse<PlaylistItemResource>>(
        'playlistItems',
        { part: 'id', playlistId: playlist, videoId, maxResults: 1 },
        ctx.countApiCall,
      );
      return (reply.items?.length ?? 0) > 0;
    } catch {
      return true;
    }
  }

  return provider;
}

const TYPE_NAMES: Record<VideoType, string> = {
  video: 'Videos',
  short: 'Shorts',
  live: 'Live streams',
  premiere: 'Premieres',
};

export function videoType(event: Pick<Event, 'details'>): VideoType {
  const type = event.details.type;
  return type === 'short' || type === 'live' || type === 'premiere'
    ? type
    : 'video';
}

function videoItem(
  video: VideoResource,
  type: VideoType,
  seconds: number | undefined,
  fallbackPublished: string | undefined,
  now: number,
): FoundItem {
  const started =
    type === 'live' || type === 'premiere'
      ? video.liveStreamingDetails?.actualStartTime
      : undefined;
  const published = Date.parse(
    started ?? fallbackPublished ?? video.snippet?.publishedAt ?? '',
  );
  const art = bestThumbnail(video.snippet?.thumbnails);
  return {
    kind: 'upload',
    externalId: video.id,
    title: video.snippet?.title ?? video.id,
    url:
      type === 'short'
        ? `https://www.youtube.com/shorts/${video.id}`
        : `https://www.youtube.com/watch?v=${video.id}`,
    publishedAt: Number.isNaN(published) ? now : Math.min(published, now),
    details: {
      type,
      ...(seconds !== undefined && type !== 'live'
        ? { durationSeconds: seconds }
        : {}),
      ...(art ? { art } : {}),
    },
  };
}

/** A stream or premiere that hasn't started, when it has a start time. */
function scheduledItem(video: VideoResource): FoundItem[] {
  const startsAt = Date.parse(
    video.liveStreamingDetails?.scheduledStartTime ?? '',
  );
  if (Number.isNaN(startsAt)) return [];
  const seconds = durationSeconds(video.contentDetails?.duration);
  const art = bestThumbnail(video.snippet?.thumbnails);
  return [
    {
      kind: 'upload',
      externalId: video.id,
      title: video.snippet?.title ?? video.id,
      url: `https://www.youtube.com/watch?v=${video.id}`,
      publishedAt: startsAt,
      details: {
        // A premiere is a video, so it already has a length.
        type: seconds ? 'premiere' : 'live',
        ...(art ? { art } : {}),
      },
    },
  ];
}

function videoIdOf(item: PlaylistItemResource): string | undefined {
  return item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId;
}

function readState(value: unknown): ChannelState {
  const state = value as Partial<ChannelState> | null | undefined;
  return {
    seen: Array.isArray(state?.seen)
      ? state.seen.filter((id) => typeof id === 'string')
      : [],
    ...(Array.isArray(state?.waiting) ? { waiting: state.waiting } : {}),
  };
}

function remember(seen: string[], id: string): string[] {
  return [...seen.filter((known) => known !== id), id].slice(-SEEN_LIMIT);
}

function chunks<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size)
    out.push(values.slice(index, index + size));
  return out;
}

function must(
  result: SourceResult | undefined,
  sourceId: number,
): SourceResult {
  return result ?? { sourceId, ok: false, error: 'Not checked.' };
}

export function compactNumber(value: number): string {
  return new Intl.NumberFormat('en-US', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);
}
