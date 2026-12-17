import type {
  DeliveryHold,
  DeliveryRow,
  EventRow,
  FollowRow,
  SourceRow,
  Store,
} from '../db/store.js';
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
import {
  findTheme,
  isHexColor,
  type ThemeChoice,
  withAccent,
} from './custom-themes.js';
import type { BuiltMessage } from './deliveries.js';
import {
  type Destination,
  type MessageAction,
  type OutgoingMessage,
  parseDestination,
} from './message.js';
import { quietUntil } from './people.js';
import {
  type ButtonKind,
  buttonsFor,
  type CardSize,
  cardSizeFor,
  templateFor,
} from './settings.js';

const DISCORD_CONTENT_LIMIT = 2000;
/** A digest's text lists at most this many items, each with its link. */
const DIGEST_LINES = 20;

/** What each kind of digest is called. Undefined is "While I was offline". */
export function digestTitle(hold: DeliveryHold | null): string {
  switch (hold) {
    case 'daily':
      return 'Daily digest';
    case 'weekly':
      return 'Weekly digest';
    case 'quiet':
      return 'While you were in quiet hours';
    default:
      return 'While I was offline';
  }
}

export interface ComposeOptions {
  cards?: CardMaker | undefined;
  /** For quiet hours. Without it, nobody is treated as being in quiet hours. */
  now?: number;
  /** The server's time zone, for people who haven't set their own. */
  timeZone?: string;
}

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
  options: Omit<ComposeOptions, 'cards'> = {},
): Promise<BuiltMessage> {
  if (delivery.kind === 'notice') {
    const notice = buildNoticeMessage(delivery.noticeText ?? '');
    return delivery.noticeActions.length > 0
      ? { ...notice, actions: delivery.noticeActions }
      : notice;
  }
  const composing = { ...options, cards };
  if (delivery.kind === 'digest')
    return composeDigest(store, providers, delivery, composing);

  const found = lookUp(store, providers, delivery);
  if ('skip' in found) return found;
  const { event, source, provider, follow } = found;

  const toChannel = parseDestination(delivery.destination).type === 'channel';
  let pings: string[];
  let quiet: string[] = [];
  if (delivery.kind === 'edit') {
    // Keep the mentions the original showed. An edit never pings anyone again.
    const original =
      delivery.editOf === null ? undefined : store.getDelivery(delivery.editOf);
    pings = original?.payload?.allowedUserIds ?? [];
  } else if (toChannel) {
    ({ pings, quiet } = splitQuiet(
      store,
      pingedUsers(store, follow.id, delivery.pings),
      composing,
    ));
  } else {
    pings = [];
  }
  const { message } = await renderAlert(store, {
    provider,
    source,
    event,
    follow,
    destination: delivery.destination,
    pings,
    cards,
  });
  if (quiet.length > 0) message.meta = { ...message.meta, quiet };
  return message;
}

/** How a follow's alert looks: its own settings, then the category's, then the server's. */
export interface AlertLook {
  theme: ThemeChoice;
  cardSize: CardSize;
  buttons: ButtonKind[];
  template: string | undefined;
}

/**
 * The look of a follow's alert at a destination. A DM uses its person's own
 * theme if they set one (PLAN.md section 6, "Which theme wins"); a follow's
 * accent colour changes the label colour of whichever theme it uses.
 */
export function alertLook(
  store: Store,
  follow: FollowRow,
  category: Category,
  destination?: Destination,
): AlertLook {
  let theme = resolveTheme(store, follow.theme, category);
  let personal = false;
  if (destination) {
    const { type, id } = parseDestination(destination);
    const own =
      type === 'dm' ? findTheme(store, store.getUser(id)?.dmTheme) : undefined;
    if (own) {
      theme = own;
      personal = true;
    }
  }
  if (!personal && isHexColor(follow.accent))
    theme = withAccent(theme, follow.accent);
  return {
    theme,
    cardSize: cardSizeFor(store, follow, category).value,
    buttons: buttonsFor(store, follow).value,
    template: templateFor(store, follow, category).value,
  };
}

export interface RenderedAlert {
  message: OutgoingMessage;
  data: CardData;
  look: AlertLook;
}

/**
 * Builds one follow's alert for one event: the text line, buttons and card.
 * Alerts, /test, the dashboard's preview and its Send test all come here, so
 * the preview is exactly what is posted.
 */
