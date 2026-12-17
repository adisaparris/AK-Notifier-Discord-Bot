import type {
  ButtonInteraction,
  ChannelSelectMenuInteraction,
  ChatInputCommandInteraction,
  RepliableInteraction,
  StringSelectMenuInteraction,
} from 'discord.js';
import {
  followServer,
  parseServerExternalId,
  robrunChannel,
  saveProfile,
  serverFollowsOf,
  setRobRunChannel,
  unfollowServer,
} from '../core/robrun.js';
import type { FollowRow } from '../db/store.js';
import { type Region, REGIONS } from '../providers/robrun/api.js';
import {
  DEFAULT_CYCLE_HOURS,
  getLatest,
  getProfile,
  knownTypes,
  LIMITS,
  MAINTENANCE_SOURCE,
  type Profile,
  regionTypeLabel,
  REMINDERS,
  type SavedMaintenance,
  serverOptions,
  SETTINGS,
  typeFromInput,
  typeName,
  wipeAt,
} from '../providers/robrun/model.js';
import { parseOpeningsId } from '../providers/robrun/openings.js';
import { type FoundServer, searchServers } from '../providers/robrun/search.js';
import type { BotDeps } from './deps.js';
import { Pending } from './pending.js';
import { hold, respond, say } from './respond.js';
import {
  alertsPanel,
  nextView,
  pickView,
  serverPanel,
  TOGGLE_KEYS,
  type ToggleKey,
} from './robrun-view.js';
import { channelProblem } from './channels.js';

// /robrun and the buttons under Rob Run alerts (PLAN-ROBRUN.md section 2).
// Every change is to the person who clicked; only the owner moves the channel.

export class RobRunMenus {
  private readonly deps: BotDeps;
  private readonly found: Pending<FoundServer[]>;

  constructor(deps: BotDeps) {
    this.deps = deps;
    this.found = new Pending(() => deps.clock.now());
  }

  private get cycleHours(): number {
    return this.deps.config.robrunCycleHours ?? DEFAULT_CYCLE_HOURS;
  }

  // ---- /robrun ------------------------------------------------------------

  command(interaction: ChatInputCommandInteraction): Promise<void> {
    switch (interaction.options.getSubcommand()) {
      case 'server':
        return this.search(interaction);
      case 'next':
        return this.next(interaction);
      default:
        return this.panel(interaction);
    }
  }

  private servers(userId: string): { title: string; wipeAt: number }[] {
    const { store } = this.deps;
    return serverFollowsOf(store, userId)
      .map((follow) => {
        const source = store.getSource(follow.sourceId);
        const key = source && parseServerExternalId(source.externalId);
        return source && key
          ? {
              title: source.title,
              wipeAt: wipeAt(key.startTs, this.cycleHours),
            }
          : undefined;
      })
      .filter((server) => server !== undefined)
      .sort((a, b) => a.wipeAt - b.wipeAt);
  }

  panel(
    interaction: RepliableInteraction,
    notes: { saved?: string; problem?: string } = {},
  ): Promise<void> {
    const { store, config } = this.deps;
    const userId = interaction.user.id;
    return respond(
      interaction,
      alertsPanel({
        profile: getProfile(store, userId),
        types: knownTypes(store),
        channelId: robrunChannel(store),
        isOwner: userId === config.ownerId,
        servers: this.servers(userId),
        ...notes,
      }),
    );
  }

  private next(interaction: ChatInputCommandInteraction): Promise<void> {
    const { store, clock } = this.deps;
    const profile = getProfile(store, interaction.user.id);
    const latest = knownTypes(store)
      .flatMap((type) =>
        REGIONS.map((region) => {
          const saved = getLatest(store, region, type.id);
          return saved
            ? { ...saved, label: regionTypeLabel(store, region, type.id) }
            : undefined;
        }),
      )
      .filter((entry) => entry !== undefined);
    const mine = latest.filter(
      (entry) =>
        profile.types.includes(entry.type) &&
        profile.regions.includes(entry.region),
    );
    return respond(
      interaction,
      nextView({
        latest: profile.on && mine.length > 0 ? mine : latest,
        maintenance: store.getSettingJson<SavedMaintenance>(
          SETTINGS.maintenance,
        ),
        servers: this.servers(interaction.user.id),
        now: clock.now(),
      }),
    );
  }

