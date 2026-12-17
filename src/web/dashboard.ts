import { existsSync } from 'node:fs';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { activityEntry, ACTIVITY_LABELS } from '../core/activity.js';
import type { CardMaker } from '../core/cards.js';
import { resolveThemeLayer, serverTheme } from '../core/cards.js';
import { renderAlert } from '../core/compose.js';
import {
  FONT_CHOICES,
  findTheme,
  LAYOUT_CATEGORIES,
  themeData,
  themeIdOf,
  themeNameOf,
  themeOfChoice,
} from '../core/custom-themes.js';
import { backupStatus, listBackups } from '../core/housekeeping.js';
import type { Destination, OutgoingMessage } from '../core/message.js';
import { channelDestination, dmDestination } from '../core/message.js';
import type { Logger } from '../core/logger.js';
import {
  BUTTON_KINDS,
  BUTTON_LABELS,
  buttonsFor,
  CARD_SIZE_LABELS,
  CARD_SIZES,
  cardSizeFor,
  SETTING_KEYS,
  templateFor,
} from '../core/settings.js';
import { BUILT_IN_TEMPLATES, TEMPLATE_VARIABLES } from '../core/templates.js';
import { upcomingLines } from '../core/upcoming.js';
import type {
  ActivityRow,
  FollowRow,
  FollowSummary,
  Store,
} from '../db/store.js';
import type { MetaForge } from '../providers/robrun/api.js';
import type { SpotifyAuth } from '../providers/spotify/auth.js';
import type { Candidate, Category, Provider } from '../providers/types.js';
import { CARD } from '../render/card.js';
import { SMALL_CARD } from '../core/cards.js';
import type {
  ActivityItem,
  AttentionItem,
  CardImage,
  FilterSpec,
  FollowDetail,
  FollowDraft,
  FollowListItem,
  Home,
  MessagePreview,
  Named,
  Session,
} from './api-types.js';
import { type Directory, noDirectory } from './directory.js';
import { fontFaces } from './files.js';
import { applyDraft } from './follow-draft.js';
import { registerFollowsApi } from './follows-api.js';
import { registerRobRunApi } from './robrun-api.js';
import { registerSettingsApi } from './settings-api.js';

// The dashboard's API (PLAN.md section 8). Every route sits behind the web
// server's owner check, and every change behind its Origin check; changes
// are JSON only. Nothing here calls a service except Send test (Discord),
// "Check now" and the podcast import (Spotify).

export const CATEGORY_NAMES: Record<Category, string> = {
  youtube: 'YouTube',
  twitch: 'Twitch',
  podcasts: 'Podcasts',
  shows: 'TV',
  anime: 'Anime',
  movies: 'Movies',
  manga: 'Manga',
  games: 'Games',
  sites: 'Websites',
};
const CATEGORY_ORDER = Object.keys(CATEGORY_NAMES) as Category[];
export const DELAY_CHOICES = [0, 5, 15, 30, 60, 120, 360];
/** Home warns when the newest nightly backup is older than this. */
const BACKUP_STALE_MS = 48 * 60 * 60 * 1000;

export interface DashboardDeps {
  store: Store;
  providers: readonly Provider[];
  now: () => number;
  timeZone: string;
  ownerId: string;
  version: string;
  startedAt: number;
  log: Logger;
  databasePath: string;
  dataDir: string;
  cards?: CardMaker | undefined;
  /** Sends Send test. Absent when nothing can reach Discord. */
  send?: (destination: Destination, message: OutgoingMessage) => Promise<void>;
  directory?: Directory | undefined;
  spotify?:
    { auth: SpotifyAuth; savedShows(): Promise<Candidate[]> } | undefined;
  /** Runs a source's check now, as after /follow. */
  checkNow?: ((sourceId: number) => Promise<void>) | undefined;
  /** After a restore is staged: stop, so Docker starts the bot again. */
  restart?: (() => void) | undefined;
  /** Rob Run's MetaForge client, for Connections. */
  metaforge?: MetaForge | undefined;
  robrunCycleHours?: number | undefined;
}

/** What the API routes share. */
export class Dashboard {
  readonly deps: DashboardDeps;
  readonly directory: Directory;

