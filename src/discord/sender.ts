import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  ActionRowBuilder,
  type AttachmentPayload,
  ButtonBuilder,
  ButtonStyle,
  type Client,
  DiscordAPIError,
  HTTPError,
  type MessageCreateOptions,
  MessageFlags,
  RateLimitError,
  type SendableChannels,
} from 'discord.js';
import { type Sender, SendError } from '../core/deliveries.js';
import {
  type AttachedCard,
  type Destination,
  type OutgoingMessage,
  parseDestination,
} from '../core/message.js';

/**
 * Sends alerts as normal Discord messages (not Components V2), because push
 * notifications for V2 messages arrive with no text preview (PLAN.md section 3).
 */
export class DiscordSender implements Sender {
  private readonly client: Client;
  private readonly cardsDir: string | undefined;

  /** cardsDir: the folder alert cards are saved in (<data>/cards). */
  constructor(client: Client, options: { cardsDir?: string } = {}) {
    this.client = client;
    this.cardsDir = options.cardsDir;
  }

  async send(
    destination: Destination,
    message: OutgoingMessage,
    nonce: string,
  ): Promise<{ messageId: string }> {
    try {
      const channel = await this.channel(destination);
      const sent = await channel.send(
        toDiscordMessage(message, nonce, this.cardsDir),
      );
      return { messageId: sent.id };
    } catch (error) {
      throw toSendError(error);
    }
  }

  async findSent(
    destination: Destination,
    message: OutgoingMessage,
    since: number,
  ): Promise<string | undefined> {
    const channel = await this.channel(destination);
    const me = this.client.user?.id;
    const recent = await channel.messages.fetch({ limit: 50 });
    const match = recent.find(
      (sent) =>
        sent.author.id === me &&
        sent.createdTimestamp >= since - 5000 &&
        sent.content === message.content,
    );
    return match?.id;
  }

  async edit(
    destination: Destination,
    messageId: string,
    message: OutgoingMessage,
  ): Promise<void> {
    try {
      const channel = await this.channel(destination);
      const options = toDiscordMessage(message, undefined, this.cardsDir);
      await channel.messages.edit(messageId, {
        content: options.content ?? '',
        components: options.components ?? [],
        allowedMentions: options.allowedMentions ?? { parse: [] },
        flags: MessageFlags.SuppressEmbeds,
        // Replaces the old card with the new one.
        attachments: [],
        files: options.files ?? [],
      });
    } catch (error) {
      throw toSendError(error);
    }
  }

  private async channel(destination: Destination): Promise<SendableChannels> {
    const { type, id } = parseDestination(destination);
    if (type === 'dm') {
      const user = await this.client.users.fetch(id);
      return user.createDM();
    }
    const channel = await this.client.channels.fetch(id);
    if (!channel?.isSendable()) {
      throw new SendError(
        `Channel ${id} is not a channel the bot can post in.`,
        {
          retryable: false,
        },
      );
    }
    return channel;
  }
}

const CARD_FILE = /^[0-9a-f]{32}\.png$/;

/**
 * The card as a Discord attachment, with its alt text as the description.
 * Undefined when there is no card, or its file has gone: the alert then goes
 * out as text, which is better than not at all.
 */
export function cardAttachment(
  card: AttachedCard | undefined,
  cardsDir: string | undefined,
): AttachmentPayload | undefined {
  if (!card || !cardsDir || !CARD_FILE.test(card.file)) return undefined;
  const path = join(cardsDir, card.file);
  if (!existsSync(path)) return undefined;
  return { attachment: path, name: 'card.png', description: card.alt };
}

export function toDiscordMessage(
  message: OutgoingMessage,
  nonce?: string,
  cardsDir?: string,
): MessageCreateOptions {
  const options: MessageCreateOptions = {
    content: message.content,
    // Exactly these users and nobody else: no @everyone, no roles.
    allowedMentions: {
      parse: [],
      users: message.allowedUserIds,
      roles: [],
      repliedUser: false,
    },
    components: buttonRow(message),
    // No link previews from text in titles. The card is an attachment, which
    // this does not hide.
    flags: MessageFlags.SuppressEmbeds,
  };
  const card = cardAttachment(message.card, cardsDir);
  if (card) options.files = [card];
  if (nonce) {
    options.nonce = nonce;
    options.enforceNonce = true;
  }
  return options;
}

/** The alert's one row of buttons: [Watch] [Ping me for this] [More]. */
function buttonRow(
  message: OutgoingMessage,
): ActionRowBuilder<ButtonBuilder>[] {
  const buttons: ButtonBuilder[] = [];
  if (message.linkButton) {
    buttons.push(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel(message.linkButton.label)
        .setURL(message.linkButton.url),
    );
  }
  for (const action of message.actions ?? []) {
    buttons.push(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Secondary)
        .setLabel(action.label)
        .setCustomId(action.id),
    );
  }
  return buttons.length > 0
    ? [new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)]
    : [];
}

const PERMANENT_HINTS: Record<number, string> = {
  10003: 'The channel no longer exists.',
  10008: 'The message was deleted.',
  10013: 'That Discord user no longer exists.',
  50001: 'The bot cannot see that channel. Give it View Channels there.',
  50007: 'That person does not accept DMs from the bot.',
  50013:
    'The bot is missing a permission in that channel (Send Messages, Embed Links or Attach Files).',
};

/** Sorts a failure into "try again later" or "will never work". */
export function toSendError(error: unknown): SendError {
  if (error instanceof SendError) return error;
  if (error instanceof RateLimitError) {
    return new SendError('Discord rate limit', {
      retryable: true,
      retryAfterMs: error.retryAfter,
      cause: error,
    });
  }
  if (error instanceof DiscordAPIError) {
    const retryable = error.status === 429 || error.status >= 500;
    const hint =
      typeof error.code === 'number' ? PERMANENT_HINTS[error.code] : undefined;
    return new SendError(hint ? `${error.message}: ${hint}` : error.message, {
      retryable,
      cause: error,
    });
  }
  if (error instanceof HTTPError) {
    return new SendError(`Discord answered ${error.status}`, {
      retryable: true,
      cause: error,
    });
  }
  // Network trouble, timeouts and anything unexpected: try again later.
  return new SendError(error instanceof Error ? error.message : String(error), {
    retryable: true,
    cause: error,
  });
}
