import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  SectionBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from 'discord.js';
import { actionId } from '../core/actions.js';
import { plainText, truncate } from '../core/alert.js';
import { DAY } from '../core/clock.js';
import { clockLabel, formatClock, minutesLabel } from '../core/release.js';
import type {
  EventRow,
  FollowRow,
  FollowSummary,
  SourceRow,
} from '../db/store.js';
import {
  IGNORE_DATES,
  IGNORE_NUMBERS,
  type PageWatch,
} from '../providers/sites/page.js';
import type { Candidate, FilterChoice, Provider } from '../providers/types.js';
import { THEMES } from '../render/themes.js';

// The private menus (PLAN.md section 3): /follow's matches and reply, the
// More menu, /edit and /following. All Components V2, which suits menus;
// alerts themselves stay normal messages.

export const AMBER = 0xffb65c; // the dot in the profile picture
const RED = 0xe5484d;

/** Discord's limits for select menus and buttons. */
const LABEL_LIMIT = 100;

export const t = (time: number, style: 'R' | 'f' | 'D' | 't' = 'R'): string =>
  `<t:${Math.floor(time / 1000)}:${style}>`;

const text = (content: string) => new TextDisplayBuilder().setContent(content);

/** A short message in a menu, such as "Removed" or what went wrong. */
export function noticeView(
  content: string,
  tone: 'info' | 'problem' = 'info',
): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(tone === 'problem' ? RED : AMBER)
    .addTextDisplayComponents(text(content));
}

/** Text beside a picture, or text alone when there is no picture. */
function withArt(
  container: ContainerBuilder,
  content: string,
  art: string | null | undefined,
  alt: string,
): void {
  if (art && /^https:\/\//.test(art)) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(text(content))
        .setThumbnailAccessory(
          new ThumbnailBuilder()
            .setURL(art)
            .setDescription(truncate(alt, 1024)),
        ),
    );
  } else {
    container.addTextDisplayComponents(text(content));
  }
}

function separator(container: ContainerBuilder): void {
  container.addSeparatorComponents((line) =>
    line.setSpacing(SeparatorSpacingSize.Small),
  );
}

function buttons(container: ContainerBuilder, row: ButtonBuilder[]): void {
  if (row.length === 0) return;
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(row),
  );
}

const button = (
  id: string,
  label: string,
  style: ButtonStyle = ButtonStyle.Secondary,
  disabled = false,
) =>
  new ButtonBuilder()
    .setCustomId(id)
    .setLabel(label)
    .setStyle(style)
    .setDisabled(disabled);

// ---- /follow --------------------------------------------------------------

/** /follow with a name and no type: what kind of thing is it? */
export function typeAskView(
  token: string,
  typed: string,
  providers: readonly { id: string; name: string; problem?: string }[],
): ContainerBuilder {
  const select = new StringSelectMenuBuilder()
    .setCustomId(`fw:type:${token}`)
    .setPlaceholder('Pick what it is')
    .setOptions(
      providers.map((provider) => {
        const option = new StringSelectMenuOptionBuilder()
          .setLabel(provider.name)
          .setValue(provider.id);
        if (provider.problem)
          option.setDescription(truncate(provider.problem, LABEL_LIMIT));
        return option;
      }),
    );
  return new ContainerBuilder()
    .setAccentColor(AMBER)
    .addTextDisplayComponents(
      text(
        `What is **${plainText(truncate(typed, 100))}**? I’ll search for it there once.`,
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
    );
}

/** A name search's matches, up to five, to pick from. */
export function pickView(
  token: string,
  provider: Provider,
  typed: string,
  candidates: readonly Candidate[],
  channelId: string,
): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(AMBER)
    .addTextDisplayComponents(
      text(
        `### ${candidates.length === 1 ? 'Is this it?' : 'Which one?'}\n` +
          `${provider.label} matches for **${plainText(truncate(typed, 100))}**. Alerts will go to <#${channelId}>.`,
      ),
    );
  for (const candidate of candidates) {
    withArt(
      container,
      `**${plainText(truncate(candidate.title, 100))}**` +
        (candidate.subtitle
          ? `\n-# ${plainText(truncate(candidate.subtitle, 150))}`
          : ''),
      candidate.art,
      candidate.title,
    );
  }
  const select = new StringSelectMenuBuilder()
    .setCustomId(`fw:pick:${token}`)
    .setPlaceholder('Pick one to follow')
    .setOptions(
      candidates.map((candidate, index) => {
        const option = new StringSelectMenuOptionBuilder()
          .setLabel(truncate(candidate.title, LABEL_LIMIT))
          .setValue(String(index));
        if (candidate.subtitle)
          option.setDescription(truncate(candidate.subtitle, LABEL_LIMIT));
        return option;
      }),
    );
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
  );
  return container;
}

