import * as z from 'zod';
import { HOUR, MINUTE, utcDay } from '../../core/clock.js';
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
  type ListedServer,
  METAFORGE_LINK,
  METAFORGE_NAME,
  type MetaForge,
  MetaForgeChanged,
  type Region,
  regionLabel,
  REGIONS,
  serverLabel,
  type ServersAnswer,
} from './api.js';
import {
  CATCH_UP_MS,
  cycleMs,
  DAILY_WATCH_MS,
  discordTime,
  DOWNTIME_MS,
  knownTypes,
  learnTypes,
  MAINTENANCE_SOURCE,
  OPEN_ALERT_MS,
  openingOptions,
  OPENINGS_ID,
  regionName,
  type SavedMaintenance,
  saveLatest,
  SETTINGS,
  SOON_MS,
  typeName,
  wipeAt,
} from './model.js';

// New Rob Run servers (PLAN-ROBRUN.md sections 2 and 4): one source per
// region and type that somebody wants, plus one for maintenance. Each check
// reads the newest page of that region and type; the engine keeps what is
// new. Everyone on a follow has their own settings, and audience() picks
// whose match each opening: one message, pinging only them.

export const CHECK_MS = 3 * MINUTE;
/** When MetaForge's data hasn't moved for 3 checks. */
export const SLOW_CHECK_MS = 5 * MINUTE;
const FROZEN_CHECKS = 3;
/** Pages read when everything on the first one is new: at most this many. */
const MAX_PAGES = 4;
/** Servers /robrun next keeps per region and type. */
const SAVED_NEWEST = 5;
/** Cinematic's label colours: Fresh Fish teal, Seasoned amber, wipes red. */
export const ACCENTS: Record<string, string> = {
  'first-timers': '#4FE0C4',
  veterans: '#FFB65C',
  wipe: '#FF5A3C',
};
const TEXT_LIMIT = 100;

export interface RobRunOptions {
  store: Store;
  client: MetaForge;
  cycleHours: number;
}

interface OpeningsState {
  /** Servers ("id:startTs") on the pages read last time. */
  known?: string[];
  /** The oldest start time on the first page last time. */
  horizon?: number;
  /** The last check that worked with the region available. */
  checkedAt?: number;
  /** The daily server's time at the last check. */
  next?: number;
  /** Daily servers whose time passed and that haven't been seen open yet. */
  watch?: number[];
  fetchedAt?: number;
  /** Checks in a row with the same fetchedAt. */
  frozen?: number;
}

interface MaintenanceState {
  /** When maintenance was first seen, if MetaForge gives no start time. */
  seenSince?: number;
}

/** "na:first-timers" */
export function parseOpeningsId(
  externalId: string,
): { region: Region; type: string } | undefined {
  const match = /^(na|eu):([a-z0-9-]+)$/.exec(externalId);
  if (!match?.[1] || !match[2]) return undefined;
  return { region: match[1] as Region, type: match[2] };
}

