import * as z from 'zod';
import { DAY, HOUR, MINUTE } from '../../core/clock.js';
import type { Store } from '../../db/store.js';
import { type Region, REGIONS, regionLabel } from './api.js';

// What Rob Run keeps between checks (PLAN-ROBRUN.md sections 2 and 4): the
// server types MetaForge has shown, each person's own settings, and the
// latest of what MetaForge said, for /robrun next (which never asks it).
// All of it lives in the settings table, under "robrun:".

export const OPENINGS_ID = 'robrun-openings';
export const SERVER_ID = 'robrun-server';
/** The openings source that carries maintenance, whatever the region. */
export const MAINTENANCE_SOURCE = 'maintenance';

export const DEFAULT_CYCLE_HOURS = 168;
/** How long before the daily server "Opening soon" goes out. */
export const SOON_MS = 15 * MINUTE;
/** An opening older than this when first seen is recorded without an alert. */
export const OPEN_ALERT_MS = 2 * HOUR;
/** After downtime, only the latest daily server posts, if it opened this recently. */
export const CATCH_UP_MS = 12 * HOUR;
/** A gap between checks longer than this means the bot or MetaForge was down. */
export const DOWNTIME_MS = 30 * MINUTE;
/** The daily server is watched for this long after its time. */
export const DAILY_WATCH_MS = 90 * MINUTE;
/** "Should have wiped by now" waits this long after the wipe time. */
export const OVERDUE_MS = 2 * HOUR;
/** "Closed early": gone this long before the wipe time. */
export const EARLY_MS = 30 * MINUTE;

/** The reminders a person can pick, in minutes before the wipe. */
export const REMINDERS = [24 * 60, 6 * 60, 60, 15] as const;
/** The limits for "every new server", in minutes. */
export const LIMITS = [15, 60, 180, 360] as const;

export const SETTINGS = {
  /** The server types MetaForge has listed: [{ id, name }]. */
  types: 'robrun:types',
  /** The channel Rob Run posts to; unset: the games channel. */
  channel: 'robrun:channel',
  /** One person's settings. */
  person: (userId: string) => `robrun:person:${userId}`,
  /** What MetaForge last said for a region and type, for /robrun next. */
  latest: (region: string, type: string) => `robrun:latest:${region}:${type}`,
  /** Maintenance as MetaForge last said it. */
  maintenance: 'robrun:maintenance',
  /** Parts of MetaForge's answer found missing, already told to the owner. */
  missing: 'robrun:missing',
  /** When a MetaForge request last worked, for the dashboard's Connections. */
  lastSuccess: 'robrun:metaforge-ok',
} as const;

// ---- server types -----------------------------------------------------------

export interface ServerType {
  id: string;
  /** MetaForge's own name: "First-timers". */
  apiName: string;
}

/** The two types MetaForge listed on 17 December 2026. */
export const STARTING_TYPES: readonly ServerType[] = [
  { id: 'first-timers', apiName: 'First-timers' },
  { id: 'veterans', apiName: 'Veterans' },
];

/** Types turned on for someone who hasn't picked: Fresh Fish. */
export const DEFAULT_TYPES = ['first-timers'];

/**
 * The game's name for a type: Fresh Fish, Seasoned, and Career Criminals
 * for the type MetaForge may add as "Repeat Offenders".
 */
export function typeName(id: string, apiName?: string): string {
  if (id === 'first-timers') return 'Fresh Fish';
  if (id === 'veterans') return 'Seasoned';
  if (id === 'repeat-offenders' || /^repeat offenders$/i.test(apiName ?? ''))
    return 'Career Criminals';
  return apiName ?? id;
}

export function knownTypes(store: Store): ServerType[] {
  const saved = store.getSettingJson<ServerType[]>(SETTINGS.types);
  return saved && saved.length > 0 ? saved : [...STARTING_TYPES];
}

/**
 * Adds types MetaForge lists that weren't known: switched off for everyone.
 * Returns the new ones, so the owner is told once.
 */
export function learnTypes(
  store: Store,
  listed: readonly { id: string; name: string }[],
): ServerType[] {
  const known = knownTypes(store);
  const added = listed
    .filter((type) => !known.some((old) => old.id === type.id))
    .map((type) => ({ id: type.id, apiName: type.name }));
  if (added.length > 0)
    store.setSettingJson(SETTINGS.types, [...known, ...added]);
  return added;
}

/** A type from what someone typed: its ID, MetaForge's name or the game's. */
export function typeFromInput(
  store: Store,
  input: string,
): ServerType | undefined {
  const wanted = input
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  return knownTypes(store).find(
    (type) =>
      type.id === wanted ||
      type.apiName.toLowerCase().replace(/\s+/g, '-') === wanted ||
      typeName(type.id, type.apiName).toLowerCase().replace(/\s+/g, '-') ===
        wanted,
  );
}

export function regionName(region: string): string {
  return region === 'na' ? 'US' : region === 'eu' ? 'Europe' : region;
}