export interface FollowedInfo {
  provider: Provider;
  source: SourceRow;
  follow: FollowRow;
  subtitle?: string;
  created: boolean;
  subscribed: boolean;
  /** People attached, this person included. */
  subscribers: number;
  latest: EventRow | undefined;
  /** The first check hadn't finished when the reply was written. */
  checking: boolean;
  /** Why the first check failed, if it did. */
  checkError?: string | undefined;
  canEdit: boolean;
}

/** The reply to /follow: the item, its latest release, where alerts go, and Edit. */
export function followedView(info: FollowedInfo): ContainerBuilder {
  const { source, follow, provider } = info;
  const title = plainText(truncate(source.title, 100));
  const heading = info.subscribed
    ? `### Following ${title}`
    : `### You already follow ${title}`;
  const container = new ContainerBuilder().setAccentColor(AMBER);
  withArt(
    container,
    heading +
      (info.subtitle ? `\n-# ${plainText(truncate(info.subtitle, 150))}` : ''),
    source.artUrl,
    source.title,
  );

  const others = info.subscribers - 1;
  const where = info.created
    ? `Alerts go to <#${follow.channelId}>, and you’ll be pinged.`
    : info.subscribed
      ? `It already posts in <#${follow.channelId}>. You’ve been added: one message pings ${others === 1 ? 'you both' : `all ${info.subscribers} of you`}.`
      : `It posts in <#${follow.channelId}>.`;
  const latest = info.latest
    ? `**Latest:** ${plainText(truncate(info.latest.title, 150))} · ${t(info.latest.publishedAt)}`
    : info.checkError
      ? `**Latest:** the first check failed (${plainText(truncate(info.checkError, 150))}). It tries again on its own.`
      : info.checking
        ? '**Latest:** the first check is still running. /test previews the alert once it’s done.'
        : `**Latest:** nothing yet. You’ll get the next one.`;
  container.addTextDisplayComponents(
    text(
      `${where}\n${latest}\n-# Only new ${provider.label} releases from now on send an alert.`,
    ),
  );
  buttons(container, [
    ...(info.canEdit ? [button(actionId('edit', follow.id), 'Edit')] : []),
    ...(info.subscribed
      ? [button(actionId('unfollow', follow.id), 'Undo')]
      : []),
  ]);
  return container;
}

// ---- More ---------------------------------------------------------------

export interface MoreInfo {
  follow: FollowRow;
  source: SourceRow;
  provider: Provider | undefined;
  attached: boolean;
  pinged: boolean;
  canManage: boolean;
  now: number;
}