export function createOpeningsProvider(options: RobRunOptions): Provider {
  const { store, client } = options;
  /** MetaForge's data stopped moving: check every 5 minutes until it does. */
  let slow = false;
  /** The last answer, for the maintenance source. */
  let lastAnswer: { at: number; answer: ServersAnswer } | undefined;

  const label = (region: string, type: string): string => {
    const known = knownTypes(store).find((entry) => entry.id === type);
    return `${regionLabel(region)} ${typeName(type, known?.apiName)}`;
  };

  /** Whether anyone on a source has an option on, such as Opening soon. */
  const wanted = (sourceId: number, key: 'soon'): boolean =>
    store
      .followsOf(sourceId)
      .some((follow) =>
        store
          .subscribers(follow.id)
          .some((subscriber) => subscriber.options[key] === true),
      );

  /**
   * Parts of the answer the bot relies on but MetaForge doesn't document.
   * The owner hears once when one goes missing, and again only if it comes
   * back and goes missing again.
   */
  const missingParts = (answer: ServersAnswer): string[] => {
    const told = store.getSettingJson<string[]>(SETTINGS.missing) ?? [];
    const missing = [
      answer.region.closed ? undefined : 'closed',
      answer.maintenance ? undefined : 'maintenance',
    ].filter((part) => part !== undefined);
    const fresh = missing.filter((part) => !told.includes(part));
    if (fresh.length > 0 || told.some((part) => !missing.includes(part)))
      store.setSettingJson(SETTINGS.missing, missing);
    return fresh;
  };

  const notes = (answer: ServersAnswer): { key: string; text: string }[] => {
    const found: { key: string; text: string }[] = [];
    for (const type of learnTypes(store, answer.types))
      found.push({
        key: `type-${type.id}`,
        text: `🆕 MetaForge lists a new Rob Run server type: **${typeName(type.id, type.apiName)}** (${type.id}). It is switched off for everyone; people can turn it on in /robrun alerts.`,
      });
    for (const part of missingParts(answer))
      found.push({
        key: `missing-${part}`,
        text:
          part === 'closed'
            ? '⚠️ MetaForge stopped listing closed Rob Run servers. A followed server now counts as wiped when it is past its wipe time and missing from two checks in a row.'
            : '⚠️ MetaForge stopped saying whether Rob Run is in maintenance, so maintenance alerts are off until it does.',
      });
    const cycle = cycleNote(answer);
    if (cycle) found.push(cycle);
    return found;
  };

  /** Whether servers live as long as ROBRUN_CYCLE_HOURS says (PLAN-ROBRUN.md section 6). */
  const cycleNote = (
    answer: ServersAnswer,
  ): { key: string; text: string } | undefined => {
    const lives = (answer.region.closed ?? [])
      .map((closed) => closed.lastSeen - closed.startTs)
      .filter((ms) => ms > 24 * HOUR)
      .sort((a, b) => a - b);
    if (lives.length < 5) return undefined;
    const middle = Math.floor(lives.length / 2);
    const median =
      lives.length % 2 === 1
        ? (lives[middle] ?? 0)
        : ((lives[middle - 1] ?? 0) + (lives[middle] ?? 0)) / 2;
    if (Math.abs(median - cycleMs(options.cycleHours)) <= HOUR)
      return undefined;
    const hours = Math.round((median / HOUR) * 10) / 10;
    return {
      key: `cycle-${Math.round(hours)}`,
      text: `⚠️ Rob Run servers are closing after about ${hours} hours, but ROBRUN_CYCLE_HOURS is ${options.cycleHours}. Wipe times and reminders use ${options.cycleHours} until you change it in .env (docs/SETUP.md, section 18).`,
    };
  };

  const checkOne = async (
    source: Source,
    region: Region,
    type: string,
    now: number,
  ): Promise<{
    result: SourceResult;
    notes: { key: string; text: string }[];
  }> => {
    const state = (source.checkState ?? {}) as OpeningsState;
    const first = await client.servers({ region, type });
    lastAnswer = { at: now, answer: first };
    const found = notes(first);
    const watch = new Set(state.watch ?? []);
    if (state.next !== undefined && state.next <= now) watch.add(state.next);
    const next = first.region.nextScheduledTs ?? undefined;
    saveLatest(store, {
      region,
      type,
      at: now,
      fetchedAt: first.region.fetchedAt ?? null,
      nextScheduledTs: next ?? null,
      unavailable: first.region.unavailable,
      newest: first.servers.slice(0, SAVED_NEWEST).map(savedServer),
    });
    if (first.region.unavailable) {
      // Not proof of anything: wait, and don't count it as a check that worked.
      return {
        result: {
          sourceId: source.id,
          ok: true,
          items: [],
          checkState: {
            ...state,
            watch: [...watch],
            ...(next === undefined ? {} : { next }),
          },
        },
        notes: found,
      };
    }

    const seed = state.known === undefined;
    const servers = [...first.servers];
    const known = new Set(state.known ?? []);
    // Everything on the page is new: read on until a known server appears.
    for (
      let page = 2;
      !seed &&
      page <= Math.min(first.pages ?? 1, MAX_PAGES) &&
      servers.length > 0 &&
      servers.every((server) => !known.has(serverKey(server)));
      page++
    ) {
      const more = await client.servers({ region, type, page });
      servers.push(...more.servers);
    }

    const catchUp =
      !seed &&
      state.checkedAt !== undefined &&
      now - state.checkedAt > DOWNTIME_MS;
    const latestDaily = servers
      .filter((server) => server.scheduled)
      .reduce<ListedServer | undefined>(
        (newest, server) =>
          !newest || server.startTs > newest.startTs ? server : newest,
        undefined,
      );
    const items: FoundItem[] = servers.map((server) => ({
      kind: 'opening',
      externalId: serverKey(server),
      title: `${serverLabel(region, server.id)} ${server.name}`,
      url: METAFORGE_LINK,
      publishedAt: server.startTs,
      details: {
        region,
        type,
        id: server.id,
        name: server.name,
        startTs: server.startTs,
        wipeAt: wipeAt(server.startTs, options.cycleHours),
        scheduled: server.scheduled,
        foundAt: now,
        ...(catchUp ? { catchUp: true } : {}),
        ...(server === latestDaily ? { latestDaily: true } : {}),
        // Older than the first page went last time: it moved up when
        // others closed, it didn't just open.
        ...(state.horizon !== undefined && server.startTs < state.horizon
          ? { movedUp: true }
          : {}),
      },
    }));

    // The daily server: "Opening soon" once, then watched for 90 minutes.
    if (
      next !== undefined &&
      now >= next - SOON_MS &&
      now < next &&
      wanted(source.id, 'soon')
    )
      items.push({
        kind: 'soon',
        externalId: openingDay(next),
        title: `${label(region, type)} daily server opens soon`,
        url: METAFORGE_LINK,
        publishedAt: now,
        details: { region, type, opensAt: next },
      });
    for (const at of [...watch]) {
      const opened = servers.some(
        (server) =>
          server.scheduled &&
          server.startTs >= at - 10 * MINUTE &&
          server.startTs <= at + DAILY_WATCH_MS,
      );
      if (opened) watch.delete(at);
      else if (now > at + DAILY_WATCH_MS) {
        watch.delete(at);
        if (!seed)
          items.push({
            kind: 'daily-missing',
            externalId: openingDay(at),
            title: `No ${label(region, type)} daily server`,
            url: METAFORGE_LINK,
            publishedAt: now,
            details: { region, type, expectedAt: at },
          });
      }
    }

    const fetchedAt = first.region.fetchedAt ?? undefined;
    const frozen =
      fetchedAt !== undefined && fetchedAt === state.fetchedAt
        ? (state.frozen ?? 0) + 1
        : 0;
    const checkState: OpeningsState = {
      known: servers.map(serverKey),
      ...(first.servers.length > 0
        ? {
            horizon: Math.min(...first.servers.map((server) => server.startTs)),
          }
        : {}),
      checkedAt: now,
      ...(next === undefined ? {} : { next }),
      watch: [...watch],
      ...(fetchedAt === undefined ? {} : { fetchedAt }),
      frozen,
    };
    // On time for "opening soon", and a minute after each daily server
    // is due: MetaForge's next daily time moves on as soon as it opens.
    const soonAt =
      next !== undefined && wanted(source.id, 'soon') ? [next - SOON_MS] : [];
    const openAt = [...(next === undefined ? [] : [next]), ...watch].map(
      (at) => at + MINUTE,
    );
    const moments = [...soonAt, ...openAt].filter((at) => at > now);
    return {
      result: {
        sourceId: source.id,
        ok: true,
        items,
        checkState,
        title: `${label(region, type)} openings`,
        link: METAFORGE_LINK,
        ...(moments.length > 0 ? { checkAgainAt: Math.min(...moments) } : {}),
      },
      notes: found,
    };
  };

  const checkMaintenance = async (
    source: Source,
    now: number,
  ): Promise<{
    result: SourceResult;
    notes: { key: string; text: string }[];
  }> => {
    const state = (source.checkState ?? {}) as MaintenanceState;
    let answer =
      lastAnswer && now - lastAnswer.at < CHECK_MS
        ? lastAnswer.answer
        : undefined;
    let found: { key: string; text: string }[] = [];
    if (!answer) {
      const type = knownTypes(store)[0]?.id ?? 'first-timers';
      answer = await client.servers({ region: 'na', type });
      lastAnswer = { at: now, answer };
      found = notes(answer);
    }
    const maintenance = answer.maintenance;
    if (!maintenance)
      return {
        result: { sourceId: source.id, ok: true, items: [], checkState: state },
        notes: found,
      };
    const since = maintenance.active
      ? (maintenance.since ?? state.seenSince ?? now)
      : undefined;
    const saved: SavedMaintenance = {
      active: maintenance.active,
      since: since ?? maintenance.since ?? null,
      endedAt: maintenance.endedAt ?? null,
      notice: maintenance.notice ?? null,
      at: now,
    };
    store.setSettingJson(SETTINGS.maintenance, saved);
    const items: FoundItem[] = [];
    if (since !== undefined)
      items.push({
        kind: 'maintenance',
        externalId: `start:${since}`,
        title: 'Rob Run maintenance has started',
        url: METAFORGE_LINK,
        publishedAt: since,
        details: { started: true, notice: maintenance.notice ?? null },
      });
    else if (maintenance.endedAt)
      items.push({
        kind: 'maintenance',
        externalId: `end:${maintenance.endedAt}`,
        title: 'Rob Run maintenance is over',
        url: METAFORGE_LINK,
        publishedAt: maintenance.endedAt,
        details: { started: false, notice: maintenance.notice ?? null },
      });
    return {
      result: {
        sourceId: source.id,
        ok: true,
        items,
        checkState: since === undefined ? {} : { seenSince: since },
        title: 'Rob Run maintenance',
        link: METAFORGE_LINK,
      },
      notes: found,
    };
  };

  return {
    id: OPENINGS_ID,
    label: 'Rob Run openings',
    category: 'games',
    mode: 'poll',
    filters: z.object({}),
    jitter: 0.05,

    // Followed from /robrun alerts, never /follow.
    resolve: () => Promise.resolve([]),

    async check(sources: Source[], ctx: Ctx): Promise<CheckResult> {
      const results: SourceResult[] = [];
      const found: { key: string; text: string }[] = [];
      // The regions and types first, so maintenance can reuse an answer.
      const ordered = [...sources].sort(
        (a, b) =>
          Number(a.externalId === MAINTENANCE_SOURCE) -
          Number(b.externalId === MAINTENANCE_SOURCE),
      );
      for (const source of ordered) {
        const now = ctx.now();
        const what =
          source.externalId === MAINTENANCE_SOURCE
            ? undefined
            : parseOpeningsId(source.externalId);
        if (source.externalId !== MAINTENANCE_SOURCE && !what) {
          results.push({
            sourceId: source.id,
            ok: false,
            error: `Not a Rob Run region and type: ${source.externalId}`,
            scope: 'source',
          });
          continue;
        }
        try {
          const done = what
            ? await checkOne(source, what.region, what.type, now)
            : await checkMaintenance(source, now);
          results.push(done.result);
          found.push(...done.notes);
        } catch (error) {
          results.push(failure(source, error, client));
          if (error instanceof MetaForgeChanged)
            found.push({
              key: 'changed',
              text: `⚠️ ${error.message}. Rob Run alerts stop until the bot is updated.`,
            });
        }
      }
      slow = results.some(
        (result) =>
          result.ok &&
          ((result.checkState as OpeningsState | undefined)?.frozen ?? 0) >=
            FROZEN_CHECKS,
      );
      const unique = [
        ...new Map(found.map((note) => [note.key, note])).values(),
      ];
      return {
        results,
        ...(unique.length > 0
          ? {
              warning: {
                key: unique.map((note) => note.key).join('+'),
                text: unique.map((note) => note.text).join('\n\n'),
              },
            }
          : {}),
      };
    },

    intervalMs: () => (slow ? SLOW_CHECK_MS : CHECK_MS),

    accepts(event: Event): string | undefined {
      if (event.kind !== 'opening') return undefined;
      const details = event.details;
      const foundAt = num(details.foundAt) ?? event.publishedAt;
      const age = foundAt - event.publishedAt;
      if (details.catchUp === true) {
        if (
          details.latestDaily === true &&
          details.scheduled === true &&
          age <= CATCH_UP_MS
        )
          return undefined;
        return 'opened while the bot or MetaForge was down: after downtime only the latest daily server posts';
      }
      if (details.movedUp === true)
        return 'an older server that moved up MetaForge’s list, not a new one';
      if (age > OPEN_ALERT_MS)
        return 'MetaForge listed it more than 2 hours after it opened';
      return undefined;
    },

    audience(
      event: Event,
      follow: { id: number },
      people: readonly Person[],
    ): Audience {
      const details = event.details;
      const what = `${regionLabel(str(details.region))} ${typeName(str(details.type))}`;
      switch (event.kind) {
        case 'opening': {
          const chosen = people.filter((person) => {
            const own = openingOptions.parse(person.options);
            if (!own.open) return false;
            if (details.scheduled === true) return true;
            if (!own.every) return false;
            return (
              person.lastAlertAt === undefined ||
              event.publishedAt - person.lastAlertAt >=
                own.limitMinutes * MINUTE
            );
          });
          if (chosen.length === 0)
            return {
              none:
                details.scheduled === true
                  ? `nobody on ${what} has Fresh server open on`
                  : `not a daily server, and nobody on ${what} wants every new server, or their limit hasn't passed`,
            };
          const forEvery = chosen.some(
            (person) => openingOptions.parse(person.options).every,
          );
          const more = forEvery ? moreSince(store, event, follow.id) : 0;
          return {
            users: chosen.map((person) => person.userId),
            ...(more > 0 ? { details: { more } } : {}),
          };
        }
        case 'soon': {
          const chosen = people.filter(
            (person) => openingOptions.parse(person.options).soon,
          );
          return chosen.length > 0
            ? { users: chosen.map((person) => person.userId) }
            : { none: `nobody on ${what} has Opening soon on` };
        }
        case 'daily-missing':
          return {
            none: `no ${what} daily server opened within 90 minutes of ${clock(num(details.expectedAt) ?? event.publishedAt)}`,
          };
        default:
          return { users: people.map((person) => person.userId) };
      }
    },

    card(event: Event): CardData {
      return openingsCard(store, event);
    },
  };
}

