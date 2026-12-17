import { HOUR } from '../../core/clock.js';
import { type FixtureWeb, json, loadJson } from '../fixture-web.js';
import type { Region } from './api.js';

// MetaForge offline (fixtures/robrun): the saved server lists of 17 December
// 2026 at 21:11 UTC, held in memory so tests and the demo can open and
// close servers, start maintenance, make a region unavailable, freeze the
// data, drop the parts MetaForge doesn't document, add a server type, or
// answer 429. Answers are built the way MetaForge builds them: newest first,
// 25 a page, searched by `q`.

export const METAFORGE_HOST = 'metaforge.app';
/** When the saved lists were fetched. */
export const ROBRUN_FIXTURE_TIME = Date.UTC(2026, 11, 17, 21, 11, 10);
const PAGE_SIZE = 25;
const CLOSED_KEPT = 50;
/** The daily servers' hour, UTC (PLAN-ROBRUN.md section 1). */
const DAILY_HOUR: Record<Region, number> = { na: 1, eu: 17 };
const REGION_NAMES: Record<Region, string> = {
  na: 'North America',
  eu: 'Europe',
};

type Raw = Record<string, unknown> & {
  id: number;
  name: string;
  startTs: number;
  scheduled: boolean;
};
type RawClosed = Record<string, unknown> & {
  id: number;
  startTs: number;
  lastSeen: number;
};

interface Saved {
  servers: Raw[];
  region: { closed?: RawClosed[]; trackedSince?: number };
}

export class RobRunWorld {
  private readonly web: FixtureWeb;
  private readonly now: () => number;
  private readonly servers = new Map<string, Raw[]>();
  private readonly closed = new Map<string, RawClosed[]>();
  readonly types: { id: string; name: string }[] = [
    { id: 'first-timers', name: 'First-timers' },
    { id: 'veterans', name: 'Veterans' },
  ];
  maintenance: {
    active: boolean;
    since: number | null;
    endedAt: number | null;
    notice: string | null;
  } = { active: false, since: null, endedAt: null, notice: null };
  readonly unavailable = new Set<Region>();
  /** Parts left out of every answer, as if MetaForge dropped them. */
  readonly drop = new Set<'closed' | 'maintenance'>();
  /** The last request's headers. */
  lastHeaders: Headers | undefined;
  private frozenAt: number | undefined;
  private limitedFor: number | undefined;
  /** Moves the daily server's time, as if MetaForge's schedule changed. */
  readonly dailyShift: Partial<Record<Region, number>> = {};

  /**
   * `shiftMs` moves every saved time by that much, so the lists line up
   * with a clock that doesn't start when they were saved.
   */
  constructor(web: FixtureWeb, now: () => number, shiftMs = 0) {
    this.web = web;
    this.now = now;
    const shift = <T extends Record<string, unknown>>(entry: T): T => {
      if (shiftMs === 0) return entry;
      const moved: Record<string, unknown> = { ...entry };
      for (const key of ['startTs', 'firstSeen', 'fullAt', 'lastSeen'])
        if (typeof moved[key] === 'number') moved[key] += shiftMs;
      return moved as T;
    };
    for (const region of ['na', 'eu'] as const)
      for (const type of ['first-timers', 'veterans']) {
        const saved = loadJson<Saved>(
          'robrun',
          `servers-${region}-${type}.json`,
        );
        const servers = [...saved.servers];
        if (region === 'eu' && type === 'first-timers')
          servers.push(
            ...loadJson<Saved>('robrun', 'servers-eu-first-timers-page2.json')
              .servers,
          );
        this.servers.set(`${region}:${type}`, servers.map(shift));
        this.closed.set(
          `${region}:${type}`,
          (saved.region.closed ?? []).map(shift),
        );
      }
    web.route(METAFORGE_HOST, (url, init) => {
      this.lastHeaders = new Headers(init.headers);
      return this.answer(url);
    });
  }

  /** A server opens now (or at `startTs`). */
  open(
    region: Region,
    type: string,
    server: { id: number; name: string; scheduled?: boolean; startTs?: number },
  ): void {
    const startTs = server.startTs ?? this.now();
    this.list(region, type).unshift({
      id: server.id,
      name: server.name,
      occupancy: 0,
      startTs,
      scheduled: server.scheduled ?? false,
      peak: 0,
      fullAt: null,
      wipes: 0,
      firstSeen: startTs + 60_000,
      recordedSince: null,
    });
  }