/** "US Fresh Fish" */
export function regionTypeLabel(
  store: Store,
  region: string,
  type: string,
): string {
  const known = knownTypes(store).find((entry) => entry.id === type);
  return `${regionLabel(region)} ${typeName(type, known?.apiName)}`;
}

// ---- each person's settings ---------------------------------------------------

export const profileSchema = z.object({
  /** Rob Run alerts at all. Off until they turn it on. */
  on: z.boolean().catch(false).default(false),
  /** Fresh server open. */
  open: z.boolean().catch(true).default(true),
  /** Opening soon: 15 minutes before the daily server. */
  soon: z.boolean().catch(false).default(false),
  /** Reminders before a followed server wipes, in minutes. */
  reminders: z
    .array(z.number().int())
    .catch([24 * 60, 60])
    .default([24 * 60, 60]),
  /** My server wiped. */
  wiped: z.boolean().catch(true).default(true),
  maintenance: z.boolean().catch(false).default(false),
  types: z.array(z.string()).catch(DEFAULT_TYPES).default(DEFAULT_TYPES),
  regions: z
    .array(z.enum(REGIONS as [Region, ...Region[]]))
    .catch(['na'])
    .default(['na']),
  /** Every new server, not only the daily one. */
  every: z.boolean().catch(false).default(false),
  /** With every new server: at most one alert this often. */
  limitMinutes: z.number().int().catch(60).default(60),
  /** DMs instead of a ping in the channel. */
  dm: z.boolean().catch(false).default(false),
});

export type Profile = z.infer<typeof profileSchema>;

export function getProfile(store: Store, userId: string): Profile {
  return profileSchema.parse(
    store.getSettingJson<unknown>(SETTINGS.person(userId)) ?? {},
  );
}

/** Everyone who has Rob Run settings. */
export function profileOwners(store: Store): string[] {
  const prefix = SETTINGS.person('');
  return store
    .settingKeys(prefix)
    .map((key) => key.slice(prefix.length))
    .filter((id) => /^\d+$/.test(id));
}

/** What an openings source keeps for each person on it. */
export const openingOptions = z.object({
  open: z.boolean().catch(true).default(true),
  soon: z.boolean().catch(false).default(false),
  every: z.boolean().catch(false).default(false),
  limitMinutes: z.number().int().catch(60).default(60),
});
export type OpeningOptions = z.infer<typeof openingOptions>;

/** What a followed server keeps for each person on it. */
export const serverOptions = z.object({
  reminders: z
    .array(z.number().int())
    .catch([24 * 60, 60])
    .default([24 * 60, 60]),
  wiped: z.boolean().catch(true).default(true),
});
export type ServerOptions = z.infer<typeof serverOptions>;

// ---- what MetaForge last said -----------------------------------------------

/** A server as /robrun next and the dashboard show it. */
export interface SavedServer {
  id: number;
  name: string;
  startTs: number;
  scheduled: boolean;
}

export interface Latest {
  region: Region;
  type: string;
  /** When this was saved. */
  at: number;
  /** MetaForge's own time for the data. */
  fetchedAt: number | null;
  nextScheduledTs: number | null;
  unavailable: boolean;
  /** Newest first. */
  newest: SavedServer[];
}

export function saveLatest(store: Store, latest: Latest): void {
  store.setSettingJson(SETTINGS.latest(latest.region, latest.type), latest);
}

export function getLatest(
  store: Store,
  region: string,
  type: string,
): Latest | undefined {
  return store.getSettingJson<Latest>(SETTINGS.latest(region, type));
}

export interface SavedMaintenance {
  active: boolean;
  since: number | null;
  endedAt: number | null;
  notice: string | null;
  at: number;
}

// ---- times --------------------------------------------------------------------

export function cycleMs(cycleHours: number): number {
  return cycleHours * HOUR;
}

/** When a server wipes: 7 days (the cycle) after it opened. */
export function wipeAt(startTs: number, cycleHours: number): number {
  return startTs + cycleMs(cycleHours);
}

/** "24 hours", "1 hour", "15 minutes" */
export function reminderLabel(minutes: number): string {
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  }
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/** "24h", "1h", "15m" */
export function reminderShort(minutes: number): string {
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}

/** Time left in words, rounded: "6 days 23 hours", "45 minutes". */
export function timeLeft(ms: number): string {
  if (ms <= 0) return 'wiped';
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms % DAY) / HOUR);
  const minutes = Math.ceil((ms % HOUR) / MINUTE);
  if (days > 0)
    return `${days} ${days === 1 ? 'day' : 'days'}${hours > 0 ? ` ${hours} ${hours === 1 ? 'hour' : 'hours'}` : ''}`;
  if (hours > 0)
    return `${hours} ${hours === 1 ? 'hour' : 'hours'}${minutes > 0 && hours < 6 ? ` ${minutes} min` : ''}`;
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/** Discord's own timestamp, shown in each reader's time zone. */
export function discordTime(at: number, style: 'F' | 'R' | 'f' | 't'): string {
  return `<t:${Math.floor(at / 1000)}:${style}>`;
}
