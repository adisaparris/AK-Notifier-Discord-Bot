import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { plainText, truncate } from '../core/alert.js';
import {
  METAFORGE_LINK,
  METAFORGE_NAME,
  REGIONS,
  serverLabel,
} from '../providers/robrun/api.js';
import {
  type Latest,
  LIMITS,
  type Profile,
  regionName,
  REMINDERS,
  reminderLabel,
  type SavedMaintenance,
  type ServerType,
  timeLeft,
  typeName,
} from '../providers/robrun/model.js';
import type { FoundServer } from '../providers/robrun/search.js';
import { AMBER, t } from './views.js';

// /robrun (PLAN-ROBRUN.md section 2): each person's own alerts panel,
// /robrun next, the server search's menu and one followed server's
// reminders. Every view carries the "Data: MetaForge" link MetaForge asks for.

const text = (content: string) => new TextDisplayBuilder().setContent(content);

/** The credit MetaForge asks for, as a link button. */
export function metaforgeButton(): ButtonBuilder {
  return new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setURL(METAFORGE_LINK)
    .setLabel(`Data: ${METAFORGE_NAME}`);
}

function creditRow(...more: ButtonBuilder[]): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    ...more,
    metaforgeButton(),
  );
}

const TOGGLES = [
  { key: 'open', label: 'Fresh server open' },
  { key: 'soon', label: 'Opening soon' },
  { key: 'wiped', label: 'My server wiped' },
  { key: 'maintenance', label: 'Maintenance' },
] as const;
export type ToggleKey = (typeof TOGGLES)[number]['key'];
export const TOGGLE_KEYS: readonly string[] = TOGGLES.map(
  (toggle) => toggle.key,
);

export interface PanelInfo {
  profile: Profile;
  types: readonly ServerType[];
  channelId: string | undefined;
  isOwner: boolean;
  /** The person's running servers. */
  servers: { title: string; wipeAt: number }[];
  saved?: string;
  problem?: string;
}

const limitLabel = (minutes: number) =>
  minutes < 60
    ? `${minutes} minutes`
    : `${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'}`;

