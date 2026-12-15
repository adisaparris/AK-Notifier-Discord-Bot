import {
  ActionRowBuilder,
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

  constructor(client: Client) {
    this.client = client;
  }

  async send(
    destination: Destination,
    message: OutgoingMessage,
    nonce: string,
  ): Promise<{ messageId: string }> {
    try {
      const channel = await this.channel(destination);
      const sent = await channel.send(toDiscordMessage(message, nonce));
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

export function toDiscordMessage(
  message: OutgoingMessage,
  nonce?: string,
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
    components: message.linkButton
      ? [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setStyle(ButtonStyle.Link)
              .setLabel(message.linkButton.label)
              .setURL(message.linkButton.url),
          ),
        ]
      : [],
    // No link previews from text in titles. The card image arrives in Phase 2.
    flags: MessageFlags.SuppressEmbeds,
  };
  if (nonce) {
    options.nonce = nonce;
    options.enforceNonce = true;
  }
  return options;
}

const PERMANENT_HINTS: Record<number, string> = {
  10003: 'The channel no longer exists.',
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