/** The alert for an opening, opening soon, or maintenance. */
export function openingsCard(store: Store, event: Event): CardData {
  const details = event.details;
  const region = str(details.region);
  const type = str(details.type);
  const known = knownTypes(store).find((entry) => entry.id === type);
  const typeLabel = typeName(type, known?.apiName);
  const credit = {
    link: METAFORGE_LINK,
    linkLabel: `Data: ${METAFORGE_NAME}`,
    creditLink: true as const,
    plain: true as const,
    icon: 'robrun' as const,
  };
  switch (event.kind) {
    case 'opening': {
      const id = num(details.id) ?? 0;
      const name = str(details.name) || event.title;
      const where = serverLabel(region, id);
      const more = num(details.more) ?? 0;
      const wipes = `Wipes ${discordTime(num(details.wipeAt) ?? event.publishedAt, 'F')}`;
      const head = `${typeLabel} server open: ${where} ${name}`;
      const long = `${head}${more > 0 ? ` (+${more} more since the last alert)` : ''}. ${wipes}`;
      const text =
        long.length <= TEXT_LIMIT
          ? long
          : `${head}${more > 0 ? ` (+${more} more)` : ''}. ${wipes}`;
      return {
        ...credit,
        label: `${typeLabel} server open`,
        name: where,
        title: name,
        subtitle: where,
        facts: [
          more > 0
            ? `+${more} more ${more === 1 ? 'server' : 'servers'}`
            : details.scheduled === true
              ? 'Daily server'
              : 'New server',
        ],
        text,
        ...(ACCENTS[type] ? { accent: ACCENTS[type] } : {}),
        actions: [{ id: `rr:mine:${event.id}`, label: 'This is my server' }],
        pingLabel: 'Ping me for these',
        row: { title: `${where} ${name}`, detail: typeLabel },
      };
    }
    case 'soon': {
      const opensAt = num(details.opensAt) ?? event.publishedAt;
      return {
        ...credit,
        label: 'Opening soon',
        name: regionName(region),
        title: `${typeLabel} daily server`,
        subtitle: regionName(region),
        facts: ['Opens in 15 min'],
        text: `${regionLabel(region)} ${typeLabel} daily server opens ${discordTime(opensAt, 'R')}`,
        ...(ACCENTS[type] ? { accent: ACCENTS[type] } : {}),
        pingLabel: 'Ping me for these',
      };
    }
    case 'maintenance': {
      const started = details.started === true;
      const notice = str(details.notice);
      return {
        ...credit,
        label: 'Rob Run',
        name: 'Rob Run',
        title: started ? 'Maintenance started' : 'Maintenance is over',
        ...(notice ? { subtitle: notice } : {}),
        facts: [],
        text: started
          ? 'Rob Run maintenance has started'
          : 'Rob Run maintenance is over',
      };
    }
    default:
      return {
        ...credit,
        label: 'No daily server',
        name: `${regionLabel(region)} ${typeLabel}`,
        title: event.title,
        facts: [],
      };
  }
}

