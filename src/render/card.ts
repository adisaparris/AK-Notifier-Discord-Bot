import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import sharp, { type OverlayOptions } from 'sharp';
import type { Category } from '../providers/types.js';
import type { IconName } from './icons.js';
import type { ArtInfo, Placed } from './art.js';
import { artInfo, grainLayer } from './art.js';
import type { FontFile, TextStyle } from './fonts.js';
import { cssFamily, stackFor } from './fonts.js';
import type { Theme, ThemeId, Layout } from './themes.js';
import { THEMES } from './themes.js';
import type { Child, Node, Style } from './vector.js';
import { h, renderVector } from './vector.js';
import type { Measure, TitleRules } from './text.js';
import {
  ellipsize,
  fitTitle,
  measureText,
  wrapGreedy,
  wrapBalanced,
} from './text.js';

// What a card shows, and how its layers are put together. Each theme's
// layouts (styles/*.ts) turn a card into an ordered list of layers, bottom to
// top: background colour, artwork, grain, fades and shapes, text (PLAN.md
// section 6), in the exact order the approved HTML draws them.

export const CARD = { width: 1200, height: 630 } as const;

export interface CardArt {
  data: Buffer;
  /** What the picture shows, for the alt text. */
  alt?: string;
}

export interface Card {
  layout: Layout;
  theme: ThemeId | Theme;
  category: Category;
  /** The icon when there is no art, if not the category's (Rob Run's safe). */
  icon?: IconName;
  /** "New episode" */
  label: string;
  /** The big text: the show's name on Backdrop, the item's title elsewhere. */
  heading: string;
  /** Backdrop's line under the heading: "S2 E7: The Drowned Bell". */
  subtitle?: string;
  /** Screen and Cover: the channel or show. */
  name?: string;
  /** Up to three short facts, shown on one line: "Episode 112, 54 min". */
  facts: string[];
  art?: CardArt;
  /** Spotify's artwork rules apply to the cover (PLAN.md section 6). */
  spotify?: boolean;
  /** Manga Backdrop's sound effect. False turns it off. */
  soundEffect?: SoundEffect | false;
  /** What happened, for the alt text: "New episode of Saltwater Kings". */
  what?: string;
  /** List: up to six rows. */
  items?: ListItem[];
  /** List: how many more there are than the rows show. */
  more?: number;
}

/** One row of the List layout. */
export interface ListItem {
  title: string;
  /** A short fact at the end of the row: "S2 E7", "18:42". */
  detail?: string;
  /** Shown as an icon when there is no art. */
  category: Category;
  /** The icon, if not the category's. */
  icon?: IconName;
  art?: Buffer;
}

/** The List layout shows at most this many rows. */
export const LIST_ROWS = 6;

export type SoundEffect = 'boom' | 'kita' | 'bell';

export type Layer =
  | { kind: 'svg'; svg: string }
  | { kind: 'text'; node: Node; fonts: FontFile[] }
  | { kind: 'image'; placed: Placed };

export interface Drawn {
  background: string;
  layers: Layer[];
}

/** Everything a layout needs to draw a card. */
export interface Scene {
  card: Card;
  theme: Theme;
  art: { data: Buffer; info: ArtInfo } | undefined;
  grain: Buffer;
}

const GRAIN_FILE = fileURLToPath(
  new URL('../../assets/grain.png', import.meta.url),
);
let grainData: Buffer | undefined;
function grain(): Buffer {
  grainData ??= readFileSync(GRAIN_FILE);
  return grainData;
}

export function themeOf(card: Card): Theme {
  return typeof card.theme === 'string' ? THEMES[card.theme] : card.theme;
}

export async function sceneFor(card: Card): Promise<Scene> {
  // A list's colours come from its first picture.
  const data = card.art?.data ?? card.items?.find((item) => item.art)?.art;
  return {
    card,
    theme: themeOf(card),
    art: data ? { data, info: await artInfo(data) } : undefined,
    grain: grain(),
  };
}

/** Puts the layers together into the finished PNG. */
export async function compose(drawn: Drawn): Promise<Buffer> {
  const overlays = await Promise.all(
    drawn.layers.map(async (layer): Promise<OverlayOptions> => {
      if (layer.kind === 'image') {
        return {
          input: layer.placed.png,
          left: layer.placed.left,
          top: layer.placed.top,
        };
      }
      if (layer.kind === 'svg') {
        return { input: svgToPng(layer.svg), left: 0, top: 0 };
      }
      return {
        input: await renderVector(
          layer.node,
          CARD.width,
          CARD.height,
          layer.fonts,
        ),
        left: 0,
        top: 0,
      };
    }),
  );
  return sharp({
    create: {
      width: CARD.width,
      height: CARD.height,
      channels: 4,
      background: drawn.background,
    },
  })
    .composite(overlays)
    .removeAlpha()
    .png({ compressionLevel: 6 })
    .toBuffer();
}

export function svgToPng(svg: string): Buffer {
  return Buffer.from(
    new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng(),
  );
}

