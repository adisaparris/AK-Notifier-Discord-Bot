import * as z from 'zod';
import { HttpError, query, requestJson, type Fetch } from '../http.js';
import { Pacer } from '../pace.js';

// MetaForge's Rob Run API (PLAN-ROBRUN.md section 3), checked against its
// docs and live answers on 17 December 2026: GET /servers, 25 a page, newest
// first with sort=age&desc=0. 20 requests a minute without a key; a key goes
// in X-API-Key. MetaForge asks for a visible link wherever its data appears,
// a User-Agent that names the project, and no polling faster than its data
// changes.
//
// `closed`, `maintenance`, `firstSeen` and the region's own `nextScheduledTs`
// are in live answers but not in the docs, so every answer is checked
// against this schema, and those parts are optional: the sources say what is
// missing instead of failing.

export const METAFORGE_BASE = 'https://metaforge.app/api/rob-run';
/** The link MetaForge asks for, on every alert and on /robrun next. */
export const METAFORGE_LINK = 'https://metaforge.app/rob-run/servers';
export const METAFORGE_NAME = 'MetaForge';
/** The whole feature stays under this many requests a minute. */
export const METAFORGE_PER_MINUTE = 10;

export type Region = 'na' | 'eu';
export const REGIONS: readonly Region[] = ['na', 'eu'];

const server = z.object({
  id: z.number().int(),
  name: z.string(),
  startTs: z.number(),
  scheduled: z.boolean(),
  firstSeen: z.number().nullish(),
});

const closedServer = z.object({
  id: z.number().int(),
  name: z.string().optional(),
  startTs: z.number(),
  lastSeen: z.number(),
});

const serversSchema = z.object({
  updatedAt: z.number().optional(),
  type: z.string(),
  types: z.array(
    z.object({ id: z.string(), name: z.string(), count: z.number() }),
  ),
  regions: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        count: z.number(),
        nextScheduledTs: z.number().nullish(),
      }),
    )
    .default([]),
  region: z.object({
    id: z.string(),
    name: z.string(),
    fetchedAt: z.number().nullish(),
    unavailable: z.boolean().default(false),
    nextScheduledTs: z.number().nullish(),
    closed: z.array(closedServer).optional(),
  }),
  servers: z.array(server),
  total: z.number().optional(),
  pages: z.number().optional(),
  maintenance: z
    .object({
      active: z.boolean(),
      since: z.number().nullish(),
      endedAt: z.number().nullish(),
      notice: z.string().nullish(),
    })
    .optional(),
});

export type ServersAnswer = z.infer<typeof serversSchema>;
export type ListedServer = z.infer<typeof server>;
export type ClosedServer = z.infer<typeof closedServer>;

/** The answer did not match what the bot reads: MetaForge changed something. */
export class MetaForgeChanged extends Error {}

export interface MetaForgeOptions {
  fetch: Fetch;
  key?: string | undefined;
  /** Milliseconds between requests; 6 s keeps under 10 a minute. 0 in tests. */
  gapMs?: number;
  now?: () => number;
  /** Counts each request, for /status and the dashboard. */
  count?: () => void;
  /** After each answer that worked. */
  onSuccess?: (at: number) => void;
}

/** MetaForge's client. One is shared by both Rob Run sources. */
export class MetaForge {
  private readonly options: MetaForgeOptions;
  private readonly pacer: Pacer;
  /** After a 429: no request until then. */
  private blockedUntil = 0;
  /** Counts requests made, for the doctor and tests. */
  requests = 0;
  /** When the last request worked, for the dashboard's Connections. */
  lastSuccessAt: number | undefined;

  constructor(options: MetaForgeOptions) {
    this.options = options;
    this.pacer = new Pacer(
      options.gapMs ?? Math.ceil(60_000 / METAFORGE_PER_MINUTE),
    );
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  get hasKey(): boolean {
    return Boolean(this.options.key);
  }

  /** How long to wait after a 429, or 0. */
  waitMs(): number {
    return Math.max(0, this.blockedUntil - this.now());
  }

  /** One page of a region's servers of one type, newest first. */
  async servers(input: {
    region: Region;
    type: string;
    page?: number;
    q?: string;
  }): Promise<ServersAnswer> {
    const wait = this.waitMs();
    if (wait > 0)
      throw new HttpError('MetaForge asked us to slow down', {
        status: 429,
        retryAfterMs: wait,
      });
    await this.pacer.wait();
    this.requests++;
    this.options.count?.();
    const params = {
      region: input.region,
      type: input.type,
      ...(input.q === undefined
        ? { sort: 'age', desc: '0', page: String(input.page ?? 1) }
        : { q: input.q }),
    };
    let raw: unknown;
    try {
      raw = await requestJson<unknown>(
        this.options.fetch,
        METAFORGE_NAME,
        `${METAFORGE_BASE}/servers?${query(params)}`,
        this.options.key ? { headers: { 'X-API-Key': this.options.key } } : {},
      );
    } catch (error) {
      if (error instanceof HttpError && error.status === 429)
        this.blockedUntil = this.now() + (error.retryAfterMs ?? 60_000);
      throw error;
    }
    const parsed = serversSchema.safeParse(raw);
    if (!parsed.success)
      throw new MetaForgeChanged(
        `MetaForge's server list changed shape: ${parsed.error.issues
          .slice(0, 3)
          .map(
            (issue) => `${issue.path.join('.') || 'answer'} ${issue.message}`,
          )
          .join('; ')}`,
      );
    this.lastSuccessAt = this.now();
    this.options.onSuccess?.(this.lastSuccessAt);
    return parsed.data;
  }
}

/** What the game shows ("US-0 6330") from the API's region. */
export function regionLabel(region: string): string {
  return region === 'na' ? 'US' : region === 'eu' ? 'EU' : region.toUpperCase();
}

/** "US 6330" */
export function serverLabel(region: string, id: number): string {
  return `${regionLabel(region)} ${id}`;
}

/**
 * The server ID as people type it: "US-0 6330", "us-0 6330", "eu-0 5450",
 * "NA 6330" or just "6330". In the game US is "na" in the API.
 */
export function parseServerId(
  input: string,
): { region?: Region; id: number } | undefined {
  const match = /^\s*(?:(us|na|eu)(?:\s*-\s*\d+)?[\s:#-]*)?(\d{1,6})\s*$/i.exec(
    input,
  );
  if (!match?.[2]) return undefined;
  const prefix = match[1]?.toLowerCase();
  const id = Number(match[2]);
  if (!prefix) return { id };
  return { region: prefix === 'eu' ? 'eu' : 'na', id };
}