  /** /robrun server: one search per region and type, then follow or pick. */
  private async search(
    interaction: ChatInputCommandInteraction,
  ): Promise<void> {
    const { store, clock, metaforge } = this.deps;
    if (!metaforge)
      return say(
        interaction,
        'Rob Run isn’t set up in this copy of the bot.',
        'problem',
      );
    const input = interaction.options.getString('server', true);
    const typeInput = interaction.options.getString('type');
    const type = typeInput ? typeFromInput(store, typeInput) : undefined;
    if (typeInput && !type)
      return say(
        interaction,
        `“${typeInput}” isn’t a server type. Try ${knownTypes(store)
          .map((known) => typeName(known.id, known.apiName))
          .join(' or ')}.`,
        'problem',
      );
    await hold(interaction, 'new');
    const found = await searchServers(metaforge, store, input, {
      cycleHours: this.cycleHours,
      type: type?.id,
    });
    if (!found.ok) return say(interaction, found.problem, 'problem');
    const running = found.servers.filter(
      (server) => server.wipeAt > clock.now(),
    );
    if (running.length === 0)
      return say(
        interaction,
        `No running server matches “${input}”. Check the ID in the game (such as US-0 6330), or try part of its name.`,
        'problem',
      );
    // An ID with one match is followed at once; a name never is.
    if (found.byId && running.length === 1 && running[0])
      return this.follow(interaction, running[0]);
    const token = this.found.put(interaction.user.id, running);
    return respond(
      interaction,
      pickView(
        `**${running.length} ${running.length === 1 ? 'server matches' : 'servers match'}** “${input}”.`,
        token,
        running,
        knownTypes(store),
        clock.now(),
      ),
    );
  }

  private follow(
    interaction: RepliableInteraction,
    server: Pick<FoundServer, 'region' | 'type' | 'id' | 'name' | 'startTs'>,
  ): Promise<void> {
    const { store, clock, config } = this.deps;
    const followed = followServer(
      store,
      { ...server, userId: interaction.user.id, ownerId: config.ownerId },
      clock.now(),
    );
    if (!followed.ok) return say(interaction, followed.reason, 'problem');
    const profile = getProfile(store, interaction.user.id);
    void this.deps.checkNow?.(followed.source.id);
    return this.showServer(interaction, followed.follow, {
      saved: followed.already
        ? 'You already follow this server.'
        : profile.on
          ? `Following ${followed.source.title}.`
          : `Following ${followed.source.title}. Turn Rob Run alerts on in /robrun alerts to get its reminders.`,
    });
  }

  private showServer(
    interaction: RepliableInteraction,
    follow: FollowRow,
    notes: { saved?: string } = {},
  ): Promise<void> {
    const { store } = this.deps;
    const source = store.getSource(follow.sourceId);
    const key = source && parseServerExternalId(source.externalId);
    const subscriber = store.getSubscriber(follow.id, interaction.user.id);
    if (!source || !key || !subscriber)
      return say(
        interaction,
        'You don’t follow this server any more.',
        'problem',
      );
    const own = serverOptions.parse(subscriber.options);
    const type = knownTypes(store).find((entry) => entry.id === key.type);
    return respond(
      interaction,
      serverPanel({
        followId: follow.id,
        title: source.title,
        typeLabel: typeName(key.type, type?.apiName),
        wipeAt: wipeAt(key.startTs, this.cycleHours),
        reminders: own.reminders,
        wiped: own.wiped,
        ...notes,
      }),
    );
  }

  // ---- buttons --------------------------------------------------------------

