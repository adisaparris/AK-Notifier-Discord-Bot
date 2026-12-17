import {
  ChannelType,
  InteractionContextType,
  SlashCommandBuilder,
  type SlashCommandStringOption,
} from 'discord.js';
import type { Category } from '../providers/types.js';

// The commands of PLAN.md section 3.

/** The "type" choices for /follow, by source ID. */
export const FOLLOW_TYPES: { value: string; name: string }[] = [
  { value: 'youtube', name: 'YouTube channel' },
  { value: 'twitch', name: 'Twitch channel' },
  { value: 'spotify', name: 'Podcast (Spotify)' },
  { value: 'tv', name: 'TV show' },
  { value: 'anime', name: 'Anime' },
  { value: 'movie', name: 'Movie' },
  { value: 'manga', name: 'Manga' },
  { value: 'deals', name: 'Game deals' },
  { value: 'freegames', name: 'Free games' },
  { value: 'patches', name: 'Patch notes (Steam)' },
  { value: 'minecraft', name: 'Minecraft releases' },
  { value: 'paper', name: 'Paper builds' },
  // Last: any link at all is a website, so the others are tried first.
  { value: 'feed', name: 'Website or feed' },
  { value: 'page', name: 'Web page changes' },
];

/** The kinds of alert that have sources, in the order /setup and /theme list them. */
export const ALERT_CATEGORIES = [
  'youtube',
  'twitch',
  'podcasts',
  'shows',
  'anime',
  'movies',
  'manga',
  'games',
  'sites',
] as const satisfies readonly Category[];

export const CATEGORY_NAMES: Record<Category, string> = {
  podcasts: 'Podcasts',
  youtube: 'YouTube',
  shows: 'TV',
  anime: 'Anime',
  twitch: 'Twitch',
  games: 'Games',
  manga: 'Manga',
  movies: 'Movies',
  sites: 'Websites',
};

const followOption =
  (description: string) =>
  (option: SlashCommandStringOption): SlashCommandStringOption =>
    option
      .setName('follow')
      .setDescription(description)
      .setRequired(true)
      .setAutocomplete(true);

export const statusCommand = new SlashCommandBuilder()
  .setName('status')
  .setDescription(
    'Source health, quota used today and recent problems (owner only)',
  )
  .setContexts(InteractionContextType.Guild)
  // Hidden from members without Administrator. The handler also checks the owner ID.
  .setDefaultMemberPermissions(0);

export const testCommand = new SlashCommandBuilder()
  .setName('test')
  .setDescription('Privately preview the alert for something being followed')
  .setContexts(InteractionContextType.Guild)
  .addStringOption(followOption('What to preview'));

export const setupCommand = new SlashCommandBuilder()
  .setName('setup')
  .setDescription(
    'Channels for each kind of alert, the default theme and Spotify (owner only)',
  )
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(0);

export const followCommand = new SlashCommandBuilder()
  .setName('follow')
  .setDescription('Get an alert when something has something new')
  .setContexts(InteractionContextType.Guild)
  .addStringOption((option) =>
    option
      .setName('what')
      .setDescription('A link, an @handle or a name')
      .setRequired(true)
      .setMaxLength(200),
  )
  .addStringOption((option) =>
    option
      .setName('type')
      .setDescription('What kind of thing it is (not needed for a link)')
      .addChoices(...FOLLOW_TYPES),
  )
  .addChannelOption((option) =>
    option
      .setName('channel')
      .setDescription(
        'Where its alerts go (default: the channel set in /setup)',
      )
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
  );

export const unfollowCommand = new SlashCommandBuilder()
  .setName('unfollow')
  .setDescription('Stop getting pinged for something')
  .setContexts(InteractionContextType.Guild)
  .addStringOption(followOption('What to stop following'));

export const followingCommand = new SlashCommandBuilder()
  .setName('following')
  .setDescription('Everything followed in this server')
  .setContexts(InteractionContextType.Guild)
  .addStringOption((option) =>
    option
      .setName('show')
      .setDescription('Everything, or only what you follow')
      .addChoices(
        { value: 'all', name: 'Everything' },
        { value: 'mine', name: 'Only mine' },
      ),
  );

export const editCommand = new SlashCommandBuilder()
  .setName('edit')
  .setDescription('Settings for one follow: channel, theme, filters, delay')
  .setContexts(InteractionContextType.Guild)
  .addStringOption(followOption('What to change'));

export const themeCommand = new SlashCommandBuilder()
  .setName('theme')
  .setDescription(
    'See every theme as a sample card and pick the default (owner only)',
  )
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(0)
  .addStringOption((option) =>
    option
      .setName('category')
      .setDescription('Set the theme for one kind of alert instead')
      .addChoices(
        ...ALERT_CATEGORIES.map((category) => ({
          value: category,
          name: CATEGORY_NAMES[category],
        })),
      ),
  );

export const upcomingCommand = new SlashCommandBuilder()
  .setName('upcoming')
  .setDescription('The next 7 days of episodes, movies and scheduled streams')
  .setContexts(InteractionContextType.Guild);

export const meCommand = new SlashCommandBuilder()
  .setName('me')
  .setDescription(
    'Your own settings: ping or DM, quiet hours, time zone, DM theme',
  )
  .setContexts(InteractionContextType.Guild);

export const robrunCommand = new SlashCommandBuilder()
  .setName('robrun')
  .setDescription('Rob Run: new servers, your server’s wipe, and what’s next')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) =>
    sub
      .setName('alerts')
      .setDescription(
        'Your Rob Run alerts: server types, region, reminders and more',
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('server')
      .setDescription('Follow your server, for reminders before it wipes')
      .addStringOption((option) =>
        option
          .setName('server')
          .setDescription('Its ID, such as US-0 6330 or 6330, or its name')
          .setRequired(true)
          .setMaxLength(60),
      )
      .addStringOption((option) =>
        option
          .setName('type')
          .setDescription('Only this server type, such as Fresh Fish')
          .setMaxLength(40),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('next')
      .setDescription(
        'The next daily servers, the newest openings and your servers',
      ),
  );

export const commands = [
  setupCommand,
  followCommand,
  unfollowCommand,
  followingCommand,
  editCommand,
  themeCommand,
  upcomingCommand,
  meCommand,
  robrunCommand,
  testCommand,
  statusCommand,
];
