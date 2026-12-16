import { createHash } from 'node:crypto';
import { selectAll } from 'css-select';
import type { AnyNode, Element } from 'domhandler';
import { getAttributeValue } from 'domutils';
import { parseDocument, parseFeed } from 'htmlparser2';

// RSS, Atom and JSON Feed (jsonfeed.org/version/1.1), and finding a site's
// feeds from its page: <link rel="alternate"> with a feed type, JSON Feed
// preferred when there are several (checked December 2026).

export interface ParsedFeed {
  title?: string;
  link?: string;
  items: FeedEntry[];
}

export interface FeedEntry {
  id: string;
  title: string;
  link?: string;
  publishedAt?: number;
  author?: string;
}

const FEED_TYPES = [
  'application/feed+json',
  'application/atom+xml',
  'application/rss+xml',
  'application/rdf+xml',
  'application/json',
];

/** The feed in this text, or undefined if it isn't one. */
export function parseAnyFeed(
  text: string,
  type: string,
  base: string,
): ParsedFeed | undefined {
  const start = text.trimStart().slice(0, 1);
  if (start === '{' || type.includes('json')) return parseJsonFeed(text, base);
  if (!/<(?:rss|feed|rdf:RDF)[\s>]/i.test(text.slice(0, 4096)))
    return undefined;
  const feed = parseFeed(text);
  if (!feed) return undefined;
  const link = absolute(feed.link, base);
  return {
    ...(feed.title ? { title: clean(feed.title) } : {}),
    ...(link ? { link } : {}),
    items: feed.items
      .map((item): FeedEntry | undefined => {
        const itemLink = absolute(item.link, base);
        const title =
          clean(item.title ?? '') ||
          clean(item.description ?? '').slice(0, 120);
        const id =
          item.id?.trim() || itemLink || (title ? hashOf(title) : undefined);
        if (!id || !title) return undefined;
        const at = item.pubDate ? item.pubDate.getTime() : Number.NaN;
        return {
          id,
          title,
          ...(itemLink ? { link: itemLink } : {}),
          ...(Number.isNaN(at) ? {} : { publishedAt: at }),
        };
      })
      .filter((item) => item !== undefined),
  };
}

interface JsonFeed {
  version?: string;
  title?: string;
  home_page_url?: string;
  items?: {
    id?: string | number;
    url?: string;
    external_url?: string;
    title?: string;
    content_text?: string;
    summary?: string;
    date_published?: string;
    authors?: { name?: string }[];
    author?: { name?: string };
  }[];
}

function parseJsonFeed(text: string, base: string): ParsedFeed | undefined {
  let body: JsonFeed;
  try {
    body = JSON.parse(text) as JsonFeed;
  } catch {
    return undefined;
  }
  if (!body.version?.startsWith('https://jsonfeed.org/version/'))
    return undefined;
  const link = absolute(body.home_page_url, base);
  return {
    ...(body.title ? { title: clean(body.title) } : {}),
    ...(link ? { link } : {}),
    items: (body.items ?? [])
      .map((item): FeedEntry | undefined => {
        const url = absolute(item.url ?? item.external_url, base);
        const title =
          clean(item.title ?? '') ||
          clean(item.summary ?? item.content_text ?? '').slice(0, 120);
        const id = item.id === undefined ? url : String(item.id);
        if (!id || !title) return undefined;
        const at = item.date_published
          ? Date.parse(item.date_published)
          : Number.NaN;
        const author = item.authors?.[0]?.name ?? item.author?.name;
        return {
          id,
          title,
          ...(url ? { link: url } : {}),
          ...(Number.isNaN(at) ? {} : { publishedAt: at }),
          ...(author ? { author } : {}),
        };
      })
      .filter((item) => item !== undefined),
  };
}

/** The feeds a page links to, best first: JSON Feed, then Atom, then RSS. */
export function discoverFeeds(
  html: string,
  base: string,
): { url: string; title?: string }[] {
  const document = parseDocument(html);
  const found: { url: string; title?: string; rank: number }[] = [];
  for (const link of selectAll<AnyNode, Element>(
    'link[rel~="alternate" i][href][type]',
    document,
  )) {
    const type =
      (getAttributeValue(link, 'type') ?? '')
        .toLowerCase()
        .split(';')[0]
        ?.trim() ?? '';
    const rank = FEED_TYPES.indexOf(type);
    const url = absolute(getAttributeValue(link, 'href'), base);
    if (rank < 0 || !url) continue;
    const title = getAttributeValue(link, 'title')?.trim();
    if (found.some((each) => each.url === url)) continue;
    found.push({ url, rank, ...(title ? { title } : {}) });
  }
  return found
    .sort((a, b) => a.rank - b.rank)
    .map((each) => ({
      url: each.url,
      ...(each.title ? { title: each.title } : {}),
    }));
}

/** A link from the feed, made absolute; only http and https. */
export function absolute(
  href: string | undefined,
  base: string,
): string | undefined {
  if (!href?.trim()) return undefined;
  try {
    const url = new URL(href.trim(), base);
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

/** Text from a feed, with markup and extra spaces removed. */
export function clean(text: string): string {
  return text
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function hashOf(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}
