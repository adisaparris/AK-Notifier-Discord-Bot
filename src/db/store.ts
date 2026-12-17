import type { SQLInputValue, SQLOutputValue, StatementSync } from 'node:sqlite';
import type {
  Destination,
  MessageAction,
  OutgoingMessage,
} from '../core/message.js';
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
  /** When the service started saying this no longer exists. */
  missingSince: number | null;
  /** Its title before the last rename, and when that was noticed. */
  renamedFrom: string | null;
  renamedAt: number | null;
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
  /** 'full', 'small' or 'none'; null: the category's or server's. */
  cardSize: string | null;
  /** '#RRGGBB' for the label colour; null: the theme's. */
  accent: string | null;
  /** Which buttons the alert shows; null: the server's. */
  buttons: string[] | null;
  /** When it finished, such as a Rob Run server that wiped: kept, no longer checked. */
  endedAt: number | null;
}

export type SubscriberMode = 'ping' | 'dm' | 'silent';

export interface SubscriberRow {
  id: number;
  followId: number;
  userId: string;
  mode: SubscriberMode;
  /** This person's own settings on a shared follow (Rob Run): {} for most. */
  options: Record<string, unknown>;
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

export type DeliveryKind = 'alert' | 'notice' | 'digest' | 'edit';

export interface DeliveryRow {
  id: number;
  kind: DeliveryKind;
  eventId: number | null;
  followId: number | null;
  noticeKey: string | null;
  noticeText: string | null;
  /** Notices only: buttons under the text, such as Approve and Decline. */
  noticeActions: MessageAction[];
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
  /** Alerts only: the digest this alert was gathered into. */
  digestId: number | null;
  /** Edits only: the delivery whose message this one changes. */
  editOf: number | null;
  /**
   * Alerts: what they wait for ('daily', 'weekly' or 'quiet'). Digests:
   * which kind they are; null is "While I was offline".
   */
  hold: DeliveryHold | null;
  /** Why it waits, or what happened, for Activity. */
  note: string | null;
  /**
   * Alerts: who it pings, chosen when it was queued by the source's
   * audience (Rob Run). Null: everyone pinged on the follow.
   */
  pings: string[] | null;
}

export type DeliveryHold = 'daily' | 'weekly' | 'quiet';

/** A friend's page watch, waiting for the owner (PLAN.md section 5). */
export interface WatchRequestRow {
  id: number;
  userId: string;
  channelId: string;
  /** The page, part and ignores: providers/sites/page.ts watchId(). */
  watchId: string;
  title: string;
  link: string;
  status: 'pending' | 'approved' | 'declined';
  createdAt: number;
  decidedAt: number | null;
}

export interface FollowSummary {
  followId: number;
  channelId: string;
  sourceId: number;
  sourceTitle: string;
  provider: string;
  createdBy: string;
  pausedUntil: number | null;
  healthy: boolean;
  lastError: string | null;
  missingSince: number | null;
  renamedFrom: string | null;
  renamedAt: number | null;
  /** How many people are attached to it. */
  subscribers: number;
}

/** A release whose time is known ahead. */
export interface UpcomingRow {
  id: number;
  sourceId: number;
  kind: string;
  externalId: string;
  title: string;
  url: string | null;
  /** When it goes out. */
  airsAt: number;
  /** Known only by its date ("YYYY-MM-DD"): airsAt is the drop time that day. */
  releaseDate: string | null;
  details: Record<string, unknown>;
  updatedAt: number;
}

/** An upcoming release with what /upcoming shows beside it. */
export interface UpcomingEntry extends UpcomingRow {
  provider: string;
  sourceTitle: string;
  /** The channels that follow it. */
  channelIds: string[];
}

export interface ConnectionRow {
  service: string;
  account: string | null;
  /** Encrypted: see core/secrets.ts. */
  secret: string;
  scope: string | null;
  grantedAt: number;
  expiresAt: number;
  updatedAt: number;
}

export interface FollowPatch {
  channelId?: string;
  theme?: string | null;
  filters?: unknown;
  delayMinutes?: number;
  pausedUntil?: number | null;
  deliveryMode?: FollowRow['deliveryMode'];
  textTemplate?: string | null;
  cardSize?: string | null;
  accent?: string | null;
  buttons?: string[] | null;
}

/** Someone's personal settings (PLAN.md section 7, "Per person"). */
export interface UserRow {
  userId: string;
  timeZone: string | null;
  /** Minutes after midnight in their time zone; both null when off. */
  quietStart: number | null;
  quietEnd: number | null;
  dmTheme: string | null;
  followLimit: number | null;
  updatedAt: number;
}

export interface SavedThemeRow {
  id: string;
  name: string;
  data: unknown;
  createdAt: number;
  updatedAt: number;
}

export interface TemplateRow {
  name: string;
  text: string;
  createdAt: number;
  updatedAt: number;
}

/** One line of Activity: a delivery with what it was about. */
export interface ActivityRow extends DeliveryRow {
  eventTitle: string | null;
  eventUrl: string | null;
  publishedAt: number | null;
  sourceId: number | null;
  sourceTitle: string | null;
  provider: string | null;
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

  findSource(provider: string, externalId: string): SourceRow | undefined {
    const row = this.get(
      'SELECT * FROM sources WHERE provider = ? AND external_id = ?',
      provider,
      externalId,
    );
    return row && toSource(row);
  }