  /** A server closes: it leaves the list and joins `closed`. */
  close(region: Region, type: string, id: number): void {
    const list = this.list(region, type);
    const index = list.findIndex((server) => server.id === id);
    const [server] = index >= 0 ? list.splice(index, 1) : [];
    if (!server) return;
    const closed = this.closed.get(`${region}:${type}`) ?? [];
    closed.unshift({
      id: server.id,
      name: server.name,
      startTs: server.startTs,
      lastSeen: this.now(),
      peak: 0,
    });
    this.closed.set(`${region}:${type}`, closed.slice(0, CLOSED_KEPT));
  }

  /** A server leaves the list without being listed as closed. */
  remove(region: Region, type: string, id: number): void {
    const list = this.list(region, type);
    const index = list.findIndex((server) => server.id === id);
    if (index >= 0) list.splice(index, 1);
  }

  find(region: Region, type: string, id: number): Raw | undefined {
    return this.list(region, type).find((server) => server.id === id);
  }

  /** A new server type, with servers of its own. */
  addType(id: string, name: string): void {
    if (!this.types.some((type) => type.id === id))
      this.types.push({ id, name });
  }

  startMaintenance(notice = 'Servers are offline for an update.'): void {
    this.maintenance = {
      active: true,
      since: this.now(),
      endedAt: null,
      notice,
    };
  }

  endMaintenance(): void {
    this.maintenance = {
      ...this.maintenance,
      active: false,
      endedAt: this.now(),
    };
  }

  /** MetaForge's own data stops moving. */
  freeze(): void {
    this.frozenAt = this.now() - 31_000;
  }

  thaw(): void {
    this.frozenAt = undefined;
  }

  /** The next request gets 429, asking to wait this long. */
  rateLimit(seconds: number): void {
    this.limitedFor = seconds;
  }

  /** When the region's daily server opens next. */
  nextDaily(region: Region): number {
    const now = this.now();
    const day = new Date(now);
    let at =
      Date.UTC(
        day.getUTCFullYear(),
        day.getUTCMonth(),
        day.getUTCDate(),
        DAILY_HOUR[region],
      ) + (this.dailyShift[region] ?? 0);
    while (at <= now) at += 24 * HOUR;
    return at;
  }

  requests(): string[] {
    return this.web.callsTo(METAFORGE_HOST);
  }

  private list(region: Region, type: string): Raw[] {
    const key = `${region}:${type}`;
    let list = this.servers.get(key);
    if (!list) {
      list = [];
      this.servers.set(key, list);
    }
    return list;
  }

  private answer(url: URL): Response | undefined {
    if (url.pathname !== '/api/rob-run/servers') return undefined;
    if (this.limitedFor !== undefined) {
      const seconds = this.limitedFor;
      this.limitedFor = undefined;
      return json({ error: 'Too many requests' }, 429, {
        'retry-after': String(seconds),
      });
    }
    const region: Region =
      url.searchParams.get('region') === 'na' ? 'na' : 'eu';
    const type = url.searchParams.get('type') ?? 'first-timers';
    const q = url.searchParams.get('q')?.trim().toLowerCase();
    const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
    const available = !this.unavailable.has(region);
    let servers = available
      ? [...this.list(region, type)].sort((a, b) => b.startTs - a.startTs)
      : [];
    if (q)
      servers = servers.filter((server) =>
        /^\d+$/.test(q)
          ? String(server.id) === q
          : server.name.toLowerCase().includes(q),
      );
    const now = this.now();
    const closed = (this.closed.get(`${region}:${type}`) ?? []).slice(
      0,
      CLOSED_KEPT,
    );
    const count = (r: Region, t: string) =>
      this.unavailable.has(r) ? 0 : this.list(r, t).length;
    return json({
      updatedAt: now,
      type,
      types: this.types.map((entry) => ({
        ...entry,
        count: count(region, entry.id),
      })),
      regions: (['eu', 'na'] as const).map((id) => ({
        id,
        name: REGION_NAMES[id],
        count: count(id, type),
        nextScheduledTs: this.nextDaily(id),
      })),
      region: {
        id: region,
        name: REGION_NAMES[region],
        fetchedAt: this.frozenAt ?? now - 31_000,
        unavailable: !available,
        nextScheduledTs: this.nextDaily(region),
        trackedSince: 1794816633000,
        ...(available && !this.drop.has('closed') ? { closed } : {}),
      },
      servers: servers.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
      total: servers.length,
      page,
      pages: Math.max(1, Math.ceil(servers.length / PAGE_SIZE)),
      pageSize: PAGE_SIZE,
      ...(this.drop.has('maintenance')
        ? {}
        : { maintenance: { ...this.maintenance } }),
    });
  }
}
