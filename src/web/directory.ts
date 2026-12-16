import type { Named } from './api-types.js';

// Names for the dashboard: channels and people are IDs in the database, and
// Discord knows what they are called. Offline (no Discord), IDs are shown.

export interface Directory {
  /** The home server's text and announcement channels, in Discord's order. */
  channels(): Named[];
  /** Display names for these people; any it can't find are left out. */
  names(userIds: readonly string[]): Promise<Map<string, string>>;
}

export const noDirectory: Directory = {
  channels: () => [],
  names: () => Promise.resolve(new Map()),
};
