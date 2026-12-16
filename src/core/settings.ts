import type { FollowRow, Store } from '../db/store.js';
import type { Category } from '../providers/types.js';
import { formatClock, nextClockTime, parseClock } from './release.js';

// Server-wide settings added in Phase 6 (PLAN.md section 7), and the order
// every layered setting is read in: the follow's own, then the category's,
// then the server's (then the built-in default).

export const SETTING_KEYS = {
  /** A text line for every alert, or per category. */
  template: 'template',
  categoryTemplate: (category: Category) => `template.${category}`,
  /** 'full', 'small' or 'none', for every alert or per category. */
  cardSize: 'card_size',
  categoryCardSize: (category: Category) => `card_size.${category}`,
  /** Which buttons alerts show: JSON list of BUTTON_KINDS. */
  buttons: 'buttons',
  /** The dashboard's own theme; unset: the server's default theme. */
  dashboardTheme: 'dashboard_theme',
  /** When the daily digest goes out: "HH:MM" in the server's time zone. */
  digestDaily: 'digest_daily_time',
  /** The weekly digest: day of the week (0 is Sunday) and time. */
  digestWeeklyDay: 'digest_weekly_day',
  digestWeeklyTime: 'digest_weekly_time',
  /** Who may add page watches: PAGE_WATCH_POLICIES. */
  pageWatches: 'page_watches',
} as const;

export const CARD_SIZES = ['full', 'small', 'none'] as const;
export type CardSize = (typeof CARD_SIZES)[number];
export const CARD_SIZE_LABELS: Record<CardSize, string> = {
  full: 'Full card',
  small: 'Small card',
  none: 'No card (text only)',
};

/** The buttons an alert can show, in the order they appear. */
export const BUTTON_KINDS = ['link', 'ping', 'more'] as const;
export type ButtonKind = (typeof BUTTON_KINDS)[number];
export const BUTTON_LABELS: Record<ButtonKind, string> = {
  link: 'Link (Watch, Listen, Read…)',
  ping: 'Ping me for this',
  more: 'More',
};

export const PAGE_WATCH_POLICIES = ['approval', 'everyone', 'owner'] as const;
export type PageWatchPolicy = (typeof PAGE_WATCH_POLICIES)[number];
export const PAGE_WATCH_LABELS: Record<PageWatchPolicy, string> = {
  approval: 'Anyone, with the owner’s approval',
  everyone: 'Anyone',
  owner: 'Only the owner',
};

export const DEFAULT_DIGEST_TIME = '18:00';
/** Sunday. */
export const DEFAULT_DIGEST_DAY = 0;
export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/** Where a layered value came from, for the dashboard's "inherited" marks. */
export type Layer = 'follow' | 'category' | 'server' | 'default';

export interface Layered<T> {
  value: T;
  from: Layer;
}

export function isCardSize(value: unknown): value is CardSize {
  return (CARD_SIZES as readonly unknown[]).includes(value);
}

export function isButtonKind(value: unknown): value is ButtonKind {
  return (BUTTON_KINDS as readonly unknown[]).includes(value);
}

/** The text line's template: the follow's, the category's, the server's, or none. */
export function templateFor(
  store: Store,
  follow: Pick<FollowRow, 'textTemplate'> | undefined,
  category: Category,
): Layered<string | undefined> {
  if (follow?.textTemplate)
    return { value: follow.textTemplate, from: 'follow' };
  const own = store.getSetting(SETTING_KEYS.categoryTemplate(category));
  if (own) return { value: own, from: 'category' };
  const server = store.getSetting(SETTING_KEYS.template);
  if (server) return { value: server, from: 'server' };
  return { value: undefined, from: 'default' };
}

export function cardSizeFor(
  store: Store,
  follow: Pick<FollowRow, 'cardSize'> | undefined,
  category: Category,
): Layered<CardSize> {
  if (isCardSize(follow?.cardSize))
    return { value: follow.cardSize, from: 'follow' };
  const own = store.getSetting(SETTING_KEYS.categoryCardSize(category));
  if (isCardSize(own)) return { value: own, from: 'category' };
  const server = store.getSetting(SETTING_KEYS.cardSize);
  if (isCardSize(server)) return { value: server, from: 'server' };
  return { value: 'full', from: 'default' };
}

export function buttonsFor(
  store: Store,
  follow: Pick<FollowRow, 'buttons'> | undefined,
): Layered<ButtonKind[]> {
  if (follow?.buttons)
    return { value: follow.buttons.filter(isButtonKind), from: 'follow' };
  const server = store.getSettingJson<unknown>(SETTING_KEYS.buttons);
  if (Array.isArray(server))
    return { value: server.filter(isButtonKind), from: 'server' };
  return { value: [...BUTTON_KINDS], from: 'default' };
}

export function pageWatchPolicy(store: Store): PageWatchPolicy {
  const saved = store.getSetting(SETTING_KEYS.pageWatches);
  return (PAGE_WATCH_POLICIES as readonly string[]).includes(saved ?? '')
    ? (saved as PageWatchPolicy)
    : 'approval';
}

export interface DigestTimes {
  /** Minutes after midnight, server time. */
  daily: number;
  weeklyDay: number;
  weekly: number;
}

export function digestTimes(store: Store): DigestTimes {
  const fallback = parseClock(DEFAULT_DIGEST_TIME) as number;
  const day = Number(store.getSetting(SETTING_KEYS.digestWeeklyDay));
  return {
    daily:
      parseClock(store.getSetting(SETTING_KEYS.digestDaily) ?? '') ?? fallback,
    weeklyDay:
      Number.isInteger(day) && day >= 0 && day <= 6 ? day : DEFAULT_DIGEST_DAY,
    weekly:
      parseClock(store.getSetting(SETTING_KEYS.digestWeeklyTime) ?? '') ??
      fallback,
  };
}

export function saveDigestTimes(store: Store, times: DigestTimes): void {
  store.setSetting(SETTING_KEYS.digestDaily, formatClock(times.daily));
  store.setSetting(SETTING_KEYS.digestWeeklyDay, String(times.weeklyDay));
  store.setSetting(SETTING_KEYS.digestWeeklyTime, formatClock(times.weekly));
}

/** When the next daily or weekly digest after this moment goes out. */
export function nextDigestAt(
  store: Store,
  mode: 'daily' | 'weekly',
  after: number,
  timeZone: string,
): number {
  const times = digestTimes(store);
  return mode === 'daily'
    ? nextClockTime(after, times.daily, timeZone)
    : nextClockTime(after, times.weekly, timeZone, [times.weeklyDay]);
}
