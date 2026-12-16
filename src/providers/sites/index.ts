import { z } from 'zod';
import { MINUTE } from '../../core/clock.js';
import { Robots } from '../../net/robots.js';
import { checkWords, wordFilters } from '../filters.js';
import { type Fetch, USER_AGENT } from '../http.js';
import { PlainProblem } from '../problem.js';
import type {
  Candidate,
  CardData,
  CheckResult,
  Event,
  FoundItem,
  Provider,
  Source,
  SourceResult,
} from '../types.js';
import { discoverFeeds, type ParsedFeed, parseAnyFeed } from './feed.js';
import {
  getSite,
  looksLikeLink,
  SiteError,
  siteLink,
  type Validators,
} from './fetch.js';
import {
  extract,
  keep,
  lineChanges,
  type PageWatch,
  parseWatchId,
  textHash,
  watchId,
} from './page.js';

// Websites (PLAN.md section 5): feeds every 15 minutes, watched pages every
// 30, and never a page more often than every 15 minutes. Every request goes
// through the safe fetch, since friends give the links. Given a link, a feed
// is looked for first; if there is none, watching the page is offered.
//
// robots.txt is respected for watched pages. A feed is published for
// readers like this one, so robots.txt doesn't apply to it.

export const FEED_ID = 'feed';
export const PAGE_ID = 'page';
export const FEED_INTERVAL_MS = 15 * MINUTE;
export const PAGE_INTERVAL_MS = 30 * MINUTE;
/** The least time between two checks of one page, whatever asks. */
export const PAGE_MIN_GAP_MS = 15 * MINUTE;
/** Posts a check reports, newest first. */
const FEED_ITEMS = 30;
/** Feeds a page links to that are tried. */
const DISCOVERED_FEEDS = 3;
/** Lines kept in an alert, each way. */
const CHANGE_LINES = 5;
const CHANGE_LINE_CHARS = 200;

const FEED_ACCEPT =
  'application/feed+json, application/atom+xml, application/rss+xml, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.8, */*;q=0.5';

export const feedFilters = wordFilters;
export const pageFilters = z.object({});

type FeedState = Validators;

interface PageState extends Validators {
  hash?: string;
  lines?: string[];
  title?: string;
  checkedAt?: number;
}

/** A page as a watch would see it, for the follow form's preview. */
export type PagePreview =
  | { ok: true; url: string; title: string; lines: string[] }
  | { ok: false; problem: string };

/** Reads pages for watches: robots.txt first, then the page. */
export class PageReader {
  private readonly safeFetch: Fetch;
  private readonly robots: Robots;

  constructor(options: { safeFetch: Fetch; now: () => number }) {
    this.safeFetch = options.safeFetch;
    this.robots = new Robots({
      fetch: options.safeFetch,
      now: options.now,
      userAgent: USER_AGENT,
    });
  }

  /** Why robots.txt keeps the bot away from this page, or undefined if it doesn't. */
  async robotsProblem(url: string): Promise<string | undefined> {
    const answer = await this.robots.check(new URL(url));
    if (answer === 'disallowed')
      return 'The site’s robots.txt asks bots not to read this page, so it can’t be watched.';
    if (answer === 'unreachable')
      return 'The site’s robots.txt can’t be read right now, so the page isn’t checked until it can be.';
    return undefined;
  }

  /** The page's text as the watch would compare it. */
  async preview(watch: PageWatch): Promise<PagePreview> {
    const robots = await this.robotsProblem(watch.url);
    if (robots) return { ok: false, problem: robots };
    let got;
    try {
      got = await getSite(this.safeFetch, watch.url);
    } catch (error) {
      return {
        ok: false,
        problem: error instanceof Error ? error.message : String(error),
      };
    }
    if (got.kind !== 'page')
      return { ok: false, problem: 'The page sent nothing.' };
    const extracted = extract(got.text, watch);
    if (!extracted.ok) return { ok: false, problem: extracted.problem };
    if (extracted.lines.length === 0)
      return {
        ok: false,
        problem:
          'That part of the page has no text to compare. Pick a part with words in it.',
      };
    return {
      ok: true,
      url: got.url,
      title: extracted.title ?? new URL(got.url).hostname,
      lines: extracted.lines,
    };
  }

  get(url: string, validators: Validators) {
    return getSite(this.safeFetch, url, validators);
  }
}

