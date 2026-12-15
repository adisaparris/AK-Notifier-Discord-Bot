import type { SQLInputValue, SQLOutputValue, StatementSync } from 'node:sqlite';
import type { Destination, OutgoingMessage } from '../core/message.js';
import { type Db, transaction } from './database.js';

// All SQL lives here. Rows come back as plain typed objects.

type Row = Record<string, SQLOutputValue>;

export interface SourceRow {
  id: number;
  provider: string;
  externalId: string;
  title: string;
  link: string | null;
  artUrl: string | null;
  checkState: unknown;
  seededAt: number | null;
  nextCheckAt: number;
  lastCheckedAt: number | null;
  lastSuccessAt: number | null;
  failureCount: number;
  healthy: boolean;
  lastError: string | null;
  createdAt: number;
}

export interface FollowRow {
  id: number;
  sourceId: number;
  channelId: string;
  createdBy: string;
  theme: string | null;
  filters: unknown;
  delayMinutes: number;
  deliveryMode: 'instant' | 'daily' | 'weekly';
  textTemplate: string | null;
  pausedUntil: number | null;
  createdAt: number;
}

export type SubscriberMode = 'ping' | 'dm' | 'silent';

export interface SubscriberRow {
  id: number;
  followId: number;
  userId: string;
  mode: SubscriberMode;
}

export interface EventRow {
  id: number;
  sourceId: number;
  kind: string;
  externalId: string;
  title: string;
  url: string | null;
  publishedAt: number;
  details: Record<string, unknown>;
  baseline: boolean;
  createdAt: number;
}

export type DeliveryStatus =
  'pending' | 'sending' | 'sent' | 'failed' | 'skipped';

export interface DeliveryRow {
  id: number;
  kind: 'alert' | 'notice';
  eventId: number | null;
  followId: number | null;
  noticeKey: string | null;
  noticeText: string | null;
  destination: Destination;
  status: DeliveryStatus;
  dueAt: number;
  nextAttemptAt: number;
  attempts: number;
  attemptStartedAt: number | null;
  nonce: string;
  payload: OutgoingMessage | null;
  messageId: string | null;
  sentAt: number | null;
  lastError: string | null;
  createdAt: number;
}

export interface FollowSummary {
  followId: number;
  channelId: string;
  sourceId: number;
  sourceTitle: string;
  provider: string;
}

export class Store {
  readonly db: Db;
  private readonly statements = new Map<string, StatementSync>();

  constructor(db: Db) {
    this.db = db;
  }

  transaction<T>(fn: () => T): T {
    return transaction(this.db, fn);
  }

  // ---- sources -------------------------------------------------------------

  upsertSource(
    input: {
      provider: string;
      externalId: string;
      title: string;
      link?: string | null;
      artUrl?: string | null;
    },
    now: number,
  ): SourceRow {
    const row = this.get(
      `INSERT INTO sources (provider, external_id, title, link, art_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (provider, external_id) DO UPDATE SET
         title = excluded.title,
         link = COALESCE(excluded.link, link),
         art_url = COALESCE(excluded.art_url, art_url)
       RETURNING *`,
      input.provider,
      input.externalId,
      input.title,
      input.link ?? null,
      input.artUrl ?? null,
      now,
    );
    return toSource(must(row));
  }

  getSource(id: number): SourceRow | undefined {
    const row = this.get('SELECT * FROM sources WHERE id = ?', id);
    return row && toSource(row);
  }

  /** Followed sources of one provider that are due a check, oldest first. */
  dueSources(provider: string, now: number, limit: number): SourceRow[] {
    return this.all(
      `SELECT * FROM sources s
       WHERE provider = ? AND next_check_at <= ?
         AND EXISTS (SELECT 1 FROM follows f WHERE f.source_id = s.id)
       ORDER BY next_check_at, id
       LIMIT ?`,
      provider,
      now,
      limit,
    ).map(toSource);
  }

  followedSources(provider?: string): SourceRow[] {
    return this.all(
      `SELECT * FROM sources s
       WHERE (? IS NULL OR provider = ?)
         AND EXISTS (SELECT 1 FROM follows f WHERE f.source_id = s.id)
       ORDER BY title`,
      provider ?? null,
      provider ?? null,
    ).map(toSource);
  }

