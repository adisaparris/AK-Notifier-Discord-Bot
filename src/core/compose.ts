import type { DeliveryRow, EventRow, Store } from '../db/store.js';
import { filtersFor } from '../providers/filters.js';
import type { CardData, Category, Provider } from '../providers/types.js';
import { actionId } from './actions.js';
import {
  buildAlertMessage,
  buildNoticeMessage,
  plainText,
  truncate,
  TEXT_LINE_LIMIT,
} from './alert.js';
import type { CardMaker } from './cards.js';
import { resolveTheme, serverTheme, soundEffectsOn } from './cards.js';
import type { BuiltMessage } from './deliveries.js';
import {
  type MessageAction,
  type OutgoingMessage,
  parseDestination,
} from './message.js';

const DISCORD_CONTENT_LIMIT = 2000;
/** A digest's text lists at most this many items, each with its link. */
const DIGEST_LINES = 20;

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
  if (delivery.kind === 'notice') {
    const notice = buildNoticeMessage(delivery.noticeText ?? '');
    return delivery.noticeActions.length > 0
      ? { ...notice, actions: delivery.noticeActions }
      : notice;
  }
  if (delivery.kind === 'digest')
    return composeDigest(store, providers, delivery, cards);

  const found = lookUp(store, providers, delivery);
  if ('skip' in found) return found;
  const { event, source, provider, follow } = found;

  const toChannel = parseDestination(delivery.destination).type === 'channel';
  let pings: string[];
  if (delivery.kind === 'edit') {
    // Keep the mentions the original showed. An edit never pings anyone again.
    const original =
      delivery.editOf === null ? undefined : store.getDelivery(delivery.editOf);
    pings = original?.payload?.allowedUserIds ?? [];
  } else {
    pings = toChannel ? pingedUsers(store, follow.id) : [];
  }
  const data = provider.card(
    event,
    source,
    filtersFor(provider, follow.filters),
  );
  const message = buildAlertMessage(
    data,
    pings,
    event.details.crashAfterSend === true
      ? { crashAfterSend: true }
      : undefined,
  );
  message.actions = alertActions(follow.id, toChannel);
  const card = await cards?.make(data, {
    category: provider.category,
    theme: resolveTheme(store, follow.theme, provider.category),
    soundEffects: soundEffectsOn(store),
  });
  if (card) message.card = card;
  return message;
}

/** "Ping me for this" and "More" in a channel; only "More" in DMs. */
export function alertActions(
  followId: number,
  toChannel: boolean,
): MessageAction[] {
  return [
    ...(toChannel
      ? [{ id: actionId('ping', followId), label: 'Ping me for this' }]
      : []),
    { id: actionId('more', followId), label: 'More' },
  ];
}

function pingedUsers(store: Store, followId: number): string[] {
  return store
    .subscribers(followId)
    .filter((subscriber) => subscriber.mode === 'ping')
    .map((subscriber) => subscriber.userId);
}

type Found =
  | {
      event: EventRow;
      source: NonNullable<ReturnType<Store['getSource']>>;
      provider: Provider;
      follow: NonNullable<ReturnType<Store['getFollow']>>;
    }
  | { skip: string };

function lookUp(
  store: Store,
  providers: ReadonlyMap<string, Provider>,
  delivery: DeliveryRow,
): Found {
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
  return { event, source, provider, follow };
}

/**
 * "While I was offline": one message for everything that piled up for one
 * destination during an outage, with a List card and a line per item.
 */
async function composeDigest(
  store: Store,
  providers: ReadonlyMap<string, Provider>,
  delivery: DeliveryRow,
  cards?: CardMaker,
): Promise<BuiltMessage> {
  const toChannel = parseDestination(delivery.destination).type === 'channel';
  const entries: { data: CardData; category: Category }[] = [];
  const pings = new Set<string>();
  for (const member of store.digestMembers(delivery.id)) {
    const found = lookUp(store, providers, member);
    if ('skip' in found) continue;
    entries.push({
      data: found.provider.card(
        found.event,
        found.source,
        filtersFor(found.provider, found.follow.filters),
      ),
      category: found.provider.category,
    });
    if (toChannel)
      for (const user of pingedUsers(store, found.follow.id)) pings.add(user);
  }
  if (entries.length === 0)
    return { skip: 'Everything in this digest was removed.' };

  const count = `${entries.length} new ${entries.length === 1 ? 'alert' : 'alerts'}`;
  const names = [...new Set(entries.map((entry) => entry.data.name))];
  const users = [...pings];
  const mentions = users.map((id) => `<@${id}>`).join(' ');
  const first = plainText(
    truncate(
      `While I was offline: ${count} (${names.join(', ')})`,
      TEXT_LINE_LIMIT,
    ),
  );
  const lines = entries.slice(0, DIGEST_LINES).map(({ data }) => {
    const line = `- ${plainText(truncate(`${data.name}: ${data.title}`, 150))}`;
    // Angle brackets: a link, without a preview.
    return data.link ? `${line} <${data.link}>` : line;
  });
  if (entries.length > DIGEST_LINES)
    lines.push(`- and ${entries.length - DIGEST_LINES} more`);
  let content = `${mentions ? `${first} ${mentions}` : first}\n${lines.join('\n')}`;
  if (content.length > DISCORD_CONTENT_LIMIT)
    content = `${content.slice(0, DISCORD_CONTENT_LIMIT - 1)}…`;

  const message: OutgoingMessage = { content, allowedUserIds: users };
  const categories = new Set(entries.map((entry) => entry.category));
  const category: Category =
    categories.size === 1 ? (entries[0]?.category ?? 'sites') : 'sites';
  const card = await cards?.makeList(
    {
      label: 'While I was offline',
      heading: count,
      what: `While I was offline: ${count}. ${entries
        .map(({ data }) => `${data.name}: ${data.title}`)
        .join('; ')}`,
      items: entries.map(({ data, category: itemCategory }) => ({
        title: data.row?.title ?? data.title,
        category: itemCategory,
        ...((data.row?.detail ?? data.facts[0])
          ? { detail: data.row?.detail ?? data.facts[0] }
          : {}),
        // Spotify covers only appear beside Spotify's logo (PLAN.md section
        // 6), and a List row has no room for it: those rows go without art.
        ...(data.art && !data.spotify ? { art: data.art } : {}),
      })),
    },
    {
      category,
      theme:
        categories.size === 1
          ? resolveTheme(store, null, category)
          : serverTheme(store),
      soundEffects: false,
    },
  );
  if (card) message.card = card;
  return message;
}