/** "More" under an alert: pause for a week, edit or unfollow. */
export function moreView(info: MoreInfo): ContainerBuilder {
  const { follow, source } = info;
  const paused = follow.pausedUntil !== null && follow.pausedUntil > info.now;
  const lines = [
    `### ${plainText(truncate(source.title, 100))}`,
    `Posts in <#${follow.channelId}>.` +
      (info.pinged
        ? ' You’re pinged for it.'
        : info.attached
          ? ' You follow it without pings.'
          : ' You don’t follow it.'),
  ];
  if (paused && follow.pausedUntil !== null)
    lines.push(`⏸️ Paused until ${t(follow.pausedUntil, 'f')}.`);
  if (!info.canManage)
    lines.push(
      `-# Only <@${follow.createdBy}>, who added it, or the owner can pause or edit it.`,
    );
  const container = new ContainerBuilder()
    .setAccentColor(AMBER)
    .addTextDisplayComponents(text(lines.join('\n')));
  buttons(container, [
    button(
      actionId('pause', follow.id),
      paused ? 'Resume' : 'Pause a week',
      ButtonStyle.Secondary,
      !info.canManage,
    ),
    button(
      actionId('edit', follow.id),
      'Edit',
      ButtonStyle.Secondary,
      !info.canManage,
    ),
    info.attached
      ? button(actionId('unfollow', follow.id), 'Unfollow', ButtonStyle.Danger)
      : button(actionId('ping', follow.id), 'Ping me for this'),
  ]);
  return container;
}

// ---- /edit ----------------------------------------------------------------

export const DELAYS = [0, 5, 15, 30, 60, 120, 360] as const;
/** The delivery menu's digest choices, after the delays. */
export const DIGEST_MODES = ['daily', 'weekly'] as const;
export const MIN_LENGTHS = [0, 1, 2, 5, 10, 20, 30, 60] as const;

export { minutesLabel };

export interface EditInfo {
  follow: FollowRow;
  source: SourceRow;
  provider: Provider;
  /** The follow's filters with the defaults filled in. */
  filters: Record<string, unknown>;
  /** The name of the theme the follow gets when it has none of its own. */
  inheritedTheme: string;
  /** Every theme there is, built-in and custom. */
  themes: readonly ThemeOption[];
  /** The server's drop time, in minutes after midnight. */
  serverDropTime: number;
  subscribers: number;
  now: number;
  /** A watched page: which part, and what is ignored. */
  watch?: PageWatch;
  /** Asking "really remove?" */
  confirmRemove?: boolean;
  /** What just changed, shown at the top. */
  saved?: string;
}

