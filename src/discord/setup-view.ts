import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { plainText, truncate } from '../core/alert.js';
import { clockLabel, formatClock } from '../core/release.js';
import type { Category } from '../providers/types.js';
import { THEMES, type ThemeId } from '../render/themes.js';
import type { ThemeOption } from './views.js';
import { ALERT_CATEGORIES, CATEGORY_NAMES } from './commands.js';
import { AMBER, t, themeSelect } from './views.js';

// /setup and /theme (owner only). Components V2, like the other menus.

/** The categories that have sources so far, in the order /setup shows them. */
export const SETUP_CATEGORIES = ALERT_CATEGORIES;
export type SetupCategory = (typeof SETUP_CATEGORIES)[number];

/** The channel names "Create channels" uses. */
export const CHANNEL_NAMES: Record<SetupCategory, string> = {
  youtube: 'youtube',
  twitch: 'twitch',
  podcasts: 'podcasts',
  shows: 'tv',
  anime: 'anime',
  movies: 'movies',
  manga: 'manga',
  games: 'games',
  sites: 'websites',
};

export type SpotifyState =
  | { state: 'not-set-up'; problem: string }
  | { state: 'disconnected'; connectUrl: string | undefined }
  | {
      state: 'connected';
      account: string | null;
      expiresAt: number;
      connectUrl: string | undefined;
    };

export interface SetupInfo {
  channels: Partial<Record<SetupCategory, string>>;
  defaultTheme: ThemeOption;
  themes: readonly ThemeOption[];
  /** The server's drop time, in minutes after midnight. */
  dropTime: number;
  /** DEFAULT_TIME_ZONE, which the drop time is in. */
  timeZone: string;
  spotify: SpotifyState;
  /** What just happened, shown at the top. */
  saved?: string;
}

const text = (content: string) => new TextDisplayBuilder().setContent(content);

export function setupView(info: SetupInfo): ContainerBuilder {
  const container = new ContainerBuilder().setAccentColor(AMBER);
  const separator = () =>
    container.addSeparatorComponents((line) =>
      line.setSpacing(SeparatorSpacingSize.Small),
    );

  // One text block for the heading and the channels: with a menu per kind
  // of alert, /setup is near Discord's 40 components.
  const lines = SETUP_CATEGORIES.map((category) => {
    const channel = info.channels[category];
    return `**${CATEGORY_NAMES[category]}**: ${channel ? `<#${channel}>` : 'not set, so alerts go where /follow is used'}`;
  });
  container.addTextDisplayComponents(
    text(
      `## Setup\nWhere each kind of alert goes, the drop time, the default look, and Spotify.` +
        (info.saved ? `\n✅ ${info.saved}` : '') +
        `\n### Channels\n${lines.join('\n')}\n-# /follow can still send one follow somewhere else.`,
    ),
  );
  for (const category of SETUP_CATEGORIES) {
    const select = new ChannelSelectMenuBuilder()
      .setCustomId(`su:channel:${category}`)
      .setPlaceholder(`Channel for ${CATEGORY_NAMES[category]} alerts`)
      .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
    const current = info.channels[category];
    if (current) select.setDefaultChannels(current);
    container.addActionRowComponents(
      new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(select),
    );
  }
  const missing = SETUP_CATEGORIES.filter(
    (category) => !info.channels[category],
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('su:create')
        .setLabel(
          missing.length > 0
            ? `Create ${missing.map((category) => `#${CHANNEL_NAMES[category]}`).join(', ')}`
            : 'All channels are set',
        )
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(missing.length === 0),
    ),
  );

  separator();
  container.addTextDisplayComponents(
    text(
      `### Drop time\nTV episodes and movies listed with a date but no time post at **${clockLabel(info.dropTime)}** (${plainText(info.timeZone)} time). /edit sets another time for one show.`,
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder().setCustomId('su:droptime').setOptions(
        Array.from({ length: 24 }, (_, hour) => hour * 60).map((minutes) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(`Drop time: ${clockLabel(minutes)}`)
            .setValue(formatClock(minutes))
            .setDefault(minutes === info.dropTime),
        ),
      ),
    ),
  );

  separator();
  container.addTextDisplayComponents(
    text(
      `### Default theme\n**${plainText(info.defaultTheme.name)}**. /theme shows every theme as a card, and sets one per kind of alert.`,
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      themeSelect('su:theme', info.defaultTheme.id, info.themes),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('su:sample')
        .setLabel('Send a sample card')
        .setStyle(ButtonStyle.Secondary),
    ),
  );

  separator();
  container.addTextDisplayComponents(
    text(`### Spotify\n${spotifyLine(info.spotify)}`),
  );
  const spotifyButtons: ButtonBuilder[] = [];
  if (info.spotify.state !== 'not-set-up' && info.spotify.connectUrl) {
    spotifyButtons.push(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel(
          info.spotify.state === 'connected'
            ? 'Reconnect Spotify'
            : 'Connect Spotify',
        )
        .setURL(info.spotify.connectUrl),
    );
  }
  spotifyButtons.push(
    new ButtonBuilder()
      .setCustomId('su:import')
      .setLabel('Import my podcasts')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(info.spotify.state !== 'connected'),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(spotifyButtons),
  );
  return container;
}

