import type { Store, UserRow } from '../db/store.js';
import {
  clockLabel,
  localMinutes,
  nextClockTime,
  parseClock,
} from './release.js';

// Personal settings (PLAN.md section 7, "Per person"): time zone, quiet
// hours, DM theme and follow limit. Quiet hours never stop a channel message:
// the person in them isn't pinged, and gets one DM summary when they end.

/** Someone's time zone: their own, or the server's. */
export function timeZoneOf(
  user: UserRow | undefined,
  serverTimeZone: string,
): string {
  return user?.timeZone ?? serverTimeZone;
}

/** True if quiet hours are set (start and end differ). */
export function hasQuietHours(
  user: UserRow | undefined,
): user is UserRow & { quietStart: number; quietEnd: number } {
  return (
    user !== undefined &&
    user.quietStart !== null &&
    user.quietEnd !== null &&
    user.quietStart !== user.quietEnd
  );
}

/**
 * If this person is in quiet hours now, when they end. Undefined if they
 * aren't. Hours that cross midnight, such as 22:00 to 07:00, work.
 */
export function quietUntil(
  store: Store,
  userId: string,
  now: number,
  serverTimeZone: string,
): number | undefined {
  const user = store.getUser(userId);
  if (!hasQuietHours(user)) return undefined;
  const zone = timeZoneOf(user, serverTimeZone);
  const minutes = localMinutes(now, zone);
  const { quietStart: start, quietEnd: end } = user;
  const inside =
    start < end
      ? minutes >= start && minutes < end
      : minutes >= start || minutes < end;
  return inside ? nextClockTime(now, end, zone) : undefined;
}

/** "10:00 PM to 7:00 AM", or "off". */
export function quietLabel(user: UserRow | undefined): string {
  if (!hasQuietHours(user)) return 'off';
  return `${clockLabel(user.quietStart)} to ${clockLabel(user.quietEnd)}`;
}

/** Quiet hours typed as "22:00" and "07:00". Both empty turns them off. */
export function parseQuietHours(
  start: string,
  end: string,
):
  | { ok: true; quietStart: number | null; quietEnd: number | null }
  | { ok: false; problem: string } {
  if (start.trim() === '' && end.trim() === '')
    return { ok: true, quietStart: null, quietEnd: null };
  const from = parseClock(start);
  const to = parseClock(end);
  if (from === undefined || to === undefined)
    return {
      ok: false,
      problem: 'Quiet hours need a start and an end, such as 22:00 and 07:00.',
    };
  if (from === to)
    return {
      ok: false,
      problem: 'Quiet hours must start and end at different times.',
    };
  return { ok: true, quietStart: from, quietEnd: to };
}