  /** Records a good check. Returns true if the source had been unhealthy. */
  recordCheckSuccess(
    id: number,
    update: {
      now: number;
      nextCheckAt: number;
      checkState?: unknown;
      title?: string;
      link?: string;
      artUrl?: string;
      seed: boolean;
    },
  ): { recovered: boolean } {
    const before = this.getSource(id);
    this.run(
      `UPDATE sources SET
         last_checked_at = ?, last_success_at = ?, next_check_at = ?,
         failure_count = 0, healthy = 1, last_error = NULL,
         check_state = COALESCE(?, check_state),
         title = COALESCE(?, title), link = COALESCE(?, link), art_url = COALESCE(?, art_url),
         seeded_at = CASE WHEN ? THEN COALESCE(seeded_at, ?) ELSE seeded_at END
       WHERE id = ?`,
      update.now,
      update.now,
      update.nextCheckAt,
      update.checkState === undefined
        ? null
        : JSON.stringify(update.checkState),
      update.title ?? null,
      update.link ?? null,
      update.artUrl ?? null,
      update.seed ? 1 : 0,
      update.now,
      id,
    );
    return { recovered: before !== undefined && !before.healthy };
  }

  /** Records a failed check and returns the failure streak. */
  recordCheckFailure(
    id: number,
    update: { now: number; nextCheckAt: number; error: string },
  ): { failureCount: number; wasHealthy: boolean } {
    const before = this.getSource(id);
    this.run(
      `UPDATE sources SET
         last_checked_at = ?, next_check_at = ?,
         failure_count = failure_count + 1, last_error = ?
       WHERE id = ?`,
      update.now,
      update.nextCheckAt,
      update.error.slice(0, 500),
      id,
    );
    return {
      failureCount: (before?.failureCount ?? 0) + 1,
      wasHealthy: before?.healthy ?? true,
    };
  }

  /** The next check records what exists without alerting, and happens right away. */
  resetSeed(id: number, now: number): void {
    this.run(
      'UPDATE sources SET seeded_at = NULL, next_check_at = ? WHERE id = ?',
      now,
      id,
    );
  }

  markUnhealthy(id: number): void {
    this.run('UPDATE sources SET healthy = 0 WHERE id = ?', id);
  }

  // ---- follows and subscribers --------------------------------------------

  upsertFollow(
    input: { sourceId: number; channelId: string; createdBy: string },
    now: number,
  ): FollowRow {
    const row = this.get(
      `INSERT INTO follows (source_id, channel_id, created_by, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (source_id, channel_id) DO UPDATE SET source_id = source_id
       RETURNING *`,
      input.sourceId,
      input.channelId,
      input.createdBy,
      now,
    );
    return toFollow(must(row));
  }

  deleteFollow(sourceId: number, channelId: string): boolean {
    return (
      this.run(
        'DELETE FROM follows WHERE source_id = ? AND channel_id = ?',
        sourceId,
        channelId,
      ).changes > 0
    );
  }

  getFollow(id: number): FollowRow | undefined {
    const row = this.get('SELECT * FROM follows WHERE id = ?', id);
    return row && toFollow(row);
  }

  /** Follows that should get this source's new events: everything not paused. */
  activeFollows(sourceId: number, now: number): FollowRow[] {
    return this.all(
      `SELECT * FROM follows
       WHERE source_id = ? AND (paused_until IS NULL OR paused_until <= ?)
       ORDER BY id`,
      sourceId,
      now,
    ).map(toFollow);
  }

  listFollows(): FollowSummary[] {
    return this.all(
      `SELECT f.id AS follow_id, f.channel_id, s.id AS source_id, s.title, s.provider
       FROM follows f JOIN sources s ON s.id = f.source_id
       ORDER BY s.title, f.channel_id`,
    ).map((row) => ({
      followId: num(row.follow_id),
      channelId: str(row.channel_id),
      sourceId: num(row.source_id),
      sourceTitle: str(row.title),
      provider: str(row.provider),
    }));
  }

  upsertSubscriber(
    followId: number,
    userId: string,
    mode: SubscriberMode,
    now: number,
  ): void {
    this.run(
      `INSERT INTO subscribers (follow_id, user_id, mode, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (follow_id, user_id) DO UPDATE SET mode = excluded.mode`,
      followId,
      userId,
      mode,
      now,
    );
  }

  subscribers(followId: number): SubscriberRow[] {
    return this.all(
      'SELECT * FROM subscribers WHERE follow_id = ? ORDER BY id',
      followId,
    ).map((row) => ({
      id: num(row.id),
      followId: num(row.follow_id),
      userId: str(row.user_id),
      mode: str(row.mode) as SubscriberMode,
    }));
  }

  // ---- events --------------------------------------------------------------

  /** Saves an event. Returns undefined if it was already known. */
  insertEvent(
    input: {
      sourceId: number;
      kind: string;
      externalId: string;
      title: string;
      url?: string | null;
      publishedAt: number;
      details?: Record<string, unknown>;
      baseline: boolean;
    },
    now: number,
  ): EventRow | undefined {
    const row = this.get(
      `INSERT INTO events (source_id, kind, external_id, title, url, published_at, details, baseline, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (source_id, kind, external_id) DO NOTHING
       RETURNING *`,
      input.sourceId,
      input.kind,
      input.externalId,
      input.title,
      input.url ?? null,
      input.publishedAt,
      JSON.stringify(input.details ?? {}),
      input.baseline ? 1 : 0,
      now,
    );
    return row && toEvent(row);
  }

