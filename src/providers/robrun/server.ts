import * as z from 'zod';
import { HOUR, MINUTE } from '../../core/clock.js';
import {
  parseServerExternalId,
  type ServerKey,
  serverTitle,
} from '../../core/robrun.js';
import type { Store } from '../../db/store.js';
import { HttpError } from '../http.js';
import type {
  Audience,
  CardData,
  CheckResult,
  Ctx,
  Event,
  FoundItem,
  Person,
  Provider,
  Source,
  SourceResult,
} from '../types.js';
import {
  METAFORGE_LINK,
  METAFORGE_NAME,
  MetaForgeChanged,
  serverLabel,
} from './api.js';
import {
  discordTime,
  EARLY_MS,
  getLatest,
  knownTypes,
  OVERDUE_MS,
  REMINDERS,
  reminderLabel,
  SERVER_ID,
  serverOptions,
  timeLeft,
  typeName,
  wipeAt,
} from './model.js';
import { ACCENTS, type RobRunOptions } from './openings.js';

// One followed Rob Run server (PLAN-ROBRUN.md sections 2 and 4), keyed by
// region, type, ID and start time: IDs are reused. Its wipe time comes from
// the key, so reminders go out even when MetaForge is down (the engine posts
// them from the saved schedule). MetaForge is asked every 10 minutes, and
// every 3 from 15 minutes before the wipe, whether the server is still
// listed. Nothing short of the wipe time passing and MetaForge saying it
// closed (or two checks in a row without it) counts as a wipe: an
// unavailable region, a failed request or an empty list never does.

export const SERVER_CHECK_MS = 3 * MINUTE;
const LOOKUP_MS = 10 * MINUTE;
const CLOSE_LOOKUP_MS = 3 * MINUTE - 15_000;
/** Watched this close to the wipe, MetaForge is asked every 3 minutes. */
const NEAR_WIPE_MS = 15 * MINUTE;
/** Gone from this many checks in a row, past the wipe time: wiped. */
const WIPED_CHECKS = 2;
/** Gone from this many checks in a row, well before the wipe: closed early. */
const EARLY_CHECKS = 3;
/** The follow ends this long after the wipe, whatever MetaForge says. */
const GIVE_UP_MS = 6 * HOUR;
/** A reminder this late says the real time left. */
const LATE_MS = 5 * MINUTE;

interface ServerState {
  /** The last lookup that got an answer. */
  lookedAt?: number;
  /** The last lookup failed: try again at every check. */
  failing?: boolean;
  /** Lookups in a row, with the region available, that didn't find it. */
  missing?: number;
  /** The last time MetaForge listed it. */
  listedAt?: number;
  /** A wipe or early close was found: the follow ends at the next check. */
  done?: number;
  /** The first check is done, so the reminders are saved. */
  started?: boolean;
}