/**
 * Openings on this source since the follow's last message that weren't
 * posted, for "+3 more since the last alert".
 */
function moreSince(store: Store, event: Event, followId: number): number {
  const last = store.lastPostedEvent(followId);
  const follow = store.getFollow(followId);
  const since = last?.publishedAt ?? follow?.createdAt ?? event.publishedAt;
  const source = store.getEvent(event.id)?.sourceId;
  if (source === undefined) return 0;
  return store
    .eventsSince(source, 'opening', since, 500)
    .filter(
      (other) =>
        other.id !== event.id &&
        other.id !== last?.id &&
        !other.baseline &&
        other.publishedAt <= event.publishedAt &&
        other.createdAt - other.publishedAt <= OPEN_ALERT_MS &&
        other.details.movedUp !== true,
    ).length;
}

function failure(
  source: Source,
  error: unknown,
  client: MetaForge,
): SourceResult {
  if (error instanceof HttpError && error.status === 429)
    return {
      sourceId: source.id,
      ok: false,
      error: 'MetaForge asked us to slow down',
      retryAfterMs: error.retryAfterMs ?? client.waitMs(),
      scope: 'service',
    };
  return {
    sourceId: source.id,
    ok: false,
    error:
      error instanceof MetaForgeChanged
        ? error.message
        : `MetaForge can't be read: ${error instanceof Error ? error.message : String(error)}`,
    scope: 'service',
    checkState: source.checkState,
  };
}

export function serverKey(server: { id: number; startTs: number }): string {
  return `${server.id}:${server.startTs}`;
}

function savedServer(server: ListedServer) {
  return {
    id: server.id,
    name: server.name,
    startTs: server.startTs,
    scheduled: server.scheduled,
  };
}

/**
 * One daily opening, whichever day its time falls on in UTC: the US server
 * at 01:00 and Europe's at 17:00 each get one key, even if the time moves.
 */
function openingDay(at: number): string {
  return utcDay(at + 12 * HOUR);
}

function clock(at: number): string {
  return `${new Date(at).toISOString().slice(11, 16)} UTC`;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export { REGIONS };
