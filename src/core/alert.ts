import { escapeMarkdown } from 'discord.js';
import type { CardData } from '../providers/types.js';
import type { OutgoingMessage } from './message.js';
import { applyTemplate, templateValues } from './templates.js';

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

/** How the text line is written: a follow's template (core/templates.ts). */
export interface TextOptions {
  template?: string | undefined;
  /** When the item came out, for {time}. */
  publishedAt?: number;
}

/**
 * The alert's text line: the template filled in, or the source's own line.
 * A credit a service's terms require stays at the end whatever the template.
 */
export function textLine(card: CardData, options: TextOptions = {}): string {
  const own = card.text ?? `${card.name}: ${card.title}`;
  if (!options.template) return truncate(own, TEXT_LINE_LIMIT);
  const line =
    applyTemplate(
      options.template,
      templateValues(card, options.publishedAt),
    ) || own;
  const credit = card.credit;
  if (!credit || line.includes(credit)) return truncate(line, TEXT_LINE_LIMIT);
  return `${truncate(line, TEXT_LINE_LIMIT - Array.from(credit).length - 1)} ${credit}`;
}

export function buildAlertMessage(
  card: CardData,
  pingUserIds: readonly string[],
  meta?: OutgoingMessage['meta'],
  options: TextOptions & { linkButton?: boolean } = {},
): OutgoingMessage {
  const users = [...new Set(pingUserIds)];
  const mentions = users.map((id) => `<@${id}>`).join(' ');
  // {time}'s <t:…:t> passes through plainText unchanged.
  const line = plainText(textLine(card, options));
  const message: OutgoingMessage = {
    content: mentions ? `${line} ${mentions}` : line,
    allowedUserIds: users,
  };
  if (options.linkButton !== false && card.link && isWebLink(card.link)) {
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