export function createServerProvider(options: RobRunOptions): Provider {
  const { store, client } = options;

  const checkOne = async (
    source: Source,
    key: ServerKey,
    now: number,
  ): Promise<SourceResult> => {
    const state = (source.checkState ?? {}) as ServerState;
    const wipe = wipeAt(key.startTs, options.cycleHours);
    const name = source.title.replace(/^(US|EU) \d+ /, '') || source.title;
    const base = {
      ...key,
      name,
      wipeAt: wipe,
    };
    // Wiped, closed early, or long past the wipe: finished.
    if (state.done !== undefined || now >= wipe + GIVE_UP_MS) {
      store.endFollows(source.id, now);
      return { sourceId: source.id, ok: true, items: [], checkState: state };
    }
    const reminders: FoundItem[] = REMINDERS.map((minutes) => ({
      kind: 'reminder',
      externalId: String(minutes),
      title: `Wipes in ${reminderLabel(minutes)}: ${source.title}`,
      url: METAFORGE_LINK,
      publishedAt: wipe - minutes * MINUTE,
      details: { ...base, minutes },
    }));
    const overdue = (listedAt: number | undefined): FoundItem => ({
      kind: 'overdue',
      externalId: 'overdue',
      title: `Should have wiped: ${source.title}`,
      url: METAFORGE_LINK,
      publishedAt: Math.max(wipe, listedAt ?? 0) + OVERDUE_MS,
      details: { ...base, nextDaily: nextDaily(store, key) },
    });

    const lookupDue =
      state.failing === true ||
      state.lookedAt === undefined ||
      now - state.lookedAt >= LOOKUP_MS ||
      (now >= wipe - NEAR_WIPE_MS && now - state.lookedAt >= CLOSE_LOOKUP_MS);
    if (!lookupDue)
      return {
        sourceId: source.id,
        ok: true,
        items: [...reminders, overdue(state.listedAt)],
        checkState: { ...state, started: true },
      };

    let answer;
    try {
      answer = await client.servers({
        region: key.region,
        type: key.type,
        q: String(key.id),
      });
    } catch (error) {
      // The first check saves the reminders even without MetaForge, so
      // they go out on time from the saved schedule.
      if (state.started !== true)
        return {
          sourceId: source.id,
          ok: true,
          items: [...reminders, overdue(state.listedAt)],
          checkState: { ...state, started: true, failing: true },
        };
      return failure(source, { ...state, failing: true }, error, client);
    }
    const listed = answer.servers.find(
      (server) => server.id === key.id && server.startTs === key.startTs,
    );
    const closed = answer.region.closed?.find(
      (server) => server.id === key.id && server.startTs === key.startTs,
    );
    const regionCount =
      answer.regions.find((region) => region.id === key.region)?.count ??
      answer.total ??
      0;
    const usable =
      !answer.region.unavailable &&
      answer.maintenance?.active !== true &&
      // An empty region is never proof: MetaForge may have lost it.
      (listed !== undefined || closed !== undefined || regionCount > 0);
    const gone = usable && listed === undefined;
    const next: ServerState = {
      started: true,
      lookedAt: now,
      missing: gone ? (state.missing ?? 0) + 1 : 0,
      ...(listed
        ? { listedAt: now }
        : state.listedAt === undefined
          ? {}
          : { listedAt: state.listedAt }),
    };
    const items: FoundItem[] = [...reminders];
    const ending = {
      ...base,
      nextDaily: answer.region.nextScheduledTs ?? nextDaily(store, key),
      ...(closed ? { lastSeen: closed.lastSeen } : {}),
    };
    if (
      now >= wipe &&
      gone &&
      (closed !== undefined || (next.missing ?? 0) >= WIPED_CHECKS)
    ) {
      items.push({
        kind: 'wiped',
        externalId: 'wiped',
        title: `Wiped: ${source.title}`,
        url: METAFORGE_LINK,
        publishedAt: now,
        details: ending,
      });
      next.done = now;
    } else if (now < wipe - EARLY_MS && (next.missing ?? 0) >= EARLY_CHECKS) {
      items.push({
        kind: 'closed-early',
        externalId: 'closed-early',
        title: `Closed early: ${source.title}`,
        url: METAFORGE_LINK,
        publishedAt: now,
        details: ending,
      });
      next.done = now;
    } else {
      items.push(overdue(next.listedAt));
    }
    return {
      sourceId: source.id,
      ok: true,
      items,
      checkState: next,
      ...(listed && listed.name !== name
        ? { title: serverTitle(key, listed.name) }
        : {}),
    };
  };

  return {
    id: SERVER_ID,
    label: 'Rob Run followed servers',
    category: 'games',
    mode: 'schedule',
    filters: z.object({}),
    jitter: 0.05,

    // Followed from /robrun server and "This is my server", never /follow.
    resolve: () => Promise.resolve([]),

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const results: SourceResult[] = [];
      for (const source of sources) {
        const key = parseServerExternalId(source.externalId);
        if (!key) {
          results.push({
            sourceId: source.id,
            ok: false,
            error: `Not a Rob Run server: ${source.externalId}`,
            scope: 'source',
          });
          continue;
        }
        results.push(await checkOne(source, key, ctx.now()));
      }
      return { results };
    },

    intervalMs: () => SERVER_CHECK_MS,

    audience(
      event: Event,
      _follow: { id: number },
      people: readonly Person[],
      now: number,
    ): Audience {
      const details = event.details;
      const wipe = num(details.wipeAt) ?? event.publishedAt;
      if (event.kind === 'reminder') {
        const minutes = num(details.minutes) ?? 0;
        if (now >= wipe) return { none: 'the server’s wipe time has passed' };
        const chosen = people.filter((person) => {
          const own = serverOptions.parse(person.options).reminders;
          if (!own.includes(minutes)) return false;
          // After downtime, only the most recent reminder each person wants.
          return !own.some(
            (other) => other < minutes && wipe - other * MINUTE <= now,
          );
        });
        if (chosen.length === 0)
          return {
            none: `nobody on it wants the ${reminderLabel(minutes)} reminder now`,
          };
        return {
          users: chosen.map((person) => person.userId),
          ...(now - event.publishedAt > LATE_MS
            ? { details: { leftMs: wipe - now } }
            : {}),
        };
      }
      const chosen = people.filter(
        (person) => serverOptions.parse(person.options).wiped,
      );
      return chosen.length > 0
        ? { users: chosen.map((person) => person.userId) }
        : { none: 'nobody on it has My server wiped on' };
    },

    card(event: Event): CardData {
      return serverCard(store, event);
    },
  };
}

