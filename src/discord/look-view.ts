import {
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { truncate } from '../core/alert.js';
import { isHexColor } from '../core/custom-themes.js';
import {
  BUTTON_KINDS,
  BUTTON_LABELS,
  type ButtonKind,
  CARD_SIZE_LABELS,
  CARD_SIZES,
  type CardSize,
  isButtonKind,
  isCardSize,
} from '../core/settings.js';
import { TEMPLATE_MAX_LENGTH, templateProblem } from '../core/templates.js';
import type { FollowRow } from '../db/store.js';

// /edit's "Look and text line…" form: one follow's text template, card size,
// buttons and label colour (PLAN.md section 7). The dashboard has the same
// settings beside a live preview.

const INHERIT = 'inherit';

export interface LookDefaults {
  /** What the follow gets from its category or the server. */
  template: string | undefined;
  cardSize: CardSize;
  buttons: ButtonKind[];
}

export function lookModal(
  follow: FollowRow,
  title: string,
  inherited: LookDefaults,
): ModalBuilder {
  const shown = follow.buttons ?? inherited.buttons;
  return new ModalBuilder()
    .setCustomId(`ed:looksave:${follow.id}`)
    .setTitle(truncate(`Look: ${title}`, 45))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Text line')
        .setDescription(
          'Empty: the default. Variables include {name}, {title}, {episode}, {price}, {time}',
        )
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('template')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(TEMPLATE_MAX_LENGTH)
            .setPlaceholder(
              truncate(inherited.template ?? '{name}: {title}', 100),
            )
            .setValue(follow.textTemplate ?? ''),
        ),
      new LabelBuilder().setLabel('Card').setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId('size')
          .setRequired(false)
          .setOptions(
            new StringSelectMenuOptionBuilder()
              .setLabel(`Default (${CARD_SIZE_LABELS[inherited.cardSize]})`)
              .setValue(INHERIT)
              .setDefault(follow.cardSize === null),
            ...CARD_SIZES.map((size) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(CARD_SIZE_LABELS[size])
                .setValue(size)
                .setDefault(follow.cardSize === size),
            ),
          ),
      ),
      new LabelBuilder()
        .setLabel('Buttons under the alert')
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('buttons')
            .setRequired(false)
            .setMinValues(0)
            .setMaxValues(BUTTON_KINDS.length)
            .setPlaceholder('No buttons')
            .setOptions(
              BUTTON_KINDS.map((kind) =>
                new StringSelectMenuOptionBuilder()
                  .setLabel(BUTTON_LABELS[kind])
                  .setValue(kind)
                  .setDefault(shown.includes(kind)),
              ),
            ),
        ),
      new LabelBuilder()
        .setLabel('Label colour')
        .setDescription('Empty: the theme’s. A colour such as #FFB65C')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('accent')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(7)
            .setPlaceholder('#FFB65C')
            .setValue(follow.accent ?? ''),
        ),
    );
}

export type LookChange =
  | {
      ok: true;
      patch: Pick<
        FollowRow,
        'textTemplate' | 'cardSize' | 'accent' | 'buttons'
      >;
    }
  | { ok: false; problem: string };

/** What the form asks to change, checked. Unknown variables are refused by name. */
export function parseLook(
  values: {
    template: string;
    size: readonly string[];
    buttons: readonly string[];
    accent: string;
  },
  inherited: LookDefaults,
): LookChange {
  const template = values.template.trim();
  if (template !== '') {
    const problem = templateProblem(template);
    if (problem) return { ok: false, problem };
  }
  const accent = values.accent.trim();
  const colour =
    accent === '' ? null : accent.startsWith('#') ? accent : `#${accent}`;
  if (colour !== null && !isHexColor(colour))
    return {
      ok: false,
      problem: `${accent} isn’t a colour. Use one such as #FFB65C.`,
    };
  const size = values.size[0];
  const buttons = BUTTON_KINDS.filter((kind) => values.buttons.includes(kind));
  const same =
    buttons.length === inherited.buttons.length &&
    buttons.every((kind) => inherited.buttons.includes(kind));
  return {
    ok: true,
    patch: {
      textTemplate: template === '' ? null : template,
      cardSize: isCardSize(size) ? size : null,
      accent: colour === null ? null : colour.toUpperCase(),
      buttons: same ? null : buttons.filter(isButtonKind),
    },
  };
}