  getEvent(id: number): EventRow | undefined {
    const row = this.get('SELECT * FROM events WHERE id = ?', id);
    return row && toEvent(row);
  }

  latestEvent(sourceId: number): EventRow | undefined {
    const row = this.get(
      'SELECT * FROM events WHERE source_id = ? ORDER BY published_at DESC, id DESC LIMIT 1',
      sourceId,
    );
    return row && toEvent(row);
  }

  countEvents(sourceId: number): { total: number; baseline: number } {
    const row = must(
      this.get(
        'SELECT COUNT(*) AS total, COALESCE(SUM(baseline), 0) AS baseline FROM events WHERE source_id = ?',
        sourceId,
      ),
    );
    return { total: num(row.total), baseline: num(row.baseline) };
  }

  // ---- deliveries ----------------------------------------------------------

  /** Queues an alert. Returns false if this event already has one for this destination. */
  insertAlertDelivery(
    input: {
      eventId: number;
      followId: number;
      destination: Destination;
      dueAt: number;
      nonce: string;
    },
    now: number,
  ): boolean {
    return (
      this.run(
        `INSERT INTO deliveries (kind, event_id, follow_id, destination, due_at, next_attempt_at, nonce, created_at)
         VALUES ('alert', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
        input.eventId,
        input.followId,
        input.destination,
        input.dueAt,
        input.dueAt,
        input.nonce,
        now,
      ).changes > 0
    );
  }

  /** Queues a notice, such as a DM to the owner. A key is only ever sent once. */
  insertNotice(
    input: {
      key: string;
      destination: Destination;
      text: string;
      nonce: string;
    },
    now: number,
  ): boolean {
    return (
      this.run(
        `INSERT INTO deliveries (kind, notice_key, notice_text, destination, due_at, next_attempt_at, nonce, created_at)
         VALUES ('notice', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
        input.key,
        input.text,
        input.destination,
        now,
        now,
        input.nonce,
        now,
      ).changes > 0
    );
  }

  getDelivery(id: number): DeliveryRow | undefined {
    const row = this.get('SELECT * FROM deliveries WHERE id = ?', id);
    return row && toDelivery(row);
  }

  dueDeliveries(now: number, limit: number): DeliveryRow[] {
    return this.all(
      `SELECT * FROM deliveries
       WHERE status = 'pending' AND next_attempt_at <= ?
       ORDER BY due_at, id
       LIMIT ?`,
      now,
      limit,
    ).map(toDelivery);
  }

  /** Deliveries that were being sent when the bot stopped: they may or may not have arrived. */
  inDoubtDeliveries(): DeliveryRow[] {
    return this.all(
      "SELECT * FROM deliveries WHERE status = 'sending' ORDER BY id",
    ).map(toDelivery);
  }

  deliveriesForEvent(eventId: number): DeliveryRow[] {
    return this.all(
      'SELECT * FROM deliveries WHERE event_id = ? ORDER BY id',
      eventId,
    ).map(toDelivery);
  }

  recentDeliveries(limit: number): DeliveryRow[] {
    return this.all(
      'SELECT * FROM deliveries ORDER BY id DESC LIMIT ?',
      limit,
    ).map(toDelivery);
  }

  /** Written before every send attempt, so a crash leaves a record of it. */
  markSending(id: number, payload: OutgoingMessage, now: number): void {
    this.run(
      `UPDATE deliveries SET status = 'sending', attempts = attempts + 1,
         attempt_started_at = ?, payload = ?
       WHERE id = ?`,
      now,
      JSON.stringify(payload),
      id,
    );
  }

  markSent(id: number, messageId: string, now: number): void {
    this.run(
      `UPDATE deliveries SET status = 'sent', message_id = ?, sent_at = ?, last_error = NULL
       WHERE id = ?`,
      messageId,
      now,
      id,
    );
  }

  markRetry(id: number, nextAttemptAt: number, error: string): void {
    this.run(
      `UPDATE deliveries SET status = 'pending', next_attempt_at = ?, last_error = ?
       WHERE id = ?`,
      nextAttemptAt,
      error.slice(0, 500),
      id,
    );
  }

  markFailed(id: number, error: string): void {
    this.run(
      `UPDATE deliveries SET status = 'failed', last_error = ? WHERE id = ?`,
      error.slice(0, 500),
      id,
    );
  }

  markSkipped(id: number, reason: string): void {
    this.run(
      `UPDATE deliveries SET status = 'skipped', last_error = ? WHERE id = ?`,
      reason.slice(0, 500),
      id,
    );
  }

  deliveryCounts(since: number): Record<DeliveryStatus, number> {
    const counts: Record<DeliveryStatus, number> = {
      pending: 0,
      sending: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
    };
    const rows = this.all(
      `SELECT status, COUNT(*) AS n FROM deliveries
       WHERE status IN ('pending', 'sending') OR created_at >= ?
       GROUP BY status`,
      since,
    );
    for (const row of rows)
      counts[str(row.status) as DeliveryStatus] = num(row.n);
    return counts;
  }

  // ---- settings and API usage ---------------------------------------------

  getSetting(key: string): string | undefined {
    const row = this.get('SELECT value FROM settings WHERE key = ?', key);
    return row ? str(row.value) : undefined;
  }

  setSetting(key: string, value: string): void {
    this.run(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      key,
      value,
    );
  }

  countApiCall(service: string, day: string, count = 1): void {
    this.run(
      `INSERT INTO api_usage (service, day, count) VALUES (?, ?, ?)
       ON CONFLICT (service, day) DO UPDATE SET count = count + excluded.count`,
      service,
      day,
      count,
    );
  }

  apiUsage(day: string): Record<string, number> {
    const usage: Record<string, number> = {};
    for (const row of this.all(
      'SELECT service, count FROM api_usage WHERE day = ? ORDER BY service',
      day,
    )) {
      usage[str(row.service)] = num(row.count);
    }
    return usage;
  }

  // ---- helpers -------------------------------------------------------------

  private statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  private get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.statement(sql).get(...params);
  }

