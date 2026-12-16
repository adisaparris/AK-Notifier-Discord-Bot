import { HOUR } from '../core/clock.js';
import type { Fetch } from '../providers/http.js';

// robots.txt, as RFC 9309 says (checked December 2026), for watched pages:
//
// - The group for our product token, "AK-Notifier", wins; else the "*" group.
// - The longest matching rule decides; on a tie, allow. "*" matches anything
//   and "$" ends the path.
// - A 4xx answer means no rules; a 5xx or no answer means stay away until it
//   can be read. Kept for 24 hours at most, and only the first 500 KiB is read.

export const ROBOTS_TOKEN = 'ak-notifier';
export const ROBOTS_KEEP_MS = 24 * HOUR;
const MAX_ROBOTS_CHARS = 500 * 1024;

interface Rule {
  allow: boolean;
  path: string;
}

export type RobotsAnswer = 'allowed' | 'disallowed' | 'unreachable';

export class Robots {
  private readonly fetch: Fetch;
  private readonly now: () => number;
  private readonly userAgent: string;
  private readonly cache = new Map<
    string,
    { rules: Rule[] | 'unreachable'; at: number }
  >();

  constructor(options: { fetch: Fetch; now: () => number; userAgent: string }) {
    this.fetch = options.fetch;
    this.now = options.now;
    this.userAgent = options.userAgent;
  }

  /** Whether the site's robots.txt lets the bot read this page. */
  async check(url: URL): Promise<RobotsAnswer> {
    if (url.pathname === '/robots.txt') return 'allowed';
    const rules = await this.rulesFor(url.origin);
    if (rules === 'unreachable') return 'unreachable';
    return isAllowed(rules, `${url.pathname}${url.search}`)
      ? 'allowed'
      : 'disallowed';
  }

  private async rulesFor(origin: string): Promise<Rule[] | 'unreachable'> {
    const cached = this.cache.get(origin);
    const time = this.now();
    if (cached && cached.at > time - ROBOTS_KEEP_MS) return cached.rules;
    let rules: Rule[] | 'unreachable';
    try {
      const response = await this.fetch(`${origin}/robots.txt`, {
        headers: { 'User-Agent': this.userAgent, Accept: 'text/plain' },
      });
      if (response.status >= 200 && response.status < 300)
        rules = parseRobots(
          (await response.text()).slice(0, MAX_ROBOTS_CHARS),
          ROBOTS_TOKEN,
        );
      else if (
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 429
      )
        rules = [];
      else rules = 'unreachable';
    } catch {
      rules = 'unreachable';
    }
    this.cache.set(origin, { rules, at: time });
    return rules;
  }
}

/** The rules that apply to `token`, from a robots.txt file. */
export function parseRobots(text: string, token: string): Rule[] {
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let current: { agents: string[]; rules: Rule[] } | undefined;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!match?.[1]) continue;
    const key = match[1].toLowerCase();
    const value = (match[2] ?? '').trim();
    if (key === 'user-agent') {
      if (!current || current.rules.length > 0) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if ((key === 'allow' || key === 'disallow') && current) {
      // "Disallow:" with no path allows everything: no rule.
      if (value) current.rules.push({ allow: key === 'allow', path: value });
    }
  }
  const own = groups.filter((group) =>
    group.agents.some((agent) => agent === token.toLowerCase()),
  );
  const chosen =
    own.length > 0 ? own : groups.filter((group) => group.agents.includes('*'));
  return chosen.flatMap((group) => group.rules);
}

/** Whether the longest matching rule allows the path. */
export function isAllowed(rules: Rule[], path: string): boolean {
  let best: Rule | undefined;
  for (const rule of rules) {
    if (!matches(rule.path, path)) continue;
    if (
      !best ||
      rule.path.length > best.path.length ||
      (rule.path.length === best.path.length && rule.allow)
    )
      best = rule;
  }
  return best?.allow ?? true;
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const source = body
    .split('*')
    .map((part) => escapeRegExp(encodePath(part)))
    .join('.*');
  return new RegExp(`^${source}${anchored ? '$' : ''}`).test(encodePath(path));
}

/** Compares paths percent-encoded the same way, as the RFC asks. */
function encodePath(path: string): string {
  try {
    return encodeURI(decodeURI(path));
  } catch {
    return path;
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}
