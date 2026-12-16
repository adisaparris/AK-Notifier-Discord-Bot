import type {
  ButtonInteraction,
  ChatInputCommandInteraction,
  ModalSubmitInteraction,
  StringSelectMenuInteraction,
} from 'discord.js';
import { themeIdOf } from '../core/custom-themes.js';
import { parseQuietHours } from '../core/people.js';
import { isTimeZone } from '../core/release.js';
import type { SubscriberMode } from '../db/store.js';
import type { BotDeps } from './deps.js';
import { hoursModal, type MeFollow, meView, MODE_LABELS } from './me-view.js';
import { respond } from './respond.js';
import { pickedTheme, themeOption, themeOptions } from './theme-options.js';

// /me: everyone's own settings. Every change is to the person who clicked,
// never to anyone else, so there is no owner check.

const MODES: readonly SubscriberMode[] = ['ping', 'dm', 'silent'];

export class MeMenus {
  private readonly deps: BotDeps;

  constructor(deps: BotDeps) {
    this.deps = deps;
  }

  private follows(userId: string): MeFollow[] {
    const labels = new Map(
      this.deps.providers.map((provider) => [provider.id, provider.label]),
    );
    return this.deps.store.subscriptionsOf(userId).map((entry) => ({
      followId: entry.followId,
      title: entry.sourceTitle,
      channelId: entry.channelId,
      mode: entry.mode,
      label: labels.get(entry.provider) ?? entry.provider,
    }));
  }

  private show(
    interaction:
      | ChatInputCommandInteraction
      | ButtonInteraction
      | StringSelectMenuInteraction
      | ModalSubmitInteraction,
    options: { picked?: number; saved?: string } = {},
  ): Promise<void> {
    const { store, config } = this.deps;
    const userId = interaction.user.id;
    const user = store.getUser(userId);
    const theme = user?.dmTheme ? pickedTheme(store, user.dmTheme) : undefined;
    const follows = this.follows(userId);
    const picked = follows.find((follow) => follow.followId === options.picked);
    return respond(
      interaction,
      meView({
        user,
        serverTimeZone: config.defaultTimeZone,
        dmTheme: theme ? themeOption(theme) : null,
        themes: themeOptions(store),
        follows,
        ...(picked ? { picked } : {}),
        ...(options.saved ? { saved: options.saved } : {}),
      }),
    );
  }

  open(interaction: ChatInputCommandInteraction): Promise<void> {
    return this.show(interaction);
  }

  async button(interaction: ButtonInteraction): Promise<void> {
    const [, what, id, mode] = interaction.customId.split(':');
    if (what === 'hours') {
      const { store, config } = this.deps;
      return interaction.showModal(
        hoursModal(store.getUser(interaction.user.id), config.defaultTimeZone),
      );
    }
    if (what === 'mode') {
      const followId = Number(id);
      const { store, clock } = this.deps;
      // Only the clicker's own attachment, and only one they already have.
      const current = store.getSubscriber(followId, interaction.user.id);
      if (!current || !MODES.includes(mode as SubscriberMode))
        return this.show(interaction, {
          saved: 'That follow was removed, or you left it.',
        });
      store.upsertSubscriber(
        followId,
        interaction.user.id,
        mode as SubscriberMode,
        clock.now(),
      );
      return this.show(interaction, {
        picked: followId,
        saved: `${MODE_LABELS[mode as SubscriberMode]}: saved.`,
      });
    }
    return this.show(interaction);
  }

  async select(interaction: StringSelectMenuInteraction): Promise<void> {
    const { store, clock } = this.deps;
    const [, what] = interaction.customId.split(':');
    const value = interaction.values[0] ?? '';
    if (what === 'dmtheme') {
      const theme = value === 'default' ? undefined : pickedTheme(store, value);
      store.updateUser(
        interaction.user.id,
        { dmTheme: theme ? themeIdOf(theme) : null },
        clock.now(),
      );
      return this.show(interaction, {
        saved: theme
          ? 'Your DMs use this theme.'
          : 'Your DMs use the channel’s theme.',
      });
    }
    if (what === 'follow')
      return this.show(interaction, { picked: Number(value) });
    return this.show(interaction);
  }

  async modal(interaction: ModalSubmitInteraction): Promise<void> {
    const { store, clock } = this.deps;
    const zone = interaction.fields.getTextInputValue('zone').trim();
    if (zone !== '' && !isTimeZone(zone))
      return this.show(interaction, {
        saved: `Not saved: ${zone} isn’t a time zone. Use a name such as America/New_York.`,
      });
    const hours = parseQuietHours(
      interaction.fields.getTextInputValue('start'),
      interaction.fields.getTextInputValue('end'),
    );
    if (!hours.ok)
      return this.show(interaction, { saved: `Not saved: ${hours.problem}` });
    store.updateUser(
      interaction.user.id,
      {
        timeZone: zone === '' ? null : zone,
        quietStart: hours.quietStart,
        quietEnd: hours.quietEnd,
      },
      clock.now(),
    );
    return this.show(interaction, {
      saved: 'Time zone and quiet hours saved.',
    });
  }
}
