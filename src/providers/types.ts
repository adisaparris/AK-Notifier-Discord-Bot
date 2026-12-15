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
  | { sourceId: number; ok: false; error: string; retryAfterMs?: number };

export interface CheckResult {
  results: SourceResult[];
}

export interface Ctx {
  now(): number;
  log: Logger;
  dataDir: string;
  /** Counts calls against a service's daily quota, for /status. */
  countApiCall(service: string, count?: number): void;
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
}

export interface Provider {
  id: string;
  label: string;
  category: Category;
  /** schedule = air time is known ahead */
  mode: 'poll' | 'schedule';
  /** Drives the Discord form and the dashboard form. */
  filters: z.ZodType;
  /** Most sources one check() call takes at once. */
  batchSize?: number;
  resolve(input: string): Promise<Candidate[]>;
  check(sources: Source[], ctx: Ctx): Promise<CheckResult>;
  intervalMs(sourceCount: number): number;
  card(event: Event, source: { title: string }): CardData;
}
