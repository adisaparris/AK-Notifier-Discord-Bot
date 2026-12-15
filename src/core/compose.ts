import type { DeliveryRow, Store } from '../db/store.js';
import type { Provider } from '../providers/types.js';
import { buildAlertMessage, buildNoticeMessage } from './alert.js';
import type { BuiltMessage } from './deliveries.js';
import { parseDestination } from './message.js';

/**
 * Turns a queued delivery into the message to send, using the people
 * subscribed at the moment of the first try. The result is saved with the
 * delivery, so a retry sends exactly the same message.
 */
export function composeMessage(
  store: Store,
  providers: ReadonlyMap<string, Provider>,
  delivery: DeliveryRow,
): BuiltMessage {
  if (delivery.kind === 'notice')
    return buildNoticeMessage(delivery.noticeText ?? '');

  const event =
    delivery.eventId === null ? undefined : store.getEvent(delivery.eventId);
  if (!event) return { skip: 'The event no longer exists.' };
  const source = store.getSource(event.sourceId);
  if (!source) return { skip: 'The source no longer exists.' };
  const provider = providers.get(source.provider);
  if (!provider)
    return { skip: `This build has no "${source.provider}" source.` };
  const follow =
    delivery.followId === null ? undefined : store.getFollow(delivery.followId);
  if (!follow) return { skip: 'The follow was removed.' };

  const toChannel = parseDestination(delivery.destination).type === 'channel';
  const pings = toChannel
    ? store
        .subscribers(follow.id)
        .filter((subscriber) => subscriber.mode === 'ping')
        .map((subscriber) => subscriber.userId)
    : [];
  return buildAlertMessage(
    provider.card(event, source),
    pings,
    event.details.crashAfterSend === true
      ? { crashAfterSend: true }
      : undefined,
  );
}
