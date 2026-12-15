import { escapeMarkdown } from 'discord.js';
import type { CardData } from '../providers/types.js';
import type { OutgoingMessage } from './message.js';

// Builds the plain text line of an alert (PLAN.md section 3):
// name first, mentions last, under 100 characters before the mentions,
// Markdown escaped, and pings limited to exactly the people subscribed.

export const TEXT_LINE_LIMIT = 100;
/** Spotify's rules: its podcasts' button always reads this. */
export const SPOTIFY_BUTTON = 'Listen on Spotify';
const DISCORD_CONTENT_LIMIT = 2000;

/** Shows text exactly as written: no Markdown, and mention syntax can't look like a mention. */
export function plainText(text: string): string {
  return escapeMarkdown(text, {
    heading: true,
    bulletedList: true,
    numberedList: true,
    maskedLink: true,
  })
    .replace(/@(everyone|here)/gi, '@​$1')
    .replace(/<(@[!&]?|#)(\d+)>/g, '<​$1$2>');
}

/** Cuts text to a number of characters, ending with an ellipsis if it was longer. */
export function truncate(text: string, limit: number): string {
  const characters = Array.from(text);
  if (characters.length <= limit) return text;
  return `${characters
    .slice(0, limit - 1)
    .join('')
    .trimEnd()}…`;
}

export function textLine(card: CardData): string {
  return truncate(card.text ?? `${card.name}: ${card.title}`, TEXT_LINE_LIMIT);
}

export function buildAlertMessage(
  card: CardData,
  pingUserIds: readonly string[],
  meta?: OutgoingMessage['meta'],
): OutgoingMessage {
  const users = [...new Set(pingUserIds)];
  const mentions = users.map((id) => `<@${id}>`).join(' ');
  const line = plainText(textLine(card));
  const message: OutgoingMessage = {
    content: mentions ? `${line} ${mentions}` : line,
    allowedUserIds: users,
  };
  if (card.link && isWebLink(card.link)) {
    message.linkButton = {
      label: card.spotify ? SPOTIFY_BUTTON : card.linkLabel,
      url: card.link,
    };
  }
  if (meta) message.meta = meta;
  return message;
}

export function buildNoticeMessage(text: string): OutgoingMessage {
  return {
    content: truncate(text, DISCORD_CONTENT_LIMIT),
    allowedUserIds: [],
  };
}

function isWebLink(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return (protocol === 'https:' || protocol === 'http:') && url.length <= 512;
  } catch {
    return false;
  }
}
