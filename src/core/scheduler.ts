import type { SourceRow, Store } from '../db/store.js';
import type {
  CheckResult,
  Ctx,
  FoundItem,
  Provider,
  SourceResult,
} from '../providers/types.js';
import { type Clock, DAY, MINUTE, utcDay } from './clock.js';
import { errorMessage, type Logger } from './logger.js';
import type { Notices } from './notices.js';
import { isDate, releaseAt } from './release.js';
import { queueDeliveries } from './rules.js';

/** Failed checks in a row before a source counts as unhealthy (PLAN.md section 4). */
export const FAILURES_BEFORE_UNHEALTHY = 5;

/**
 * A scheduled release whose re-check fails is retried this soon, and posted
 * from the saved schedule once it is this late (PLAN.md section 11: "Saved
 * schedules still post on time").
 */
export const SCHEDULE_GRACE_MS = MINUTE;
/**
 * A scheduled release the service lists more than this long after its date
 * is recorded without an alert.
 */
export const LISTED_LATE_LIMIT_MS = 7 * DAY;

/** Where a service's outage is tracked, in the settings table. */
export const serviceKey = (provider: string) => `service:${provider}`;

export interface ServiceState {
  /** Check rounds in a row where the whole service failed. */
  failures: number;
  /** When the owner was told it is down; absent while it works. */
  downSince?: number;
  lastError?: string;
}

export interface SchedulerOptions {
  store: Store;
  providers: readonly Provider[];
  clock: Clock;
  log: Logger;
  notices: Notices;
  dataDir: string;
  /** 0 to 1: how much to spread check times so sources don't all fire at once. */
  jitter?: number;
  /** The server's time zone, for releases known only by their date. Defaults to UTC. */
  timeZone?: string;
}

/**
 * Checks each followed source when it is due, turns new items into events,
 * and queues their deliveries.
 *
 * - The first check of a source records what already exists and posts nothing.
 * - Events are unique per source, kind and item, so a repeat is ignored.
 * - A source with a schedule (TV, anime, movies) saves releases still ahead
 *   as upcoming, and is checked again when the first of them is due. A
 *   release that moved is then still ahead and doesn't post; one that is
 *   due posts. If that check fails, a minute later the saved schedule posts.
 * - After 5 failed checks in a row the owner gets one DM, and one more when
 *   the source works again. When the whole service fails (YouTube's API and
 *   its RSS backup both down, say), that is one DM for the service, not one
 *   per source.
 */
export class Scheduler {
  private readonly options: SchedulerOptions;
  private readonly running = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private stopped = true;
  private current: Promise<void> = Promise.resolve();

  constructor(options: SchedulerOptions) {
    this.options = options;
  }

  start(tickMs = 2000): void {
    this.stopped = false;
    const loop = (): void => {
      if (this.stopped) return;
      this.current = this.tick().finally(() => {
        if (!this.stopped) this.timer = setTimeout(loop, tickMs);
      });
    };
    loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.current;
  }

  /** Checks every provider that has sources due. */
  async tick(): Promise<void> {
    await Promise.all(
      this.options.providers.map((provider) => this.checkProvider(provider)),
    );
  }

  /**
   * Checks one source now, such as right after someone follows it, so the
   * reply can show its latest release. Waits for a check of the same source
   * type that is already running.
   */
  async checkNow(sourceId: number): Promise<void> {
    const source = this.options.store.getSource(sourceId);
    if (!source) return;
    const provider = this.options.providers.find(
      (candidate) => candidate.id === source.provider,
    );
    if (!provider) return;
    while (this.running.has(provider.id)) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await this.checkProvider(provider, [sourceId]);
  }

  private async checkProvider(
    provider: Provider,
    only?: number[],
  ): Promise<void> {
    if (this.running.has(provider.id)) return;
    this.running.add(provider.id);
    try {
      const { store, clock } = this.options;
      const due = only
        ? only
            .map((id) => store.getSource(id))
            .filter((source) => source !== undefined)
        : store.dueSources(provider.id, clock.now(), provider.batchSize ?? 100);
      if (due.length === 0) return;

      const interval = provider.intervalMs(
        store.followedSources(provider.id).length,
      );
      let result: CheckResult;
      try {
        result = await provider.check(
          due.map((source) => ({
            id: source.id,
            externalId: source.externalId,
            title: source.title,
            checkState: source.checkState,
          })),
          this.context(provider),
        );
      } catch (error) {
        result = {
          results: due.map((source) => ({
            sourceId: source.id,
            ok: false,
            error: errorMessage(error),
          })),
        };
      }

      if (result.warning) {
        this.options.notices.notifyOwner(
          `warning:${provider.id}:${result.warning.key}:${utcDay(clock.now())}`,
          result.warning.text,
        );
      }

      const byId = new Map(
        result.results.map((entry) => [entry.sourceId, entry]),
      );
      let worked = false;
      let serviceFailure: { error: string; streak: number } | undefined;
      for (const source of due) {
        const entry = byId.get(source.id) ?? {
          sourceId: source.id,
          ok: false as const,
          error: 'The check returned nothing for this source.',
        };
        const streak = this.apply(source, entry, interval, provider);
        if (entry.ok) worked = true;
        else if (
          entry.scope === 'service' &&
          streak >= (serviceFailure?.streak ?? 0)
        ) {
          serviceFailure = { error: entry.error, streak };
        }
      }
      this.trackService(provider, worked, serviceFailure);
    } finally {
      this.running.delete(provider.id);
    }
  }