  /** Followed sources of one provider that are due a check, oldest first. */
  dueSources(provider: string, now: number, limit: number): SourceRow[] {
    return this.all(
      `SELECT * FROM sources s
       WHERE provider = ? AND next_check_at <= ?
         AND EXISTS (SELECT 1 FROM follows f WHERE f.source_id = s.id AND f.ended_at IS NULL)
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
         AND EXISTS (SELECT 1 FROM follows f WHERE f.source_id = s.id AND f.ended_at IS NULL)
       ORDER BY title`,
      provider ?? null,
      provider ?? null,
    ).map(toSource);
  }

  /**
   * Records a good check. Returns whether the source had been unhealthy.
   * A new title is kept, and the old one remembered so /following can say it
   * was renamed.
   */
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
    const renamed =
      before !== undefined &&
      update.title !== undefined &&
      update.title !== before.title &&
      before.seededAt !== null;
    this.run(
      `UPDATE sources SET
         last_checked_at = ?, last_success_at = ?, next_check_at = ?,
         failure_count = 0, healthy = 1, last_error = NULL, missing_since = NULL,
         check_state = COALESCE(?, check_state),
         title = COALESCE(?, title), link = COALESCE(?, link), art_url = COALESCE(?, art_url),
         renamed_from = CASE WHEN ? THEN title ELSE renamed_from END,
         renamed_at = CASE WHEN ? THEN ? ELSE renamed_at END,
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
      renamed ? 1 : 0,
      renamed ? 1 : 0,
      update.now,
      update.seed ? 1 : 0,
      update.now,
      id,
    );
    return { recovered: before !== undefined && !before.healthy };
  }

  /** Saves a source's check state without counting a check, such as an access token's expiry. */
  saveCheckState(id: number, checkState: unknown): void {
    this.run(
      'UPDATE sources SET check_state = ? WHERE id = ?',
      JSON.stringify(checkState),
      id,
    );
  }

  /** Records a failed check and returns the failure streak. */
  recordCheckFailure(
    id: number,
    update: {
      now: number;
      nextCheckAt: number;
      error: string;
      /** The service says this no longer exists. */
      notFound?: boolean;
    },
  ): { failureCount: number; wasHealthy: boolean } {
    const before = this.getSource(id);
    this.run(
      `UPDATE sources SET
         last_checked_at = ?, next_check_at = ?,
         failure_count = failure_count + 1, last_error = ?,
         missing_since = CASE WHEN ? THEN COALESCE(missing_since, ?) ELSE missing_since END
       WHERE id = ?`,
      update.now,
      update.nextCheckAt,
      update.error.slice(0, 500),
      update.notFound ? 1 : 0,
      update.now,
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
       ON CONFLICT (source_id, channel_id) DO UPDATE SET ended_at = NULL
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

  /** Every follow, with its source's health, for /following and autocomplete. */
  listFollows(): FollowSummary[] {
    return this.all(
      `SELECT f.id AS follow_id, f.channel_id, f.created_by, f.paused_until,
              s.id AS source_id, s.title, s.provider, s.healthy, s.last_error,
              s.missing_since, s.renamed_from, s.renamed_at,
              (SELECT COUNT(*) FROM subscribers u WHERE u.follow_id = f.id) AS subscribers
       FROM follows f JOIN sources s ON s.id = f.source_id
       WHERE f.ended_at IS NULL
       ORDER BY s.title COLLATE NOCASE, f.channel_id`,
    ).map((row) => ({
      followId: num(row.follow_id),
      channelId: str(row.channel_id),
      sourceId: num(row.source_id),
      sourceTitle: str(row.title),
      provider: str(row.provider),
      createdBy: str(row.created_by),
      pausedUntil: optNum(row.paused_until),
      healthy: num(row.healthy) === 1,
      lastError: optStr(row.last_error),
      missingSince: optNum(row.missing_since),
      renamedFrom: optStr(row.renamed_from),
      renamedAt: optNum(row.renamed_at),
      subscribers: num(row.subscribers),
    }));
  }

  findFollow(sourceId: number, channelId: string): FollowRow | undefined {
    const row = this.get(
      'SELECT * FROM follows WHERE source_id = ? AND channel_id = ?',
      sourceId,
      channelId,
    );
    return row && toFollow(row);
  }

  followsOf(sourceId: number): FollowRow[] {
    return this.all(
      'SELECT * FROM follows WHERE source_id = ? ORDER BY id',
      sourceId,
    ).map(toFollow);
  }

  /** Changes a follow's settings. Only the fields given change. */
  updateFollow(id: number, patch: FollowPatch): void {
    const sets: string[] = [];
    const values: SQLInputValue[] = [];
    if (patch.channelId !== undefined) {
      sets.push('channel_id = ?');
      values.push(patch.channelId);
    }
    if (patch.theme !== undefined) {
      sets.push('theme = ?');
      values.push(patch.theme);
    }
    if (patch.filters !== undefined) {
      sets.push('filters = ?');
      values.push(JSON.stringify(patch.filters));
    }
    if (patch.delayMinutes !== undefined) {
      sets.push('delay_minutes = ?');
      values.push(patch.delayMinutes);
    }
    if (patch.pausedUntil !== undefined) {
      sets.push('paused_until = ?');
      values.push(patch.pausedUntil);
    }
    if (patch.deliveryMode !== undefined) {
      sets.push('delivery_mode = ?');
      values.push(patch.deliveryMode);
    }
    if (patch.textTemplate !== undefined) {
      sets.push('text_template = ?');
      values.push(patch.textTemplate);
    }
    if (patch.cardSize !== undefined) {
      sets.push('card_size = ?');
      values.push(patch.cardSize);
    }
    if (patch.accent !== undefined) {
      sets.push('accent = ?');
      values.push(patch.accent);
    }
    if (patch.buttons !== undefined) {
      sets.push('buttons = ?');
      values.push(
        patch.buttons === null ? null : JSON.stringify(patch.buttons),
      );
    }
    if (sets.length === 0) return;
    // Built from the fixed column names above only, never from input.
    this.db
      .prepare(`UPDATE follows SET ${sets.join(', ')} WHERE id = ?`)
      .run(...values, id);
  }

  deleteFollowById(id: number): boolean {
    return this.run('DELETE FROM follows WHERE id = ?', id).changes > 0;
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

  /** Changes one person's own settings on a follow. False if they aren't on it. */
  setSubscriberOptions(
    followId: number,
    userId: string,
    options: Record<string, unknown>,
  ): boolean {
    return (
      this.run(
        'UPDATE subscribers SET options = ? WHERE follow_id = ? AND user_id = ?',
        JSON.stringify(options),
        followId,
        userId,
      ).changes > 0
    );
  }

  /**
   * Marks a source's follows finished, such as a Rob Run server that wiped:
   * the rows stay for Activity, but /following hides them and the source is
   * no longer checked. Returns how many were still running.
   */
  endFollows(sourceId: number, now: number): number {
    return Number(
      this.run(
        'UPDATE follows SET ended_at = ? WHERE source_id = ? AND ended_at IS NULL',
        now,
        sourceId,
      ).changes,
    );
  }

  subscribers(followId: number): SubscriberRow[] {
    return this.all(
      'SELECT * FROM subscribers WHERE follow_id = ? ORDER BY id',
      followId,
    ).map(toSubscriber);
  }

  getSubscriber(followId: number, userId: string): SubscriberRow | undefined {
    const row = this.get(
      'SELECT * FROM subscribers WHERE follow_id = ? AND user_id = ?',
      followId,
      userId,
    );
    return row && toSubscriber(row);
  }

  removeSubscriber(followId: number, userId: string): boolean {
    return (
      this.run(
        'DELETE FROM subscribers WHERE follow_id = ? AND user_id = ?',
        followId,
        userId,
      ).changes > 0
    );
  }

  /** How many follows someone is attached to: what the follow limit counts. */
  subscriptionCount(userId: string): number {
    const row = this.get(
      `SELECT COUNT(*) AS n FROM subscribers s JOIN follows f ON f.id = s.follow_id
       WHERE s.user_id = ? AND f.ended_at IS NULL`,
      userId,
    );
    return num(row?.n);
  }

  /** What someone is attached to, with how each reaches them, by title. */
  subscriptionsOf(userId: string): {
    followId: number;
    mode: SubscriberMode;
    channelId: string;
    sourceTitle: string;
    provider: string;
  }[] {
    return this.all(
      `SELECT s.follow_id, s.mode, f.channel_id, src.title, src.provider
       FROM subscribers s
       JOIN follows f ON f.id = s.follow_id
       JOIN sources src ON src.id = f.source_id
       WHERE s.user_id = ? AND f.ended_at IS NULL
       ORDER BY src.title COLLATE NOCASE, s.follow_id`,
      userId,
    ).map((row) => ({
      followId: num(row.follow_id),
      mode: str(row.mode) as SubscriberMode,
      channelId: str(row.channel_id),
      sourceTitle: str(row.title),
      provider: str(row.provider),
    }));
  }

  /** The follow IDs someone is attached to. */
  subscribedFollowIds(userId: string): Set<number> {
    return new Set(
      this.all(
        'SELECT follow_id FROM subscribers WHERE user_id = ?',
        userId,
      ).map((row) => num(row.follow_id)),
    );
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

  /** Replaces an event's details, such as "+3 more since the last alert". */
  updateEventDetails(id: number, details: Record<string, unknown>): void {
    this.run(
      'UPDATE events SET details = ? WHERE id = ?',
      JSON.stringify(details),
      id,
    );
  }

  /** A source's events of one kind since a time, newest first. */
  eventsSince(
    sourceId: number,
    kind: string,
    since: number,
    limit = 50,
  ): EventRow[] {
    return this.all(
      `SELECT * FROM events WHERE source_id = ? AND kind = ? AND published_at >= ?
       ORDER BY published_at DESC, id DESC LIMIT ?`,
      sourceId,
      kind,
      since,
      limit,
    ).map(toEvent);
  }

  /**
   * When someone was last sent an alert from a follow (pinged in the
   * channel, or DMed): what a Rob Run limit counts from.
   */
  lastAlertTo(followId: number, userId: string): number | undefined {
    const row = this.get(
      `SELECT MAX(e.published_at) AS at FROM deliveries d JOIN events e ON e.id = d.event_id
       WHERE d.kind = 'alert' AND d.follow_id = ? AND d.status != 'skipped'
         AND (d.destination = ? OR EXISTS (SELECT 1 FROM json_each(d.pings) p WHERE p.value = ?))`,
      followId,
      `dm:${userId}`,
      userId,
    );
    return row?.at === null || row?.at === undefined ? undefined : num(row.at);
  }

  /** The newest event a follow posted (or will post) to its channel. */
  lastPostedEvent(followId: number): EventRow | undefined {
    const row = this.get(
      `SELECT e.* FROM deliveries d JOIN events e ON e.id = d.event_id
       WHERE d.kind = 'alert' AND d.follow_id = ? AND d.status != 'skipped'
         AND d.destination LIKE 'channel:%'
       ORDER BY e.published_at DESC, e.id DESC LIMIT 1`,
      followId,
    );
    return row && toEvent(row);
  }

  findEvent(
    sourceId: number,
    kind: string,
    externalId: string,
  ): EventRow | undefined {
    const row = this.get(
      'SELECT * FROM events WHERE source_id = ? AND kind = ? AND external_id = ?',
      sourceId,
      kind,
      externalId,
    );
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

  /**
   * Queues an alert. Returns false if this event already has one for this
   * destination. With `skipped`, it is recorded as filtered out instead, so
   * the activity log can say why nothing was posted.
   */
  insertAlertDelivery(
    input: {
      eventId: number;
      followId: number;
      destination: Destination;
      dueAt: number;
      nonce: string;
      skipped?: string;
      /** What it waits for: a digest, or the end of someone's quiet hours. */
      hold?: DeliveryHold;
      /** Why it waits, for Activity. */
      note?: string;
      /** Who it pings, when the source chose (Rob Run). */
      pings?: readonly string[];
    },
    now: number,
  ): boolean {
    return (
      this.run(
        `INSERT INTO deliveries (kind, event_id, follow_id, destination, status, last_error, due_at, next_attempt_at, nonce, created_at, hold, note, pings)
         VALUES ('alert', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
        input.eventId,
        input.followId,
        input.destination,
        input.skipped === undefined ? 'pending' : 'skipped',
        input.skipped?.slice(0, 500) ?? null,
        input.dueAt,
        input.dueAt,
        input.nonce,
        now,
        input.hold ?? null,
        input.note?.slice(0, 500) ?? null,
        input.pings === undefined ? null : JSON.stringify(input.pings),
      ).changes > 0
    );
  }

