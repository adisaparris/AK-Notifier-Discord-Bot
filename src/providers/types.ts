import type { z } from 'zod';
import type { Logger } from '../core/logger.js';

// The interface every source implements (PLAN.md section 4). Adding a source
// means adding one folder under providers/.

export type Category =
  | 'podcasts'
  | 'youtube'
  | 'shows'
  | 'anime'
  | 'twitch'
  | 'games'
  | 'manga'
  | 'movies'
  | 'sites';

/** One match for something a person typed: a link, @handle or name. */
export interface Candidate {
  externalId: string;
  title: string;
  link?: string;
  art?: string;
  subtitle?: string;
  /**
   * The source that follows this match, when it isn't the one searched,
   * such as a page to watch offered when a site has no feed.
   */
  provider?: string;
}

/** A followed thing, as handed to check(). */
export interface Source {
  id: number;
  externalId: string;
  title: string;
  checkState: unknown;
}

/** Something a check found. Old and new items alike: the engine decides what is new. */
export interface FoundItem {
  kind: string;
  externalId: string;
  title: string;
  url?: string;
  publishedAt: number;
  /**
   * A release known only by its date ("YYYY-MM-DD" in the server's time
   * zone), such as a streaming show with no air time, or a movie. It goes
   * out at the drop time, and publishedAt is ignored.
   */
  releaseDate?: string;
  details?: Record<string, unknown>;
  /**
   * This item changes the message of an earlier one instead of posting its
   * own, such as a stream that ended editing its "Live now" alert.
   */
  updates?: { kind: string; externalId: string };
}

export type SourceResult =
  | {
      sourceId: number;
      ok: true;
      items: FoundItem[];
      checkState?: unknown;
      title?: string;
      link?: string;
      art?: string;
      /**
       * Scheduled items for /upcoming, from a source that polls, such as a
       * premiere's start time. Replaces what was saved; leave it out to keep
       * it. A source whose mode is 'schedule' doesn't need this: its items
       * with a time still ahead are saved as upcoming instead of posting.
       */
      upcoming?: FoundItem[];
      /**
       * Check again by then at the latest, for a moment the source must not
       * miss (Rob Run's "opening soon"). Ignored when the next check is sooner.
       */
      checkAgainAt?: number;
    }
  | {
      sourceId: number;
      ok: false;
      error: string;
      retryAfterMs?: number;
      /**
       * 'service': the whole service failed (down, out of quota, key
       * rejected), not this source. The owner gets one message for the
       * service instead of one per source.
       */
      scope?: 'service' | 'source';
      /** The service says this no longer exists: /following shows a warning. */
      notFound?: boolean;
      /** Check state to keep even though the check failed. */
      checkState?: unknown;
    };

export interface CheckResult {
  results: SourceResult[];
  /**
   * Something the owner should know that doesn't stop alerts, such as
   * "YouTube rejected the API key, so RSS is in use". Sent at most once a day
   * per key.
   */
  warning?: { key: string; text: string };
}

export interface Ctx {
  now(): number;
  log: Logger;
  dataDir: string;
  /** Counts calls against a service's daily quota, for /status. */
  countApiCall: (service: string, count?: number) => void;
}

/** A saved event, as handed to card(). */
export interface Event {
  id: number;
  kind: string;
  externalId: string;
  title: string;
  url: string | null;
  publishedAt: number;
  details: Record<string, unknown>;
}

/** Someone attached to a follow, as handed to audience(). */
export interface Person {
  userId: string;
  /** 'ping' in the channel, or 'dm'. Nobody 'silent' is handed over. */
  mode: 'ping' | 'dm';
  /** Their own settings on this follow (Rob Run): {} for most. */
  options: Record<string, unknown>;
  /** When they were last sent an alert from this follow. */
  lastAlertAt: number | undefined;
}

/**
 * Who of the people on a follow get an event: their user IDs, and details
 * to add to the event for its alert (such as "+3 more since the last alert").
 * `none`: nobody's settings match, so nothing is posted, and the reason goes
 * to Activity.
 */
export type Audience =
  { users: string[]; details?: Record<string, unknown> } | { none: string };

/** Extra buttons on an alert, before "Ping me" and "More". */
export interface CardAction {
  /** What the bot does when it is pressed: see discord/robrun.ts. */
  id: string;
  label: string;
}

/** What an alert shows. The renderer (Phase 2) draws the card from it. */
export interface CardData {
  /** "New episode" */
  label: string;
  /** The followed thing's name: "Saltwater Kings" */
  name: string;
  /** "S2 E7: The Drowned Bell" */
  title: string;
  subtitle?: string;
  /** Up to three short facts. */
  facts: string[];
  art?: string;
  link?: string;
  /** Button text: "Watch", "Listen on Spotify", "Open". */
  linkLabel: string;
  /**
   * Plain, whatever the category's layout: large type and the category icon,
   * no picture (PLAN.md section 6), as for patch notes and new versions.
   */
  plain?: true;
  /**
   * A Spotify podcast: the cover is never cropped or covered, the card shows
   * Spotify's logo and the button reads "Listen on Spotify" (PLAN.md section 6).
   */
  spotify?: boolean;
  /** The text line. Defaults to "<name>: <title>". Keep it under 100 characters. */
  text?: string;
  /**
   * Values for a follow's text template (core/templates.ts), such as
   * { season: '2', episode: '7' }. {name}, {title}, {label} and {time} come
   * from the rest of the alert.
   */
  vars?: {
    season?: string;
    episode?: string;
    chapter?: string;
    duration?: string;
    price?: string;
    discount?: string;
  };
  /**
   * A credit a service's terms require on the text line, such as
   * "· IsThereAnyDeal". A text template can't drop it: it is added when
   * the template leaves it out.
   */
  credit?: string;
  /** Its row in a digest's List card. Defaults to the title and first fact. */
  row?: { title: string; detail?: string };
  /** A card icon other than the category's: Rob Run's cracked safe. */
  icon?: 'robrun';
  /**
   * The label colour on the built-in Cinematic theme, such as Rob Run's
   * Fresh Fish teal. Other themes, and a follow's own accent, win.
   */
  accent?: string;
  /**
   * The link is a credit a service's terms require ("Data: MetaForge"), so
   * its button shows even when the follow hides link buttons.
   */
  creditLink?: true;
  /** Buttons before "Ping me" and "More", such as "This is my server". */
  actions?: CardAction[];
  /** "Ping me for this" reads this instead, such as "Ping me for these". */
  pingLabel?: string;
  /** No "Ping me" button, such as on a Rob Run reminder. */
  hidePing?: true;
  /**
   * Several releases in one alert, such as a season's episodes out at once:
   * the card is a List with these rows, under `name` as the heading.
   */
  list?: { title: string; detail?: string; art?: string }[];
}