  constructor(deps: DashboardDeps) {
    this.deps = deps;
    this.directory = deps.directory ?? noDirectory;
  }

  get store(): Store {
    return this.deps.store;
  }

  provider(id: string | null | undefined): Provider | undefined {
    return this.deps.providers.find((provider) => provider.id === id);
  }

  /** Every channel the bot knows of, and any a follow or setting uses. */
  channels(): Named[] {
    const listed = this.directory.channels();
    const known = new Set(listed.map((channel) => channel.id));
    const extra = new Set<string>();
    for (const follow of this.store.listFollows())
      if (!known.has(follow.channelId)) extra.add(follow.channelId);
    for (const category of CATEGORY_ORDER) {
      const id = this.store.getSetting(`channel.${category}`);
      if (id && !known.has(id)) extra.add(id);
    }
    return [
      ...listed,
      ...[...extra].map((id) => ({ id, name: `channel ${id.slice(-4)}` })),
    ];
  }

  channel(id: string, channels = this.channels()): Named {
    return (
      channels.find((channel) => channel.id === id) ?? {
        id,
        name: `channel ${id.slice(-4)}`,
      }
    );
  }

  async people(ids: readonly string[]): Promise<Map<string, string>> {
    const names = await this.directory.names(ids);
    for (const id of ids)
      if (!names.has(id))
        names.set(
          id,
          id === this.deps.ownerId ? 'You' : `user ${id.slice(-4)}`,
        );
    return names;
  }

  cardImage(
    card: { file: string; alt: string } | undefined,
    size: 'full' | 'small',
  ): CardImage | null {
    if (!card) return null;
    const { width, height } = size === 'small' ? SMALL_CARD : CARD;
    return { url: `/cards/${card.file}`, alt: card.alt, width, height };
  }

  async followItems(
    entries: FollowSummary[] = this.store.listFollows(),
  ): Promise<FollowListItem[]> {
    const channels = this.channels();
    const subscribers = new Map(
      entries.map((entry) => [
        entry.followId,
        this.store.subscribers(entry.followId),
      ]),
    );
    const ids = new Set<string>();
    for (const entry of entries) {
      ids.add(entry.createdBy);
      for (const each of subscribers.get(entry.followId) ?? [])
        ids.add(each.userId);
    }
    const names = await this.people([...ids]);
    const items: FollowListItem[] = [];
    for (const entry of entries) {
      const provider = this.provider(entry.provider);
      const follow = this.store.getFollow(entry.followId);
      const source = this.store.getSource(entry.sourceId);
      if (!provider || !follow || !source) continue;
      const theme = follow.theme
        ? findTheme(this.store, follow.theme)
        : undefined;
      items.push({
        id: follow.id,
        title: entry.sourceTitle,
        link: source.link,
        art: source.artUrl,
        provider: provider.id,
        providerLabel: provider.label,
        category: provider.category,
        channel: this.channel(entry.channelId, channels),
        people: (subscribers.get(entry.followId) ?? []).map((each) => ({
          id: each.userId,
          name: names.get(each.userId) ?? each.userId,
          mode: each.mode,
        })),
        createdBy: {
          id: entry.createdBy,
          name: names.get(entry.createdBy) ?? entry.createdBy,
        },
        pausedUntil:
          follow.pausedUntil !== null && follow.pausedUntil > this.deps.now()
            ? follow.pausedUntil
            : null,
        deliveryMode: follow.deliveryMode,
        theme: theme
          ? { id: themeIdOf(theme), name: themeNameOf(theme) }
          : null,
        healthy: entry.healthy,
        lastError: entry.lastError,
      });
    }
    return items;
  }