/** The alert for a followed server: a reminder, the wipe, or a close. */
export function serverCard(store: Store, event: Event): CardData {
  const details = event.details;
  const region = str(details.region);
  const type = str(details.type);
  const known = knownTypes(store).find((entry) => entry.id === type);
  const typeLabel = typeName(type, known?.apiName);
  const where = serverLabel(region, num(details.id) ?? 0);
  const name = str(details.name) || event.title;
  const next = num(details.nextDaily);
  const nextText = next
    ? `. Next daily server opens ${discordTime(next, 'R')}`
    : '';
  const common = {
    name: where,
    title: name,
    subtitle: where,
    facts: [typeLabel],
    link: METAFORGE_LINK,
    linkLabel: `Data: ${METAFORGE_NAME}`,
    creditLink: true as const,
    plain: true as const,
    icon: 'robrun' as const,
    accent: ACCENTS.wipe ?? '#FF5A3C',
    hidePing: true as const,
    row: { title: `${where} ${name}`, detail: typeLabel },
  };
  const pickNext = [
    { id: `rr:next:${event.id}`, label: 'Pick my next server' },
  ];
  switch (event.kind) {
    case 'reminder': {
      const minutes = num(details.minutes) ?? 60;
      const leftMs = num(details.leftMs);
      const left =
        leftMs === undefined ? reminderLabel(minutes) : timeLeft(leftMs);
      return {
        ...common,
        label: `Wipes in ${left}`,
        text: `Your server wipes in ${left}: ${where} ${name}`,
        actions: [{ id: `rr:rem:${event.id}`, label: 'Change reminders' }],
      };
    }
    case 'wiped':
      return {
        ...common,
        label: 'Server wiped',
        text: `Your server wiped: ${where} ${name}${nextText}`,
        actions: pickNext,
      };
    case 'closed-early':
      return {
        ...common,
        label: 'Closed early',
        text: `Your server closed early: ${where} ${name}${nextText}`,
        actions: pickNext,
      };
    default:
      return {
        ...common,
        label: 'Should have wiped',
        text: `Your server should have wiped by now: ${where} ${name} (MetaForge can’t confirm it)`,
        actions: pickNext,
      };
  }
}

/** The daily server's time from what the openings saved. */
function nextDaily(store: Store, key: ServerKey): number | null {
  return getLatest(store, key.region, key.type)?.nextScheduledTs ?? null;
}

function failure(
  source: Source,
  checkState: ServerState,
  error: unknown,
  client: RobRunOptions['client'],
): SourceResult {
  const limited = error instanceof HttpError && error.status === 429;
  return {
    sourceId: source.id,
    ok: false,
    error: limited
      ? 'MetaForge asked us to slow down'
      : error instanceof MetaForgeChanged
        ? error.message
        : `MetaForge can't be read: ${error instanceof Error ? error.message : String(error)}`,
    ...(limited ? { retryAfterMs: error.retryAfterMs ?? client.waitMs() } : {}),
    scope: 'service',
    checkState,
  };
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