/** /edit: one follow's settings, which change for everyone in its channel. */
export function editView(info: EditInfo): ContainerBuilder {
  const { follow, source, provider, filters } = info;
  const id = follow.id;
  const paused = follow.pausedUntil !== null && follow.pausedUntil > info.now;
  const include = wordsOf(filters.include);
  const exclude = wordsOf(filters.exclude);

  const summary = [
    `### Edit ${plainText(truncate(source.title, 100))}`,
    `${provider.label} · posts in <#${follow.channelId}> · ${info.subscribers} ${info.subscribers === 1 ? 'person' : 'people'} pinged`,
  ];
  if (paused && follow.pausedUntil !== null)
    summary.push(`⏸️ Paused until ${t(follow.pausedUntil, 'f')}`);
  if (include.length > 0)
    summary.push(`Only titles with: ${plainText(include.join(', '))}`);
  if (exclude.length > 0)
    summary.push(`Never titles with: ${plainText(exclude.join(', '))}`);
  if (info.watch) summary.push(...watchLines(info.watch));
  if (follow.deliveryMode !== 'instant')
    summary.push(`📬 Alerts wait for the ${follow.deliveryMode} digest.`);
  if (follow.textTemplate)
    summary.push(`Text line: ${plainText(truncate(follow.textTemplate, 120))}`);
  if (info.saved) summary.push(`✅ ${info.saved}`);
  summary.push('-# Changes apply to everyone who follows it in that channel.');

  const container = new ContainerBuilder()
    .setAccentColor(AMBER)
    .addTextDisplayComponents(text(summary.join('\n')));

  if (info.confirmRemove) {
    container.addTextDisplayComponents(
      text(
        `**Stop posting ${plainText(truncate(source.title, 100))} in <#${follow.channelId}>?** Nobody there gets its alerts after this.`,
      ),
    );
    buttons(container, [
      button(`ed:removeyes:${id}`, 'Yes, remove it', ButtonStyle.Danger),
      button(`ed:back:${id}`, 'Keep it'),
    ]);
    return container;
  }

  separator(container);
  container.addActionRowComponents(
    new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
      new ChannelSelectMenuBuilder()
        .setCustomId(`ed:channel:${id}`)
        .setPlaceholder('Channel')
        .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setDefaultChannels(follow.channelId),
    ),
  );

  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      themeSelect(`ed:theme:${id}`, follow.theme, info.themes, {
        label: `Theme: default (${info.inheritedTheme})`,
        description: 'The category’s theme, or the server’s',
      }),
    ),
  );

  const toggles = provider.filterToggles ?? [];
  if (toggles.length > 0) {
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`ed:toggles:${id}`)
          .setPlaceholder('Send alerts for nothing (all turned off)')
          .setMinValues(0)
          .setMaxValues(toggles.length)
          .setOptions(
            toggles.map((toggle) => {
              const option = new StringSelectMenuOptionBuilder()
                .setLabel(
                  toggle.setting ? toggle.label : `Alerts for: ${toggle.label}`,
                )
                .setValue(toggle.key)
                .setDefault(filters[toggle.key] === true);
              if (toggle.description)
                option.setDescription(
                  truncate(toggle.description, LABEL_LIMIT),
                );
              return option;
            }),
          ),
      ),
    );
  }

  if (provider.hasMinLength) {
    const current = Number(filters.minMinutes ?? 0);
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`ed:minlen:${id}`).setOptions(
          MIN_LENGTHS.map((minutes) =>
            new StringSelectMenuOptionBuilder()
              .setLabel(
                minutes === 0
                  ? 'Any length'
                  : `At least ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} long`,
              )
              .setValue(String(minutes))
              .setDefault(current === minutes),
          ),
        ),
      ),
    );
  }

  for (const choice of provider.filterChoices ?? []) {
    const current = filters[choice.key];
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`ed:choice-${choice.key}:${id}`)
          .setOptions(
            choiceOptions(choice, info.serverDropTime).map((option) => {
              const built = new StringSelectMenuOptionBuilder()
                .setLabel(truncate(option.label, LABEL_LIMIT))
                .setValue(option.value)
                .setDefault(
                  option.value === DEFAULT_CHOICE
                    ? current === undefined
                    : current === option.value,
                );
              if (option.description)
                built.setDescription(truncate(option.description, LABEL_LIMIT));
              return built;
            }),
          ),
      ),
    );
  }

  for (const set of provider.filterSets ?? []) {
    const picked = wordsOf(filters[set.key]);
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`ed:set-${set.key}:${id}`)
          .setPlaceholder(`${set.label}: ${set.none}`)
          .setMinValues(0)
          .setMaxValues(set.options.length)
          .setOptions(
            set.options.map((option) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(
                  truncate(`${set.label}: ${option.label}`, LABEL_LIMIT),
                )
                .setValue(option.value)
                .setDefault(picked.includes(option.value)),
            ),
          ),
      ),
    );
  }

  const instant = follow.deliveryMode === 'instant';
  container.addActionRowComponents(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder().setCustomId(`ed:delay:${id}`).setOptions(
        ...[
          ...DELAYS,
          ...(DELAYS.includes(follow.delayMinutes as 0)
            ? []
            : [follow.delayMinutes]),
        ].map((minutes) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(
              minutes === 0 ? 'Send at once' : `Wait ${minutesLabel(minutes)}`,
            )
            .setValue(String(minutes))
            .setDefault(instant && follow.delayMinutes === minutes),
        ),
        ...DIGEST_MODES.map((mode) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(`In the ${mode} digest`)
            .setDescription(
              mode === 'daily'
                ? 'One message a day for everything held'
                : 'One message a week for everything held',
            )
            .setValue(mode)
            .setDefault(follow.deliveryMode === mode),
        ),
      ),
    ),
  );

  const actions = [
    // Only sources whose filters have title words.
    ...('include' in filters ? [button(`ed:words:${id}`, 'Title words…')] : []),
    ...(provider.filterForms ?? []).map((form) =>
      button(`ed:form-${form.key}:${id}`, form.button),
    ),
    button(`ed:look:${id}`, 'Look and text line…'),
    button(`ed:pause:${id}`, paused ? 'Resume' : 'Pause a week'),
    button(`ed:remove:${id}`, 'Remove…', ButtonStyle.Danger),
  ];
  // Five buttons to a row.
  for (let start = 0; start < actions.length; start += 5)
    buttons(container, actions.slice(start, start + 5));
  return container;
}

