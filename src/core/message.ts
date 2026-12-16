// A message on its way to Discord, kept independent of discord.js so the
// engine can run (and be tested) without Discord.

/** A card picture, saved in <data>/cards/. */
export interface AttachedCard {
  /** File name inside the cards folder. */
  file: string;
  /** Alt text: the title and what happened. */
  alt: string;
}

export interface OutgoingMessage {
  /** The text line. For alerts it is what a phone's lock screen shows. */
  content: string;
  /** The card picture, attached under the text. */
  card?: AttachedCard;
  /** Exactly the users allowed to be pinged. Nobody else can be, whatever the text says. */
  allowedUserIds: string[];
  /** One link button, such as "Watch". */
  linkButton?: { label: string; url: string };
  /**
   * Buttons that act on a follow: "Ping me for this" and "More". In the
   * same row as the link button.
   */
  actions?: MessageAction[];
  /** Never sent. */
  meta?: {
    /** Lets the fake source ask for a simulated crash (see providers/fake). */
    crashAfterSend?: boolean;
    /**
     * People not pinged because they are in quiet hours. Once the message
     * is sent, each is queued a summary DM for when their quiet hours end.
     */
    quiet?: string[];
  };
}

export interface MessageAction {
  /** What the bot does when it is pressed: see discord/buttons.ts. */
  id: string;
  label: string;
}

/** Where a message goes: a server channel or someone's DMs. */
export type Destination = `channel:${string}` | `dm:${string}`;

export function channelDestination(channelId: string): Destination {
  return `channel:${channelId}`;
}

export function dmDestination(userId: string): Destination {
  return `dm:${userId}`;
}

export function parseDestination(destination: string): {
  type: 'channel' | 'dm';
  id: string;
} {
  const match = /^(channel|dm):(\d+)$/.exec(destination);
  if (!match?.[1] || !match[2]) {
    throw new Error(`Not a destination: ${destination}`);
  }
  return { type: match[1] as 'channel' | 'dm', id: match[2] };
}