  /**
   * Tracks outages of a whole service. Once a source has failed 5 checks in a
   * row because of the service, the owner gets one message for the service,
   * and one more when any check works again.
   */
  private trackService(
    provider: Provider,
    worked: boolean,
    failure: { error: string; streak: number } | undefined,
  ): void {
    const { store, clock, notices, log } = this.options;
    const key = serviceKey(provider.id);
    const state = store.getSettingJson<ServiceState>(key) ?? { failures: 0 };
    const now = clock.now();

    if (worked) {
      if (state.downSince !== undefined) {
        notices.notifyOwner(
          `service-up:${provider.id}:${now}`,
          `✅ **${provider.label}** is working again.`,
        );
        log.info('Service recovered', { service: provider.id });
      }
      if (state.failures > 0 || state.downSince !== undefined) {
        store.setSettingJson(key, { failures: 0 });
      }
      return;
    }
    if (!failure) return;

    state.failures = Math.max(state.failures, failure.streak);
    state.lastError = failure.error;
    if (
      state.failures >= FAILURES_BEFORE_UNHEALTHY &&
      state.downSince === undefined
    ) {
      state.downSince = now;
      const affected = store.followedSources(provider.id).length;
      notices.notifyOwner(
        `service-down:${provider.id}:${now}`,
        `⚠️ **${provider.label}** has failed ${state.failures} checks in a row, so ${affected} followed ${affected === 1 ? 'item is' : 'items are'} not being checked.\n` +
          `Last error: ${failure.error}\nI'll message you again when it works.`,
      );
      log.warn('Service down', { service: provider.id, error: failure.error });
    }
    store.setSettingJson(key, state);
  }

  private apply(
    source: SourceRow,
    result: SourceResult,
    interval: number,
    provider: Provider,
  ): number {
    const { store, clock, notices } = this.options;
    const log = this.options.log;
    const now = clock.now();

    if (!result.ok) {
      let nextCheckAt =
        now +
        Math.max(this.spread(interval, provider), result.retryAfterMs ?? 0);
      let posted = 0;
      const streak = store.transaction(() => {
        if (provider.mode === 'schedule' && source.seededAt !== null) {
          posted = this.postFromSchedule(source, provider, result, now);
          const next = store.upcomingOf(source.id)[0];
          if (next) {
            nextCheckAt = Math.min(
              nextCheckAt,
              Math.max(
                next.airsAt,
                now + Math.max(SCHEDULE_GRACE_MS, result.retryAfterMs ?? 0),
              ),
            );
          }
        }
        if (result.checkState !== undefined)
          store.saveCheckState(source.id, result.checkState);
        const { failureCount, wasHealthy } = store.recordCheckFailure(
          source.id,
          {
            now,
            nextCheckAt,
            error: result.error,
            ...(result.notFound ? { notFound: true } : {}),
          },
        );
        // A service-wide failure is reported once for the service instead.
        if (
          result.scope !== 'service' &&
          failureCount >= FAILURES_BEFORE_UNHEALTHY &&
          wasHealthy
        ) {
          store.markUnhealthy(source.id);
          notices.notifyOwner(
            `unhealthy:${source.id}:${now}`,
            `⚠️ **${source.title}** has failed ${failureCount} checks in a row, so it may miss new items.\n` +
              `Last error: ${result.error}\nI'll message you again when it works.`,
          );
        }
        return failureCount;
      });
      log.warn('Check failed', {
        source: source.title,
        failuresInARow: streak,
        error: result.error,
      });
      if (posted > 0)
        log.info('Posted from the saved schedule', {
          source: source.title,
          deliveries: posted,
        });
      return streak;
    }

    const seed = source.seededAt === null;
    const schedule = provider.mode === 'schedule';
    const timed = result.items
      .map((item) => ({ item, at: this.releaseAt(source.id, item, provider) }))
      .sort((a, b) => a.at - b.at);
    // A scheduled release still ahead waits; a poll source's items are out.
    const due = schedule ? timed.filter(({ at }) => at <= now) : timed;
    const ahead = schedule
      ? timed.filter(({ at }) => at > now)
      : result.upcoming?.map((item) => ({
          item,
          at: this.releaseAt(source.id, item, provider),
        }));
    // A scheduled release that was neither saved as upcoming nor out at the
    // last check was listed after its date: the service added it late.
    const saved = schedule
      ? new Set(
          store
            .upcomingOf(source.id)
            .map((row) => `${row.kind}\n${row.externalId}`),
        )
      : undefined;
    const listedLate = (item: FoundItem, at: number): boolean =>
      saved !== undefined &&
      source.lastSuccessAt !== null &&
      at < source.lastSuccessAt &&
      !saved.has(`${item.kind}\n${item.externalId}`);
    const outcome = store.transaction(() => {
      let created = 0;
      let queued = 0;
      for (const { item, at } of due) {
        const late = !seed && listedLate(item, at);
        // Listed more than a week late: recorded, not announced.
        const quiet = late && at < now - LISTED_LATE_LIMIT_MS;
        const event = store.insertEvent(
          {
            sourceId: source.id,
            kind: item.kind,
            externalId: item.externalId,
            title: item.title,
            url: item.url ?? null,
            publishedAt: at,
            details: withReleaseDate(item),
            baseline: seed || quiet,
          },
          now,
        );
        if (!event) continue;
        created++;
        if (!seed && !quiet) {
          queued += queueDeliveries(store, event, now, {
            provider,
            timeZone: this.timeZone,
            // Not missed during an outage, so not "While I was offline".
            ...(late ? { listedLate: true } : {}),
            ...(item.updates ? { updates: item.updates } : {}),
          });
        }
      }
      if (ahead) {
        store.replaceUpcoming(
          source.id,
          ahead.map(({ item, at }) => ({
            kind: item.kind,
            externalId: item.externalId,
            title: item.title,
            url: item.url ?? null,
            airsAt: at,
            releaseDate: isDate(item.releaseDate) ? item.releaseDate : null,
            details: withReleaseDate(item),
          })),
          now,
        );
      }
      let nextCheckAt = now + this.spread(interval, provider);
      // Check again when the next release is due, in case it moved.
      const nextRelease = schedule ? ahead?.[0]?.at : undefined;
      if (nextRelease !== undefined)
        nextCheckAt = Math.min(nextCheckAt, nextRelease);
      if (result.checkAgainAt !== undefined && result.checkAgainAt > now)
        nextCheckAt = Math.min(nextCheckAt, result.checkAgainAt);
      const { recovered } = store.recordCheckSuccess(source.id, {
        now,
        nextCheckAt,
        checkState: result.checkState,
        ...(result.title ? { title: result.title } : {}),
        ...(result.link ? { link: result.link } : {}),
        ...(result.art ? { artUrl: result.art } : {}),
        seed,
      });
      if (recovered) {
        notices.notifyOwner(
          `recovered:${source.id}:${now}`,
          `✅ **${result.title ?? source.title}** is working again.`,
        );
      }
      return { created, queued, recovered };
    });

    if (seed) {
      log.info('First check: recorded what already exists, posted nothing', {
        source: source.title,
        items: outcome.created,
      });
    } else if (outcome.created > 0) {
      log.info('New items', {
        source: source.title,
        items: outcome.created,
        deliveries: outcome.queued,
      });
    }
    if (outcome.recovered)
      log.info('Source recovered', { source: source.title });
    return 0;
  }