/** The value of a drop-time menu's "server default" choice. */
export const DEFAULT_CHOICE = 'default';

/** The hours a drop-time menu offers: 00:00 to 23:00. */
const DROP_HOURS = Array.from({ length: 24 }, (_, hour) => hour * 60);

/** What a one-of-a-list filter's menu offers, labels included. */
export function choiceOptions(
  choice: FilterChoice,
  serverDropTime: number,
): { value: string; label: string; description?: string }[] {
  if ('dropTime' in choice)
    return [
      {
        value: DEFAULT_CHOICE,
        label: `${choice.label} the server time (${clockLabel(serverDropTime)})`,
        description:
          'For a release listed with a date but no time. /setup sets it.',
      },
      ...DROP_HOURS.map((minutes) => ({
        value: formatClock(minutes),
        label: `${choice.label} ${clockLabel(minutes)}`,
      })),
    ];
  return choice.options.map((option) => ({
    value: option.value,
    label: `${choice.label}: ${option.label}`,
  }));
}

/** A theme in a menu: a built-in one or a custom one from the dashboard. */
export interface ThemeOption {
  id: string;
  name: string;
}

/** The built-in themes, for menus with no custom themes to offer. */
export const BUILT_IN_THEME_OPTIONS: ThemeOption[] = Object.values(THEMES).map(
  (theme) => ({ id: theme.id, name: theme.name }),
);

/** A theme menu; with `inherit`, its first choice is "no theme of its own". */
export function themeSelect(
  customId: string,
  current: string | null,
  themes: readonly ThemeOption[],
  inherit?: { label: string; description: string },
): StringSelectMenuBuilder {
  // A menu holds 25 choices at most.
  const listed = themes.slice(0, inherit ? 24 : 25);
  return new StringSelectMenuBuilder().setCustomId(customId).setOptions(
    ...(inherit
      ? [
          new StringSelectMenuOptionBuilder()
            .setLabel(truncate(inherit.label, LABEL_LIMIT))
            .setDescription(inherit.description)
            .setValue('default')
            .setDefault(current === null),
        ]
      : []),
    ...listed.map((theme) =>
      new StringSelectMenuOptionBuilder()
        .setLabel(truncate(`Theme: ${theme.name}`, LABEL_LIMIT))
        .setValue(theme.id)
        .setDefault(current === theme.id),
    ),
  );
}

/** What a page watch looks at, for /edit and the follow form. */
export function watchLines(watch: PageWatch): string[] {
  const kinds = [
    ...(watch.ignore.includes(IGNORE_DATES) ? ['dates and times'] : []),
    ...(watch.ignore.includes(IGNORE_NUMBERS) ? ['numbers'] : []),
  ];
  const typed = watch.ignore.filter(
    (each) => each !== IGNORE_DATES && each !== IGNORE_NUMBERS,
  );
  return [
    watch.selector
      ? `Watching the part of the page matching \`${watch.selector.replace(/`/g, "'")}\``
      : 'Watching the whole page',
    ...(kinds.length > 0 ? [`Ignoring ${kinds.join(' and ')}`] : []),
    ...(typed.length > 0
      ? [`Ignoring lines like: ${plainText(typed.join(', '))}`]
      : []),
  ];
}

function wordsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((word): word is string => typeof word === 'string')
    : [];
}

// ---- /following -----------------------------------------------------------