  async followDetail(follow: FollowRow): Promise<FollowDetail | undefined> {
    const source = this.store.getSource(follow.sourceId);
    const provider = this.provider(source?.provider);
    const summary = this.store
      .listFollows()
      .find((entry) => entry.followId === follow.id);
    if (!source || !provider || !summary) return undefined;
    const [item] = await this.followItems([summary]);
    if (!item) return undefined;
    const category = provider.category;
    const inheritedTheme = resolveThemeLayer(this.store, null, category);
    const latest = this.store.latestEvent(source.id);
    const filters = provider.filters.parse(follow.filters ?? {}) as Record<
      string,
      unknown
    >;
    return {
      item,
      settings: {
        channelId: follow.channelId,
        theme:
          follow.theme && findTheme(this.store, follow.theme)
            ? follow.theme
            : null,
        cardSize: (CARD_SIZES as readonly string[]).includes(
          follow.cardSize ?? '',
        )
          ? (follow.cardSize as FollowDetail['settings']['cardSize'])
          : null,
        accent: follow.accent,
        textTemplate: follow.textTemplate,
        buttons: follow.buttons as FollowDetail['settings']['buttons'],
        deliveryMode: follow.deliveryMode,
        delayMinutes: follow.delayMinutes,
        filters,
      },
      inherited: {
        theme: {
          value: {
            id: themeIdOf(inheritedTheme.value),
            name: themeNameOf(inheritedTheme.value),
          },
          from: inheritedTheme.from,
        },
        cardSize: cardSizeFor(this.store, undefined, category),
        buttons: buttonsFor(this.store, undefined),
        template: (() => {
          const layer = templateFor(this.store, undefined, category);
          return { value: layer.value ?? null, from: layer.from };
        })(),
      },
      filterSpec: filterSpec(provider, filters),
      latest: latest ? { title: latest.title, at: latest.publishedAt } : null,
    };
  }

  /**
   * The alert as it would post: the same renderAlert the bot uses, so the
   * preview's card is the file the alert attaches.
   */
  async render(
    follow: FollowRow,
    destination: Destination,
  ): Promise<
    | { ok: true; message: OutgoingMessage; preview: MessagePreview }
    | { ok: false; problem: string }
  > {
    const source = this.store.getSource(follow.sourceId);
    const provider = this.provider(source?.provider);
    if (!source || !provider)
      return {
        ok: false,
        problem: 'This follow’s source can’t be read by this version.',
      };
    const event = this.store.latestEvent(source.id);
    if (!event)
      return {
        ok: false,
        problem: `Nothing to preview yet: the first check of ${source.title} hasn’t run.`,
      };
    const pings = this.store
      .subscribers(follow.id)
      .filter((subscriber) => subscriber.mode === 'ping')
      .map((subscriber) => subscriber.userId);
    const { message, look } = await renderAlert(this.store, {
      provider,
      source,
      event,
      follow,
      destination,
      pings,
      cards: this.deps.cards,
    });
    return {
      ok: true,
      message,
      preview: {
        content: message.content,
        card: this.cardImage(
          message.card,
          look.cardSize === 'small' ? 'small' : 'full',
        ),
        linkButton: message.linkButton ?? null,
        actions: (message.actions ?? []).map((action) => action.label),
        release: { title: event.title, at: event.publishedAt },
      },
    };
  }

  /** A follow with the editor's unsaved changes. */
  draftFollow(
    follow: FollowRow,
    body: FollowDraft | undefined,
  ):
    | {
        ok: true;
        follow: FollowRow;
        patch: Parameters<Store['updateFollow']>[1];
      }
    | { ok: false; problems: { field?: string; message: string }[] } {
    const source = this.store.getSource(follow.sourceId);
    const provider = this.provider(source?.provider);
    if (!provider)
      return { ok: false, problems: [{ message: 'Unknown source.' }] };
    return applyDraft(this.store, provider, follow, body ?? {});
  }

  async activityItems(rows: ActivityRow[]): Promise<ActivityItem[]> {
    const now = this.deps.now();
    const channels = this.channels();
    const entries = rows.map((row) =>
      activityEntry(row, now, this.deps.timeZone),
    );
    const names = await this.people(
      entries
        .filter((entry) => entry.destination.type === 'dm')
        .map((entry) => entry.destination.id),
    );
    return entries.map((entry) => ({
      id: entry.id,
      // When it went out, or when it was queued: a hold's end is in its reason.
      at:
        entry.state === 'sent'
          ? (entry.at ?? entry.createdAt)
          : entry.createdAt,
      state: entry.state,
      stateLabel: ACTIVITY_LABELS[entry.state],
      reason: this.readable(entry.reason, channels, names),
      kind: entry.kind,
      destination:
        entry.destination.type === 'channel'
          ? channelDestination(entry.destination.id)
          : dmDestination(entry.destination.id),
      where:
        entry.destination.type === 'channel'
          ? `#${this.channel(entry.destination.id, channels).name}`
          : `DM to ${names.get(entry.destination.id) ?? entry.destination.id}`,
      title: entry.title,
      source: entry.sourceTitle,
      provider: entry.provider,
      followId: entry.followId,
      url: entry.link,
      content: entry.content,
      // Cards are cleaned up after 30 days: an older alert shows without one.
      card:
        entry.card &&
        this.deps.cards &&
        existsSync(this.deps.cards.path(entry.card))
          ? `/cards/${entry.card}`
          : null,
      canResend: entry.canResend,
    }));
  }

