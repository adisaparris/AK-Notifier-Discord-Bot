import type { DeliveryRow, Store } from '../db/store.js';
import { type Clock, HOUR, MINUTE, SECOND, utcDay } from './clock.js';
import { errorMessage, type Logger } from './logger.js';
import { digestTitle } from './compose.js';
import {
  type Destination,
  dmDestination,
  type OutgoingMessage,
  parseDestination,
} from './message.js';
import { newNonce, type Notices } from './notices.js';
import { quietUntil } from './people.js';
import { timeLabel } from './release.js';
import { isStale, STALE_AFTER_MS } from './rules.js';

/** What the delivery worker needs from Discord (or the offline stand-in). */
export interface Sender {
  /**
   * Sends a message. The nonce is the same on every try of one delivery, so
   * Discord drops a repeat that arrives within a few minutes.
   */
  send(
    destination: Destination,
    message: OutgoingMessage,
    nonce: string,
  ): Promise<{ messageId: string }>;
  /**
   * Looks through the destination's recent messages for one this bot sent at
   * or after `since` that matches. Used after a crash, when a send may or may
   * not have gone through.
   */
  findSent(
    destination: Destination,
    message: OutgoingMessage,
    since: number,
  ): Promise<string | undefined>;
  /** Replaces a message the bot sent, such as a stream's alert once it ends. */
  edit(
    destination: Destination,
    messageId: string,
    message: OutgoingMessage,
  ): Promise<void>;
}

export class SendError extends Error {
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;

