import type { Store } from '../db/store.js';
import { DAY } from './clock.js';
import type { Notices } from './notices.js';

// Spotify asks for a new login 180 days after the last one, whatever happens
// in between. The owner gets a DM 14 days and 3 days before, and one when it
// has run out. Each is sent once per login: the keys carry its grant time.

export const REMIND_DAYS = [14, 3] as const;

export function spotifyReminders(
  store: Store,
  notices: Notices,
  now: number,
  connectUrl: string | undefined,
): void {
  const connection = store.getConnection('spotify');
  if (!connection) return;
  const left = connection.expiresAt - now;
  const when = `<t:${Math.floor(connection.expiresAt / 1000)}:f>`;
  const how = connectUrl
    ? `Open ${connectUrl} on one of your devices with Tailscale on, or use Reconnect Spotify in /setup.`
    : 'Use Reconnect Spotify in /setup.';

  if (left <= 0) {
    notices.notifyOwner(
      `spotify-expired:${connection.grantedAt}`,
      `⚠️ The Spotify login ran out ${when}, so podcasts aren't being checked. ${how}`,
    );
    return;
  }
  // Only the nearest reminder, so a late start doesn't send both at once.
  const due = REMIND_DAYS.filter((days) => left <= days * DAY);
  const nearest = due[due.length - 1];
  if (nearest === undefined) return;
  notices.notifyOwner(
    `spotify-reminder:${nearest}:${connection.grantedAt}`,
    `🔔 Spotify needs a new login by ${when} (in ${Math.max(1, Math.ceil(left / DAY))} days), or podcasts stop being checked. ${how}`,
  );
}