export function alertsPanel(info: PanelInfo): ContainerBuilder {
  const { profile } = info;
  const where = info.channelId ? `<#${info.channelId}>` : 'no channel yet';
  const lines = [
    '### Your Rob Run alerts',
    profile.on
      ? `**On**, ${profile.dm ? 'as DMs' : `pinging you in ${where}`}.`
      : `**Off.** Turn them on to hear about new servers${info.channelId ? ` in ${where}` : ''}.`,
    `**Server types:** ${profile.types
      .map((id) =>
        typeName(id, info.types.find((type) => type.id === id)?.apiName),
      )
      .join(', ')} · **Region:** ${profile.regions.map(regionName).join(', ')}`,
    `**Which servers:** ${profile.every ? `every new server, at most one alert every ${limitLabel(profile.limitMinutes)} (the daily server always)` : 'the daily server only'}`,
    `**Reminders before my server wipes:** ${
      profile.reminders.length > 0
        ? [...profile.reminders]
            .sort((a, b) => b - a)
            .map(reminderLabel)
            .join(', ')
        : 'none'
    }`,
  ];
  if (info.servers.length > 0)
    lines.push(
      `**Your servers:** ${info.servers
        .map(
          (server) =>
            `${plainText(server.title)} (wipes ${t(server.wipeAt, 'R')})`,
        )
        .join(', ')}`,
    );
  else
    lines.push(
      '-# Follow your own server with /robrun server, or “This is my server” under an alert.',
    );
  if (info.saved) lines.push(`✅ ${info.saved}`);
  if (info.problem) lines.push(`⚠️ ${info.problem}`);

  const container = new ContainerBuilder()
    .setAccentColor(AMBER)
    .addTextDisplayComponents(text(lines.join('\n')));
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(profile.on ? 'rr:off' : 'rr:on')
        .setLabel(
          profile.on ? 'Turn Rob Run alerts off' : 'Turn Rob Run alerts on',
        )
        .setStyle(profile.on ? ButtonStyle.Danger : ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('rr:dm')
        .setLabel(
          profile.dm ? 'Ping me in the channel instead' : 'DM me instead',
        )
        .setStyle(ButtonStyle.Secondary),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      TOGGLES.map((toggle) =>
        new ButtonBuilder()
          .setCustomId(`rr:t:${toggle.key}`)
          .setLabel(`${profile[toggle.key] ? '✓' : '✗'} ${toggle.label}`)
          .setStyle(
            profile[toggle.key] ? ButtonStyle.Primary : ButtonStyle.Secondary,
          ),
      ),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('rr:types')
        .setPlaceholder('Server types')
        .setMinValues(1)
        .setMaxValues(Math.max(1, info.types.length))
        .setOptions(
          info.types.slice(0, 25).map((type) =>
            new StringSelectMenuOptionBuilder()
              .setLabel(typeName(type.id, type.apiName))
              .setDescription(truncate(`MetaForge: ${type.apiName}`, 100))
              .setValue(type.id)
              .setDefault(profile.types.includes(type.id)),
          ),
        ),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('rr:regions')
        .setPlaceholder('Region')
        .setMinValues(1)
        .setMaxValues(REGIONS.length)
        .setOptions(
          REGIONS.map((region) =>
            new StringSelectMenuOptionBuilder()
              .setLabel(regionName(region))
              .setDescription(
                region === 'na'
                  ? 'Daily server at 01:00 UTC'
                  : 'Daily server at 17:00 UTC',
              )
              .setValue(region)
              .setDefault(profile.regions.includes(region)),
          ),
        ),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('rr:which')
        .setOptions(
          new StringSelectMenuOptionBuilder()
            .setLabel('The daily server only')
            .setDescription('One new server a day in each region')
            .setValue('daily')
            .setDefault(!profile.every),
          new StringSelectMenuOptionBuilder()
            .setLabel('Every new server')
            .setDescription('Openings combined by the limit below')
            .setValue('every')
            .setDefault(profile.every),
        ),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder().setCustomId('rr:limit').setOptions(
        LIMITS.map((minutes) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(`At most one alert every ${limitLabel(minutes)}`)
            .setDescription('With every new server')
            .setValue(String(minutes))
            .setDefault(profile.limitMinutes === minutes),
        ),
      ),
    ),
  );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('rr:reminders')
        .setPlaceholder('No reminders before my server wipes')
        .setMinValues(0)
        .setMaxValues(REMINDERS.length)
        .setOptions(
          REMINDERS.map((minutes) =>
            new StringSelectMenuOptionBuilder()
              .setLabel(`${reminderLabel(minutes)} before it wipes`)
              .setValue(String(minutes))
              .setDefault(profile.reminders.includes(minutes)),
          ),
        ),
    ),
  );
  if (info.isOwner) {
    const select = new ChannelSelectMenuBuilder()
      .setCustomId('rr:channel')
      .setPlaceholder('Channel for Rob Run alerts (owner)')
      .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
    if (info.channelId) select.setDefaultChannels(info.channelId);
    container.addActionRowComponents(
      new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(select),
    );
  }
  container.addActionRowComponents(creditRow());
  return container;
}

export interface NextInfo {
  latest: (Latest & { label: string })[];
  maintenance: SavedMaintenance | undefined;
  servers: { title: string; wipeAt: number }[];
  now: number;
}

/** /robrun next: what was saved, never a new request. */
export function nextView(info: NextInfo): ContainerBuilder {
  const lines = ['### Rob Run: what’s next'];
  if (info.latest.length === 0)
    lines.push(
      'Nothing saved yet: the bot only checks regions and types someone has turned on in /robrun alerts.',
    );
  for (const entry of info.latest) {
    const parts = [`**${entry.label}**`];
    if (entry.unavailable)
      parts.push('MetaForge says this region is unavailable right now.');
    if (entry.nextScheduledTs)
      parts.push(
        `Daily server ${t(entry.nextScheduledTs, 'f')} (${t(entry.nextScheduledTs, 'R')})`,
      );
    const newest = entry.newest.slice(0, 3);
    if (newest.length > 0)
      parts.push(
        `Newest: ${newest
          .map(
            (server) =>
              `${serverLabel(entry.region, server.id)} ${plainText(server.name)} ${t(server.startTs, 'R')}${server.scheduled ? ' (daily)' : ''}`,
          )
          .join(' · ')}`,
      );
    lines.push(parts.join('\n'));
  }
  const maintenance = info.maintenance;
  if (maintenance?.active)
    lines.push(
      `🛠️ **Maintenance** since ${maintenance.since ? t(maintenance.since, 'R') : 'recently'}${maintenance.notice ? `: ${plainText(maintenance.notice)}` : ''}`,
    );
  if (info.servers.length > 0)
    lines.push(
      `**Your servers**\n${info.servers
        .map(
          (server) =>
            `${plainText(server.title)}: wipes ${t(server.wipeAt, 'f')} (${timeLeft(server.wipeAt - info.now)} left)`,
        )
        .join('\n')}`,
    );
  const oldest = Math.min(...info.latest.map((entry) => entry.at));
  if (Number.isFinite(oldest))
    lines.push(`-# Saved from ${METAFORGE_NAME} ${t(oldest, 'R')}.`);
  return new ContainerBuilder()
    .setAccentColor(AMBER)
    .addTextDisplayComponents(text(lines.join('\n\n')))
    .addActionRowComponents(creditRow());
}

