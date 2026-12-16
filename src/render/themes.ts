import type { Category } from '../providers/types.js';
import type { Family } from './fonts.js';

// The four themes, one block of settings each, used by the cards now and by
// the dashboard in Phase 6 (PLAN.md section 6, "Themes"). Every value comes
// from the approved files in design/cards/.

export type ThemeId = 'cinematic' | 'neon' | 'minimal' | 'manga';
export type Layout = 'backdrop' | 'screen' | 'cover' | 'plain' | 'list';

export interface FontRole {
  family: Family;
  weight: number;
}

export interface Theme {
  id: string;
  name: string;
  /** The built-in theme this one is based on, which decides its shapes. */
  kind: ThemeId;
  colors: {
    background: string;
    text: string;
    /** Facts and other secondary text. */
    secondary: string;
    /** Labels. Cinematic takes it from the artwork when there is some. */
    accent: string;
    /** Neon's glow and frame colour. */
    glow?: string;
  };
  /** Cinematic: label colour from the artwork, lifted to 4.5:1 contrast. */
  accentFromArt: boolean;
  fonts: {
    label: FontRole;
    title: FontRole;
    /** Subtitles and names. */
    body: FontRole;
    facts: FontRole;
  };
  /** Title size in px: starting size, then smallest. */
  titleSizes: Record<Layout, [number, number]>;
  /** Corner radius of artwork, in px. */
  corners: number;
  /** Film grain opacity, 0 for none. */
  grain: number;
  /**
   * Custom themes only: a layout other than the usual for some kinds of
   * alert, such as YouTube on Backdrop.
   */
  layouts?: Partial<Record<Category, Layout>>;
}

export const THEMES: Record<ThemeId, Theme> = {
  cinematic: {
    id: 'cinematic',
    name: 'Cinematic',
    kind: 'cinematic',
    colors: {
      background: '#0B0B0E',
      text: '#F4F1EA',
      secondary: '#C9C6BE',
      accent: '#FFB65C',
    },
    accentFromArt: true,
    fonts: {
      label: { family: 'Barlow Condensed', weight: 600 },
      title: { family: 'Barlow Condensed', weight: 700 },
      body: { family: 'Barlow', weight: 500 },
      facts: { family: 'Barlow Condensed', weight: 600 },
    },
    titleSizes: {
      backdrop: [158, 64],
      screen: [96, 64],
      cover: [96, 64],
      plain: [120, 64],
      list: [84, 52],
    },
    corners: 8,
    grain: 0.26,
  },
  neon: {
    id: 'neon',
    name: 'Neon',
    kind: 'neon',
    colors: {
      background: '#120A24',
      text: '#F3ECFF',
      secondary: '#FF8AD6',
      accent: '#2DE2FF',
      glow: '#FF3DBB',
    },
    accentFromArt: false,
    fonts: {
      label: { family: 'Chakra Petch', weight: 600 },
      title: { family: 'Chakra Petch', weight: 700 },
      body: { family: 'Chakra Petch', weight: 600 },
      facts: { family: 'Chakra Petch', weight: 600 },
    },
    titleSizes: {
      backdrop: [116, 52],
      screen: [73, 52],
      cover: [72, 52],
      plain: [96, 52],
      list: [64, 44],
    },
    corners: 8,
    grain: 0,
  },
  minimal: {
    id: 'minimal',
    name: 'Minimal',
    kind: 'minimal',
    colors: {
      background: '#F7F7F4',
      text: '#16181A',
      secondary: '#55595E',
      accent: '#2F5BFF',
    },
    accentFromArt: false,
    fonts: {
      label: { family: 'Hanken Grotesk', weight: 600 },
      title: { family: 'Hanken Grotesk', weight: 700 },
      body: { family: 'Hanken Grotesk', weight: 500 },
      facts: { family: 'Hanken Grotesk', weight: 500 },
    },
    titleSizes: {
      backdrop: [124, 56],
      screen: [92, 56],
      cover: [84, 56],
      plain: [104, 56],
      list: [68, 44],
    },
    corners: 6,
    grain: 0,
  },
  manga: {
    id: 'manga',
    name: 'Manga',
    kind: 'manga',
    colors: {
      background: '#FFFFFF',
      text: '#0A0A0A',
      secondary: '#0A0A0A',
      accent: '#E5262B',
    },
    accentFromArt: false,
    fonts: {
      label: { family: 'Dela Gothic One', weight: 400 },
      title: { family: 'Dela Gothic One', weight: 400 },
      body: { family: 'Dela Gothic One', weight: 400 },
      facts: { family: 'Dela Gothic One', weight: 400 },
    },
    titleSizes: {
      backdrop: [81, 48],
      screen: [60, 48],
      cover: [65, 48],
      plain: [76, 48],
      list: [56, 40],
    },
    corners: 8,
    grain: 0,
  },
};

export const THEME_IDS = Object.keys(THEMES) as ThemeId[];

export function isThemeId(value: string): value is ThemeId {
  return value in THEMES;
}