export async function renderAlert(
  store: Store,
  input: {
    provider: Provider;
    source: SourceRow;
    event: EventRow;
    /** With unsaved changes, for the dashboard's preview. */
    follow: FollowRow;
    destination?: Destination;
    pings: readonly string[];
    cards?: CardMaker | undefined;
  },
): Promise<RenderedAlert> {
  const { provider, source, event, follow } = input;
  const look = alertLook(store, follow, provider.category, input.destination);
  const data = provider.card(
    event,
    source,
    filtersFor(provider, follow.filters),
  );
  const message = buildAlertMessage(
    data,
    input.pings,
    event.details.crashAfterSend === true
      ? { crashAfterSend: true }
      : undefined,
    {
      template: look.template,
      publishedAt: event.publishedAt,
      linkButton: look.buttons.includes('link') || data.creditLink === true,
    },
  );
  const toChannel =
    input.destination === undefined ||
    parseDestination(input.destination).type === 'channel';
  const actions = [
    ...(data.actions ?? []),
    ...alertActions(
      follow.id,
      toChannel,
      data.hidePing
        ? look.buttons.filter((button) => button !== 'ping')
        : look.buttons,
      data.pingLabel,
    ),
  ];
  if (actions.length > 0) message.actions = actions;
  // A source's own accent (Rob Run's server types) shows on the built-in
  // Cinematic theme only, and only when the follow has no accent of its own.
  const theme =
    data.accent && look.theme === 'cinematic' && !isHexColor(follow.accent)
      ? withAccent(look.theme, data.accent)
      : look.theme;
  if (look.cardSize !== 'none') {
    const card = await input.cards?.make(data, {
      category: provider.category,
      theme,
      soundEffects: soundEffectsOn(store),
      ...(look.cardSize === 'small' ? { size: 'small' as const } : {}),
    });
    if (card) message.card = card;
  }
  return { message, data, look };
}

/** "Ping me for this" and "More" in a channel; only "More" in DMs. */
export function alertActions(
  followId: number,
  toChannel: boolean,
  shown: readonly ButtonKind[] = ['ping', 'more'],
  pingLabel = 'Ping me for this',
): MessageAction[] {
  return [
    ...(toChannel && shown.includes('ping')
      ? [{ id: actionId('ping', followId), label: pingLabel }]
      : []),
    ...(shown.includes('more')
      ? [{ id: actionId('more', followId), label: 'More' }]
      : []),
  ];
}

/**
 * Who an alert pings: everyone pinged on the follow, or, when the source
 * chose (`chosen`, from the delivery), those of them it chose who are
 * still on it.
 */
function pingedUsers(
  store: Store,
  followId: number,
  chosen?: readonly string[] | null,
): string[] {
  return store
    .subscribers(followId)
    .filter(
      (subscriber) =>
        subscriber.mode === 'ping' &&
        (chosen === null ||
          chosen === undefined ||
          chosen.includes(subscriber.userId)),
    )
    .map((subscriber) => subscriber.userId);
}

/**
 * Quiet hours in a shared channel (PLAN.md section 7): the message still
 * posts, without pinging whoever is in quiet hours. They get a summary DM
 * when quiet hours end (deliveries.ts queues it once the message is sent).
 */
function splitQuiet(
  store: Store,
  users: readonly string[],
  options: ComposeOptions,
): { pings: string[]; quiet: string[] } {
  if (options.now === undefined) return { pings: [...users], quiet: [] };
  const now = options.now;
  const zone = options.timeZone ?? 'UTC';
  const quiet = users.filter(
    (user) => quietUntil(store, user, now, zone) !== undefined,
  );
  return {
    pings: users.filter((user) => !quiet.includes(user)),
    quiet,
  };
}

type Found =
  | {
      event: EventRow;
      source: SourceRow;
      provider: Provider;
      follow: FollowRow;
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
 * One message for several alerts to one destination, with a List card and a
 * line per item: "While I was offline" after an outage, the daily or weekly
 * digest, or the summary for someone whose quiet hours just ended.
 */
async function composeDigest(
  store: Store,
  providers: ReadonlyMap<string, Provider>,
  delivery: DeliveryRow,
  options: ComposeOptions,
): Promise<BuiltMessage> {
  const { type, id } = parseDestination(delivery.destination);
  const toChannel = type === 'channel';
  const entries: { data: CardData; category: Category }[] = [];
  const pinged = new Set<string>();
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
      for (const user of pingedUsers(store, found.follow.id, member.pings))
        pinged.add(user);
  }
  if (entries.length === 0)
    return { skip: 'Everything in this digest was removed.' };

  const { pings: users, quiet } = splitQuiet(store, [...pinged], options);
  const title = digestTitle(delivery.hold);
  const count = `${entries.length} new ${entries.length === 1 ? 'alert' : 'alerts'}`;
  const names = [...new Set(entries.map((entry) => entry.data.name))];
  const mentions = users.map((user) => `<@${user}>`).join(' ');
  const first = plainText(
    truncate(`${title}: ${count} (${names.join(', ')})`, TEXT_LINE_LIMIT),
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
  if (quiet.length > 0) message.meta = { quiet };
  const categories = new Set(entries.map((entry) => entry.category));
  const category: Category =
    categories.size === 1 ? (entries[0]?.category ?? 'sites') : 'sites';
  const personal = toChannel
    ? undefined
    : findTheme(store, store.getUser(id)?.dmTheme);
  const card = await options.cards?.makeList(
    {
      label: title,
      heading: count,
      what: `${title}: ${count}. ${entries
        .map(({ data }) => `${data.name}: ${data.title}`)
        .join('; ')}`,
      items: entries.map(({ data, category: itemCategory }) => ({
        title: data.row?.title ?? data.title,
        category: itemCategory,
        ...(data.icon ? { icon: data.icon } : {}),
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
        personal ??
        (categories.size === 1
          ? resolveTheme(store, null, category)
          : serverTheme(store)),
      soundEffects: false,
    },
  );
  if (card) message.card = card;
  return message;
}