  async button(interaction: ButtonInteraction): Promise<void> {
    const { store } = this.deps;
    const [, what, arg] = interaction.customId.split(':');
    const userId = interaction.user.id;
    const profile = getProfile(store, userId);
    switch (what) {
      case 'on':
      case 'off':
        return this.save(
          interaction,
          { ...profile, on: what === 'on' },
          what === 'on' ? 'Rob Run alerts are on.' : 'Rob Run alerts are off.',
        );
      case 'dm':
        return this.save(
          interaction,
          { ...profile, dm: !profile.dm },
          profile.dm
            ? 'You’ll be pinged in the channel.'
            : 'You’ll get Rob Run alerts as DMs.',
        );
      case 't': {
        if (!arg || !TOGGLE_KEYS.includes(arg)) return this.panel(interaction);
        const key = arg as ToggleKey;
        return this.save(
          interaction,
          { ...profile, [key]: !profile[key] },
          'Saved.',
        );
      }
      case 'mine':
        return this.mine(interaction, Number(arg));
      case 'rem': {
        const follow = this.followOfEvent(Number(arg));
        if (!follow)
          return say(
            interaction,
            'This server isn’t followed any more.',
            'problem',
          );
        if (!store.getSubscriber(follow.id, userId)) {
          const server = this.serverOfEvent(Number(arg));
          if (server) return this.follow(interaction, server);
        }
        return this.showServer(interaction, follow);
      }
      case 'next':
        return this.pickNext(interaction, Number(arg));
      case 'swiped': {
        const follow = store.getFollow(Number(arg));
        const subscriber = follow && store.getSubscriber(follow.id, userId);
        if (!follow || !subscriber)
          return say(
            interaction,
            'You don’t follow this server any more.',
            'problem',
          );
        const own = serverOptions.parse(subscriber.options);
        store.setSubscriberOptions(follow.id, userId, {
          ...own,
          wiped: !own.wiped,
        });
        return this.showServer(interaction, follow, { saved: 'Saved.' });
      }
      case 'sunf': {
        const removed = unfollowServer(store, Number(arg), userId);
        return say(
          interaction,
          removed
            ? 'You don’t follow this server any more.'
            : 'You weren’t following it.',
        );
      }
    }
    return this.panel(interaction);
  }

  /** "Ping me for these" under an opening: turns on that region and type. */
  pingMe(interaction: ButtonInteraction, follow: FollowRow): Promise<void> {
    const { store } = this.deps;
    const source = store.getSource(follow.sourceId);
    const profile = getProfile(store, interaction.user.id);
    if (source?.externalId === MAINTENANCE_SOURCE)
      return this.save(
        interaction,
        { ...profile, on: true, maintenance: true },
        'You’ll be told about Rob Run maintenance.',
      );
    const what = source && parseOpeningsId(source.externalId);
    if (!what) return this.panel(interaction);
    const label = regionTypeLabel(store, what.region, what.type);
    return this.save(
      interaction,
      {
        ...profile,
        on: true,
        open: true,
        types: [...new Set([...profile.types, what.type])],
        regions: [...new Set([...profile.regions, what.region])],
      },
      `You’ll be pinged for ${label} servers. Change it here any time.`,
    );
  }

  private save(
    interaction: RepliableInteraction,
    profile: Profile,
    saved: string,
  ): Promise<void> {
    const { store, clock } = this.deps;
    const result = saveProfile(
      store,
      interaction.user.id,
      profile,
      clock.now(),
    );
    return this.panel(
      interaction,
      result.ok ? { saved } : { problem: result.reason },
    );
  }

  private eventServer(eventId: number) {
    const { store } = this.deps;
    const event = Number.isInteger(eventId)
      ? store.getEvent(eventId)
      : undefined;
    return event && { event, source: store.getSource(event.sourceId) };
  }

  /** The server an opening or server alert is about. */
  private serverOfEvent(
    eventId: number,
  ):
    | Pick<FoundServer, 'region' | 'type' | 'id' | 'name' | 'startTs'>
    | undefined {
    const found = this.eventServer(eventId);
    if (!found) return undefined;
    const details = found.event.details;
    const region = details.region;
    if (
      (region !== 'na' && region !== 'eu') ||
      typeof details.type !== 'string' ||
      typeof details.id !== 'number' ||
      typeof details.startTs !== 'number'
    )
      return undefined;
    return {
      region: region,
      type: details.type,
      id: details.id,
      name:
        typeof details.name === 'string' ? details.name : String(details.id),
      startTs: details.startTs,
    };
  }

  private followOfEvent(eventId: number): FollowRow | undefined {
    const found = this.eventServer(eventId);
    return found?.source
      ? this.deps.store.followsOf(found.source.id)[0]
      : undefined;
  }

  /** "This is my server" under an opening. */
  private mine(interaction: ButtonInteraction, eventId: number): Promise<void> {
    const server = this.serverOfEvent(eventId);
    if (!server)
      return say(
        interaction,
        'That alert is too old to follow from.',
        'problem',
      );
    return this.follow(interaction, server);
  }