/** A full-card SVG, for shapes and fades. */
export function svg(content: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD.width}" height="${CARD.height}" viewBox="0 0 ${CARD.width} ${CARD.height}">${content}</svg>`;
}

export async function grainOver(scene: Scene): Promise<Layer[]> {
  if (scene.theme.grain <= 0) return [];
  return [
    {
      kind: 'image',
      placed: await grainLayer(
        scene.grain,
        CARD.width,
        CARD.height,
        scene.theme.grain,
      ),
    },
  ];
}

// ---- text ---------------------------------------------------------------

/** Collects the fonts a text layer uses while its elements are built. */
export class Fonts {
  readonly files: FontFile[] = [];

  /** The CSS font-family for a style and text, registering its files. */
  family(style: TextStyle, text: string): string {
    const stack = stackFor(style, text);
    for (const file of stack) {
      if (!this.files.includes(file)) this.files.push(file);
    }
    return cssFamily(stack);
  }

  measure(
    style: TextStyle,
    text: string,
    size: number,
    spacing?: Spacing,
  ): Measure {
    return {
      files: stackFor(style, text),
      size,
      ...(spacing?.letter === undefined
        ? {}
        : { letterSpacing: spacing.letter }),
      ...(spacing?.word === undefined ? {} : { wordSpacing: spacing.word }),
    };
  }
}

export interface Spacing {
  /** em */
  letter?: number;
  /** em */
  word?: number;
}

/** CSS for a run of text in a font role at a size. */
export function textStyle(
  fonts: Fonts,
  role: TextStyle,
  text: string,
  size: number,
  spacing: Spacing = {},
): Style {
  return {
    fontFamily: fonts.family(role, text),
    fontWeight: role.weight,
    fontSize: size,
    ...(spacing.letter === undefined
      ? {}
      : { letterSpacing: spacing.letter * size }),
    ...(spacing.word === undefined ? {} : { wordSpacing: spacing.word * size }),
  };
}

/** Each line as its own block, never wrapped (PLAN.md section 6, rule 2). */
export function lines(text: readonly string[], style: Style = {}): Node[] {
  return text.map((line) => h('div', { whiteSpace: 'nowrap', ...style }, line));
}

/** The width of a line of text, as Satori will lay it out. */
export function textWidth(
  fonts: Fonts,
  role: TextStyle,
  text: string,
  size: number,
  spacing?: Spacing,
): number {
  return measureText(text, fonts.measure(role, text, size, spacing));
}

/** One line of text cut to fit, with an ellipsis. */
export function oneLine(
  fonts: Fonts,
  role: TextStyle,
  text: string,
  size: number,
  maxWidth: number,
  spacing?: Spacing,
): string {
  return ellipsize(
    text.replace(/\s+/g, ' ').trim(),
    maxWidth,
    fonts.measure(role, text, size, spacing),
  );
}

/** Up to `max` lines, filled one after the other, the last cut to fit. */
export function someLines(
  fonts: Fonts,
  role: TextStyle,
  text: string,
  size: number,
  maxWidth: number,
  max: number,
  options: { spacing?: Spacing; balance?: boolean } = {},
): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  const measure = fonts.measure(role, clean, size, options.spacing);
  const width = measureText(clean, measure);
  if (width <= maxWidth) return [clean];
  if (options.balance && max >= 2 && width <= maxWidth * 2) {
    const balanced = wrapBalanced(clean, maxWidth, measure);
    if (balanced) return balanced;
  }
  const wrapped = wrapGreedy(clean, maxWidth, measure);
  if (wrapped.length <= max) return wrapped;
  const kept = wrapped.slice(0, max - 1);
  // The lines are pieces of the text in order, so the rest follows them.
  let end = 0;
  for (const line of kept) end = clean.indexOf(line, end) + line.length;
  const rest = clean.slice(end).trim();
  return [...kept, ellipsize(rest, maxWidth, measure)];
}

/** Fits a title with a theme's sizes and the layout's rules. */
export function title(
  fonts: Fonts,
  role: TextStyle,
  text: string,
  rules: Omit<TitleRules, 'letterSpacing' | 'wordSpacing'> & {
    spacing?: Spacing;
  },
): { size: number; lines: string[] } {
  const { spacing, ...rest } = rules;
  // A small margin, for the rounding between this measure and Satori's.
  const fitted = fitTitle(text, stackFor(role, text), {
    ...rest,
    maxWidth: rules.maxWidth - 4,
    ...(spacing?.letter === undefined ? {} : { letterSpacing: spacing.letter }),
    ...(spacing?.word === undefined ? {} : { wordSpacing: spacing.word }),
  });
  return { size: fitted.size, lines: fitted.lines };
}

/** The absolutely positioned root of a text layer. */
export function root(...children: Child[]): Node {
  return h(
    'div',
    {
      display: 'flex',
      position: 'relative',
      width: CARD.width,
      height: CARD.height,
    },
    ...children,
  );
}

/** rgba() from a hex colour. */
export function rgba(hex: string, alpha: number): string {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return `rgba(${(value >> 16) & 255},${(value >> 8) & 255},${value & 255},${alpha})`;
}