  constructor(
    message: string,
    options: { retryable: boolean; retryAfterMs?: number; cause?: unknown },
  ) {
    super(message, { cause: options.cause });
    this.name = 'SendError';
    this.retryable = options.retryable;
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** Waits between tries: growing, then give up and tell the owner. */
export const RETRY_DELAYS = [
  30 * SECOND,
  1 * MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  30 * MINUTE,
  1 * HOUR,
  2 * HOUR,
] as const;
export const MAX_ATTEMPTS = RETRY_DELAYS.length + 1;

export type BuiltMessage = OutgoingMessage | { skip: string };

export interface DeliveryWorkerOptions {
  store: Store;
  sender: Sender;
  clock: Clock;
  log: Logger;
  notices: Notices;
  buildMessage: (delivery: DeliveryRow) => BuiltMessage | Promise<BuiltMessage>;
  /** Runs after Discord accepted a message and before it is recorded. */
  afterSend?: (delivery: DeliveryRow, message: OutgoingMessage) => void;
  /** The server's time zone, for quiet hours of people who haven't set their own. */
  timeZone?: string;
}

/**
 * Sends queued deliveries. The order of steps is what makes it safe:
 *
 * 1. Mark the delivery "sending" in the database (and save the exact message).
 * 2. Send it with its nonce.
 * 3. Mark it "sent" with Discord's message ID.
 *
 * If the bot dies between 1 and 3, recoverInDoubt() on the next start looks
 * for the message in the channel before sending again, so a crash gives
 * exactly one message rather than zero or two.
 */
export class DeliveryWorker {
  private readonly options: DeliveryWorkerOptions;
  private timer: NodeJS.Timeout | undefined;
  private stopping = false;
  private current: Promise<unknown> = Promise.resolve();

  constructor(options: DeliveryWorkerOptions) {
    this.options = options;
  }

  start(intervalMs = 1000): void {
    this.stopping = false;
    const loop = (): void => {
      if (this.stopping) return;
      this.current = this.runOnce()
        .catch((error: unknown) => {
          this.options.log.error('Delivery loop error', { error });
        })
        .finally(() => {
          if (!this.stopping) this.timer = setTimeout(loop, intervalMs);
        });
    };
    loop();
  }

  /** Finishes the send in progress, then stops. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    await this.current;
  }

  /** Settles deliveries left "sending" by a crash. Run once at start, before start(). */
  async recoverInDoubt(): Promise<void> {
    const { store, sender, clock, log } = this.options;
    for (const delivery of store.inDoubtDeliveries()) {
      if (delivery.kind === 'edit') {
        // Editing a message twice does no harm: just do it again.
        store.markRetry(delivery.id, clock.now(), 'Interrupted');
        continue;
      }
      const since = delivery.attemptStartedAt ?? delivery.createdAt;
      let found: string | undefined;
      try {
        found = delivery.payload
          ? await sender.findSent(delivery.destination, delivery.payload, since)
          : undefined;
      } catch (error) {
        log.warn(
          'Could not check whether an interrupted message arrived; sending it again',
          {
            delivery: delivery.id,
            error,
          },
        );
      }
      if (found) {
        store.markSent(delivery.id, found, clock.now());
        if (delivery.payload) this.afterSent(delivery, delivery.payload);
        log.info(
          'An interrupted message had arrived before the restart; not sending it again',
          {
            delivery: delivery.id,
            message: found,
          },
        );
      } else {
        store.markRetry(
          delivery.id,
          clock.now(),
          'Interrupted before Discord confirmed it',
        );
        log.info('An interrupted message had not arrived; sending it again', {
          delivery: delivery.id,
        });
      }
    }
  }

  /** Sends everything that is due, one at a time. Returns how many it tried. */
  async runOnce(): Promise<number> {
    const { store } = this.options;
    const due = store.dueDeliveries(this.options.clock.now(), 20);
    for (const listed of due) {
      if (this.stopping) break;
      // Read again: an earlier one in this batch may have gathered it into
      // a digest, or a restart may have finished it.
      const delivery = store.getDelivery(listed.id);
      if (delivery?.status !== 'pending') continue;
      await this.attempt(delivery);
    }
    return due.length;
  }

  private async attempt(delivery: DeliveryRow): Promise<void> {
    const { store, sender, clock, log } = this.options;

    if (delivery.kind === 'alert') {
      if (delivery.hold) return this.gatherHeld(delivery, delivery.hold);
      if (await this.gatherDigest(delivery)) return;
    }
    if (!delivery.payload && this.heldForQuietHours(delivery)) return;
    let editing: string | undefined;
    if (delivery.kind === 'edit') {
      editing = this.editTarget(delivery);
      if (editing === undefined) return;
    }

    let message = delivery.payload;
    if (!message) {
      let built: BuiltMessage;
      try {
        built = await this.options.buildMessage(delivery);
      } catch (error) {
        store.markFailed(
          delivery.id,
          `Could not build the message: ${errorMessage(error)}`,
        );
        log.error('Could not build a message', {
          delivery: delivery.id,
          error,
        });
        return;
      }
      if ('skip' in built) {
        store.markSkipped(delivery.id, built.skip);
        log.info('Skipped a delivery', {
          delivery: delivery.id,
          reason: built.skip,
        });
        return;
      }
      message = built;
    }

    store.markSending(delivery.id, message, clock.now());
    let messageId: string;
    try {
      if (editing === undefined) {
        ({ messageId } = await sender.send(
          delivery.destination,
          message,
          delivery.nonce,
        ));
      } else {
        await sender.edit(delivery.destination, editing, message);
        messageId = editing;
      }
    } catch (error) {
      this.handleFailure(delivery, error);
      return;
    }
    this.options.afterSend?.(delivery, message);
    store.markSent(delivery.id, messageId, clock.now());
    this.afterSent(delivery, message);
    log.info('Sent', {
      delivery: delivery.id,
      kind: delivery.kind,
      to: delivery.destination,
      message: messageId,
    });
  }

  /**
   * After an outage: if this alert's item is old and the same destination has
   * other old alerts waiting, they all go out as one "While I was offline"
   * digest instead. Returns true when it did that.
   */
  private async gatherDigest(delivery: DeliveryRow): Promise<boolean> {
    const { store, clock, log } = this.options;
    const now = clock.now();
    const event =
      delivery.eventId === null ? undefined : store.getEvent(delivery.eventId);
    if (!event || !isStale(event.publishedAt, now)) return false;
    const stale = store.staleAlerts(delivery.destination, now - STALE_AFTER_MS);
    if (stale.length < 2) return false;
    const digestId = store.insertDigest(
      {
        destination: delivery.destination,
        deliveryIds: stale.map((alert) => alert.id),
        nonce: newNonce(),
      },
      now,
    );
    log.info('Gathered late alerts into one digest', {
      to: delivery.destination,
      alerts: stale.length,
    });
    const digest = store.getDelivery(digestId);
    if (digest) await this.attempt(digest);
    return true;
  }

  /**
   * A daily or weekly digest, or someone's quiet-hours summary, is due: every
   * alert held for it at this destination goes out as one message.
   */
  private async gatherHeld(
    delivery: DeliveryRow,
    hold: NonNullable<DeliveryRow['hold']>,
  ): Promise<void> {
    const { store, clock, log } = this.options;
    const now = clock.now();
    const held = store.heldAlerts(delivery.destination, hold, now);
    if (held.length === 0) return;
    const digestId = store.insertDigest(
      {
        destination: delivery.destination,
        deliveryIds: held.map((alert) => alert.id),
        nonce: newNonce(),
        hold,
        gathered:
          hold === 'quiet'
            ? 'Sent in the summary when quiet hours ended'
            : `Sent in the ${digestTitle(hold).toLowerCase()}`,
      },
      now,
    );
    log.info('Gathered held alerts into one message', {
      to: delivery.destination,
      kind: hold,
      alerts: held.length,
    });
    const digest = store.getDelivery(digestId);
    if (digest) await this.attempt(digest);
  }

  /**
   * A DM to someone in quiet hours waits until they end. An alert joins
   * their summary; a digest just waits.
   */
  private heldForQuietHours(delivery: DeliveryRow): boolean {
    if (delivery.kind !== 'alert' && delivery.kind !== 'digest') return false;
    const { type, id } = parseDestination(delivery.destination);
    if (type !== 'dm') return false;
    const { store, clock } = this.options;
    const zone = this.options.timeZone ?? 'UTC';
    const until = quietUntil(store, id, clock.now(), zone);
    if (until === undefined) return false;
    store.holdDelivery(
      delivery.id,
      until,
      `Held: quiet hours until ${timeLabel(until, zone)}`,
      delivery.kind === 'alert' ? 'quiet' : undefined,
    );
    return true;
  }

  /**
   * After a channel message that left out people in quiet hours: each gets
   * the alerts in a summary DM when their quiet hours end, and Activity says
   * who wasn't pinged.
   */
  private afterSent(delivery: DeliveryRow, message: OutgoingMessage): void {
    const quiet = message.meta?.quiet ?? [];
    if (quiet.length === 0) return;
    const { store, clock } = this.options;
    const now = clock.now();
    const zone = this.options.timeZone ?? 'UTC';
    const alerts =
      delivery.kind === 'digest'
        ? store.digestMembers(delivery.id)
        : [delivery];
    const where = parseDestination(delivery.destination);
    for (const user of quiet) {
      const until = quietUntil(store, user, now, zone) ?? now;
      for (const alert of alerts) {
        if (alert.eventId === null || alert.followId === null) continue;
        store.insertAlertDelivery(
          {
            eventId: alert.eventId,
            followId: alert.followId,
            destination: dmDestination(user),
            dueAt: until,
            nonce: newNonce(),
            hold: 'quiet',
            note: `Not pinged in <#${where.id}> during quiet hours: in their summary at ${timeLabel(until, zone)}`,
          },
          now,
        );
      }
    }
    store.setNote(
      delivery.id,
      `Posted without pinging ${quiet.map((user) => `<@${user}>`).join(', ')} (quiet hours)`,
    );
  }

  /**
   * The message an edit changes. Undefined when there is nothing to do yet
   * (the original is still waiting) or at all (it was never sent).
   */
  private editTarget(delivery: DeliveryRow): string | undefined {
    const { store, clock } = this.options;
    const original =
      delivery.editOf === null ? undefined : store.getDelivery(delivery.editOf);
    if (original?.status === 'pending' || original?.status === 'sending') {
      store.markRetry(
        delivery.id,
        clock.now() + RETRY_DELAYS[1],
        'Waiting for the original message to be sent',
      );
      return undefined;
    }
    if (original?.status !== 'sent' || original.messageId === null) {
      store.markSkipped(
        delivery.id,
        'The original message was never sent, so there is nothing to change',
      );
      return undefined;
    }
    return original.messageId;
  }

  private handleFailure(delivery: DeliveryRow, error: unknown): void {
    const { store, clock, log, notices } = this.options;
    const now = clock.now();
    const attempts = delivery.attempts + 1;
    const reason = errorMessage(error);
    const retryable = error instanceof SendError ? error.retryable : true;

    if (retryable && attempts < MAX_ATTEMPTS) {
      const wait = Math.max(
        RETRY_DELAYS[attempts - 1] ?? RETRY_DELAYS[0],
        error instanceof SendError ? (error.retryAfterMs ?? 0) : 0,
      );
      store.markRetry(delivery.id, now + wait, reason);
      log.warn('Send failed; will try again', {
        delivery: delivery.id,
        attempt: attempts,
        inSeconds: Math.round(wait / SECOND),
        error: reason,
      });
      return;
    }

    store.markFailed(delivery.id, reason);
    log.error('Send failed for good', {
      delivery: delivery.id,
      attempts,
      error: reason,
    });
    if (delivery.kind === 'alert') {
      const { type, id } = parseDestination(delivery.destination);
      const where = type === 'channel' ? `<#${id}>` : `<@${id}>'s DMs`;
      notices.notifyOwner(
        `delivery-failed:${delivery.destination}:${utcDay(now)}`,
        `⚠️ An alert could not be posted to ${where}.\nReason: ${reason}\n` +
          'I will keep trying new alerts there, but will not message you about it again today.',
      );
    }
  }
}
