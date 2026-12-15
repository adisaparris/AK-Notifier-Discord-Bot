import { DAY } from '../../core/clock.js';
import { HttpError } from '../http.js';

// The parts of YouTube Data API v3 answers this source reads
// (developers.google.com/youtube/v3/docs, checked December 2026).

export const API_BASE = 'https://youtube.googleapis.com/youtube/v3';
export const RSS_BASE = 'https://www.youtube.com/feeds/videos.xml';

export interface Thumbnails {
  default?: { url: string };
  medium?: { url: string };
  high?: { url: string };
  standard?: { url: string };
  maxres?: { url: string };
}

export interface ChannelResource {
  id: string;
  snippet?: {
    title?: string;
    customUrl?: string;
    thumbnails?: Thumbnails;
  };
  contentDetails?: { relatedPlaylists?: { uploads?: string } };
  statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean };
}

export interface PlaylistItemResource {
  snippet?: {
    publishedAt?: string;
    title?: string;
    channelTitle?: string;
    thumbnails?: Thumbnails;
    resourceId?: { videoId?: string };
  };
  contentDetails?: { videoId?: string; videoPublishedAt?: string };
  status?: { privacyStatus?: string };
}

export interface VideoResource {
  id: string;
  snippet?: {
    publishedAt?: string;
    channelId?: string;
    title?: string;
    channelTitle?: string;
    thumbnails?: Thumbnails;
    /** none, upcoming or live */
    liveBroadcastContent?: string;
  };
  contentDetails?: { duration?: string };
  liveStreamingDetails?: {
    actualStartTime?: string;
    actualEndTime?: string;
    scheduledStartTime?: string;
  };
}

export interface SearchResult {
  id?: { channelId?: string };
}

export interface ListResponse<T> {
  items?: T[];
}

export type ApiProblem = 'quota' | 'key' | 'down' | 'notFound' | 'other';

/**
 * What a failed call means for this source:
 * - quota: the day's units are used up (until midnight Pacific)
 * - key: the key is wrong, or the API is turned off for it
 * - down: YouTube can't be reached or is failing
 * - notFound: the channel or playlist doesn't exist
 */
export function classify(error: unknown): ApiProblem {
  if (!(error instanceof HttpError)) return 'down';
  if (error.serviceDown) return 'down';
  const reasons = errorReasons(error.body);
  if (
    reasons.some((reason) => /quotaExceeded|dailyLimitExceeded/i.test(reason))
  )
    return 'quota';
  if (reasons.some((reason) => /rateLimitExceeded/i.test(reason)))
    return 'down';
  if (
    reasons.some((reason) =>
      /channelClosed|channelSuspended|channelNotFound|playlistNotFound/i.test(
        reason,
      ),
    )
  ) {
    return 'notFound';
  }
  if (
    reasons.some((reason) =>
      /keyInvalid|API_KEY|accessNotConfigured|SERVICE_DISABLED|ipRefererBlocked|PERMISSION_DENIED/i.test(
        reason,
      ),
    )
  ) {
    return 'key';
  }
  if (error.status === 404) return 'notFound';
  if (error.status === 401 || error.status === 403) return 'key';
  return 'other';
}

function errorReasons(body: unknown): string[] {
  const error = (body as { error?: Record<string, unknown> } | undefined)
    ?.error;
  if (!error) return [];
  const reasons: string[] = [];
  for (const list of [error.errors, error.details]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list as { reason?: unknown }[]) {
      if (typeof entry.reason === 'string') reasons.push(entry.reason);
    }
  }
  if (typeof error.status === 'string') reasons.push(error.status);
  return reasons;
}

/** The error's own words, short and without the URL. */
export function errorText(error: unknown): string {
  if (error instanceof HttpError) {
    const message = (
      error.body as { error?: { message?: unknown } } | undefined
    )?.error?.message;
    const reason =
      typeof message === 'string' ? message.replace(/<[^>]+>/g, '') : '';
    return reason ? `${error.message}: ${reason.slice(0, 200)}` : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** ISO 8601 duration ("PT1H2M3S") in seconds. Live streams say P0D. */
export function durationSeconds(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const match =
    /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso);
  if (!match) return undefined;
  const [, days, hours, minutes, seconds] = match;
  return (
    Number(days ?? 0) * 86_400 +
    Number(hours ?? 0) * 3600 +
    Number(minutes ?? 0) * 60 +
    Math.round(Number(seconds ?? 0))
  );
}

/** "18:42" or "1:02:03". */
export function clockDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function bestThumbnail(
  thumbnails: Thumbnails | undefined,
): string | undefined {
  return (
    thumbnails?.maxres?.url ??
    thumbnails?.standard?.url ??
    thumbnails?.high?.url ??
    thumbnails?.medium?.url ??
    thumbnails?.default?.url
  );
}

/** When YouTube's daily quota resets: midnight in California. */
export function nextQuotaReset(now: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  const sinceMidnight =
    ((Number(parts.hour) * 60 + Number(parts.minute)) * 60 +
      Number(parts.second)) *
      1000 +
    (now % 1000);
  return now - sinceMidnight + DAY;
}

/** "Tiny Workshop's uploads": the channel ID with UC swapped for UU. */
export function uploadsPlaylist(channelId: string): string {
  return channelId.startsWith('UC') ? `UU${channelId.slice(2)}` : channelId;
}

/**
 * The channel's Shorts: UC swapped for UUSH. YouTube doesn't document this,
 * so a failure here falls back to the video's length (PLAN.md section 5).
 */
export function shortsPlaylist(channelId: string): string | undefined {
  return channelId.startsWith('UC') ? `UUSH${channelId.slice(2)}` : undefined;
}

export type YouTubeLink =
  | { channelId: string }
  | { handle: string }
  | { username: string }
  | { videoId: string }
  | { custom: string };

const HOSTS = /^(?:www\.|m\.|music\.)?youtube\.com$/i;

/** Reads a YouTube address: a channel, @handle, user or video link. */
export function parseYouTubeLink(input: string): YouTubeLink | undefined {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }
  if (/^youtu\.be$/i.test(url.hostname)) {
    const id = url.pathname.slice(1).split('/')[0];
    return id && /^[\w-]{11}$/.test(id) ? { videoId: id } : undefined;
  }
  if (!HOSTS.test(url.hostname)) return undefined;
  const [first, second] = url.pathname.split('/').filter(Boolean);
  if (first === 'watch') {
    const id = url.searchParams.get('v');
    return id && /^[\w-]{11}$/.test(id) ? { videoId: id } : undefined;
  }
  if ((first === 'shorts' || first === 'live' || first === 'embed') && second)
    return /^[\w-]{11}$/.test(second) ? { videoId: second } : undefined;
  if (first === 'channel' && second && /^UC[\w-]{22}$/.test(second))
    return { channelId: second };
  if (first?.startsWith('@')) return { handle: decodeURIComponent(first) };
  if (first === 'user' && second) return { username: second };
  if (first === 'c' && second) return { custom: decodeURIComponent(second) };
  return undefined;
}

export function isYouTubeLink(input: string): boolean {
  const text = input.trim();
  if (!/^(?:https?:\/\/)?(?:[\w-]+\.)?(?:youtube\.com|youtu\.be)\//i.test(text))
    return false;
  return parseYouTubeLink(text) !== undefined;
}