  /** Discord's <#id> and <@id> as names, for the web. */
  readable(
    text: string,
    channels: Named[],
    names: Map<string, string>,
  ): string {
    return text
      .replace(
        /<#(\d+)>/g,
        (_all, id: string) => `#${this.channel(id, channels).name}`,
      )
      .replace(/<@(\d+)>/g, (_all, id: string) => `@${names.get(id) ?? id}`)
      .replace(/<t:(\d+):\w>/g, (_all, seconds: string) =>
        new Intl.DateTimeFormat('en-US', {
          timeStyle: 'short',
          timeZone: this.deps.timeZone,
        }).format(Number(seconds) * 1000),
      );
  }
}

function filterSpec(
  provider: Provider,
  filters: Record<string, unknown>,
): FilterSpec {
  return {
    toggles: (provider.filterToggles ?? []).map((toggle) => ({
      key: toggle.key,
      label: toggle.label,
      ...(toggle.description ? { description: toggle.description } : {}),
    })),
    choices: provider.filterChoices ?? [],
    sets: provider.filterSets ?? [],
    forms: (provider.filterForms ?? []).map((form) => ({
      key: form.key,
      button: form.button,
      title: form.title,
      fields: form.fields,
      values: form.values(filters),
    })),
    words: 'include' in filters,
    minLength: provider.hasMinLength === true,
  };
}

/** Sends a problem as JSON. */
export function problem(
  reply: FastifyReply,
  status: number,
  message: string,
  field?: string,
): FastifyReply {
  return reply
    .code(status)
    .send({ problems: [{ message, ...(field ? { field } : {}) }] });
}

export function registerDashboard(
  app: FastifyInstance,
  deps: DashboardDeps,
): Dashboard {
  const dash = new Dashboard(deps);
  const { store } = deps;

  app.get('/api/session', (): Session => {
    const chosen =
      findTheme(store, store.getSetting(SETTING_KEYS.dashboardTheme)) ??
      serverTheme(store);
    const theme = themeOfChoice(chosen);
    return {
      version: deps.version,
      now: deps.now(),
      timeZone: deps.timeZone,
      ownerId: deps.ownerId,
      theme: {
        ...themeData(theme),
        id: theme.id,
        scheme: luminance(theme.colors.background) < 0.4 ? 'dark' : 'light',
      },
      fonts: fontFaces(),
      categories: CATEGORY_ORDER.filter((category) =>
        deps.providers.some((provider) => provider.category === category),
      ).map((id) => ({ id, name: CATEGORY_NAMES[id] })),
      providers: deps.providers
        .filter((provider) => provider.id !== 'fake')
        .map((provider) => ({
          id: provider.id,
          label: provider.label,
          category: provider.category,
        })),
      channels: dash.channels(),
      themes: themeList(store),
      templateVariables: Object.entries(TEMPLATE_VARIABLES).map(
        ([name, description]) => ({ name, description }),
      ),
      builtInTemplates: BUILT_IN_TEMPLATES,
      savedTemplates: store
        .templates()
        .map(({ name, text }) => ({ name, text })),
      cardSizes: CARD_SIZES.map((id) => ({ id, label: CARD_SIZE_LABELS[id] })),
      buttons: BUTTON_KINDS.map((id) => ({ id, label: BUTTON_LABELS[id] })),
      delays: DELAY_CHOICES,
      fontChoices: FONT_CHOICES,
      layoutCategories: [...LAYOUT_CATEGORIES],
      canSend: deps.send !== undefined,
      canDraw: deps.cards !== undefined,
    };
  });

  app.get('/api/home', async (): Promise<Home> => {
    const now = deps.now();
    const channels = dash.channels();
    const upcoming = upcomingLines(store, deps.providers, deps.timeZone, now)
      .slice(0, 40)
      .map((line) => ({
        at: line.at,
        name: line.name,
        text: line.text,
        url: line.url,
        provider: line.providerId,
        dateOnly: line.dateOnly,
        channels: line.channelIds.map((id) => dash.channel(id, channels)),
      }));
    const recent = await dash.activityItems(store.activity({ limit: 8 }));
    return { upcoming, recent, attention: attention(dash) };
  });

  app.get('/api/follows', async () => dash.followItems());

  registerFollowsApi(app, dash);
  registerSettingsApi(app, dash);
  registerRobRunApi(app, dash);
  return dash;
}