  private all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.statement(sql).all(...params);
  }

  private run(sql: string, ...params: SQLInputValue[]) {
    return this.statement(sql).run(...params);
  }
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Expected a row');
  return value;
}

function num(value: SQLOutputValue | undefined): number {
  return Number(value);
}

function str(value: SQLOutputValue | undefined): string {
  return String(value);
}

function optNum(value: SQLOutputValue | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function optStr(value: SQLOutputValue | undefined): string | null {
  return value === null || value === undefined ? null : String(value);
}

function json<T>(value: SQLOutputValue | undefined, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  return JSON.parse(String(value)) as T;
}

function toSource(row: Row): SourceRow {
  return {
    id: num(row.id),
    provider: str(row.provider),
    externalId: str(row.external_id),
    title: str(row.title),
    link: optStr(row.link),
    artUrl: optStr(row.art_url),
    checkState: json<unknown>(row.check_state, null),
    seededAt: optNum(row.seeded_at),
    nextCheckAt: num(row.next_check_at),
    lastCheckedAt: optNum(row.last_checked_at),
    lastSuccessAt: optNum(row.last_success_at),
    failureCount: num(row.failure_count),
    healthy: num(row.healthy) === 1,
    lastError: optStr(row.last_error),
    createdAt: num(row.created_at),
  };
}

function toFollow(row: Row): FollowRow {
  return {
    id: num(row.id),
    sourceId: num(row.source_id),
    channelId: str(row.channel_id),
    createdBy: str(row.created_by),
    theme: optStr(row.theme),
    filters: json<unknown>(row.filters, {}),
    delayMinutes: num(row.delay_minutes),
    deliveryMode: str(row.delivery_mode) as FollowRow['deliveryMode'],
    textTemplate: optStr(row.text_template),
    pausedUntil: optNum(row.paused_until),
    createdAt: num(row.created_at),
  };
}

function toEvent(row: Row): EventRow {
  return {
    id: num(row.id),
    sourceId: num(row.source_id),
    kind: str(row.kind),
    externalId: str(row.external_id),
    title: str(row.title),
    url: optStr(row.url),
    publishedAt: num(row.published_at),
    details: json<Record<string, unknown>>(row.details, {}),
    baseline: num(row.baseline) === 1,
    createdAt: num(row.created_at),
  };
}

function toDelivery(row: Row): DeliveryRow {
  return {
    id: num(row.id),
    kind: str(row.kind) as DeliveryRow['kind'],
    eventId: optNum(row.event_id),
    followId: optNum(row.follow_id),
    noticeKey: optStr(row.notice_key),
    noticeText: optStr(row.notice_text),
    destination: str(row.destination) as Destination,
    status: str(row.status) as DeliveryStatus,
    dueAt: num(row.due_at),
    nextAttemptAt: num(row.next_attempt_at),
    attempts: num(row.attempts),
    attemptStartedAt: optNum(row.attempt_started_at),
    nonce: str(row.nonce),
    payload: json<OutgoingMessage | null>(row.payload, null),
    messageId: optStr(row.message_id),
    sentAt: optNum(row.sent_at),
    lastError: optStr(row.last_error),
    createdAt: num(row.created_at),
  };
}
