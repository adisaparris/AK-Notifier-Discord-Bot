import {
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChannelSelectMenuInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  LabelBuilder,
  ModalBuilder,
  type ModalSubmitInteraction,
  type RepliableInteraction,
  type StringSelectMenuInteraction,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { parseActionId } from '../core/actions.js';
import { plainText, truncate } from '../core/alert.js';
import { resolveTheme } from '../core/cards.js';
import { chooseProvider, findCandidates } from '../core/find.js';
import {
  canManage,
  categoryChannel,
  followItem,
  moveFollow,
  togglePause,
  togglePing,
  unfollowItem,
  withFilters,
  withToggles,
} from '../core/follows.js';
import { errorMessage } from '../core/logger.js';
import { upcomingLines } from '../core/upcoming.js';
import {
  clockLabel,
  parseClock,
  rescheduleDrops,
  serverDropTime,
} from '../core/release.js';
import type { FollowRow } from '../db/store.js';
import { filtersFor, parseWords } from '../providers/filters.js';
import { PAGE_ID } from '../providers/sites/index.js';
import { parseWatchId } from '../providers/sites/page.js';
import type { Candidate, FilterForm, Provider } from '../providers/types.js';
import { themeNameOf } from '../core/custom-themes.js';
import { pickedTheme, themeOptions } from './theme-options.js';
import { FOLLOW_TYPES } from './commands.js';
import type { BotDeps } from './deps.js';
import { channelProblem } from './channels.js';
import { Pending } from './pending.js';
import { hold, respond, say } from './respond.js';
import { SetupMenus } from './setup.js';
import { PageWatches } from './watches.js';
import { type LookDefaults, lookModal, parseLook } from './look-view.js';
import { MeMenus } from './me.js';
import { RobRunMenus } from './robrun.js';
import { OPENINGS_ID } from '../providers/robrun/model.js';
import {
  buttonsFor,
  cardSizeFor,
  digestTimes,
  templateFor,
  WEEKDAYS,
} from '../core/settings.js';
import { upcomingView } from './upcoming-view.js';
import {
  choiceOptions,
  DEFAULT_CHOICE,
  DELAYS,
  editView,
  followedView,
  followingView,
  MIN_LENGTHS,
  minutesLabel,
  moreView,
  pickView,
  typeAskView,
} from './views.js';

// Everything people click and type (PLAN.md section 3): the commands, the
// buttons under alerts, and the private menus.

/** How long a /follow reply waits for the first check before answering. */
const FIRST_CHECK_WAIT_MS = 12_000;

interface Search {
  what: string;
  /** The channel the command named, if any. */
  channelId: string | null;
  /** The channel the command was used in. */
  usedIn: string;
  provider?: string;
  candidates?: Candidate[];
  destination?: string;
}

export class Interactions {
  private readonly deps: BotDeps;
  private readonly searches: Pending<Search>;
  private readonly setup: SetupMenus;
  private readonly watches: PageWatches;
  private readonly me: MeMenus;
  private readonly robrun: RobRunMenus;

  constructor(deps: BotDeps) {
    this.deps = deps;
    this.searches = new Pending(() => deps.clock.now());
    this.setup = new SetupMenus(deps);
    this.me = new MeMenus(deps);
    this.robrun = new RobRunMenus(deps);
    this.watches = new PageWatches(
      deps,
      (interaction, provider, candidate, channelId) =>
        this.followCandidate(interaction, provider, candidate, channelId),
    );
  }

  async handle(interaction: Interaction): Promise<void> {
    try {
      await this.route(interaction);
    } catch (error) {
      this.deps.log.error('An interaction failed', {
        error,
        what: describe(interaction),
      });
      if (interaction.isRepliable()) {
        await say(
          interaction,
          `Something went wrong: ${errorMessage(error)}. Try again, and tell the owner if it keeps happening.`,
          'problem',
        ).catch(() => undefined);
      }
    }
  }

  private async route(interaction: Interaction): Promise<void> {
    if (interaction.isAutocomplete()) return this.autocomplete(interaction);
    if (interaction.isChatInputCommand()) return this.command(interaction);
    if (interaction.isButton()) return this.button(interaction);
    if (interaction.isStringSelectMenu()) return this.select(interaction);
    if (interaction.isChannelSelectMenu())
      return this.channelSelect(interaction);
    if (interaction.isModalSubmit()) return this.modal(interaction);
  }

  // ---- commands -----------------------------------------------------------

  private async command(
    interaction: ChatInputCommandInteraction,
  ): Promise<void> {
    switch (interaction.commandName) {
      case 'follow':
        return this.follow(interaction);
      case 'unfollow':
        return this.unfollow(interaction);
      case 'following':
        return this.following(interaction);
      case 'edit':
        return this.edit(interaction);
      case 'setup':
        return this.setup.open(interaction);
      case 'theme':
        return this.setup.theme(interaction);
      case 'upcoming':
        return this.upcoming(interaction);
      case 'me':
        return this.me.open(interaction);
      case 'robrun':
        return this.robrun.command(interaction);
      default:
        return undefined;
    }
  }

  /** The sources /follow offers, in the order of its "type" choices. */
  private followable(): Provider[] {
    return FOLLOW_TYPES.map((type) =>
      this.deps.providers.find((provider) => provider.id === type.value),
    ).filter((provider) => provider !== undefined);
  }

  private async follow(
    interaction: ChatInputCommandInteraction,
  ): Promise<void> {
    const what = interaction.options.getString('what', true);
    const search: Search = {
      what,
      channelId: interaction.options.getChannel('channel')?.id ?? null,
      usedIn: interaction.channelId,
    };
    const choice = chooseProvider(
      this.followable(),
      what,
      interaction.options.getString('type'),
    );
    if (choice.kind === 'problem')
      return say(interaction, choice.text, 'problem');
    if (choice.kind === 'ask-type') {
      const token = this.searches.put(interaction.user.id, search);
      return respond(
        interaction,
        typeAskView(
          token,
          what,
          choice.providers.map((provider) => {
            const problem = provider.unavailable?.();
            return {
              id: provider.id,
              name:
                FOLLOW_TYPES.find((type) => type.value === provider.id)?.name ??
                provider.label,
              ...(problem ? { problem: 'Not set up yet' } : {}),
            };
          }),
        ),
      );
    }
    await this.search(interaction, choice.provider, search);
  }

  /** One search, then either the follow (a link) or the matches to pick from. */
  private async search(
    interaction: RepliableInteraction,
    provider: Provider,
    search: Search,
  ): Promise<void> {
    const destination = await this.destination(interaction, provider, search);
    if ('problem' in destination)
      return say(interaction, destination.problem, 'problem');
    await hold(interaction, 'update');
    const found = await findCandidates(provider, search.what);
    if (found.kind === 'problem')
      return say(interaction, found.text, 'problem');
    const [only] = found.candidates;
    if (found.exact && only) {
      if (PageWatches.isWatch(provider, only))
        return this.watches.offer(interaction, only, destination.id);
      return this.followCandidate(interaction, provider, only, destination.id);
    }
    const token = this.searches.put(interaction.user.id, {
      ...search,
      provider: provider.id,
      candidates: found.candidates,
      destination: destination.id,
    });
    await respond(
      interaction,
      pickView(token, provider, search.what, found.candidates, destination.id),
    );
  }

  /** Where a new follow posts: the channel given, the category's, or this one. */
  private async destination(
    interaction: RepliableInteraction,
    provider: Provider,
    search: Search,
  ): Promise<{ id: string } | { problem: string }> {
    const id =
      search.channelId ??
      categoryChannel(this.deps.store, provider.category) ??
      search.usedIn;
    const problem = await channelProblem(interaction, id);
    return problem ? { problem } : { id };
  }

  private async followCandidate(
    interaction: RepliableInteraction,
    provider: Provider,
    candidate: Candidate,
    channelId: string,
  ): Promise<void> {
    const { store, clock, config } = this.deps;
    const result = followItem(
      store,
      {
        provider,
        candidate,
        channelId,
        userId: interaction.user.id,
        ownerId: config.ownerId,
      },
      clock.now(),
    );
    if (!result.ok) return say(interaction, result.reason, 'problem');
    this.deps.log.info('Followed', {
      source: candidate.title,
      provider: provider.id,
      channel: channelId,
      created: result.created,
    });

    let checking = false;
    const before = store.getSource(result.sourceId);
    if (before?.seededAt === null && this.deps.checkNow) {
      checking = !(await finishesWithin(
        this.deps.checkNow(result.sourceId).catch((error: unknown) => {
          this.deps.log.warn('First check failed', {
            error: errorMessage(error),
          });
        }),
        FIRST_CHECK_WAIT_MS,
      ));
    }
    const source = store.getSource(result.sourceId);
    const follow = store.getFollow(result.followId);
    if (!source || !follow)
      return say(interaction, 'That follow was removed.', 'problem');
    await respond(
      interaction,
      followedView({
        provider,
        source,
        follow,
        ...(candidate.subtitle ? { subtitle: candidate.subtitle } : {}),
        created: result.created,
        subscribed: result.subscribed,
        subscribers: store.subscribers(follow.id).length,
        latest: store.latestEvent(source.id),
        checking,
        checkError:
          source.lastSuccessAt === null
            ? (source.lastError ?? undefined)
            : undefined,
        canEdit: canManage(follow, interaction.user.id, config.ownerId),
      }),
    );
  }

  private async unfollow(
    interaction: ChatInputCommandInteraction,
  ): Promise<void> {
    const follow = this.pickedFollow(interaction);
    if (!follow) return say(interaction, PICK_FROM_LIST, 'problem');
    await this.leave(interaction, follow);
  }

  private async leave(
    interaction: RepliableInteraction,
    follow: FollowRow,
  ): Promise<void> {
    const title = this.title(follow);
    const result = unfollowItem(
      this.deps.store,
      follow.id,
      interaction.user.id,
    );
    if (!result.attached) {
      const manage = canManage(
        follow,
        interaction.user.id,
        this.deps.config.ownerId,
      )
        ? ' To stop it posting for everyone, use /edit and Remove.'
        : '';
      return say(
        interaction,
        `You don’t follow **${title}** in <#${follow.channelId}>, so there’s nothing to remove.${manage}`,
      );
    }
    const left = this.deps.store.subscribers(follow.id).length;
    await say(
      interaction,
      result.deleted
        ? `Unfollowed **${title}**. Nobody else followed it in <#${follow.channelId}>, so it no longer posts there.`
        : `Unfollowed **${title}**. It still posts in <#${follow.channelId}> for ${left} ${left === 1 ? 'other person' : 'others'}.`,
    );
  }

  private async following(
    interaction: ChatInputCommandInteraction | ButtonInteraction,
    show: 'all' | 'mine' = 'all',
    page = 0,
  ): Promise<void> {
    if (interaction.isChatInputCommand())
      show = interaction.options.getString('show') === 'mine' ? 'mine' : 'all';
    const mine = this.deps.store.subscribedFollowIds(interaction.user.id);
    const known = new Set(this.deps.providers.map((provider) => provider.id));
    const entries = this.deps.store
      .listFollows()
      .filter((entry) => known.has(entry.provider))
      .filter((entry) => show === 'all' || mine.has(entry.followId));
    await respond(
      interaction,
      followingView({
        entries,
        show,
        page,
        labels: new Map(
          this.deps.providers.map((provider) => [provider.id, provider.label]),
        ),
        mine,
        now: this.deps.clock.now(),
      }),
    );
  }

  private async upcoming(
    interaction: ChatInputCommandInteraction,
  ): Promise<void> {
    const { store, providers, config, clock } = this.deps;
    await respond(
      interaction,
      upcomingView(
        upcomingLines(store, providers, config.defaultTimeZone, clock.now()),
        clock.now(),
        config.defaultTimeZone,
      ),
    );
  }

  private async edit(interaction: ChatInputCommandInteraction): Promise<void> {
    const follow = this.pickedFollow(interaction);
    if (!follow) return say(interaction, PICK_FROM_LIST, 'problem');
    await this.showEdit(interaction, follow);
  }

  private async showEdit(
    interaction: RepliableInteraction,
    follow: FollowRow,
    extra: { saved?: string; confirmRemove?: boolean } = {},
  ): Promise<void> {
    const { store, clock, config } = this.deps;
    if (!canManage(follow, interaction.user.id, config.ownerId)) {
      return say(
        interaction,
        `Only <@${follow.createdBy}>, who added it, or the owner can change **${this.title(follow)}**.`,
        'problem',
      );
    }
    const source = store.getSource(follow.sourceId);
    const provider = this.provider(source?.provider);
    if (!source || !provider)
      return say(
        interaction,
        'That follow points to a source this version can’t read.',
        'problem',
      );
    await respond(
      interaction,
      editView({
        follow,
        source,
        provider,
        filters: filtersFor(provider, follow.filters) as Record<
          string,
          unknown
        >,
        inheritedTheme: themeNameOf(
          resolveTheme(store, null, provider.category),
        ),
        themes: themeOptions(store),
        ...(provider.id === PAGE_ID
          ? { watch: parseWatchId(source.externalId) }
          : {}),
        serverDropTime: serverDropTime(store),
        subscribers: store
          .subscribers(follow.id)
          .filter((subscriber) => subscriber.mode === 'ping').length,
        now: clock.now(),
        ...extra,
      }),
    );
  }

  // ---- autocomplete: only what's already in the database -------------------

  private async autocomplete(
    interaction: AutocompleteInteraction,
  ): Promise<void> {
    const { store, config } = this.deps;
    const typed = interaction.options.getFocused().toLowerCase();
    const user = interaction.user.id;
    const mine =
      interaction.commandName === 'unfollow'
        ? store.subscribedFollowIds(user)
        : undefined;
    const labels = new Map(
      this.deps.providers.map((provider) => [provider.id, provider.label]),
    );
    const choices = store
      .listFollows()
      .filter((follow) => labels.has(follow.provider))
      .filter((follow) => !mine || mine.has(follow.followId))
      .filter(
        (follow) =>
          interaction.commandName !== 'edit' ||
          canManage(follow, user, config.ownerId),
      )
      .filter((follow) => follow.sourceTitle.toLowerCase().includes(typed))
      .slice(0, 25)
      .map((follow) => {
        const channel = interaction.guild?.channels.cache.get(
          follow.channelId,
        )?.name;
        const name = `${truncate(follow.sourceTitle, 60)} (${labels.get(follow.provider)}) in #${channel ?? follow.channelId}`;
        return { name: truncate(name, 100), value: String(follow.followId) };
      });
    await interaction.respond(choices);
  }

  // ---- buttons --------------------------------------------------------------

  private async button(interaction: ButtonInteraction): Promise<void> {
    const id = interaction.customId;
    const action = parseActionId(id);
    if (action)
      return this.followAction(interaction, action.action, action.followId);

    const [area, what, arg] = id.split(':');
    if (area === 'fl' && (what === 'all' || what === 'mine'))
      return this.following(interaction, what, Number(arg) || 0);
    if (area === 'ed') return this.editButton(interaction, what, Number(arg));
    if (area === 'su' || area === 'th') return this.setup.button(interaction);
    if (area === 'pw' || area === 'wr') return this.watches.button(interaction);
    if (area === 'me') return this.me.button(interaction);
    if (area === 'rr') return this.robrun.button(interaction);
  }

  /** The buttons under alerts, and the same actions in the More menu. */
  private async followAction(
    interaction: ButtonInteraction,
    action: 'ping' | 'more' | 'pause' | 'edit' | 'unfollow',
    followId: number,
  ): Promise<void> {
    const { store, clock, config } = this.deps;
    const follow = store.getFollow(followId);
    if (!follow)
      return say(interaction, 'This isn’t followed here any more.', 'problem');
    const user = interaction.user.id;
    const title = this.title(follow);

    switch (action) {
      case 'ping': {
        // Rob Run: each person picks types and regions, so "Ping me for
        // these" turns this one on in their own settings.
        if (store.getSource(follow.sourceId)?.provider === OPENINGS_ID)
          return this.robrun.pingMe(interaction, follow);
        const result = togglePing(
          store,
          { followId, userId: user, ownerId: config.ownerId },
          clock.now(),
        );
        if (!result.ok) return say(interaction, result.reason, 'problem');
        if (interaction.message.flags.has('IsComponentsV2'))
          return this.showMore(interaction, follow);
        return say(
          interaction,
          result.pinged
            ? `🔔 You’ll be pinged for **${title}** in <#${follow.channelId}>.`
            : `🔕 You won’t be pinged for **${title}** any more.`,
        );
      }
      case 'more':
        return this.showMore(interaction, follow);
      case 'pause': {
        if (!canManage(follow, user, config.ownerId))
          return this.showMore(interaction, follow);
        togglePause(store, followId, clock.now());
        return this.showMore(interaction, store.getFollow(followId) ?? follow);
      }
      case 'edit':
        return this.showEdit(interaction, follow);
      case 'unfollow':
        return this.leave(interaction, follow);
    }
  }

  private async showMore(
    interaction: RepliableInteraction,
    follow: FollowRow,
  ): Promise<void> {
    const { store, clock, config } = this.deps;
    const source = store.getSource(follow.sourceId);
    if (!source)
      return say(interaction, 'This isn’t followed here any more.', 'problem');
    const subscriber = store.getSubscriber(follow.id, interaction.user.id);
    await respond(
      interaction,
      moreView({
        follow,
        source,
        provider: this.provider(source.provider),
        attached: subscriber !== undefined,
        pinged: subscriber?.mode === 'ping',
        canManage: canManage(follow, interaction.user.id, config.ownerId),
        now: clock.now(),
      }),
    );
  }

  private async editButton(
    interaction: ButtonInteraction,
    what: string | undefined,
    followId: number,
  ): Promise<void> {
    const { store, clock, config } = this.deps;
    const follow = store.getFollow(followId);
    if (!follow) return say(interaction, 'That follow was removed.', 'problem');
    if (!canManage(follow, interaction.user.id, config.ownerId))
      return this.showEdit(interaction, follow);
    const title = this.title(follow);
    switch (what) {
      case 'pause': {
        const { pausedUntil } = togglePause(store, followId, clock.now());
        return this.showEdit(interaction, store.getFollow(followId) ?? follow, {
          saved: pausedUntil ? 'Paused for a week.' : 'Resumed.',
        });
      }
      case 'remove':
        return this.showEdit(interaction, follow, { confirmRemove: true });
      case 'back':
        return this.showEdit(interaction, follow);
      case 'removeyes':
        store.deleteFollowById(followId);
        this.deps.log.info('Follow removed', { follow: followId });
        return say(
          interaction,
          `Removed **${title}** from <#${follow.channelId}>. Nobody there gets its alerts now.`,
        );
      case 'words':
        return interaction.showModal(this.wordsModal(follow));
      case 'look': {
        const provider = this.provider(
          store.getSource(follow.sourceId)?.provider,
        );
        if (!provider) return this.showEdit(interaction, follow);
        return interaction.showModal(
          lookModal(follow, title, this.inheritedLook(provider)),
        );
      }
      default: {
        if (!what?.startsWith('form-')) return undefined;
        const provider = this.provider(
          store.getSource(follow.sourceId)?.provider,
        );
        const form = provider?.filterForms?.find(
          (each) => each.key === what.slice('form-'.length),
        );
        if (!provider || !form) return this.showEdit(interaction, follow);
        return interaction.showModal(this.formModal(follow, provider, form));
      }
    }
  }

  /** A filter typed into a form, such as a target price. */
  private formModal(
    follow: FollowRow,
    provider: Provider,
    form: FilterForm,
  ): ModalBuilder {
    const source = this.deps.store.getSource(follow.sourceId);
    const values = form.values(filtersFor(provider, follow.filters));
    return new ModalBuilder()
      .setCustomId(`ed:formsave-${form.key}:${follow.id}`)
      .setTitle(truncate(form.title || source?.title || 'Settings', 45))
      .addLabelComponents(
        form.fields.map((field) => {
          const input = new TextInputBuilder()
            .setCustomId(field.key)
            .setStyle(
              field.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short,
            )
            .setRequired(field.required === true)
            .setMaxLength(field.maxLength);
          if (field.placeholder) input.setPlaceholder(field.placeholder);
          const value = values[field.key];
          if (value) input.setValue(value);
          const label = new LabelBuilder()
            .setLabel(field.label)
            .setTextInputComponent(input);
          if (field.description) label.setDescription(field.description);
          return label;
        }),
      );
  }

  private wordsModal(follow: FollowRow): ModalBuilder {
    const source = this.deps.store.getSource(follow.sourceId);
    const provider = this.provider(source?.provider);
    const filters = (provider ? filtersFor(provider, follow.filters) : {}) as {
      include?: string[];
      exclude?: string[];
    };
    const input = (id: string, value: string[] | undefined) =>
      new TextInputBuilder()
        .setCustomId(id)
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(1000)
        .setPlaceholder('Words or phrases, separated by commas')
        .setValue((value ?? []).join(', '));
    return new ModalBuilder()
      .setCustomId(`ed:wordsave:${follow.id}`)
      .setTitle(truncate(`Title words: ${source?.title ?? ''}`, 45))
      .addLabelComponents(
        new LabelBuilder()
          .setLabel('Only alert when the title has one of')
          .setDescription('Leave empty to allow any title')
          .setTextInputComponent(input('include', filters.include)),
        new LabelBuilder()
          .setLabel('Never alert when the title has')
          .setTextInputComponent(input('exclude', filters.exclude)),
      );
  }

  // ---- menus --------------------------------------------------------------

  private async select(
    interaction: StringSelectMenuInteraction,
  ): Promise<void> {
    const [area, what, arg] = interaction.customId.split(':');
    if (area === 'fw' && arg) return this.followSelect(interaction, what, arg);
    if (area === 'ed') return this.editSelect(interaction, what, Number(arg));
    if (area === 'su' || area === 'th') return this.setup.select(interaction);
    if (area === 'me') return this.me.select(interaction);
    if (area === 'rr') return this.robrun.select(interaction);
  }

  private async followSelect(
    interaction: StringSelectMenuInteraction,
    what: string | undefined,
    token: string,
  ): Promise<void> {
    const search = this.searches.get(token, interaction.user.id);
    if (!search) return say(interaction, EXPIRED, 'problem');
    const value = interaction.values[0] ?? '';

    if (what === 'type') {
      const choice = chooseProvider(this.followable(), search.what, value);
      if (choice.kind !== 'provider')
        return say(
          interaction,
          choice.kind === 'problem' ? choice.text : EXPIRED,
          'problem',
        );
      this.searches.delete(token);
      return this.search(interaction, choice.provider, search);
    }
    if (what === 'pick') {
      const provider = this.provider(search.provider);
      const candidate = search.candidates?.[Number(value)];
      if (!provider || !candidate || !search.destination)
        return say(interaction, EXPIRED, 'problem');
      this.searches.delete(token);
      if (PageWatches.isWatch(provider, candidate))
        return this.watches.offer(interaction, candidate, search.destination);
      await hold(interaction, 'update');
      return this.followCandidate(
        interaction,
        provider,
        candidate,
        search.destination,
      );
    }
  }

  private async editSelect(
    interaction: StringSelectMenuInteraction,
    what: string | undefined,
    followId: number,
  ): Promise<void> {
    const { store, config } = this.deps;
    const follow = store.getFollow(followId);
    if (!follow) return say(interaction, 'That follow was removed.', 'problem');
    if (!canManage(follow, interaction.user.id, config.ownerId))
      return this.showEdit(interaction, follow);
    const source = store.getSource(follow.sourceId);
    const provider = this.provider(source?.provider);
    if (!provider) return this.showEdit(interaction, follow);
    const value = interaction.values[0] ?? '';
    let saved: string | undefined;

    switch (what) {
      case 'theme': {
        const theme =
          value !== 'default' && pickedTheme(store, value) ? value : null;
        store.updateFollow(followId, { theme });
        saved = theme ? 'Theme saved.' : 'Uses the default theme now.';
        break;
      }
      case 'toggles':
        store.updateFollow(followId, {
          filters: withToggles(provider, follow.filters, interaction.values),
        });
        saved = (provider.filterToggles ?? []).some(
          (toggle) =>
            !toggle.setting && interaction.values.includes(toggle.key),
        )
          ? 'Saved.'
          : 'Saved. With every kind turned off, nothing sends an alert.';
        break;
      case 'minlen': {
        const minutes = Number(value);
        if (!(MIN_LENGTHS as readonly number[]).includes(minutes)) break;
        store.updateFollow(followId, {
          filters: withFilters(provider, follow.filters, {
            minMinutes: minutes,
          }),
        });
        saved =
          minutes === 0
            ? 'Any length is fine now.'
            : `Only ${minutes} minutes or longer now.`;
        break;
      }
      case 'delay': {
        if (value === 'daily' || value === 'weekly') {
          store.updateFollow(followId, {
            deliveryMode: value,
            delayMinutes: 0,
          });
          const times = digestTimes(store);
          saved =
            value === 'daily'
              ? `Alerts wait for the daily digest at ${clockLabel(times.daily)} (${config.defaultTimeZone} time).`
              : `Alerts wait for the weekly digest, ${WEEKDAYS[times.weeklyDay]} at ${clockLabel(times.weekly)} (${config.defaultTimeZone} time).`;
          break;
        }
        const minutes = Number(value);
        if (!(DELAYS as readonly number[]).includes(minutes)) break;
        store.updateFollow(followId, {
          delayMinutes: minutes,
          deliveryMode: 'instant',
        });
        saved =
          minutes === 0
            ? 'Alerts go out at once.'
            : `Alerts wait ${minutesLabel(minutes)} after a release.`;
        break;
      }
      default:
        if (what?.startsWith('choice-')) {
          const key = what.slice('choice-'.length);
          const form = provider.filterForms?.find(
            (each) =>
              each.opensFrom?.key === key && each.opensFrom.value === value,
          );
          if (form)
            return interaction.showModal(
              this.formModal(follow, provider, form),
            );
        }
        if (what?.startsWith('set-')) {
          saved = this.saveSet(
            follow,
            provider,
            what.slice('set-'.length),
            interaction.values,
          );
          break;
        }
        if (what?.startsWith('choice-'))
          saved = this.saveChoice(
            follow,
            provider,
            what.slice('choice-'.length),
            value,
          );
    }
    await this.showEdit(interaction, store.getFollow(followId) ?? follow, {
      ...(saved ? { saved } : {}),
    });
  }

  /** A several-of-a-list filter from /edit, such as stores. */
  private saveSet(
    follow: FollowRow,
    provider: Provider,
    key: string,
    values: readonly string[],
  ): string | undefined {
    const set = provider.filterSets?.find((each) => each.key === key);
    if (!set) return undefined;
    const picked = set.options.filter((option) =>
      values.includes(option.value),
    );
    this.deps.store.updateFollow(follow.id, {
      filters: withFilters(provider, follow.filters, {
        [key]: picked.map((option) => option.value),
      }),
    });
    return picked.length > 0
      ? `${set.label}: ${picked.map((option) => option.label).join(', ')}.`
      : `${set.none}.`;
  }

  /** A one-of-a-list filter from /edit. Returns what to say, or undefined if nothing changed. */
  private saveChoice(
    follow: FollowRow,
    provider: Provider,
    key: string,
    value: string,
  ): string | undefined {
    const { store, config, clock } = this.deps;
    const choice = provider.filterChoices?.find((each) => each.key === key);
    if (!choice) return undefined;
    const option = choiceOptions(choice, serverDropTime(store)).find(
      (each) => each.value === value,
    );
    if (!option) return undefined;
    const ownValue = value === DEFAULT_CHOICE ? undefined : value;
    store.updateFollow(follow.id, {
      filters: withFilters(provider, follow.filters, { [key]: ownValue }),
    });
    if (!('dropTime' in choice)) return `${option.label}.`;
    // Releases already saved move to the new time.
    rescheduleDrops(
      store,
      this.deps.providers,
      config.defaultTimeZone,
      clock.now(),
      follow.sourceId,
    );
    const minutes =
      ownValue === undefined
        ? serverDropTime(store)
        : (parseClock(ownValue) ?? serverDropTime(store));
    return `Releases listed with only a date post at ${clockLabel(minutes)} (${config.defaultTimeZone} time)${ownValue === undefined ? ', the server’s time' : ''}.`;
  }

  private async channelSelect(
    interaction: ChannelSelectMenuInteraction,
  ): Promise<void> {
    const [area, what, arg] = interaction.customId.split(':');
    if (area === 'su') return this.setup.channel(interaction);
    if (area === 'rr') return this.robrun.channel(interaction);
    if (area !== 'ed' || what !== 'channel') return;
    const { store, config } = this.deps;
    const follow = store.getFollow(Number(arg));
    if (!follow) return say(interaction, 'That follow was removed.', 'problem');
    if (!canManage(follow, interaction.user.id, config.ownerId))
      return this.showEdit(interaction, follow);
    const channelId = interaction.values[0];
    if (!channelId) return this.showEdit(interaction, follow);
    const problem = await channelProblem(interaction, channelId);
    if (problem)
      return this.showEdit(interaction, follow, {
        saved: `Not moved: ${problem}`,
      });
    const moved = moveFollow(store, follow.id, channelId);
    await this.showEdit(interaction, store.getFollow(follow.id) ?? follow, {
      saved: moved.ok
        ? `Alerts go to <#${channelId}> now.`
        : `Not moved: ${moved.reason}`,
    });
  }

  private async modal(interaction: ModalSubmitInteraction): Promise<void> {
    const [area, what, arg] = interaction.customId.split(':');
    if (area === 'pw') return this.watches.modal(interaction);
    if (area === 'me') return this.me.modal(interaction);
    if (area === 'ed' && what === 'looksave')
      return this.lookSave(interaction, Number(arg));
    if (area === 'ed' && what?.startsWith('formsave-'))
      return this.formSave(
        interaction,
        what.slice('formsave-'.length),
        Number(arg),
      );
    if (area !== 'ed' || what !== 'wordsave') return;
    const { store, config } = this.deps;
    const follow = store.getFollow(Number(arg));
    if (!follow) return say(interaction, 'That follow was removed.', 'problem');
    if (!canManage(follow, interaction.user.id, config.ownerId))
      return this.showEdit(interaction, follow);
    const source = store.getSource(follow.sourceId);
    const provider = this.provider(source?.provider);
    if (!provider) return this.showEdit(interaction, follow);
    const include = parseWords(interaction.fields.getTextInputValue('include'));
    const exclude = parseWords(interaction.fields.getTextInputValue('exclude'));
    store.updateFollow(follow.id, {
      filters: withFilters(provider, follow.filters, { include, exclude }),
    });
    await this.showEdit(interaction, store.getFollow(follow.id) ?? follow, {
      saved: 'Title words saved.',
    });
  }

  private async formSave(
    interaction: ModalSubmitInteraction,
    key: string,
    followId: number,
  ): Promise<void> {
    const { store, config } = this.deps;
    const follow = store.getFollow(followId);
    if (!follow) return say(interaction, 'That follow was removed.', 'problem');
    if (!canManage(follow, interaction.user.id, config.ownerId))
      return this.showEdit(interaction, follow);
    const provider = this.provider(store.getSource(follow.sourceId)?.provider);
    const form = provider?.filterForms?.find((each) => each.key === key);
    if (!provider || !form) return this.showEdit(interaction, follow);
    const values = Object.fromEntries(
      form.fields.map((field) => [
        field.key,
        interaction.fields.getTextInputValue(field.key),
      ]),
    );
    const result = form.parse(values, filtersFor(provider, follow.filters));
    if ('problem' in result)
      return this.showEdit(interaction, follow, {
        saved: `Not saved: ${result.problem}`,
      });
    store.updateFollow(follow.id, {
      filters: withFilters(provider, follow.filters, result.filters),
    });
    await this.showEdit(interaction, store.getFollow(follow.id) ?? follow, {
      saved: result.saved,
    });
  }

  /** What a follow's look inherits: its category's settings, then the server's. */
  private inheritedLook(provider: Provider): LookDefaults {
    const { store } = this.deps;
    return {
      template: templateFor(store, undefined, provider.category).value,
      cardSize: cardSizeFor(store, undefined, provider.category).value,
      buttons: buttonsFor(store, undefined).value,
    };
  }

  private async lookSave(
    interaction: ModalSubmitInteraction,
    followId: number,
  ): Promise<void> {
    const { store, config } = this.deps;
    const follow = store.getFollow(followId);
    if (!follow) return say(interaction, 'That follow was removed.', 'problem');
    if (!canManage(follow, interaction.user.id, config.ownerId))
      return this.showEdit(interaction, follow);
    const provider = this.provider(store.getSource(follow.sourceId)?.provider);
    if (!provider) return this.showEdit(interaction, follow);
    const change = parseLook(
      {
        template: interaction.fields.getTextInputValue('template'),
        size: interaction.fields.getStringSelectValues('size'),
        buttons: interaction.fields.getStringSelectValues('buttons'),
        accent: interaction.fields.getTextInputValue('accent'),
      },
      this.inheritedLook(provider),
    );
    if (!change.ok)
      return this.showEdit(interaction, follow, {
        saved: `Not saved: ${change.problem}`,
      });
    store.updateFollow(follow.id, change.patch);
    await this.showEdit(interaction, store.getFollow(follow.id) ?? follow, {
      saved: 'Look saved. /test shows it.',
    });
  }

  // ---- helpers ------------------------------------------------------------

  private provider(id: string | undefined): Provider | undefined {
    return this.deps.providers.find((provider) => provider.id === id);
  }

  private title(follow: FollowRow): string {
    const source = this.deps.store.getSource(follow.sourceId);
    return plainText(truncate(source?.title ?? 'that', 100));
  }

  /** The follow picked from /unfollow's or /edit's list. */
  private pickedFollow(
    interaction: ChatInputCommandInteraction,
  ): FollowRow | undefined {
    const id = Number(interaction.options.getString('follow', true));
    return Number.isInteger(id) ? this.deps.store.getFollow(id) : undefined;
  }
}

const PICK_FROM_LIST =
  'Pick something from the list as you type. If the list is empty, there’s nothing to pick yet.';
const EXPIRED = 'This menu has expired. Run the command again.';

/** True if the promise settles within the time. */
async function finishesWithin(
  work: Promise<unknown>,
  ms: number,
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
    timer.unref();
  });
  try {
    return await Promise.race([work.then(() => true as const), late]);
  } finally {
    clearTimeout(timer);
  }
}

function describe(interaction: Interaction): string {
  if (interaction.isChatInputCommand()) return `/${interaction.commandName}`;
  if (interaction.isMessageComponent() || interaction.isModalSubmit())
    return interaction.customId;
  return String(interaction.type);
}