/** The servers a search found, to pick one: never followed on a name alone. */
export function pickView(
  heading: string,
  token: string,
  servers: readonly FoundServer[],
  types: readonly ServerType[],
  now: number,
): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(AMBER)
    .addTextDisplayComponents(
      text(
        `${heading}\n-# Pick yours: reminders go out before it wipes, 7 days after it opened.`,
      ),
    );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`rr:pick:${token}`)
        .setPlaceholder('Pick your server')
        .setOptions(
          servers.slice(0, 25).map((server, index) =>
            new StringSelectMenuOptionBuilder()
              .setLabel(
                truncate(
                  `${serverLabel(server.region, server.id)} ${server.name}`,
                  100,
                ),
              )
              .setDescription(
                truncate(
                  `${regionName(server.region)} · ${typeName(server.type, types.find((type) => type.id === server.type)?.apiName)}${server.scheduled ? ' · daily' : ''} · ${timeLeft(server.wipeAt - now)} left`,
                  100,
                ),
              )
              .setValue(String(index)),
          ),
        ),
    ),
  );
  container.addActionRowComponents(creditRow());
  return container;
}

export interface ServerPanelInfo {
  followId: number;
  title: string;
  typeLabel: string;
  wipeAt: number;
  reminders: number[];
  wiped: boolean;
  saved?: string;
}

/** One followed server: its reminders, and stop following. */
export function serverPanel(info: ServerPanelInfo): ContainerBuilder {
  const lines = [
    `### ${plainText(info.title)}`,
    `${info.typeLabel} · wipes ${t(info.wipeAt, 'f')} (${t(info.wipeAt, 'R')})`,
    `**Reminders:** ${
      info.reminders.length > 0
        ? [...info.reminders]
            .sort((a, b) => b - a)
            .map(reminderLabel)
            .join(', ')
        : 'none'
    } · **When it wipes:** ${info.wiped ? 'tell me' : 'don’t tell me'}`,
  ];
  if (info.saved) lines.push(`✅ ${info.saved}`);
  const container = new ContainerBuilder()
    .setAccentColor(AMBER)
    .addTextDisplayComponents(text(lines.join('\n')));
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`rr:srem:${info.followId}`)
        .setPlaceholder('No reminders for this server')
        .setMinValues(0)
        .setMaxValues(REMINDERS.length)
        .setOptions(
          REMINDERS.map((minutes) =>
            new StringSelectMenuOptionBuilder()
              .setLabel(`${reminderLabel(minutes)} before it wipes`)
              .setValue(String(minutes))
              .setDefault(info.reminders.includes(minutes)),
          ),
        ),
    ),
  );
  container.addSeparatorComponents((line) =>
    line.setSpacing(SeparatorSpacingSize.Small),
  );
  container.addActionRowComponents(
    creditRow(
      new ButtonBuilder()
        .setCustomId(`rr:swiped:${info.followId}`)
        .setLabel(
          info.wiped ? '✓ Tell me when it wipes' : '✗ Tell me when it wipes',
        )
        .setStyle(info.wiped ? ButtonStyle.Primary : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`rr:sunf:${info.followId}`)
        .setLabel('Stop following')
        .setStyle(ButtonStyle.Danger),
    ),
  );
  return container;
}
