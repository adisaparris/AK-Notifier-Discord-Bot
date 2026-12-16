import { createHash } from 'node:crypto';
import { selectAll, selectOne } from 'css-select';
import {
  type AnyNode,
  type Element,
  hasChildren,
  isDocument,
  isTag,
  isText,
} from 'domhandler';
import { textContent } from 'domutils';
import { parseDocument } from 'htmlparser2';

// Watching a page for changes (PLAN.md section 5): the text of the part of
// the page someone picked with a CSS selector (the whole page by default),
// normalized so only real changes count, with dates, times and counters
// ignored when asked. What changed is the lines added and removed.

/** What a watch looks at: a page, a part of it, and what to ignore. */
export interface PageWatch {
  url: string;
  /** A CSS selector; none: the whole page's body. */
  selector?: string;
  /**
   * "dates" (dates and times), "numbers" (every number, for counters), and
   * patterns typed by people, where * stands for any text.
   */
  ignore: string[];
}

export const IGNORE_DATES = 'dates';
export const IGNORE_NUMBERS = 'numbers';
/** The most text kept between checks, to show what changed. */
export const MAX_KEPT_CHARS = 20_000;
export const MAX_SELECTOR_LENGTH = 200;
export const MAX_PATTERNS = 10;

const SKIPPED = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'head',
  'iframe',
  'canvas',
]);
const BLOCKS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'td',
  'th',
  'tr',
  'ul',
  'option',
]);

/** The watch's ID: the same page, part and ignores always give the same ID. */
export function watchId(watch: PageWatch): string {
  const ignore = [...new Set(watch.ignore)].sort();
  if (!watch.selector && ignore.length === 0) return watch.url;
  return JSON.stringify([watch.url, watch.selector ?? '', ignore]);
}

export function parseWatchId(id: string): PageWatch {
  if (!id.startsWith('[')) return { url: id, ignore: [] };
  try {
    const [url, selector, ignore] = JSON.parse(id) as [
      string,
      string,
      string[],
    ];
    return {
      url,
      ...(selector ? { selector } : {}),
      ignore: Array.isArray(ignore)
        ? ignore.filter((each) => typeof each === 'string')
        : [],
    };
  } catch {
    return { url: id, ignore: [] };
  }
}

/** Why a selector can't be used, or undefined if it parses. */
export function selectorProblem(selector: string): string | undefined {
  if (selector.length > MAX_SELECTOR_LENGTH)
    return `Keep the selector under ${MAX_SELECTOR_LENGTH} characters.`;
  try {
    selectOne<AnyNode, Element>(selector, parseDocument('<p></p>'));
    return undefined;
  } catch {
    return `“${selector}” isn’t a CSS selector the bot can read. Try something like #price or .news-list li.`;
  }
}

export type Extracted =
  | { ok: true; title: string | undefined; lines: string[] }
  | { ok: false; problem: string };

/** The page's lines of text: the selector's matches, or the whole body. */
export function extract(html: string, watch: PageWatch): Extracted {
  const document = parseDocument(html);
  const titleNode = selectOne<AnyNode, Element>('title', document);
  const title = titleNode
    ? squash(textContent(titleNode)) || undefined
    : undefined;
  let roots: AnyNode[];
  if (watch.selector) {
    try {
      roots = selectAll<AnyNode, Element>(watch.selector, document);
    } catch {
      return {
        ok: false,
        problem:
          selectorProblem(watch.selector) ?? 'The selector can’t be read.',
      };
    }
    if (roots.length === 0)
      return {
        ok: false,
        problem: `Nothing on the page matches “${watch.selector}”.`,
      };
  } else {
    roots = [selectOne<AnyNode, Element>('body', document) ?? document];
  }
  const lines: string[] = [];
  for (const root of roots) lines.push(...linesOf(root), '');
  return { ok: true, title, lines: normalize(lines, watch.ignore) };
}

/** Text with a line break at each block, such as a paragraph or list item. */
function linesOf(root: AnyNode): string[] {
  const out: string[] = [''];
  const walk = (node: AnyNode): void => {
    if (isText(node)) {
      out[out.length - 1] += node.data;
      return;
    }
    // Scripts, styles and comments are not text on the page.
    if (!isTag(node) && !isDocument(node)) return;
    const name = isTag(node) ? node.name.toLowerCase() : undefined;
    if (name !== undefined && SKIPPED.has(name)) return;
    const block = name !== undefined && BLOCKS.has(name);
    if (block) out.push('');
    if (hasChildren(node)) for (const child of node.children) walk(child);
    if (block) out.push('');
  };
  walk(root);
  return out;
}