export const FOLLOWING_PAGE = 8;
/** A rename is mentioned in /following for this long. */
export const RENAME_SHOWN_MS = 30 * DAY;

export interface FollowingInfo {
  entries: FollowSummary[];
  show: 'all' | 'mine';
  page: number;
  labels: ReadonlyMap<string, string>;
  /** The follows this person is attached to. */
  mine: ReadonlySet<number>;
  now: number;
}

/** /following: everything followed in the server, with warnings. */
export function followingView(info: FollowingInfo): ContainerBuilder {
  const pages = Math.max(1, Math.ceil(info.entries.length / FOLLOWING_PAGE));
  const page = Math.min(Math.max(0, info.page), pages - 1);
  const shown = info.entries.slice(
    page * FOLLOWING_PAGE,
    (page + 1) * FOLLOWING_PAGE,
  );
  const heading =
    info.show === 'mine'
      ? `### What you follow (${info.entries.length})`
      : `### Followed in this server (${info.entries.length})`;
  const container = new ContainerBuilder().setAccentColor(AMBER);

  if (info.entries.length === 0) {
    container.addTextDisplayComponents(
      text(
        `${heading}\nNothing yet. Use /follow with a link, an @handle or a name.`,
      ),
    );
    return container;
  }
  const warnings = info.entries.filter(
    (entry) => warningsFor(entry, info.now).length > 0,
  ).length;
  container.addTextDisplayComponents(
    text(
      heading +
        (warnings > 0
          ? `\n⚠️ ${warnings} ${warnings === 1 ? 'needs' : 'need'} a look.`
          : ''),
    ),
  );
  separator(container);
  container.addTextDisplayComponents(
    text(shown.map((entry) => followingLine(entry, info)).join('\n')),
  );
  if (pages > 1) {
    buttons(container, [
      button(
        `fl:${info.show}:${page - 1}`,
        'Previous',
        ButtonStyle.Secondary,
        page === 0,
      ),
      button(
        `fl:page:${page}`,
        `Page ${page + 1} of ${pages}`,
        ButtonStyle.Secondary,
        true,
      ),
      button(
        `fl:${info.show}:${page + 1}`,
        'Next',
        ButtonStyle.Secondary,
        page >= pages - 1,
      ),
    ]);
  }
  return container;
}

function followingLine(entry: FollowSummary, info: FollowingInfo): string {
  const label = info.labels.get(entry.provider) ?? entry.provider;
  const people = `${entry.subscribers} ${entry.subscribers === 1 ? 'person' : 'people'}`;
  const you = info.mine.has(entry.followId) ? ' · you' : '';
  const line = `**${plainText(truncate(entry.sourceTitle, 80))}** · ${label} → <#${entry.channelId}> · ${people}${you}`;
  const notes = warningsFor(entry, info.now).map((note) => `-# ${note}`);
  return truncate([line, ...notes].join('\n'), 450);
}

/** What /following warns about for one follow. */
export function warningsFor(entry: FollowSummary, now: number): string[] {
  const notes: string[] = [];
  if (entry.missingSince !== null)
    notes.push(
      `⚠️ The service says this no longer exists (since ${t(entry.missingSince, 'D')}). It stays followed in case it comes back; /unfollow removes it.`,
    );
  if (
    entry.renamedFrom !== null &&
    entry.renamedAt !== null &&
    now - entry.renamedAt < RENAME_SHOWN_MS
  )
    notes.push(
      `✏️ Renamed ${t(entry.renamedAt)}: it was “${plainText(truncate(entry.renamedFrom, 60))}”.`,
    );
  if (!entry.healthy && entry.missingSince === null)
    notes.push(
      `🔴 Checks are failing: ${plainText(truncate(entry.lastError ?? 'unknown error', 120))}`,
    );
  if (entry.pausedUntil !== null && entry.pausedUntil > now)
    notes.push(`⏸️ Paused until ${t(entry.pausedUntil, 'f')}.`);
  return notes;
}