export function createFeedProvider(options: {
  safeFetch: Fetch;
  now?: () => number;
}): Provider {
  const { safeFetch } = options;
  const now = options.now ?? (() => Date.now());

  const feedCandidate = (
    url: string,
    feed: ParsedFeed,
    title?: string,
  ): Candidate => ({
    externalId: url,
    title: feed.title ?? title ?? new URL(url).hostname,
    link: feed.link ?? url,
    subtitle: `Feed · ${feed.items.length} recent ${feed.items.length === 1 ? 'post' : 'posts'}`,
  });

  const open = async (url: string) => {
    try {
      const got = await getSite(safeFetch, url, {}, FEED_ACCEPT);
      if (got.kind !== 'page') throw new SiteError('The site sent nothing.');
      return got;
    } catch (error) {
      if (error instanceof SiteError)
        throw new PlainProblem(
          `Couldn’t open ${new URL(url).hostname}: ${error.message}`,
        );
      throw error;
    }
  };

  const checkOne = async (source: Source): Promise<SourceResult> => {
    const state = (source.checkState ?? {}) as FeedState;
    const time = now();
    let got;
    try {
      got = await getSite(safeFetch, source.externalId, state, FEED_ACCEPT);
    } catch (error) {
      return {
        sourceId: source.id,
        ok: false,
        error: `The feed can't be read: ${error instanceof Error ? error.message : String(error)}`,
        ...(error instanceof SiteError && error.gone ? { notFound: true } : {}),
        checkState: state,
      };
    }
    if (got.kind === 'unchanged')
      return { sourceId: source.id, ok: true, items: [], checkState: state };
    const feed = parseAnyFeed(got.text, got.type, got.url);
    if (!feed)
      return {
        sourceId: source.id,
        ok: false,
        error: 'This link isn’t a feed any more.',
        notFound: true,
        checkState: state,
      };
    const items: FoundItem[] = feed.items.slice(0, FEED_ITEMS).map((entry) => ({
      kind: 'post',
      externalId: entry.id,
      title: entry.title,
      ...(entry.link ? { url: entry.link } : {}),
      // No date: it's new when first seen.
      publishedAt: entry.publishedAt ?? time,
      details: {
        ...(entry.author ? { author: entry.author } : {}),
        site: new URL(entry.link ?? got.url).hostname.replace(/^www\./, ''),
      },
    }));
    return {
      sourceId: source.id,
      ok: true,
      items,
      checkState: got.validators,
      ...(feed.title ? { title: feed.title } : {}),
      ...(feed.link ? { link: feed.link } : {}),
    };
  };

  return {
    id: FEED_ID,
    label: 'Website',
    category: 'sites',
    mode: 'poll',
    filters: feedFilters,
    batchSize: 10,

    isLink: (input) => looksLikeLink(input),

    async resolve(input: string): Promise<Candidate[]> {
      if (!looksLikeLink(input))
        throw new PlainProblem(
          'Paste the site’s link, such as https://example.com/blog.',
        );
      const url = siteLink(input);
      const got = await open(url.toString());
      const feed = parseAnyFeed(got.text, got.type, got.url);
      if (feed) return [feedCandidate(got.url, feed)];
      const found: Candidate[] = [];
      for (const link of discoverFeeds(got.text, got.url).slice(
        0,
        DISCOVERED_FEEDS,
      )) {
        try {
          const linked = await getSite(safeFetch, link.url, {}, FEED_ACCEPT);
          if (linked.kind !== 'page') continue;
          const parsed = parseAnyFeed(linked.text, linked.type, linked.url);
          if (parsed) found.push(feedCandidate(linked.url, parsed, link.title));
        } catch {
          // A broken or blocked feed link: try the next.
        }
      }
      if (found.length > 0) return found;
      // No feed: offer to watch the page itself.
      const extracted = extract(got.text, { url: got.url, ignore: [] });
      const title =
        (extracted.ok ? extracted.title : undefined) ??
        new URL(got.url).hostname;
      return [
        {
          externalId: watchId({ url: got.url, ignore: [] }),
          title,
          link: got.url,
          provider: PAGE_ID,
          subtitle: 'No feed here. Watch the page for changes instead.',
        },
      ];
    },

    async check(sources: Source[]): Promise<CheckResult> {
      const results: SourceResult[] = [];
      for (const source of sources) results.push(await checkOne(source));
      return { results };
    },

    intervalMs: () => FEED_INTERVAL_MS,

    accepts(event: Event, saved: unknown): string | undefined {
      return checkWords(event.title, feedFilters.parse(saved));
    },

    card(event: Event, source): CardData {
      const site =
        typeof event.details.site === 'string' ? event.details.site : undefined;
      const author =
        typeof event.details.author === 'string'
          ? event.details.author
          : undefined;
      return {
        label: 'New post',
        name: source.title,
        title: event.title,
        facts: [...(author ? [author] : []), ...(site ? [site] : [])],
        ...(event.url ? { link: event.url } : {}),
        linkLabel: 'Read',
        text: `${source.title}: ${event.title}`,
        row: { title: event.title, detail: source.title },
      };
    },
  };
}

