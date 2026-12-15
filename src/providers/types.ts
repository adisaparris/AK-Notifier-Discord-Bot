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
   * A Spotify podcast: the cover is never cropped or covered, the card shows
   * Spotify's logo and the button reads "Listen on Spotify" (PLAN.md section 6).
   */
  spotify?: boolean;
  /** The text line. Defaults to "<name>: <title>". Keep it under 100 characters. */
  text?: string;
  /** Its row in a digest's List card. Defaults to the title and first fact. */
  row?: { title: string; detail?: string };
}

/** A yes/no filter, shown as one choice in a multi-select. */
export interface FilterToggle {
  key: string;
  label: string;
  description?: string;
}

export interface Provider {
  id: string;
  label: string;
  category: Category;
  /** schedule = air time is known ahead */
  mode: 'poll' | 'schedule';
  /**
   * Drives the Discord form and the dashboard form. Parsing {} gives the
   * defaults, and parsing a saved value fills in anything added since.
   */
  filters: z.ZodType;
  /** The yes/no filters, in the order /edit shows them. */
  filterToggles?: FilterToggle[];
  /** Whether "minimum length" means something for this source. */
  hasMinLength?: boolean;
  /**
   * Whether a follow with these filters wants this event. Returns the reason
   * when it doesn't, for the activity log.
   */
  accepts?(event: Event, filters: unknown): string | undefined;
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
  card(event: Event, source: { title: string }): CardData;
}