  /** Queues a change to a message already sent (or about to be), such as "Ended". */
  insertEditDelivery(
    input: {
      eventId: number;
      followId: number | null;
      destination: Destination;
      editOf: number;
      nonce: string;
    },
    now: number,
  ): boolean {
    return (
      this.run(
        `INSERT INTO deliveries (kind, event_id, follow_id, destination, edit_of, due_at, next_attempt_at, nonce, created_at)
         VALUES ('edit', ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
        input.eventId,
        input.followId,
        input.destination,
        input.editOf,
        now,
        now,
        input.nonce,
        now,
      ).changes > 0
    );
  }

  /**
   * Alerts waiting for one destination whose items came out before `before`:
   * what a "While I was offline" digest gathers.
   */
  staleAlerts(destination: Destination, before: number): DeliveryRow[] {
    return this.all(
      `SELECT d.* FROM deliveries d JOIN events e ON e.id = d.event_id
       WHERE d.kind = 'alert' AND d.status = 'pending' AND d.destination = ?
         AND e.published_at < ?
       ORDER BY e.published_at, d.id`,
      destination,
      before,
    ).map(toDelivery);
  }

  /**
   * Queues one digest in place of these alerts, which are marked as gathered
   * into it. `hold` is the kind of digest: undefined for "While I was offline".
   */
  insertDigest(
    input: {
      destination: Destination;
      deliveryIds: readonly number[];
      nonce: string;
      hold?: DeliveryHold;
      /** What Activity says about each alert gathered. */
      gathered?: string;
    },
    now: number,
  ): number {
    return this.transaction(() => {
      const row = must(
        this.get(
          `INSERT INTO deliveries (kind, notice_key, destination, due_at, next_attempt_at, nonce, created_at, hold)
           VALUES ('digest', ?, ?, ?, ?, ?, ?, ?)
           RETURNING id`,
          `digest:${input.hold ? `${input.hold}:` : ''}${input.destination}:${input.deliveryIds[0] ?? 0}`,
          input.destination,
          now,
          now,
          input.nonce,
          now,
          input.hold ?? null,
        ),
      );
      const id = num(row.id);
      for (const deliveryId of input.deliveryIds) {
        this.run(
          `UPDATE deliveries SET status = 'skipped', digest_id = ?, last_error = ?
           WHERE id = ? AND status = 'pending'`,
          id,
          input.gathered ?? 'Sent in a "While I was offline" digest',
          deliveryId,
        );
      }
      return id;
    });
  }

  /**
   * Alerts held for the same digest and destination that are due now: what
   * a daily, weekly or quiet-hours digest gathers.
   */
  heldAlerts(
    destination: Destination,
    hold: DeliveryHold,
    now: number,
  ): DeliveryRow[] {
    return this.all(
      `SELECT d.* FROM deliveries d JOIN events e ON e.id = d.event_id
       WHERE d.kind = 'alert' AND d.status = 'pending' AND d.destination = ?
         AND d.hold = ? AND d.next_attempt_at <= ?
       ORDER BY e.published_at, d.id`,
      destination,
      hold,
      now,
    ).map(toDelivery);
  }

  /** Holds a waiting alert or digest until later, with the reason. */
  holdDelivery(
    id: number,
    until: number,
    note: string,
    hold?: DeliveryHold,
  ): void {
    this.run(
      `UPDATE deliveries SET next_attempt_at = ?, note = ?, hold = COALESCE(?, hold)
       WHERE id = ? AND status = 'pending'`,
      until,
      note.slice(0, 500),
      hold ?? null,
      id,
    );
  }

  /** Adds to what Activity says about a delivery. */
  setNote(id: number, note: string): void {
    this.run(
      'UPDATE deliveries SET note = ? WHERE id = ?',
      note.slice(0, 500),
      id,
    );
  }

  /**
   * After the digest times change: alerts held for that digest go at the
   * new time instead, with a matching note.
   */
  rescheduleHolds(
    hold: 'daily' | 'weekly',
    at: number,
    note: string,
    now: number,
  ): number {
    return Number(
      this.run(
        `UPDATE deliveries SET next_attempt_at = ?, due_at = ?, note = ?
         WHERE status = 'pending' AND hold = ? AND attempts = 0 AND next_attempt_at > ?`,
        at,
        at,
        note,
        hold,
        now,
      ).changes,
    );
  }

  /**
   * Resend from Activity: the delivery goes back in the queue as new, built
   * again with today's settings, and sent with a new nonce so Discord
   * doesn't drop it as a repeat.
   */
  resendDelivery(id: number, nonce: string, now: number): boolean {
    return (
      this.run(
        `UPDATE deliveries SET status = 'pending', attempts = 0, attempt_started_at = NULL,
           payload = NULL, message_id = NULL, sent_at = NULL, last_error = NULL,
           digest_id = NULL, hold = CASE WHEN kind = 'digest' THEN hold ELSE NULL END,
           note = 'Resent from the dashboard', nonce = ?, due_at = ?, next_attempt_at = ?
         WHERE id = ? AND kind IN ('alert', 'notice', 'digest') AND status <> 'sending'`,
        nonce,
        now,
        now,
        id,
      ).changes > 0
    );
  }

  /**
   * Activity, newest first: alerts, digests and notices with what they were
   * about. `status` narrows it; `query` matches the source or item title.
   */
  activity(options: {
    limit: number;
    before?: number;
    status?: DeliveryStatus[];
    query?: string;
    followId?: number;
  }): ActivityRow[] {
    const where = ["d.kind <> 'edit'"];
    const values: SQLInputValue[] = [];
    if (options.before !== undefined) {
      where.push('d.id < ?');
      values.push(options.before);
    }
    if (options.status && options.status.length > 0) {
      where.push(`d.status IN (${options.status.map(() => '?').join(', ')})`);
      values.push(...options.status);
    }
    if (options.followId !== undefined) {
      where.push('d.follow_id = ?');
      values.push(options.followId);
    }
    if (options.query) {
      where.push(
        "(s.title LIKE ? ESCAPE '\\' OR e.title LIKE ? ESCAPE '\\' OR d.notice_text LIKE ? ESCAPE '\\')",
      );
      const like = `%${options.query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      values.push(like, like, like);
    }
    // Built from fixed text above only; every value is a parameter.
    return this.db
      .prepare(
        `SELECT d.*, e.title AS event_title, e.url AS event_url,
                e.published_at AS event_published_at,
                s.id AS joined_source_id, s.title AS source_title, s.provider AS source_provider
         FROM deliveries d
         LEFT JOIN events e ON e.id = d.event_id
         LEFT JOIN sources s ON s.id = e.source_id
         WHERE ${where.join(' AND ')}
         ORDER BY d.id DESC LIMIT ?`,
      )
      .all(...values, options.limit)
      .map((row) => ({
        ...toDelivery(row),
        eventTitle: optStr(row.event_title),
        eventUrl: optStr(row.event_url),
        publishedAt: optNum(row.event_published_at),
        sourceId: optNum(row.joined_source_id),
        sourceTitle: optStr(row.source_title),
        provider: optStr(row.source_provider),
      }));
  }

  // ---- people ---------------------------------------------------------------

  getUser(userId: string): UserRow | undefined {
    const row = this.get('SELECT * FROM users WHERE user_id = ?', userId);
    return row && toUser(row);
  }

  /** Everyone with personal settings, plus everyone attached to a follow. */
  people(): { userId: string; follows: number; user: UserRow | undefined }[] {
    const ids = new Set<string>();
    for (const row of this.all(
      'SELECT user_id FROM users UNION SELECT user_id FROM subscribers',
    ))
      ids.add(str(row.user_id));
    return [...ids].sort().map((userId) => ({
      userId,
      follows: this.subscriptionCount(userId),
      user: this.getUser(userId),
    }));
  }

  /** Changes someone's settings. Only the fields given change. */
  updateUser(
    userId: string,
    patch: Partial<Omit<UserRow, 'userId' | 'updatedAt'>>,
    now: number,
  ): UserRow {
    const current = this.getUser(userId);
    const next: UserRow = {
      userId,
      timeZone: null,
      quietStart: null,
      quietEnd: null,
      dmTheme: null,
      followLimit: null,
      ...current,
      ...patch,
      updatedAt: now,
    };
    this.run(
      `INSERT INTO users (user_id, time_zone, quiet_start, quiet_end, dm_theme, follow_limit, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         time_zone = excluded.time_zone, quiet_start = excluded.quiet_start,
         quiet_end = excluded.quiet_end, dm_theme = excluded.dm_theme,
         follow_limit = excluded.follow_limit, updated_at = excluded.updated_at`,
      userId,
      next.timeZone,
      next.quietStart,
      next.quietEnd,
      next.dmTheme,
      next.followLimit,
      now,
    );
    return next;
  }

  // ---- custom themes and saved text lines -------------------------------------

  savedThemes(): SavedThemeRow[] {
    return this.all('SELECT * FROM themes ORDER BY name COLLATE NOCASE').map(
      toSavedTheme,
    );
  }

  getSavedTheme(id: string): SavedThemeRow | undefined {
    const row = this.get('SELECT * FROM themes WHERE id = ?', id);
    return row && toSavedTheme(row);
  }

  /** Saves a theme. False if another theme already has the name. */
  saveTheme(
    input: { id: string; name: string; data: unknown },
    now: number,
  ): boolean {
    const clash = this.get(
      'SELECT id FROM themes WHERE name = ? COLLATE NOCASE AND id <> ?',
      input.name,
      input.id,
    );
    if (clash) return false;
    this.run(
      `INSERT INTO themes (id, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, data = excluded.data,
         updated_at = excluded.updated_at`,
      input.id,
      input.name,
      JSON.stringify(input.data),
      now,
      now,
    );
    return true;
  }

  /**
   * Deletes a theme. Follows, people and settings that used it go back to
   * what they inherit.
   */
  deleteTheme(id: string): boolean {
    return this.transaction(() => {
      this.run('UPDATE follows SET theme = NULL WHERE theme = ?', id);
      this.run('UPDATE users SET dm_theme = NULL WHERE dm_theme = ?', id);
      this.run(
        'DELETE FROM settings WHERE value = ? AND key LIKE ?',
        id,
        '%theme%',
      );
      return this.run('DELETE FROM themes WHERE id = ?', id).changes > 0;
    });
  }

  templates(): TemplateRow[] {
    return this.all('SELECT * FROM templates ORDER BY name COLLATE NOCASE').map(
      (row) => ({
        name: str(row.name),
        text: str(row.text),
        createdAt: num(row.created_at),
        updatedAt: num(row.updated_at),
      }),
    );
  }

  saveTemplate(name: string, text: string, now: number): void {
    this.run(
      `INSERT INTO templates (name, text, created_at, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
      name,
      text,
      now,
      now,
    );
  }

  deleteTemplate(name: string): boolean {
    return this.run('DELETE FROM templates WHERE name = ?', name).changes > 0;
  }

  /** The alerts a digest gathered, oldest item first. */
  digestMembers(digestId: number): DeliveryRow[] {
    return this.all(
      `SELECT d.* FROM deliveries d JOIN events e ON e.id = d.event_id
       WHERE d.digest_id = ? ORDER BY e.published_at, d.id`,
      digestId,
    ).map(toDelivery);
  }

  /** Queues a notice, such as a DM to the owner. A key is only ever sent once. */
  insertNotice(
    input: {
      key: string;
      destination: Destination;
      text: string;
      nonce: string;
      actions?: MessageAction[];
    },
    now: number,
  ): boolean {
    return (
      this.run(
        `INSERT INTO deliveries (kind, notice_key, notice_text, notice_actions, destination, due_at, next_attempt_at, nonce, created_at)
         VALUES ('notice', ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
        input.key,
        input.text,
        input.actions?.length ? JSON.stringify(input.actions) : null,
        input.destination,
        now,
        now,
        input.nonce,
        now,
      ).changes > 0
    );
  }

  // ---- page watches waiting for the owner -----------------------------------

  /** Saves a friend's page watch for the owner to decide on. Returns its ID. */
  insertWatchRequest(
    input: {
      userId: string;
      channelId: string;
      watchId: string;
      title: string;
      link: string;
    },
    now: number,
  ): number {
    const waiting = this.get(
      `SELECT id FROM watch_requests
       WHERE status = 'pending' AND user_id = ? AND channel_id = ? AND watch_id = ?`,
      input.userId,
      input.channelId,
      input.watchId,
    );
    if (waiting) return num(waiting.id);
    return Number(
      this.run(
        `INSERT INTO watch_requests (user_id, channel_id, watch_id, title, link, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        input.userId,
        input.channelId,
        input.watchId,
        input.title,
        input.link,
        now,
      ).lastInsertRowid,
    );
  }

  getWatchRequest(id: number): WatchRequestRow | undefined {
    const row = this.get('SELECT * FROM watch_requests WHERE id = ?', id);
    return row && toWatchRequest(row);
  }

  pendingWatchRequests(): WatchRequestRow[] {
    return this.all(
      `SELECT * FROM watch_requests WHERE status = 'pending' ORDER BY id`,
    ).map(toWatchRequest);
  }

  /** Approves or declines a waiting request. False if it was already decided. */
  decideWatchRequest(
    id: number,
    status: 'approved' | 'declined',
    now: number,
  ): boolean {
    return (
      this.run(
        `UPDATE watch_requests SET status = ?, decided_at = ?
         WHERE id = ? AND status = 'pending'`,
        status,
        now,
        id,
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

  /**
   * After a restore: everything waiting that was due by `cut` is marked as
   * not sent, with the reason, since the copy before the restore was there
   * to send it. Returns how many.
   */
  skipDueBy(cut: number, reason: string): number {
    return Number(
      this.run(
        `UPDATE deliveries SET status = 'skipped', last_error = ?
         WHERE status IN ('pending', 'sending') AND due_at <= ?`,
        reason.slice(0, 500),
        cut,
      ).changes,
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

  getSettingJson<T>(key: string): T | undefined {
    const value = this.getSetting(key);
    if (value === undefined) return undefined;
    try {
      return JSON.parse(value) as T;
    } catch {
      return undefined;
    }
  }

  setSettingJson(key: string, value: unknown): void {
    this.setSetting(key, JSON.stringify(value));
  }

  deleteSetting(key: string): void {
    this.run('DELETE FROM settings WHERE key = ?', key);
  }

  /** The keys of settings that start with `prefix`, in order. */
  settingKeys(prefix: string): string[] {
    return this.all(
      'SELECT key FROM settings WHERE substr(key, 1, ?) = ? ORDER BY key',
      prefix.length,
      prefix,
    ).map((row) => str(row.key));
  }

  // ---- the run report (Phase 7) ---------------------------------------------

  /** What happened to alerts since `since`: sent, in digests, filtered, failed. */
  reportCounts(
    since: number,
    now: number,
  ): {
    sent: number;
    digests: number;
    filtered: number;
    held: number;
    failed: number;
  } {
    const row = this.db
      .prepare(
        `SELECT
           SUM(kind = 'alert' AND status = 'sent' AND sent_at >= ?) AS sent,
           SUM(kind = 'digest' AND status = 'sent' AND sent_at >= ?) AS digests,
           SUM(kind = 'alert' AND status = 'skipped' AND digest_id IS NULL AND created_at >= ?) AS filtered,
           SUM(kind IN ('alert', 'digest') AND status = 'pending' AND next_attempt_at > ?) AS held,
           SUM(kind IN ('alert', 'digest') AND status = 'failed' AND created_at >= ?) AS failed
         FROM deliveries`,
      )
      .get(since, since, since, now, since);
    return {
      sent: num(row?.sent ?? 0),
      digests: num(row?.digests ?? 0),
      filtered: num(row?.filtered ?? 0),
      held: num(row?.held ?? 0),
      failed: num(row?.failed ?? 0),
    };
  }

  /**
   * Alerts that look the same (one source, one title) sent more than once
   * to one place since `since`, for releases within `withinMs` of each
   * other: a source that listed the same thing again under a new ID.
   */
  repeatedAlerts(
    since: number,
    withinMs: number,
  ): {
    destination: string;
    sourceTitle: string;
    title: string;
    times: number;
    lastAt: number;
    followId: number | null;
  }[] {
    return this.all(
      `SELECT d.destination, s.title AS source_title, e.title, COUNT(*) AS times,
              MAX(d.sent_at) AS last_at, MAX(d.follow_id) AS follow_id
       FROM deliveries d
       JOIN events e ON e.id = d.event_id
       JOIN sources s ON s.id = e.source_id
       WHERE d.kind = 'alert' AND d.status = 'sent' AND d.sent_at >= ?
       GROUP BY d.destination, e.source_id, e.title
       HAVING COUNT(*) > 1 AND MAX(e.published_at) - MIN(e.published_at) <= ?
       ORDER BY last_at DESC LIMIT 20`,
      since,
      withinMs,
    ).map((row) => ({
      destination: str(row.destination),
      sourceTitle: str(row.source_title),
      title: str(row.title),
      times: num(row.times),
      lastAt: num(row.last_at),
      followId: optNum(row.follow_id),
    }));
  }

  /** Alerts and digests still being retried that were first due before `before`. */
  stuckDeliveries(before: number): ActivityRow[] {
    const ids = this.all(
      `SELECT id FROM deliveries
       WHERE kind IN ('alert', 'digest') AND status IN ('pending', 'sending')
         AND attempts > 0 AND due_at < ?
       ORDER BY id DESC LIMIT 20`,
      before,
    ).map((row) => num(row.id));
    return ids.flatMap((id) => this.activity({ limit: 1, before: id + 1 }));
  }

  /**
   * Releases of followed, unpaused sources still saved well after they were
   * due (`before`): the check at their time hasn't posted them.
   */
  overdueUpcoming(
    before: number,
    now: number,
  ): {
    title: string;
    sourceTitle: string;
    airsAt: number;
    followId: number;
  }[] {
    return this.all(
      `SELECT u.title, u.airs_at, s.title AS source_title, MIN(f.id) AS follow_id
       FROM upcoming u
       JOIN sources s ON s.id = u.source_id
       JOIN follows f ON f.source_id = s.id
         AND (f.paused_until IS NULL OR f.paused_until <= ?)
       WHERE u.airs_at < ?
       GROUP BY u.id
       ORDER BY u.airs_at LIMIT 20`,
      now,
      before,
    ).map((row) => ({
      title: str(row.title),
      sourceTitle: str(row.source_title),
      airsAt: num(row.airs_at),
      followId: num(row.follow_id),
    }));
  }

  // ---- upcoming releases ---------------------------------------------------

  /** Replaces a source's saved upcoming releases. */
  replaceUpcoming(
    sourceId: number,
    items: {
      kind: string;
      externalId: string;
      title: string;
      url?: string | null;
      airsAt: number;
      releaseDate?: string | null;
      details?: Record<string, unknown>;
    }[],
    now: number,
  ): void {
    this.run('DELETE FROM upcoming WHERE source_id = ?', sourceId);
    for (const item of items) {
      this.run(
        `INSERT INTO upcoming (source_id, kind, external_id, title, url, airs_at, release_date, details, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (source_id, kind, external_id) DO UPDATE SET
           title = excluded.title, url = excluded.url, airs_at = excluded.airs_at,
           release_date = excluded.release_date, details = excluded.details,
           updated_at = excluded.updated_at`,
        sourceId,
        item.kind,
        item.externalId,
        item.title,
        item.url ?? null,
        item.airsAt,
        item.releaseDate ?? null,
        JSON.stringify(item.details ?? {}),
        now,
      );
    }
  }

  /** A source's saved upcoming releases, soonest first. */
  upcomingOf(sourceId: number): UpcomingRow[] {
    return this.all(
      'SELECT * FROM upcoming WHERE source_id = ? ORDER BY airs_at, id',
      sourceId,
    ).map(toUpcoming);
  }

  deleteUpcoming(id: number): void {
    this.run('DELETE FROM upcoming WHERE id = ?', id);
  }

  /** Saved releases known only by their date, of one source or all, with their source's provider. */
  datedUpcoming(sourceId?: number): (UpcomingRow & { provider: string })[] {
    return this.all(
      `SELECT u.*, s.provider AS provider FROM upcoming u
       JOIN sources s ON s.id = u.source_id
       WHERE u.release_date IS NOT NULL AND (? IS NULL OR u.source_id = ?)
       ORDER BY u.id`,
      sourceId ?? null,
      sourceId ?? null,
    ).map((row) => ({ ...toUpcoming(row), provider: str(row.provider) }));
  }

  /** Moves a saved release, and has its source checked by then at the latest. */
  moveUpcoming(id: number, airsAt: number): void {
    this.run('UPDATE upcoming SET airs_at = ? WHERE id = ?', airsAt, id);
    this.run(
      `UPDATE sources SET next_check_at = MIN(next_check_at, ?)
       WHERE id = (SELECT source_id FROM upcoming WHERE id = ?)`,
      airsAt,
      id,
    );
  }

  /** Releases of followed sources going out in [from, to), soonest first. */
  upcomingBetween(from: number, to: number, limit = 200): UpcomingEntry[] {
    return this.all(
      `SELECT u.*, s.provider AS provider, s.title AS source_title,
         (SELECT group_concat(f.channel_id) FROM follows f WHERE f.source_id = s.id) AS channel_ids
       FROM upcoming u JOIN sources s ON s.id = u.source_id
       WHERE u.airs_at >= ? AND u.airs_at < ?
         AND EXISTS (SELECT 1 FROM follows f WHERE f.source_id = s.id)
       ORDER BY u.airs_at, s.title, u.id
       LIMIT ?`,
      from,
      to,
      limit,
    ).map((row) => ({
      ...toUpcoming(row),
      provider: str(row.provider),
      sourceTitle: str(row.source_title),
      channelIds: optStr(row.channel_ids)?.split(',') ?? [],
    }));
  }

  // ---- connections ---------------------------------------------------------

  getConnection(service: string): ConnectionRow | undefined {
    const row = this.get(
      'SELECT * FROM connections WHERE service = ?',
      service,
    );
    if (!row) return undefined;
    return {
      service: str(row.service),
      account: optStr(row.account),
      secret: str(row.secret),
      scope: optStr(row.scope),
      grantedAt: num(row.granted_at),
      expiresAt: num(row.expires_at),
      updatedAt: num(row.updated_at),
    };
  }

  /** Saves a new login, replacing any earlier one. */
  saveConnection(input: Omit<ConnectionRow, 'updatedAt'>, now: number): void {
    this.run(
      `INSERT INTO connections (service, account, secret, scope, granted_at, expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (service) DO UPDATE SET
         account = excluded.account, secret = excluded.secret, scope = excluded.scope,
         granted_at = excluded.granted_at, expires_at = excluded.expires_at,
         updated_at = excluded.updated_at`,
      input.service,
      input.account,
      input.secret,
      input.scope,
      input.grantedAt,
      input.expiresAt,
      now,
    );
  }

  /** A refresh can hand out a new token. The grant date stays: refreshing doesn't extend it. */
  updateConnectionSecret(service: string, secret: string, now: number): void {
    this.run(
      'UPDATE connections SET secret = ?, updated_at = ? WHERE service = ?',
      secret,
      now,
      service,
    );
  }

  deleteConnection(service: string): void {
    this.run('DELETE FROM connections WHERE service = ?', service);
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
    missingSince: optNum(row.missing_since),
    renamedFrom: optStr(row.renamed_from),
    renamedAt: optNum(row.renamed_at),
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
    cardSize: optStr(row.card_size),
    accent: optStr(row.accent),
    buttons: json<string[] | null>(row.buttons, null),
    endedAt: optNum(row.ended_at),
  };
}

function toUser(row: Row): UserRow {
  return {
    userId: str(row.user_id),
    timeZone: optStr(row.time_zone),
    quietStart: optNum(row.quiet_start),
    quietEnd: optNum(row.quiet_end),
    dmTheme: optStr(row.dm_theme),
    followLimit: optNum(row.follow_limit),
    updatedAt: num(row.updated_at),
  };
}

function toSavedTheme(row: Row): SavedThemeRow {
  return {
    id: str(row.id),
    name: str(row.name),
    data: json<unknown>(row.data, {}),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

function toSubscriber(row: Row): SubscriberRow {
  return {
    id: num(row.id),
    followId: num(row.follow_id),
    userId: str(row.user_id),
    mode: str(row.mode) as SubscriberMode,
    options: json<Record<string, unknown>>(row.options, {}),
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

function toUpcoming(row: Row): UpcomingRow {
  return {
    id: num(row.id),
    sourceId: num(row.source_id),
    kind: str(row.kind),
    externalId: str(row.external_id),
    title: str(row.title),
    url: optStr(row.url),
    airsAt: num(row.airs_at),
    releaseDate: optStr(row.release_date),
    details: json<Record<string, unknown>>(row.details, {}),
    updatedAt: num(row.updated_at),
  };
}

function toWatchRequest(row: Row): WatchRequestRow {
  return {
    id: num(row.id),
    userId: str(row.user_id),
    channelId: str(row.channel_id),
    watchId: str(row.watch_id),
    title: str(row.title),
    link: str(row.link),
    status: str(row.status) as WatchRequestRow['status'],
    createdAt: num(row.created_at),
    decidedAt: optNum(row.decided_at),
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
    noticeActions: json<MessageAction[]>(row.notice_actions, []),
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
    digestId: optNum(row.digest_id),
    editOf: optNum(row.edit_of),
    hold: optStr(row.hold) as DeliveryHold | null,
    note: optStr(row.note),
    pings: json<string[] | null>(row.pings, null),
  };
}