/** A yes/no filter, shown as one choice in a multi-select. */
export interface FilterToggle {
  key: string;
  label: string;
  description?: string;
  /** A setting rather than a kind of alert, such as spoiler-safe: shown as its label alone. */
  setting?: true;
}

/**
 * A filter with one value from a short list, shown as its own menu in /edit.
 * `dropTime` lists the hours of the day after "the server's default".
 */
export type FilterChoice =
  | {
      key: string;
      label: string;
      options: { value: string; label: string }[];
    }
  | { key: string; label: string; dropTime: true };

/**
 * A filter with any number of values from a list, shown as a multi-select in
 * /edit and saved as an array. None picked means all of them.
 */
export interface FilterSet {
  key: string;
  /** "Stores": the menu reads "Stores: Steam, GOG". */
  label: string;
  /** What none picked means: "Any store". */
  none: string;
  options: { value: string; label: string }[];
}

export interface FilterFormField {
  key: string;
  label: string;
  description?: string;
  placeholder?: string;
  /** Several lines. */
  paragraph?: true;
  maxLength: number;
  required?: true;
}

/** Filters typed into a form, opened from a button in /edit. */
export interface FilterForm {
  key: string;
  /** The button: "Target price…" */
  button: string;
  /** The form's title, at most 45 characters. */
  title: string;
  fields: FilterFormField[];
  /** What the fields show now. */
  values(filters: unknown): Record<string, string>;
  /** The filters to save and what to say, or what is wrong with what was typed. */
  parse(
    values: Record<string, string>,
    filters: unknown,
  ): { filters: Record<string, unknown>; saved: string } | { problem: string };
  /** Picking this value from a one-of-a-list filter opens the form instead. */
  opensFrom?: { key: string; value: string };
}

export interface Provider {
  id: string;
  label: string;
  category: Category;
  /**
   * schedule: air times are known ahead. Items whose time is still ahead are
   * saved for /upcoming, the source is checked again at that time in case it
   * moved, and if the service is down then, the saved schedule posts anyway.
   * A follow's `dropTime` filter ("HH:MM") sets when its date-only releases
   * go out.
   */
  mode: 'poll' | 'schedule';
  /**
   * Drives the Discord form and the dashboard form. Parsing {} gives the
   * defaults, and parsing a saved value fills in anything added since.
   */
  filters: z.ZodType;
  /** The yes/no filters, in the order /edit shows them. */
  filterToggles?: FilterToggle[];
  /** The one-of-a-list filters, each its own menu in /edit. */
  filterChoices?: FilterChoice[];
  /** The any-of-a-list filters, each its own multi-select in /edit. */
  filterSets?: FilterSet[];
  /** Filters typed in a form, each with its button in /edit. */
  filterForms?: FilterForm[];
  /** Whether "minimum length" means something for this source. */
  hasMinLength?: boolean;
  /**
   * Whether a follow with these filters wants this event. Returns the reason
   * when it doesn't, for the activity log.
   */
  accepts?(event: Event, filters: unknown): string | undefined;
  /**
   * When people on one follow want different things (Rob Run: each person's
   * server type, limit and reminders), which of them get this event. Called
   * after accepts(), with everyone who is pinged or DMed. Leave it out and
   * everyone attached gets everything.
   */
  audience?(
    event: Event,
    follow: { id: number; filters: unknown },
    people: readonly Person[],
    now: number,
  ): Audience;
  /** Most sources one check() call takes at once. */
  batchSize?: number;
  /** 0 to 1: how much to spread check times. Defaults to the scheduler's. */
  jitter?: number;
  /** Whether the text is a link this source understands, such as a channel URL. */
  isLink?(input: string): boolean;
  /** Why this source can't be used right now, such as a missing key. Undefined when it can. */
  unavailable?(): string | undefined;
  resolve(input: string): Promise<Candidate[]>;
  check(sources: Source[], ctx: Ctx): Promise<CheckResult>;
  intervalMs(sourceCount: number): number;
  /** The alert for an event. `filters` are the follow's, when there is one. */
  card(event: Event, source: { title: string }, filters?: unknown): CardData;
  /**
   * How /upcoming lists a saved release: the name to show (the source's
   * title when left out) and what is coming, such as "S2 E15: The Kings'
   * Crossing". `filters`: those of each follow that gets it, so one
   * spoiler-safe follow hides episode titles. Without it, the title.
   */
  upcomingLine?(
    event: Event,
    source: { title: string },
    filters: readonly unknown[],
  ): { name?: string; text: string };
}
