import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  LabelBuilder,
  ModalBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { plainText, truncate } from '../core/alert.js';
import { hasQuietHours, quietLabel } from '../core/people.js';
import { formatClock } from '../core/release.js';
import type { SubscriberMode, UserRow } from '../db/store.js';
import { AMBER, type ThemeOption, themeSelect } from './views.js';

// /me (PLAN.md section 7, "Per person"): time zone, quiet hours, DM theme,
// and whether each follow pings, DMs or stays silent. Only ever about the
// person who opened it.

export const MODE_LABELS: Record<SubscriberMode, string> = {
  ping: 'Ping me',
  dm: 'DM me',
  silent: 'Silent',
};

const MODE_NOTES: Record<SubscriberMode, string> = {
  ping: 'Pinged in the channel',
  dm: 'Sent to you as a DM',
  silent: 'Posts in the channel without pinging you',
};

/** Follows listed in the menu: a select holds 25. */
export const ME_LIST = 25;

export interface MeFollow {
  followId: number;
  title: string;
  channelId: string;
  mode: SubscriberMode;
  /** "YouTube", "TV" and so on. */
  label: string;
}

export interface MeInfo {
  user: UserRow | undefined;
  serverTimeZone: string;
  /** The DM theme's name, if one is set. */
  dmTheme: ThemeOption | null;
  themes: readonly ThemeOption[];
  follows: readonly MeFollow[];
  /** The follow picked in the menu, to change how it reaches this person. */
  picked?: MeFollow;
  saved?: string;
}

const text = (content: string) => new TextDisplayBuilder().setContent(content);

export function meView(info: MeInfo): ContainerBuilder {
  const { user } = info;
  const zone = user?.timeZone
    ? user.timeZone
    : `${info.serverTimeZone} (the server’s)`;
  const lines = [
    '### Your settings',
    `**Time zone:** ${zone}`,
    `**Quiet hours:** ${quietLabel(user)}` +
      (hasQuietHours(user)
        ? '\n-# Alerts still post in channels, without pinging you. You get one DM summary when quiet hours end.'
        : ''),
    `**DM theme:** ${info.dmTheme ? info.dmTheme.name : 'Same as the channel'}`,
  ];
  if (info.saved) lines.push(`✅ ${info.saved}`);
  const container = new ContainerBuilder()
    .setAccentColor(AMBER)
    .addTextDisplayComponents(text(lines.join('\n')));
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('me:hours')
        .setLabel('Time zone and quiet hours…')
        .setStyle(ButtonStyle.Secondary),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      themeSelect('me:dmtheme', info.dmTheme?.id ?? null, info.themes, {
        label: 'DM theme: same as the channel',
        description: 'Alerts sent to you as DMs use the channel’s theme',
      }),
    ),
  );
  container.addSeparatorComponents((line) =>
    line.setSpacing(SeparatorSpacingSize.Small),
  );

  if (info.follows.length === 0) {
    container.addTextDisplayComponents(
      text(
        '### Your follows\nYou aren’t attached to anything yet. Use /follow, or “Ping me for this” under an alert.',
      ),
    );
    return container;
  }

  const picked = info.picked;
  container.addTextDisplayComponents(
    text(
      `### Your follows (${info.follows.length})\n` +
        (picked
          ? `**${plainText(truncate(picked.title, 80))}** · ${picked.label} → <#${picked.channelId}>\n${MODE_NOTES[picked.mode]}.`
          : 'Pick one to choose: ping, DM or silent.') +
        (info.follows.length > ME_LIST
          ? `\n-# The menu lists the first ${ME_LIST}. /edit or “More” under an alert reaches the rest.`
          : ''),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('me:follow')
        .setPlaceholder('Pick a follow')
        .setOptions(
          info.follows.slice(0, ME_LIST).map((follow) =>
            new StringSelectMenuOptionBuilder()
              .setLabel(truncate(follow.title, 100))
              .setDescription(
                truncate(`${MODE_LABELS[follow.mode]} · ${follow.label}`, 100),
              )
              .setValue(String(follow.followId))
              .setDefault(picked?.followId === follow.followId),
          ),
        ),
    ),
  );
  if (picked) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        (['ping', 'dm', 'silent'] as const).map((mode) =>
          new ButtonBuilder()
            .setCustomId(`me:mode:${picked.followId}:${mode}`)
            .setLabel(MODE_LABELS[mode])
            .setStyle(
              picked.mode === mode
                ? ButtonStyle.Primary
                : ButtonStyle.Secondary,
            )
            .setDisabled(picked.mode === mode),
        ),
      ),
    );
  }
  return container;
}

/** The time zone and quiet hours form. */
export function hoursModal(
  user: UserRow | undefined,
  serverTimeZone: string,
): ModalBuilder {
  return new ModalBuilder()
    .setCustomId('me:hourssave')
    .setTitle('Time zone and quiet hours')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Time zone')
        .setDescription(
          `Such as America/New_York or Europe/London. Empty: the server’s (${serverTimeZone})`,
        )
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('zone')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(64)
            .setPlaceholder(serverTimeZone)
            .setValue(user?.timeZone ?? ''),
        ),
      new LabelBuilder()
        .setLabel('Quiet hours start')
        .setDescription('24-hour, such as 22:00. Both empty: no quiet hours')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('start')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(8)
            .setPlaceholder('22:00')
            .setValue(hasQuietHours(user) ? formatClock(user.quietStart) : ''),
        ),
      new LabelBuilder().setLabel('Quiet hours end').setTextInputComponent(
        new TextInputBuilder()
          .setCustomId('end')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(8)
          .setPlaceholder('07:00')
          .setValue(hasQuietHours(user) ? formatClock(user.quietEnd) : ''),
      ),
    );
}
