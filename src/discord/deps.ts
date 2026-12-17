import type { CardMaker } from '../core/cards.js';
import type { Clock } from '../core/clock.js';
import type { Config } from '../core/config.js';
import type { Logger } from '../core/logger.js';
import type { Store } from '../db/store.js';
import type { MetaForge } from '../providers/robrun/api.js';
import type { PageReader } from '../providers/sites/index.js';
import type { SpotifyAuth } from '../providers/spotify/auth.js';
import type { Candidate, Provider } from '../providers/types.js';

/** What the commands and menus need from the rest of the bot. */
export interface BotDeps {
  config: Config;
  store: Store;
  providers: readonly Provider[];
  clock: Clock;
  log: Logger;
  startedAt: number;
  version: string;
  /** Draws cards for /test, /theme and /setup. Without it, previews are text only. */
  cards?: CardMaker;
  /** Runs a new follow's first check at once, so the reply shows its latest release. */
  checkNow?: (sourceId: number) => Promise<void>;
  /** Spotify login and the owner's saved podcasts, for /setup. */
  spotify?: {
    auth: SpotifyAuth;
    savedShows(): Promise<Candidate[]>;
  };
  /** Reads a page for the page-watch form's preview. */
  pages?: PageReader;
  /** MetaForge, for /robrun server's search and "Pick my next server". */
  metaforge?: MetaForge;
  /** The private HTTPS address from `tailscale serve`, for the Connect Spotify button. */
  publicUrl?: string | undefined;
}
