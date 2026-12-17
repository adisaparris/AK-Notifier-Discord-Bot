import type { Category } from '../providers/types.js';

// The nine category icons (PLAN.md section 6, "Brand"): simple line icons
// drawn as one set on a 48 px grid, 3 px strokes with round ends. None of
// them imitates a service's logo. `npm run brand` writes them to brand/icons/.

export const ICON_GRID = 48;
export const ICON_STROKE = 3;

/** SVG elements for each icon, without stroke or fill. */
export const ICONS: Record<Category, string> = {
  // A microphone on a stand.
  podcasts:
    '<rect x="18" y="5" width="12" height="23" rx="6"/><path d="M11 22a13 13 0 0 0 26 0M24 35v7M17 42h14"/>',
  // A video camera.
  youtube:
    '<rect x="4" y="13" width="28" height="22" rx="4"/><path d="M32 21l11-6v18l-11-6"/>',
  // A television with an aerial.
  shows:
    '<rect x="5" y="15" width="38" height="27" rx="4"/><path d="M16 6l8 9 8-9"/>',
  // Two sparkles.
  anime:
    '<path d="M21 9c1.2 9 4.8 12.6 14 14-9.2 1.4-12.8 5-14 14-1.2-9-4.8-12.6-14-14 9.2-1.4 12.8-5 14-14z"/><path d="M38 3.5c.5 3.6 1.9 5 5.5 5.5-3.6.5-5 1.9-5.5 5.5-.5-3.6-1.9-5-5.5-5.5 3.6-.5 5-1.9 5.5-5.5z"/>',
  // A dot sending out signals both ways: going live.
  twitch:
    '<circle cx="24" cy="24" r="4"/><path d="M16.2 16.2a11 11 0 0 0 0 15.6M31.8 16.2a11 11 0 0 1 0 15.6M10.6 10.6a19 19 0 0 0 0 26.8M37.4 10.6a19 19 0 0 1 0 26.8"/>',
  // A game controller.
  games:
    '<path d="M15 13h18a11 11 0 0 1 10.6 13.9l-1.8 6.6a5 5 0 0 1-8.6 2L30 32H18l-3.2 3.5a5 5 0 0 1-8.6-2l-1.8-6.6A11 11 0 0 1 15 13z"/><path d="M15 20v8M11 24h8"/><circle cx="31" cy="21.5" r="1.5"/><circle cx="35.5" cy="26" r="1.5"/>',
  // An open book.
  manga:
    '<path d="M24 13c-5-4-12-4.5-19-3v28c7-1.5 14-1 19 3 5-4 12-4.5 19-3V10c-7-1.5-14-1-19 3zM24 13v28"/>',
  // A clapperboard.
  movies:
    '<rect x="6" y="19" width="36" height="23" rx="3"/><path d="M6 19l-1.4-7.2 33.6-6.6 1.4 7.2M14.8 10.1l5 7.5M25.6 8l5 7.5"/>',
  // A globe.
  sites:
    '<circle cx="24" cy="24" r="19"/><ellipse cx="24" cy="24" rx="8" ry="19"/><path d="M5 24h38M8 14h32M8 34h32"/>',
};

/**
 * Icons for cards that aren't a category's: Rob Run's cracked safe
 * (PLAN-ROBRUN.md section 7), drawn on the same grid and strokes as the nine.
 * Not in brand/icons: `npm run brand` draws only the category icons.
 */
export const EXTRA_ICONS = {
  // A safe on two feet, with a dial, a handle, and a crack down from the top.
  robrun:
    '<rect x="5" y="6" width="38" height="32" rx="4"/><path d="M11 38v4M37 38v4"/><circle cx="19" cy="23" r="8"/><path d="M19 15v3M27 23h-3M19 31v-3M11 23h3"/><path d="M38 17v12"/><path d="M33 6l-3 5.5 4 3.5-3.5 5"/>',
} as const;

/** A category's icon, or one of the extra ones. */
export type IconName = Category | keyof typeof EXTRA_ICONS;

function iconElements(icon: IconName): string {
  return icon in EXTRA_ICONS
    ? EXTRA_ICONS[icon as keyof typeof EXTRA_ICONS]
    : ICONS[icon as Category];
}

export interface IconOptions {
  x: number;
  y: number;
  /** Width and height, in px. */
  size: number;
  color: string;
  /** Stroke width at the icon's drawn size. Default: 3 px on the 48 px grid, scaled. */
  stroke?: number;
  /** Extra SVG attributes for the group, such as a filter. */
  extra?: string;
}

/** An icon placed on a card, as SVG markup. */
export function iconSvg(icon: IconName, options: IconOptions): string {
  const scale = options.size / ICON_GRID;
  const stroke = (options.stroke ?? ICON_STROKE * scale) / scale;
  return `<g transform="translate(${options.x} ${options.y}) scale(${scale})" fill="none" stroke="${options.color}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"${options.extra ? ` ${options.extra}` : ''}>${iconElements(icon)}</g>`;
}

/** A standalone icon file. */
export function iconFile(icon: IconName, color = 'currentColor'): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_GRID}" height="${ICON_GRID}" viewBox="0 0 ${ICON_GRID} ${ICON_GRID}" fill="none" stroke="${color}" stroke-width="${ICON_STROKE}" stroke-linecap="round" stroke-linejoin="round">${iconElements(icon)}</svg>\n`;
}
