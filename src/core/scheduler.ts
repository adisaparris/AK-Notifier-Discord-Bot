import type { SourceRow, Store } from '../db/store.js';
import type {
  CheckResult,
  Ctx,
  Provider,
  SourceResult,
} from '../providers/types.js';
import { type Clock, utcDay } from './clock.js';
import { errorMessage, type Logger } from './logger.js';
import type { Notices } from './notices.js';
import { queueDeliveries } from './rules.js';

/** Failed checks in a row before a source counts as unhealthy (PLAN.md section 4). */
export const FAILURES_BEFORE_UNHEALTHY = 5;

export interface SchedulerOptions {
  store: Store;
  providers: readonly Provider[];
  clock: Clock;
  log: Logger;
  notices: Notices;
  dataDir: string;
  /** 0 to 1: how much to spread check times so sources don't all fire at once. */
  jitter?: number;
}

/**
 * Checks each followed source when it is due, turns new items into events,
 * and queues their deliveries.
 *
 * - The first check of a source records what already exists and posts nothing.
 * - Events are unique per source, kind and item, so a repeat is ignored.
 * - After 5 failed checks in a row the owner gets one DM, and one more when
 *   the source works again.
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

  private async checkProvider(provider: Provider): Promise<void> {
    if (this.running.has(provider.id)) return;
    this.running.add(provider.id);
    try {
      const { store, clock } = this.options;
      const due = store.dueSources(
        provider.id,
        clock.now(),
        provider.batchSize ?? 100,
      );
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

      const byId = new Map(
        result.results.map((entry) => [entry.sourceId, entry]),
      );
      for (const source of due) {
        this.apply(
          source,
          byId.get(source.id) ?? {
            sourceId: source.id,
            ok: false,
            error: 'The check returned nothing for this source.',
          },
          interval,
        );
      }
    } finally {
      this.running.delete(provider.id);
    }
  }

  private apply(
    source: SourceRow,
    result: SourceResult,
    interval: number,
  ): void {
    const { store, clock, notices } = this.options;
    const log = this.options.log;
    const now = clock.now();

    if (!result.ok) {
      const nextCheckAt =
        now + Math.max(this.spread(interval), result.retryAfterMs ?? 0);
      const streak = store.transaction(() => {
        const { failureCount, wasHealthy } = store.recordCheckFailure(
          source.id,
          {
            now,
            nextCheckAt,
            error: result.error,
          },
        );
        if (failureCount >= FAILURES_BEFORE_UNHEALTHY && wasHealthy) {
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
      return;
    }

    const seed = source.seededAt === null;
    const items = [...result.items].sort(
      (a, b) => a.publishedAt - b.publishedAt,
    );
    const outcome = store.transaction(() => {
      let created = 0;
      let queued = 0;
      for (const item of items) {
        const event = store.insertEvent(
          {
            sourceId: source.id,
            kind: item.kind,
            externalId: item.externalId,
            title: item.title,
            url: item.url ?? null,
            publishedAt: item.publishedAt,
            details: item.details ?? {},
            baseline: seed,
          },
          now,
        );
        if (!event) continue;
        created++;
        if (!seed) queued += queueDeliveries(store, event, now);
      }
      const { recovered } = store.recordCheckSuccess(source.id, {
        now,
        nextCheckAt: now + this.spread(interval),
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

  private spread(interval: number): number {
    const jitter = this.options.jitter ?? 0.1;
    return Math.round(interval * (1 - jitter / 2 + Math.random() * jitter));
  }
}