/** Collapsed spaces, no empty lines, and the ignored parts replaced. */
export function normalize(lines: string[], ignore: string[]): string[] {
  const patterns = ignorePatterns(ignore);
  return lines
    .map((line) => {
      let text = squash(line.normalize('NFKC'));
      for (const [pattern, replacement] of patterns)
        text = text.replace(pattern, replacement);
      return squash(text);
    })
    .filter((line) => line.length > 0);
}

const MONTHS =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAYS =
  '(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)';

/** Dates, times and "5 minutes ago", in the common English forms. */
const DATE_PATTERNS: RegExp[] = [
  /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/gi,
  /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?(?:\s*(?:utc|gmt|[a-z]{1,4}t))?\b/gi,
  /\b\d{1,2}\s*[ap]\.?m\.?\b/gi,
  /\b\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}\b/g,
  new RegExp(`\\b${DAYS}\\.?,?\\s+`, 'gi'),
  new RegExp(
    `\\b${MONTHS}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b`,
    'gi',
  ),
  new RegExp(
    `\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTHS}\\.?(?:,?\\s+\\d{4})?\\b`,
    'gi',
  ),
  /\b(?:\d+|an?|one)\s+(?:sec(?:ond)?s?|min(?:ute)?s?|h(?:ou)?rs?|days?|weeks?|months?|years?)\s+ago\b/gi,
  /\b(?:just now|yesterday|today|tomorrow)\b/gi,
];

const NUMBER = /\d(?:[\d,.\s]*\d)?/g;

function ignorePatterns(ignore: string[]): [RegExp, string][] {
  const out: [RegExp, string][] = [];
  // Typed patterns first: they're written against the text as it shows.
  for (const typed of ignore) {
    if (typed === IGNORE_DATES || typed === IGNORE_NUMBERS) continue;
    const pattern = wildcard(typed);
    if (pattern) out.push([pattern, '‹…›']);
  }
  if (ignore.includes(IGNORE_DATES))
    for (const pattern of DATE_PATTERNS) out.push([pattern, '‹time›']);
  if (ignore.includes(IGNORE_NUMBERS)) out.push([NUMBER, '#']);
  return out;
}

/** "Visitors: *" as a pattern: * stands for any text on the line. */
export function wildcard(typed: string): RegExp | undefined {
  const text = typed.trim();
  if (!text || text.length > 100) return undefined;
  const source = text
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*?');
  return new RegExp(
    text.endsWith('*') ? `${source.slice(0, -3)}.*` : source,
    'gi',
  );
}

/** Ignore choices from the form: the two kinds, then one pattern per line. */
export function parseIgnore(kinds: string[], typed: string): string[] {
  const patterns = typed
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line.length <= 100)
    .slice(0, MAX_PATTERNS);
  return [
    ...kinds.filter((kind) => kind === IGNORE_DATES || kind === IGNORE_NUMBERS),
    ...patterns.filter(
      (line) => line !== IGNORE_DATES && line !== IGNORE_NUMBERS,
    ),
  ];
}

export function textHash(lines: string[]): string {
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** The lines kept for the next comparison, at most MAX_KEPT_CHARS. */
export function keep(lines: string[]): string[] {
  const kept: string[] = [];
  let size = 0;
  for (const line of lines) {
    size += line.length + 1;
    if (size > MAX_KEPT_CHARS) break;
    kept.push(line);
  }
  return kept;
}

/** The lines added and removed, each counted as often as it appears. */
export function lineChanges(
  before: string[],
  after: string[],
): { added: string[]; removed: string[] } {
  const count = (lines: string[]) => {
    const map = new Map<string, number>();
    for (const line of lines) map.set(line, (map.get(line) ?? 0) + 1);
    return map;
  };
  const was = count(before);
  const now = count(after);
  const added: string[] = [];
  for (const line of after) {
    const left = was.get(line) ?? 0;
    if (left > 0) was.set(line, left - 1);
    else added.push(line);
  }
  const removed: string[] = [];
  for (const line of before) {
    const left = now.get(line) ?? 0;
    if (left > 0) now.set(line, left - 1);
    else removed.push(line);
  }
  return { added, removed };
}

function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
