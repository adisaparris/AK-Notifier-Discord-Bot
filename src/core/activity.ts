import type { ActivityRow } from '../db/store.js';
import { digestTitle } from './compose.js';
import { parseDestination } from './message.js';
import { timeLabel } from './release.js';

// What Activity shows for each delivery (PLAN.md section 8): what happened to
// it (sent, filtered out, held or failed) and why.

export type ActivityState =
  'sent' | 'digest' | 'filtered' | 'held' | 'sending' | 'failed';

export const ACTIVITY_LABELS: Record<ActivityState, string> = {
  sent: 'Sent',
  digest: 'In a digest',
  filtered: 'Filtered out',
  held: 'Held',
  sending: 'Sending',
  failed: 'Failed',
};

export interface ActivityEntry {
  id: number;
  kind: ActivityRow['kind'];
  state: ActivityState;
  /** Why, in a sentence. Every filtered or held alert has one. */
  reason: string;
  /** When it was queued, and when it was sent or is next tried. */
  createdAt: number;
  at: number | null;
  destination: { type: 'channel' | 'dm'; id: string };
  followId: number | null;
  sourceTitle: string | null;
  provider: string | null;
  title: string;
  link: string | null;
  /** The card that was posted, if any: a file in the cards folder. */
  card: string | null;
  /** The text that was posted. */
  content: string | null;
  canResend: boolean;
}

export function activityEntry(
  row: ActivityRow,
  now: number,
  timeZone: string,
): ActivityEntry {
  const { state, reason } = stateOf(row, now, timeZone);
  return {
    id: row.id,
    kind: row.kind,
    state,
    reason,
    createdAt: row.createdAt,
    at:
      row.status === 'sent'
        ? row.sentAt
        : row.status === 'pending'
          ? row.nextAttemptAt
          : null,
    destination: parseDestination(row.destination),
    followId: row.followId,
    sourceTitle: row.sourceTitle,
    provider: row.provider,
    title: titleOf(row),
    link: row.eventUrl,
    card: row.payload?.card?.file ?? null,
    content: row.payload?.content ?? null,
    canResend: row.kind !== 'edit' && row.status !== 'sending',
  };
}

function titleOf(row: ActivityRow): string {
  if (row.kind === 'notice')
    return (row.noticeText ?? 'Message').split('\n')[0] ?? 'Message';
  if (row.kind === 'digest') return digestTitle(row.hold);
  return row.eventTitle ?? 'An alert';
}

function stateOf(
  row: ActivityRow,
  now: number,
  timeZone: string,
): { state: ActivityState; reason: string } {
  switch (row.status) {
    case 'sent':
      return { state: 'sent', reason: row.note ?? sentReason(row) };
    case 'failed':
      return {
        state: 'failed',
        reason: `${row.lastError ?? 'Discord refused it'}. Tried ${row.attempts} ${row.attempts === 1 ? 'time' : 'times'}.`,
      };
    case 'skipped':
      return row.digestId !== null
        ? { state: 'digest', reason: row.lastError ?? 'Sent in a digest' }
        : {
            state: 'filtered',
            reason: row.lastError ?? 'Not sent, for no recorded reason',
          };
    case 'sending':
      return { state: 'sending', reason: 'Being sent now' };
    case 'pending': {
      if (row.nextAttemptAt <= now)
        return { state: 'sending', reason: 'Due now: goes out within seconds' };
      if (row.attempts > 0)
        return {
          state: 'held',
          reason: `Trying again at ${timeLabel(row.nextAttemptAt, timeZone)}: ${row.lastError ?? 'the last try failed'}`,
        };
      return {
        state: 'held',
        reason:
          row.note ?? `Waiting until ${timeLabel(row.nextAttemptAt, timeZone)}`,
      };
    }
  }
}

function sentReason(row: ActivityRow): string {
  const where = parseDestination(row.destination);
  const to =
    where.type === 'channel' ? `<#${where.id}>` : `<@${where.id}>’s DMs`;
  return row.kind === 'digest'
    ? `Sent to ${to} as one message`
    : `Posted in ${to}`;
}
