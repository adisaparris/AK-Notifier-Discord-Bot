import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { plainText, truncate } from '../core/alert.js';
import type { PagePreview } from '../providers/sites/index.js';
import {
  IGNORE_DATES,
  IGNORE_NUMBERS,
  MAX_SELECTOR_LENGTH,
  type PageWatch,
} from '../providers/sites/page.js';
import { AMBER, watchLines } from './views.js';

// Watching a page (PLAN.md section 5): the form takes a CSS selector and
// what to ignore, and the reply shows the text it matched before anything
// is followed. Components V2, like the other menus.

/** Lines of matched text the preview shows. */
const PREVIEW_LINES = 12;
const PREVIEW_CHARS = 1500;

const text = (content: string) => new TextDisplayBuilder().setContent(content);

export interface WatchViewInfo {
  token: string;
  watch: PageWatch;
  title: string;
  /** Why the page is offered, such as "No feed here". */
  intro?: string;
  preview: PagePreview;
  /** A friend's watch waits for the owner. */
  needsApproval: boolean;
}

export function watchView(info: WatchViewInfo): ContainerBuilder {
  const { watch, preview } = info;
  const host = new URL(watch.url).hostname.replace(/^www\./, '');
  const head = [
    `### Watch ${plainText(truncate(info.title, 100))}`,
    `${plainText(host)} · checked every 30 minutes; an alert shows what changed.`,
    ...(info.intro ? [plainText(info.intro)] : []),
    ...watchLines(watch),
  ];
  const container = new ContainerBuilder()
    .setAccentColor(AMBER)
    .addTextDisplayComponents(text(head.join('\n')));

  if (preview.ok) {
    container.addTextDisplayComponents(
      text(`**The text it will compare**\n${quoted(preview.lines)}`),
    );
  } else {
    container.addTextDisplayComponents(
      text(`⚠️ ${plainText(preview.problem)}`),
    );
  }
  if (preview.ok && info.needsApproval)
    container.addTextDisplayComponents(
      text(
        '-# A page watch from anyone but the owner waits for the owner to approve it.',
      ),
    );
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`pw:go:${info.token}`)
        .setLabel(info.needsApproval ? 'Ask the owner' : 'Watch this')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(!preview.ok),
      new ButtonBuilder()
        .setCustomId(`pw:form:${info.token}`)
        .setLabel(
          watch.selector || watch.ignore.length > 0
            ? 'Change…'
            : 'Pick a part, or ignore dates…',
        )
        .setStyle(ButtonStyle.Secondary),
    ),
  );
  return container;
}

/** The first lines, each quoted, as plain text. */
function quoted(lines: string[]): string {
  const out: string[] = [];
  let size = 0;
  for (const line of lines.slice(0, PREVIEW_LINES)) {
    const shown = `> ${plainText(truncate(line, 200))}`;
    size += shown.length + 1;
    if (size > PREVIEW_CHARS) break;
    out.push(shown);
  }
  const more = lines.length - out.length;
  if (more > 0)
    out.push(`-# …and ${more} more ${more === 1 ? 'line' : 'lines'}`);
  return out.join('\n');
}

/** The form: which part of the page, and what to ignore. */
export function watchModal(token: string, watch: PageWatch): ModalBuilder {
  const typed = watch.ignore.filter(
    (each) => each !== IGNORE_DATES && each !== IGNORE_NUMBERS,
  );
  return new ModalBuilder()
    .setCustomId(`pw:save:${token}`)
    .setTitle('Watch a page')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Part of the page (a CSS selector)')
        .setDescription('Empty watches the whole page')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('selector')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(MAX_SELECTOR_LENGTH)
            .setPlaceholder('#price or .news-list li')
            .setValue(watch.selector ?? ''),
        ),
      new LabelBuilder()
        .setLabel('Ignore')
        .setDescription('So a clock or a counter isn’t a change')
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('ignore')
            .setRequired(false)
            .setMinValues(0)
            .setMaxValues(2)
            .setPlaceholder('Nothing')
            .setOptions(
              new StringSelectMenuOptionBuilder()
                .setLabel('Dates and times')
                .setDescription('“5 minutes ago”, “Dec 16, 2026”, “14:05”')
                .setValue(IGNORE_DATES)
                .setDefault(watch.ignore.includes(IGNORE_DATES)),
              new StringSelectMenuOptionBuilder()
                .setLabel('Every number')
                .setDescription('Counters too, but also prices')
                .setValue(IGNORE_NUMBERS)
                .setDefault(watch.ignore.includes(IGNORE_NUMBERS)),
            ),
        ),
      new LabelBuilder()
        .setLabel('Also ignore lines like')
        .setDescription('One per line; * stands for any text')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('patterns')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(1000)
            .setPlaceholder('Visitors today: *')
            .setValue(typed.join('\n')),
        ),
    );
}