/** Built-in themes, then saved ones. */
export function themeList(store: Store): Named[] {
  return [
    ...['cinematic', 'neon', 'minimal', 'manga'].map((id) => ({
      id,
      name: themeNameOf(id as 'cinematic'),
    })),
    ...store.savedThemes().map((row) => ({ id: row.id, name: row.name })),
  ];
}

/** Home's "anything needing attention". */
function attention(dash: Dashboard): AttentionItem[] {
  const { store, deps } = dash;
  const items: AttentionItem[] = [];
  const follows = store.listFollows();
  for (const follow of follows) {
    if (follow.healthy && follow.missingSince === null) continue;
    items.push({
      kind: 'source',
      text:
        follow.missingSince !== null
          ? `${follow.sourceTitle} can’t be found any more.`
          : `${follow.sourceTitle} keeps failing: ${follow.lastError ?? 'no answer'}.`,
      href: `/follows/${follow.followId}`,
    });
  }
  for (const provider of deps.providers) {
    const state = store.getSettingJson<{
      failures: number;
      downSince?: number;
      lastError?: string;
    }>(`service:${provider.id}`);
    if (state?.downSince)
      items.push({
        kind: 'service',
        text: `${provider.label} is down: ${state.lastError ?? 'no answer'}.`,
        href: '/connections',
      });
  }
  const failed = store.activity({ limit: 50, status: ['failed'] }).length;
  if (failed > 0)
    items.push({
      kind: 'failed',
      text: `${failed} ${failed === 1 ? 'message' : 'messages'} couldn’t be sent.`,
      href: '/activity?state=failed',
    });
  const requests = store.pendingWatchRequests().length;
  if (requests > 0)
    items.push({
      kind: 'watch',
      text: `${requests} page ${requests === 1 ? 'watch waits' : 'watches wait'} for your approval in your Discord DMs.`,
    });
  const backup = backupAttention(dash);
  if (backup) items.push(backup);
  const spotify = deps.spotify?.auth.status();
  if (spotify?.connected && spotify.expiresAt - deps.now() < 14 * 86_400_000)
    items.push({
      kind: 'spotify',
      text: 'Spotify needs a new login soon.',
      href: '/connections',
    });
  return items;
}

/** Whether the nightly backups need the owner: the last one failed, or none is recent. */
function backupAttention(dash: Dashboard): AttentionItem | undefined {
  const { deps } = dash;
  if (deps.databasePath === ':memory:') return undefined;
  const last = backupStatus(dash.store);
  if (last && !last.ok)
    return {
      kind: 'backup',
      text: `The last backup failed: ${last.error ?? 'no reason given'}.`,
      href: '/settings',
    };
  const newest = listBackups(deps.dataDir)[0];
  // Two nights without one, counting from this start if there's none yet.
  const since = newest?.at ?? deps.startedAt;
  if (deps.now() - since > BACKUP_STALE_MS)
    return {
      kind: 'backup',
      text: newest
        ? `The newest backup is from ${newest.date}. Nightly backups have stopped.`
        : 'There’s no backup yet. Nightly backups aren’t running.',
      href: '/settings',
    };
  return undefined;
}

/** Relative luminance, 0 to 1, of "#RRGGBB". */
export function luminance(hex: string): number {
  const channel = (start: number) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