function spotifyLine(spotify: SpotifyState): string {
  if (spotify.state === 'not-set-up') return plainText(spotify.problem);
  const reach = spotify.connectUrl
    ? '-# The button opens the bot’s private page, which only works on your own devices with Tailscale on.'
    : '-# Set PUBLIC_URL in .env to get the Connect button (docs/SETUP.md, section 8).';
  if (spotify.state === 'disconnected')
    return `Not connected, so podcasts can’t be followed yet.\n${reach}`;
  const who = spotify.account
    ? ` as **${plainText(truncate(spotify.account, 60))}**`
    : '';
  return `Connected${who}. Reconnect by ${t(spotify.expiresAt, 'D')} (${t(spotify.expiresAt)}); I’ll remind you 14 and 3 days before.\n${reach}`;
}

export interface ThemeInfo {
  /** Undefined: the server default. */
  category: Category | undefined;
  /** The theme saved for this scope; null for a category using the default. */
  current: ThemeOption | null;
  serverDefault: ThemeOption;
  /** Every theme, built-in and custom. */
  themes: readonly ThemeOption[];
  soundEffects: boolean;
  /** The attached sample cards' file names by theme, when they could be drawn. */
  files: Partial<Record<ThemeId, string>>;
  saved?: string;
}

/** The file name a theme's sample card is attached as. */
export const themeFile = (theme: ThemeId) => `theme-${theme}.png`;

/** /theme: each theme as a sample card, and a menu to pick one. */
export function themeView(info: ThemeInfo): ContainerBuilder {
  const scope = info.category
    ? `${CATEGORY_NAMES[info.category]} alerts`
    : 'the server default';
  const current =
    info.current === null
      ? `the server default (${plainText(info.serverDefault.name)})`
      : plainText(info.current.name);
  const container = new ContainerBuilder()
    .setAccentColor(AMBER)
    .addTextDisplayComponents(
      text(
        `## Themes for ${scope}\nNow: **${current}**. A follow’s own theme (in /edit) still wins. Custom themes are made in the dashboard.` +
          (info.saved ? `\n✅ ${info.saved}` : ''),
      ),
    );
  for (const theme of Object.values(THEMES)) {
    const file = info.files[theme.kind];
    container.addTextDisplayComponents(text(`**${theme.name}**`));
    if (file) {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder()
            .setURL(`attachment://${file}`)
            .setDescription(`A sample card in the ${theme.name} theme`),
        ),
      );
    } else {
      container.addTextDisplayComponents(
        text('-# The sample card could not be drawn.'),
      );
    }
  }
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      themeSelect(
        `th:set:${info.category ?? 'default'}`,
        info.current?.id ?? null,
        info.themes,
        info.category
          ? {
              label: `Theme: server default (${info.serverDefault.name})`,
              description: 'Follow the server’s default theme',
            }
          : undefined,
      ),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`th:sfx:${info.category ?? 'default'}`)
        .setLabel(
          info.soundEffects
            ? 'Manga sound effects: on'
            : 'Manga sound effects: off',
        )
        .setStyle(ButtonStyle.Secondary),
    ),
  );
  return container;
}

/** Saved podcasts to import: a multi-select of up to 25, and "Follow all". */
export function importView(
  token: string,
  shows: readonly { title: string; subtitle?: string }[],
  alreadyFollowed: number,
  channelId: string,
): ContainerBuilder {
  const container = new ContainerBuilder().setAccentColor(AMBER);
  if (shows.length === 0) {
    container.addTextDisplayComponents(
      text(
        alreadyFollowed > 0
          ? `### Import podcasts\nAll ${alreadyFollowed} of your saved podcasts are already followed in <#${channelId}>.`
          : '### Import podcasts\nYour Spotify library has no saved podcasts.',
      ),
    );
    return container;
  }
  container.addTextDisplayComponents(
    text(
      `### Import podcasts\n${shows.length} saved ${shows.length === 1 ? 'podcast isn’t' : 'podcasts aren’t'} followed yet` +
        (alreadyFollowed > 0 ? ` (${alreadyFollowed} already are)` : '') +
        `. New episodes will post in <#${channelId}> and ping you.\n-# Existing episodes don’t send alerts.`,
    ),
  );
  const pickable = shows.slice(0, 25);
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`su:importpick:${token}`)
        .setPlaceholder(
          shows.length > 25
            ? 'Pick some (the first 25 are listed)'
            : 'Pick some to follow',
        )
        .setMinValues(1)
        .setMaxValues(pickable.length)
        .setOptions(
          pickable.map((show, index) => {
            const option = new StringSelectMenuOptionBuilder()
              .setLabel(truncate(show.title, 100))
              .setValue(String(index));
            if (show.subtitle)
              option.setDescription(truncate(show.subtitle, 100));
            return option;
          }),
        ),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`su:importall:${token}`)
        .setLabel(`Follow all ${shows.length}`)
        .setStyle(ButtonStyle.Primary),
    ),
  );
  return container;
}