export function createPageProvider(options: {
  reader: PageReader;
  now?: () => number;
}): Provider {
  const { reader } = options;
  const now = options.now ?? (() => Date.now());

  const checkOne = async (source: Source): Promise<SourceResult> => {
    const watch = parseWatchId(source.externalId);
    const state = readPageState(source.checkState);
    const time = now();
    if (
      state.checkedAt !== undefined &&
      time - state.checkedAt < PAGE_MIN_GAP_MS
    )
      return { sourceId: source.id, ok: true, items: [], checkState: state };
    const failed = (error: string, notFound = false): SourceResult => ({
      sourceId: source.id,
      ok: false,
      error,
      ...(notFound ? { notFound: true } : {}),
      checkState: { ...state, checkedAt: time },
    });
    const robots = await reader.robotsProblem(watch.url);
    if (robots) return failed(robots);
    let got;
    try {
      got = await reader.get(watch.url, state);
    } catch (error) {
      return failed(
        `The page can't be read: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof SiteError && error.gone,
      );
    }
    if (got.kind === 'unchanged')
      return {
        sourceId: source.id,
        ok: true,
        items: [],
        checkState: { ...state, checkedAt: time },
      };
    const extracted = extract(got.text, watch);
    if (!extracted.ok) return failed(extracted.problem);
    const hash = textHash(extracted.lines);
    const title = extracted.title ?? new URL(watch.url).hostname;
    const next: PageState = {
      ...got.validators,
      hash,
      lines: keep(extracted.lines),
      title,
      checkedAt: time,
    };
    const link = watch.url;
    // The first look only records the page; there's nothing to compare yet.
    if (state.hash === undefined || state.hash === hash)
      return {
        sourceId: source.id,
        ok: true,
        items: [],
        checkState: next,
        link,
      };
    const changes = lineChanges(state.lines ?? [], extracted.lines);
    const short = (lines: string[]) =>
      lines
        .slice(0, CHANGE_LINES)
        .map((line) =>
          line.length > CHANGE_LINE_CHARS
            ? `${line.slice(0, CHANGE_LINE_CHARS - 1)}…`
            : line,
        );
    return {
      sourceId: source.id,
      ok: true,
      items: [
        {
          kind: 'change',
          externalId: `${time}:${hash.slice(0, 12)}`,
          title: changeSummary(changes.added, changes.removed),
          url: watch.url,
          publishedAt: time,
          details: {
            added: short(changes.added),
            removed: short(changes.removed),
            addedCount: changes.added.length,
            removedCount: changes.removed.length,
            ...(watch.selector ? { selector: watch.selector } : {}),
          },
        },
      ],
      checkState: next,
      link,
    };
  };

  return {
    id: PAGE_ID,
    label: 'Web page',
    category: 'sites',
    mode: 'poll',
    filters: pageFilters,
    batchSize: 10,

    isLink: (input) => looksLikeLink(input),

    async resolve(input: string): Promise<Candidate[]> {
      if (!looksLikeLink(input))
        throw new PlainProblem(
          'Paste the page’s link, such as https://example.com/prices.',
        );
      const url = siteLink(input).toString();
      const preview = await reader.preview({ url, ignore: [] });
      if (!preview.ok) throw new PlainProblem(preview.problem);
      return [
        {
          externalId: watchId({ url: preview.url, ignore: [] }),
          title: preview.title,
          link: preview.url,
          subtitle: 'Watch the page for changes',
        },
      ];
    },

    async check(sources: Source[]): Promise<CheckResult> {
      const results: SourceResult[] = [];
      for (const source of sources) results.push(await checkOne(source));
      return { results };
    },

    intervalMs: () => PAGE_INTERVAL_MS,

    card(event: Event, source): CardData {
      const details = event.details;
      const list = (value: unknown) =>
        Array.isArray(value)
          ? value.filter((line): line is string => typeof line === 'string')
          : [];
      const added = list(details.added);
      const removed = list(details.removed);
      const addedCount = Number(details.addedCount ?? added.length);
      const removedCount = Number(details.removedCount ?? removed.length);
      const host = event.url ? hostOf(event.url) : undefined;
      const second =
        added[1] ?? (added[0] && removed[0] ? `Was: ${removed[0]}` : undefined);
      return {
        label: 'Page changed',
        name: source.title,
        title: event.title,
        ...(second ? { subtitle: second } : {}),
        facts: [
          ...(addedCount > 0
            ? [`${addedCount} ${addedCount === 1 ? 'line' : 'lines'} added`]
            : []),
          ...(removedCount > 0 ? [`${removedCount} removed`] : []),
          ...(host ? [host] : []),
        ].slice(0, 3),
        ...(event.url ? { link: event.url } : {}),
        linkLabel: 'Open page',
        text: `${source.title} changed: ${event.title}`,
        row: { title: event.title, detail: source.title },
      };
    },
  };
}

/** The alert's headline: the first line added, else the first removed. */
export function changeSummary(added: string[], removed: string[]): string {
  const cut = (line: string) =>
    line.length > 120 ? `${line.slice(0, 119)}…` : line;
  if (added[0]) return cut(added[0]);
  if (removed[0]) return cut(`Removed: ${removed[0]}`);
  return 'The page changed';
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

function readPageState(value: unknown): PageState {
  if (!value || typeof value !== 'object') return {};
  const state = value as PageState;
  return {
    ...(typeof state.etag === 'string' ? { etag: state.etag } : {}),
    ...(typeof state.lastModified === 'string'
      ? { lastModified: state.lastModified }
      : {}),
    ...(typeof state.hash === 'string' ? { hash: state.hash } : {}),
    ...(Array.isArray(state.lines)
      ? { lines: state.lines.filter((line) => typeof line === 'string') }
      : {}),
    ...(typeof state.title === 'string' ? { title: state.title } : {}),
    ...(typeof state.checkedAt === 'number'
      ? { checkedAt: state.checkedAt }
      : {}),
  };
}
