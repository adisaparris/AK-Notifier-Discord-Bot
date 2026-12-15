import type { DeliveryRow, Store } from '../db/store.js';
import type { Provider } from '../providers/types.js';
import { buildAlertMessage, buildNoticeMessage } from './alert.js';
import type { CardMaker } from './cards.js';
import { resolveTheme, soundEffectsOn } from './cards.js';
import type { BuiltMessage } from './deliveries.js';
import { parseDestination } from './message.js';

/**
 * Turns a queued delivery into the message to send, using the people
 * subscribed at the moment of the first try. The result is saved with the
 * delivery, so a retry sends exactly the same message, card included.
 */
export async function composeMessage(
  store: Store,
  providers: ReadonlyMap<string, Provider>,
  delivery: DeliveryRow,
  cards?: CardMaker,
): Promise<BuiltMessage> {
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
  const data = provider.card(event, source);
  const message = buildAlertMessage(
    data,
    pings,
    event.details.crashAfterSend === true
      ? { crashAfterSend: true }
      : undefined,
  );
  const card = await cards?.make(data, {
    category: provider.category,
    theme: resolveTheme(store, follow.theme, provider.category),
    soundEffects: soundEffectsOn(store),
  });
  if (card) message.card = card;
  return message;
}
