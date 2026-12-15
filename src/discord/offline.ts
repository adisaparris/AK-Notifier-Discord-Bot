import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { MINUTE } from '../core/clock.js';
import { type Sender, SendError } from '../core/deliveries.js';
import type { Logger } from '../core/logger.js';
import type { Destination, OutgoingMessage } from '../core/message.js';

/** How long Discord remembers a nonce ("the past few minutes"). */
export const NONCE_WINDOW_MS = 5 * MINUTE;

export interface OfflineMessage {
  id: string;
  destination: Destination;
  nonce: string;
  sentAt: number;
  content: string;
  allowedUserIds: string[];
  linkButton?: { label: string; url: string };
  /** The card picture's file in <data>/cards, and its alt text. */
  card?: { file: string; alt: string };
}

/**
 * Stands in for Discord when there are no keys: the demo, tests, and
 * DISCORD_MODE=offline. It behaves like Discord where it matters for
 * delivery: a repeated nonce within a few minutes returns the first message,
 * and recent messages can be looked up. With a file path, messages survive a
 * restart, so a crash can be tested end to end.
 */
export class OfflineDiscord implements Sender {
  readonly messages: OfflineMessage[];
  private readonly file: string | undefined;
  private readonly now: () => number;
  private readonly log: Logger | undefined;
  private failures: SendError[] = [];
  private nextId: number;

  constructor(
    options: { file?: string; now?: () => number; log?: Logger } = {},
  ) {
    this.file = options.file;
    this.now = options.now ?? (() => Date.now());
    this.log = options.log;
    this.messages =
      this.file && existsSync(this.file)
        ? (JSON.parse(readFileSync(this.file, 'utf8')) as OfflineMessage[])
        : [];
    this.nextId = this.messages.length + 1;
  }

  /** Makes the next sends fail with these errors, in order. */
  failNext(...errors: SendError[]): void {
    this.failures.push(...errors);
  }

  send(
    destination: Destination,
    message: OutgoingMessage,
    nonce: string,
  ): Promise<{ messageId: string }> {
    const failure = this.failures.shift();
    if (failure) return Promise.reject(failure);

    const now = this.now();
    const repeat = this.messages.find(
      (sent) => sent.nonce === nonce && now - sent.sentAt < NONCE_WINDOW_MS,
    );
    if (repeat) return Promise.resolve({ messageId: repeat.id });

    const sent: OfflineMessage = {
      id: `offline-${this.nextId++}`,
      destination,
      nonce,
      sentAt: now,
      content: message.content,
      allowedUserIds: [...message.allowedUserIds],
      ...(message.linkButton ? { linkButton: message.linkButton } : {}),
      ...(message.card ? { card: message.card } : {}),
    };
    this.messages.push(sent);
    this.save();
    this.log?.info(`Posted to ${destination}: ${sent.content}`, {
      pings: sent.allowedUserIds.length
        ? sent.allowedUserIds.join(',')
        : 'nobody',
      button: sent.linkButton?.label,
      card: sent.card?.file,
    });
    return Promise.resolve({ messageId: sent.id });
  }

  findSent(
    destination: Destination,
    message: OutgoingMessage,
    since: number,
  ): Promise<string | undefined> {
    const match = this.messages
      .slice(-50)
      .find(
        (sent) =>
          sent.destination === destination &&
          sent.sentAt >= since - 5000 &&
          sent.content === message.content,
      );
    return Promise.resolve(match?.id);
  }

  messagesTo(destination: Destination): OfflineMessage[] {
    return this.messages.filter((sent) => sent.destination === destination);
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(
      `${this.file}.tmp`,
      `${JSON.stringify(this.messages, null, 2)}\n`,
    );
    renameSync(`${this.file}.tmp`, this.file);
  }
}