  /**
   * The check at air time failed: post what the saved schedule says is out,
   * once it is a minute late (one retry first), or right away when the
   * service asked us to wait longer than that.
   */
  private postFromSchedule(
    source: SourceRow,
    provider: Provider,
    result: Extract<SourceResult, { ok: false }>,
    now: number,
  ): number {
    const { store } = this.options;
    const late =
      (result.retryAfterMs ?? 0) > SCHEDULE_GRACE_MS ? 0 : SCHEDULE_GRACE_MS;
    let queued = 0;
    for (const row of store.upcomingOf(source.id)) {
      if (row.airsAt > now - late) continue;
      store.deleteUpcoming(row.id);
      const event = store.insertEvent(
        {
          sourceId: source.id,
          kind: row.kind,
          externalId: row.externalId,
          title: row.title,
          url: row.url,
          publishedAt: row.airsAt,
          details: { ...row.details, fromSchedule: true },
          baseline: false,
        },
        now,
      );
      if (event)
        queued += queueDeliveries(store, event, now, {
          provider,
          timeZone: this.timeZone,
        });
    }
    return queued;
  }

  private get timeZone(): string {
    return this.options.timeZone ?? 'UTC';
  }

  private releaseAt(sourceId: number, item: FoundItem, provider: Provider) {
    return releaseAt(
      this.options.store,
      provider,
      sourceId,
      item,
      this.timeZone,
      this.options.clock.now(),
    );
  }

  private context(provider: Provider): Ctx {
    const { store, clock, dataDir } = this.options;
    return {
      now: () => clock.now(),
      log: this.options.log.child(provider.id),
      dataDir,
      countApiCall: (service, count = 1) =>
        store.countApiCall(service, utcDay(clock.now()), count),
    };
  }

  private spread(interval: number, provider: Provider): number {
    const jitter = this.options.jitter ?? provider.jitter ?? 0.1;
    return Math.round(interval * (1 - jitter / 2 + Math.random() * jitter));
  }
}

/** The item's details, with its release date when it has only a date. */
function withReleaseDate(item: FoundItem): Record<string, unknown> {
  return isDate(item.releaseDate)
    ? { ...item.details, releaseDate: item.releaseDate }
    : (item.details ?? {});
}
