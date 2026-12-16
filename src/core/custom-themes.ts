import { z } from 'zod';
import type { SavedThemeRow, Store } from '../db/store.js';
import type { Category } from '../providers/types.js';
import type { Family } from '../render/fonts.js';
import {
  isThemeId,
  type Layout,
  type Theme,
  THEME_IDS,
  type ThemeId,
  THEMES,
} from '../render/themes.js';

// Custom themes (PLAN.md section 7): a copy of a built-in theme with its own
// colours, fonts, corners, texture and layouts, saved in the themes table.
// The built-in theme it was copied from decides its shapes, and the same
// renderer draws it, so the dashboard's preview is the posted card.

/** A theme as cards are drawn with it: a built-in's ID, or a whole custom theme. */
export type ThemeChoice = ThemeId | Theme;

/** The fonts a custom theme can use, with the weights the cards bundle. */
export const FONT_CHOICES: { family: Family; weights: number[] }[] = [
  { family: 'Barlow', weights: [500, 600] },
  { family: 'Barlow Condensed', weights: [600, 700] },
  { family: 'Chakra Petch', weights: [600, 700] },
  { family: 'Hanken Grotesk', weights: [500, 600, 700] },
  { family: 'Dela Gothic One', weights: [400] },
];

/** Kinds of alert whose layout a custom theme can change. Podcasts keep Cover: Spotify's rules. */
export const LAYOUT_CATEGORIES = [
  'youtube',
  'twitch',
  'shows',
  'anime',
  'movies',
  'manga',
  'games',
] as const satisfies readonly Category[];
export const PICTURE_LAYOUTS = ['backdrop', 'screen', 'cover'] as const;

const hex = z
  .string()
  .trim()
  .regex(/^#[0-9a-f]{6}$/i, 'must be a colour such as #FFB65C')
  .transform((value) => value.toUpperCase());

const fontRole = z
  .object({
    family: z.enum(
      FONT_CHOICES.map((choice) => choice.family) as [Family, ...Family[]],
    ),
    weight: z.number().int(),
  })
  .refine(
    (role) =>
      FONT_CHOICES.find(
        (choice) => choice.family === role.family,
      )?.weights.includes(role.weight) === true,
    { message: 'That font doesn’t come in that weight' },
  );

export const themeDataSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'needs a name')
    .max(40, 'is too long: 40 characters at most'),
  kind: z.enum(THEME_IDS as [ThemeId, ...ThemeId[]]),
  colors: z.object({
    background: hex,
    text: hex,
    secondary: hex,
    accent: hex,
    glow: hex.optional(),
  }),
  accentFromArt: z.boolean(),
  fonts: z.object({
    label: fontRole,
    title: fontRole,
    body: fontRole,
    facts: fontRole,
  }),
  corners: z.number().int().min(0).max(40),
  /** Texture: film grain opacity. */
  grain: z.number().min(0).max(0.6),
  layouts: z
    .partialRecord(z.enum(LAYOUT_CATEGORIES), z.enum(PICTURE_LAYOUTS))
    .default({}),
});

export type ThemeData = z.infer<typeof themeDataSchema>;

/** A built-in or saved theme's settings, as the editor starts from. */
export function themeData(theme: Theme): ThemeData {
  return {
    name: theme.name,
    kind: theme.kind,
    colors: { ...theme.colors },
    accentFromArt: theme.accentFromArt,
    fonts: {
      label: { ...theme.fonts.label },
      title: { ...theme.fonts.title },
      body: { ...theme.fonts.body },
      facts: { ...theme.fonts.facts },
    },
    corners: theme.corners,
    grain: theme.grain,
    layouts: { ...theme.layouts } as ThemeData['layouts'],
  };
}

/** The theme a saved one draws with. */
export function themeFromData(id: string, data: ThemeData): Theme {
  const layouts: Partial<Record<Category, Layout>> = {};
  for (const [category, layout] of Object.entries(data.layouts))
    if (layout) layouts[category as Category] = layout;
  return {
    id,
    name: data.name,
    kind: data.kind,
    colors: {
      background: data.colors.background,
      text: data.colors.text,
      secondary: data.colors.secondary,
      accent: data.colors.accent,
      ...(data.colors.glow ? { glow: data.colors.glow } : {}),
    },
    accentFromArt: data.accentFromArt,
    fonts: data.fonts,
    titleSizes: THEMES[data.kind].titleSizes,
    corners: data.corners,
    grain: data.grain,
    ...(Object.keys(layouts).length > 0 ? { layouts } : {}),
  };
}

function fromRow(row: SavedThemeRow): Theme | undefined {
  const parsed = themeDataSchema.safeParse({
    ...(row.data as object),
    name: row.name,
  });
  return parsed.success ? themeFromData(row.id, parsed.data) : undefined;
}

/** Saved themes that can be drawn, by name. */
export function customThemes(store: Store): Theme[] {
  return store
    .savedThemes()
    .map(fromRow)
    .filter((theme) => theme !== undefined);
}

/** A built-in theme's ID as is, or a saved theme; undefined if there is no such theme. */
export function findTheme(
  store: Store,
  id: string | null | undefined,
): ThemeChoice | undefined {
  if (!id) return undefined;
  if (isThemeId(id)) return id;
  const row = store.getSavedTheme(id);
  return row ? fromRow(row) : undefined;
}

/** Every theme: the built-ins, then the saved ones. */
export function allThemes(store: Store): Theme[] {
  return [...THEME_IDS.map((id) => THEMES[id]), ...customThemes(store)];
}

export function themeOfChoice(choice: ThemeChoice): Theme {
  return typeof choice === 'string' ? THEMES[choice] : choice;
}

export function themeIdOf(choice: ThemeChoice): string {
  return typeof choice === 'string' ? choice : choice.id;
}

export function themeNameOf(choice: ThemeChoice): string {
  return themeOfChoice(choice).name;
}

/** A theme with a follow's own label colour in place of the theme's. */
export function withAccent(choice: ThemeChoice, accent: string): Theme {
  const theme = themeOfChoice(choice);
  return {
    ...theme,
    id: `${theme.id}+${accent.toLowerCase()}`,
    colors: { ...theme.colors, accent },
    accentFromArt: false,
  };
}

/** A new theme's ID from its name: "c-late-night", unused. */
export function newThemeId(store: Store, name: string): string {
  const base = `c-${
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30) || 'theme'
  }`;
  let id = base;
  for (let n = 2; isThemeId(id) || store.getSavedTheme(id); n++)
    id = `${base}-${n}`;
  return id;
}

/** Is this '#RRGGBB'? */
export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}