  /** "Pick my next server" under a wipe: the newest openings, saved or asked once. */
  private async pickNext(
    interaction: ButtonInteraction,
    eventId: number,
  ): Promise<void> {
    const { store, clock, metaforge } = this.deps;
    const server = this.serverOfEvent(eventId);
    if (!server) return this.panel(interaction);
    const now = clock.now();
    const saved = getLatest(store, server.region, server.type);
    let newest: FoundServer[] =
      saved && now - saved.at < 10 * 60_000
        ? saved.newest.map((entry) => ({
            ...entry,
            region: server.region,
            type: server.type,
            wipeAt: wipeAt(entry.startTs, this.cycleHours),
          }))
        : [];
    if (newest.length === 0 && metaforge) {
      await hold(interaction, 'new');
      try {
        const answer = await metaforge.servers({
          region: server.region,
          type: server.type,
        });
        newest = answer.servers.slice(0, 10).map((entry) => ({
          region: server.region,
          type: server.type,
          id: entry.id,
          name: entry.name,
          startTs: entry.startTs,
          scheduled: entry.scheduled,
          wipeAt: wipeAt(entry.startTs, this.cycleHours),
        }));
      } catch {
        // Below: says there is nothing to pick.
      }
    }
    newest = newest.filter(
      (entry) => entry.wipeAt > now && entry.id !== server.id,
    );
    if (newest.length === 0)
      return say(
        interaction,
        'No new servers to pick from yet. Try /robrun server once you’re in one.',
        'problem',
      );
    const token = this.found.put(interaction.user.id, newest);
    return respond(
      interaction,
      pickView(
        `**The newest ${regionTypeLabel(store, server.region, server.type)} servers**`,
        token,
        newest,
        knownTypes(store),
        now,
      ),
    );
  }

  // ---- menus ------------------------------------------------------------------

  select(interaction: StringSelectMenuInteraction): Promise<void> {
    const { store } = this.deps;
    const [, what, arg] = interaction.customId.split(':');
    const userId = interaction.user.id;
    const profile = getProfile(store, userId);
    const values = interaction.values;
    switch (what) {
      case 'types': {
        const known = new Set(knownTypes(store).map((type) => type.id));
        const types = values.filter((value) => known.has(value));
        if (types.length === 0) return this.panel(interaction);
        return this.save(interaction, { ...profile, types }, 'Saved.');
      }
      case 'regions': {
        const regions = values.filter((value): value is Region =>
          (REGIONS as readonly string[]).includes(value),
        );
        if (regions.length === 0) return this.panel(interaction);
        return this.save(interaction, { ...profile, regions }, 'Saved.');
      }
      case 'which':
        return this.save(
          interaction,
          { ...profile, every: values[0] === 'every' },
          'Saved.',
        );
      case 'limit': {
        const minutes = Number(values[0]);
        if (!(LIMITS as readonly number[]).includes(minutes))
          return this.panel(interaction);
        return this.save(
          interaction,
          { ...profile, limitMinutes: minutes },
          'Saved.',
        );
      }
      case 'reminders':
        return this.save(
          interaction,
          { ...profile, reminders: reminderValues(values) },
          'Saved, for every server you follow.',
        );
      case 'srem': {
        const follow = store.getFollow(Number(arg));
        const subscriber = follow && store.getSubscriber(follow.id, userId);
        if (!follow || !subscriber)
          return say(
            interaction,
            'You don’t follow this server any more.',
            'problem',
          );
        const own = serverOptions.parse(subscriber.options);
        store.setSubscriberOptions(follow.id, userId, {
          ...own,
          reminders: reminderValues(values),
        });
        return this.showServer(interaction, follow, {
          saved: 'Saved, for this server.',
        });
      }
      case 'pick': {
        const servers = arg ? this.found.get(arg, userId) : undefined;
        const server = servers?.[Number(values[0])];
        if (!server)
          return say(
            interaction,
            'That list expired: search again with /robrun server.',
            'problem',
          );
        return this.follow(interaction, server);
      }
    }
    return this.panel(interaction);
  }

  async channel(interaction: ChannelSelectMenuInteraction): Promise<void> {
    const { store, config } = this.deps;
    if (interaction.user.id !== config.ownerId) return this.panel(interaction);
    const channelId = interaction.values[0];
    if (!channelId) return this.panel(interaction);
    const problem = await channelProblem(interaction, channelId);
    if (problem)
      return this.panel(interaction, { problem: `Not moved: ${problem}` });
    setRobRunChannel(store, channelId);
    return this.panel(interaction, {
      saved: `Rob Run alerts go to <#${channelId}> now.`,
    });
  }
}

function reminderValues(values: readonly string[]): number[] {
  return values
    .map(Number)
    .filter((minutes) => (REMINDERS as readonly number[]).includes(minutes));
}
