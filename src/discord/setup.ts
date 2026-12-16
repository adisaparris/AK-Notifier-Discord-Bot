import {
  type AttachmentPayload,
  type ButtonInteraction,
  type ChannelSelectMenuInteraction,
  ChannelType,
  type ChatInputCommandInteraction,
  DiscordAPIError,
  MessageFlags,
  PermissionFlagsBits,
  type RepliableInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { plainText, truncate } from '../core/alert.js';
import {
  resolveTheme,
  serverTheme,
  SETTINGS,
  soundEffectsOn,
} from '../core/cards.js';
import { categoryChannel, followItem, SETTING } from '../core/follows.js';
import { errorMessage } from '../core/logger.js';
import {
  clockLabel,
  DROP_TIME_SETTING,
  formatClock,
  parseClock,
  rescheduleDrops,
  serverDropTime,
} from '../core/release.js';
import { sampleFor } from '../core/sample-alerts.js';
import type { Candidate, Category } from '../providers/types.js';
import { THEMES, type ThemeId } from '../render/themes.js';
import { CATEGORY_NAMES } from './commands.js';
import { themeNameOf } from '../core/custom-themes.js';
import { pickedTheme, themeOption, themeOptions } from './theme-options.js';
import type { BotDeps } from './deps.js';
import { channelProblem } from './channels.js';
import { Pending } from './pending.js';
import { hold, respond, say } from './respond.js';
import { cardAttachment } from './sender.js';
import {
  CHANNEL_NAMES,
  importView,
  SETUP_CATEGORIES,
  type SetupCategory,
  setupView,
  type SpotifyState,
  themeFile,
  type ThemeInfo,
  themeView,
} from './setup-view.js';

// /setup, /theme and "Import my podcasts". Owner only: Discord hides the
// commands from everyone else, and every click checks the owner ID again.

const ONLY_OWNER = 'Only the owner can change this.';

export class SetupMenus {
  private readonly deps: BotDeps;
  private readonly imports: Pending<{ shows: Candidate[]; channelId: string }>;

  constructor(deps: BotDeps) {
    this.deps = deps;
    this.imports = new Pending(() => deps.clock.now());
  }

  private owner(interaction: RepliableInteraction): boolean {
    return interaction.user.id === this.deps.config.ownerId;
  }

  async open(interaction: RepliableInteraction, saved?: string): Promise<void> {
    if (!this.owner(interaction))
      return say(interaction, ONLY_OWNER, 'problem');
    const { store } = this.deps;
    const channels: Partial<Record<SetupCategory, string>> = {};
    for (const category of SETUP_CATEGORIES) {
      const channel = categoryChannel(store, category);
      if (channel) channels[category] = channel;
    }
    await respond(
      interaction,
      setupView({
        channels,
        defaultTheme: themeOption(serverTheme(store)),
        themes: themeOptions(store),
        dropTime: serverDropTime(store),
        timeZone: this.deps.config.defaultTimeZone,
        spotify: this.spotifyState(),
        ...(saved ? { saved } : {}),
      }),
    );
  }

  private spotifyState(): SpotifyState {
    const spotify = this.deps.spotify;
    if (!spotify)
      return {
        state: 'not-set-up',
        problem: 'Spotify isn’t part of this version.',
      };
    const problem = spotify.auth.setupProblem();
    if (problem) return { state: 'not-set-up', problem };
    const connectUrl = this.deps.publicUrl
      ? `${this.deps.publicUrl.replace(/\/+$/, '')}/auth/spotify/start`
      : undefined;
    const status = spotify.auth.status();
    return status.connected
      ? {
          state: 'connected',
          account: status.account,
          expiresAt: status.expiresAt,
          connectUrl,
        }
      : { state: 'disconnected', connectUrl };
  }

  async channel(interaction: ChannelSelectMenuInteraction): Promise<void> {
    if (!this.owner(interaction))
      return say(interaction, ONLY_OWNER, 'problem');
    const category = interaction.customId.split(':')[2];
    if (!isSetupCategory(category)) return;
    const channelId = interaction.values[0];
    if (!channelId) return this.open(interaction);
    const problem = await channelProblem(interaction, channelId);
    if (problem) return this.open(interaction, `Not saved: ${problem}`);
    this.deps.store.setSetting(SETTING.channel(category), channelId);
    await this.open(
      interaction,
      `${CATEGORY_NAMES[category]} alerts go to <#${channelId}> from now on. Existing follows keep their channel (change one with /edit).`,
    );
  }

  async button(interaction: ButtonInteraction): Promise<void> {
    if (!this.owner(interaction))
      return say(interaction, ONLY_OWNER, 'problem');
    const [area, what, arg] = interaction.customId.split(':');
    if (area === 'th' && what === 'sfx')
      return this.toggleSoundEffects(interaction, arg);
    if (area !== 'su') return;
    if (what === 'create') return this.createChannels(interaction);
    if (what === 'sample') return this.sample(interaction);
    if (what === 'import') return this.startImport(interaction);
    if (what === 'importall' && arg)
      return this.finishImport(interaction, arg, undefined);
  }

  async select(interaction: StringSelectMenuInteraction): Promise<void> {
    if (!this.owner(interaction))
      return say(interaction, ONLY_OWNER, 'problem');
    const [area, what, arg] = interaction.customId.split(':');
    const value = interaction.values[0] ?? '';
    const picked =
      area === 'su' && what === 'theme'
        ? pickedTheme(this.deps.store, value)
        : undefined;
    if (picked) {
      this.deps.store.setSetting(SETTINGS.defaultTheme, value);
      return this.open(
        interaction,
        `The default theme is ${plainText(themeNameOf(picked))} now.`,
      );
    }
    if (area === 'su' && what === 'droptime') {
      const minutes = parseClock(value);
      if (minutes === undefined) return this.open(interaction);
      const { store, providers, config, clock } = this.deps;
      store.setSetting(DROP_TIME_SETTING, formatClock(minutes));
      // Releases already saved move to the new time.
      rescheduleDrops(store, providers, config.defaultTimeZone, clock.now());
      return this.open(
        interaction,
        `Releases with only a date post at ${clockLabel(minutes)} now, unless a show has its own time in /edit.`,
      );
    }
    if (area === 'su' && what === 'importpick' && arg)
      return this.finishImport(
        interaction,
        arg,
        interaction.values.map(Number),
      );
    if (area === 'th' && what === 'set')
      return this.setTheme(interaction, arg, value);
  }

  // ---- channels -------------------------------------------------------------

  private async createChannels(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.inCachedGuild()) return;
    const { store, log } = this.deps;
    const me = interaction.guild.members.me;
    if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
      return this.open(
        interaction,
        'Not created: the bot needs the Manage Channels permission for that (docs/SETUP.md, section 8). Or make the channels yourself and pick them above.',
      );
    }
    const missing = SETUP_CATEGORIES.filter(
      (category) => !categoryChannel(store, category),
    );
    const made: string[] = [];
    for (const category of missing) {
      const name = CHANNEL_NAMES[category];
      const existing = interaction.guild.channels.cache.find(
        (channel) =>
          channel.type === ChannelType.GuildText && channel.name === name,
      );
      try {
        const channel =
          existing ??
          (await interaction.guild.channels.create({
            name,
            type: ChannelType.GuildText,
            topic: `${CATEGORY_NAMES[category]} alerts from AK Notifier`,
            reason: `/setup by ${interaction.user.tag}`,
          }));
        store.setSetting(SETTING.channel(category), channel.id);
        made.push(`<#${channel.id}>`);
      } catch (error) {
        log.warn('Could not create a channel', {
          name,
          error: errorMessage(error),
        });
        const hint =
          error instanceof DiscordAPIError && error.code === 50013
            ? 'the bot is missing Manage Channels'
            : errorMessage(error);
        return this.open(interaction, `Stopped at #${name}: ${hint}.`);
      }
    }
    await this.open(
      interaction,
      made.length > 0
        ? `Alerts go to ${made.join(', ')}.`
        : 'Nothing to create.',
    );
  }

  // ---- sample and themes ----------------------------------------------------

  private async sample(interaction: ButtonInteraction): Promise<void> {
    const { store, cards } = this.deps;
    const theme = serverTheme(store);
    if (!cards) return say(interaction, 'Cards are turned off in this setup.');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { category, data } = sampleFor('youtube');
    const card = await cards.make(data, {
      category,
      theme: resolveTheme(store, null, category),
      soundEffects: soundEffectsOn(store),
    });
    const file = cardAttachment(card, cards.dir);
    await interaction.editReply({
      content: file
        ? `A sample ${CATEGORY_NAMES[category]} alert in the ${plainText(themeNameOf(theme))} theme. Real alerts look like this, with the text line above the card on the lock screen.`
        : 'The sample card could not be drawn. /status and the logs say why.',
      files: file ? [file] : [],
      allowedMentions: { parse: [] },
    });
  }

  async theme(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!this.owner(interaction))
      return say(interaction, ONLY_OWNER, 'problem');
    const category = interaction.options.getString('category') ?? undefined;
    const scope = isSetupCategory(category) ? category : undefined;
    await hold(interaction, 'new');
    const files = await this.themeCards(scope);
    await respond(
      interaction,
      themeView(
        this.themeInfo(
          scope,
          Object.values(files).map((file) => file.name ?? ''),
        ),
      ),
      Object.values(files),
    );
  }

  /** What /theme shows. `attached`: the names of the sample cards attached. */
  private themeInfo(
    category: Category | undefined,
    attached: readonly string[],
    saved?: string,
  ): ThemeInfo {
    const { store } = this.deps;
    const chosen = category
      ? store.getSetting(SETTINGS.categoryTheme(category))
      : store.getSetting(SETTINGS.defaultTheme);
    const files: ThemeInfo['files'] = {};
    for (const theme of Object.keys(THEMES) as ThemeId[]) {
      if (attached.includes(themeFile(theme))) files[theme] = themeFile(theme);
    }
    const own = pickedTheme(store, chosen ?? '');
    return {
      category,
      current: own
        ? themeOption(own)
        : category
          ? null
          : themeOption(serverTheme(store)),
      serverDefault: themeOption(serverTheme(store)),
      themes: themeOptions(store),
      soundEffects: soundEffectsOn(store),
      files,
      ...(saved ? { saved } : {}),
    };
  }

  /** One sample card per theme, as attachments named theme-<id>.png. */
  private async themeCards(
    category: Category | undefined,
  ): Promise<Partial<Record<ThemeId, AttachmentPayload>>> {
    const { cards, store } = this.deps;
    const files: Partial<Record<ThemeId, AttachmentPayload>> = {};
    if (!cards) return files;
    const sample = sampleFor(category);
    for (const theme of Object.keys(THEMES) as ThemeId[]) {
      const card = await cards.make(sample.data, {
        category: sample.category,
        theme,
        soundEffects: soundEffectsOn(store),
      });
      const file = cardAttachment(card, cards.dir);
      if (file) files[theme] = { ...file, name: themeFile(theme) };
    }
    return files;
  }

  /** Changes the theme, keeping the cards already shown. */
  private async setTheme(
    interaction: StringSelectMenuInteraction,
    scope: string | undefined,
    value: string,
  ): Promise<void> {
    const { store } = this.deps;
    const category = isSetupCategory(scope) ? scope : undefined;
    let saved: string;
    const picked = pickedTheme(store, value);
    if (category) {
      if (picked) store.setSetting(SETTINGS.categoryTheme(category), value);
      else store.deleteSetting(SETTINGS.categoryTheme(category));
      saved = picked
        ? `${CATEGORY_NAMES[category]} alerts use ${plainText(themeNameOf(picked))} now.`
        : `${CATEGORY_NAMES[category]} alerts use the server default now.`;
    } else {
      if (!picked) return;
      store.setSetting(SETTINGS.defaultTheme, value);
      saved = `The default theme is ${plainText(themeNameOf(picked))} now.`;
    }
    await respond(
      interaction,
      themeView(this.themeInfo(category, shownCards(interaction), saved)),
    );
  }

  private async toggleSoundEffects(
    interaction: ButtonInteraction,
    scope: string | undefined,
  ): Promise<void> {
    const { store } = this.deps;
    const on = !soundEffectsOn(store);
    store.setSetting(SETTINGS.soundEffects, on ? 'on' : 'off');
    const category = isSetupCategory(scope) ? scope : undefined;
    await respond(
      interaction,
      themeView(
        this.themeInfo(
          category,
          shownCards(interaction),
          on
            ? 'Manga cards show ドーン and キター again.'
            : 'Manga cards leave out the sound effects now. The samples above were drawn before the change.',
        ),
      ),
    );
  }

  // ---- podcast import -------------------------------------------------------

  private async startImport(interaction: ButtonInteraction): Promise<void> {
    const { store } = this.deps;
    const spotify = this.deps.spotify;
    if (!spotify || !spotify.auth.status().connected)
      return say(
        interaction,
        'Connect Spotify first, with the button in /setup.',
        'problem',
      );
    const channelId = categoryChannel(store, 'podcasts');
    if (!channelId)
      return say(
        interaction,
        'Pick the Podcasts channel in /setup first: imported podcasts post there.',
        'problem',
      );
    await hold(interaction, 'new');
    let shows: Candidate[];
    try {
      shows = await spotify.savedShows();
    } catch (error) {
      return say(
        interaction,
        `Couldn’t read your saved podcasts: ${errorMessage(error)}`,
        'problem',
      );
    }
    const followed = shows.filter((show) => {
      const source = store.findSource('spotify', show.externalId);
      return (
        source !== undefined &&
        store.findFollow(source.id, channelId) !== undefined
      );
    });
    const fresh = shows.filter((show) => !followed.includes(show));
    const token = this.imports.put(interaction.user.id, {
      shows: fresh,
      channelId,
    });
    await respond(
      interaction,
      importView(token, fresh, followed.length, channelId),
    );
  }

  private async finishImport(
    interaction: ButtonInteraction | StringSelectMenuInteraction,
    token: string,
    picked: number[] | undefined,
  ): Promise<void> {
    const pending = this.imports.get(token, interaction.user.id);
    const spotify = this.deps.providers.find(
      (provider) => provider.id === 'spotify',
    );
    if (!pending || !spotify)
      return say(
        interaction,
        'This menu has expired. Press Import my podcasts again.',
        'problem',
      );
    this.imports.delete(token);
    const { store, clock, config, log } = this.deps;
    const shows = picked
      ? picked
          .map((index) => pending.shows[index])
          .filter((show) => show !== undefined)
      : pending.shows;
    let added = 0;
    const problems: string[] = [];
    for (const show of shows) {
      const result = followItem(
        store,
        {
          provider: spotify,
          candidate: show,
          channelId: pending.channelId,
          userId: interaction.user.id,
          ownerId: config.ownerId,
        },
        clock.now(),
      );
      if (result.ok) added += 1;
      else problems.push(`${show.title}: ${result.reason}`);
    }
    log.info('Imported podcasts', { added, failed: problems.length });
    await say(
      interaction,
      `Following ${added} ${added === 1 ? 'podcast' : 'podcasts'} in <#${pending.channelId}>. ` +
        'Their first checks run over the next few minutes; episodes already out don’t send alerts.' +
        (problems.length > 0
          ? `\nNot added:\n${problems
              .slice(0, 5)
              .map((line) => `- ${plainText(truncate(line, 150))}`)
              .join('\n')}`
          : ''),
    );
  }
}

/** The cards a /theme menu already shows: an update keeps its attachments. */
function shownCards(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
): string[] {
  return interaction.message.attachments.map((file) => file.name);
}

function isSetupCategory(
  value: string | undefined | null,
): value is SetupCategory {
  return (SETUP_CATEGORIES as readonly string[]).includes(value ?? '');
}
