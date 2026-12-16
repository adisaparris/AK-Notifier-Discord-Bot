import { linkProblem, RefusedLinkError } from '../../net/safe-fetch.js';
import type { Fetch } from '../http.js';
import { USER_AGENT } from '../http.js';
import { PlainProblem } from '../problem.js';

// Reads a feed or page for the website sources, through the safe fetch:
// ETag and If-Modified-Since on every check, and the text decoded in the
// page's own character set.

export interface Validators {
  etag?: string;
  lastModified?: string;
}

export type Fetched =
  | { kind: 'unchanged' }
  | {
      kind: 'page';
      url: string;
      status: number;
      type: string;
      text: string;
      validators: Validators;
    };

/** Why a site couldn't be read, and whether it is gone for good. */
export class SiteError extends Error {
  readonly gone: boolean;

  constructor(message: string, gone = false) {
    super(message);
    this.name = 'SiteError';
    this.gone = gone;
  }
}

export async function getSite(
  safeFetch: Fetch,
  url: string,
  validators: Validators = {},
  accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
): Promise<Fetched> {
  let response: Response;
  try {
    response = await safeFetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: accept,
        ...(validators.etag ? { 'If-None-Match': validators.etag } : {}),
        ...(validators.lastModified
          ? { 'If-Modified-Since': validators.lastModified }
          : {}),
      },
    });
  } catch (error) {
    throw new SiteError(linkProblem(error), error instanceof RefusedLinkError);
  }
  if (response.status === 304) return { kind: 'unchanged' };
  if (response.status === 404 || response.status === 410)
    throw new SiteError(
      `The site says the page is gone (${response.status}).`,
      true,
    );
  if (response.status < 200 || response.status >= 300)
    throw new SiteError(`The site answered ${response.status}.`);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    throw new SiteError(linkProblem(error), error instanceof RefusedLinkError);
  }
  const type = response.headers.get('content-type') ?? '';
  const etag = response.headers.get('etag');
  const lastModified = response.headers.get('last-modified');
  return {
    kind: 'page',
    url: response.url || url,
    status: response.status,
    type: type.toLowerCase(),
    text: decode(bytes, type),
    validators: {
      ...(etag ? { etag } : {}),
      ...(lastModified ? { lastModified } : {}),
    },
  };
}

/** Decodes the page in the character set it names, else UTF-8. */
export function decode(bytes: Uint8Array, type: string): string {
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 2048));
  const charset =
    /charset=["']?([\w-]+)/i.exec(type)?.[1] ??
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ??
    /<\?xml[^>]+encoding=["']([\w-]+)/i.exec(head)?.[1] ??
    'utf-8';
  try {
    return new TextDecoder(charset.toLowerCase()).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

const REDDIT = /(^|\.)(reddit\.com|redd\.it|redditmedia\.com)$/i;

/**
 * The link someone typed, as a URL: "example.com/blog" gets https://. Says
 * plainly why Reddit can't be followed (PLAN.md section 5).
 */
export function siteLink(input: string): URL {
  const text = input.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text)
    ? text
    : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new PlainProblem(
      'That doesn’t look like a link. Paste the site’s address, such as https://example.com/blog.',
    );
  }
  if (REDDIT.test(url.hostname)) throw new PlainProblem(REDDIT_NOT_SUPPORTED);
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new PlainProblem('Only http and https links can be followed.');
  url.hash = '';
  return url;
}

export const REDDIT_NOT_SUPPORTED =
  'Reddit isn’t supported. Reddit switched off its RSS feeds on 13 November 2026 and closed self-service access to its API in 2025, so there’s no way for the bot to read it.';

/** Whether the text is a web link (with or without https://), not a name. */
export function looksLikeLink(input: string): boolean {
  const text = input.trim();
  if (/^https?:\/\/\S+$/i.test(text)) return true;
  return /^(?:www\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(
    text,
  );
}
