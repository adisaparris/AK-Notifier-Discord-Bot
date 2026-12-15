import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import type { Placed } from './art.js';

// The official full Spotify logo on podcast cards from Spotify (PLAN.md
// section 6): at the bottom right of the text area, never recoloured,
// stretched or covered. The files are in assets/spotify/, unchanged.

export type LogoColor = 'Green' | 'White' | 'Black';

/** Spotify's smallest size for the full logo on screen is 70 px wide. */
export const LOGO_MIN_SCREEN_WIDTH = 70;
/** A phone shows the 1200 px card about 315 px wide (PLAN.md section 6). */
const PHONE_SCALE = 315 / 1200;
/** Canvas width at which the logo is 70 px wide on a phone. */
export const LOGO_PHONE_WIDTH = Math.ceil(LOGO_MIN_SCREEN_WIDTH / PHONE_SCALE);
/** The smallest the logo is drawn, when the text leaves less room. */
export const LOGO_SMALLEST_WIDTH = 180;
/** Space between the text and the logo. */
export const LOGO_GAP = 32;

const trimmed = new Map<
  LogoColor,
  { png: Buffer; width: number; height: number }
>();

async function logoFile(color: LogoColor) {
  let logo = trimmed.get(color);
  if (!logo) {
    const file = fileURLToPath(
      new URL(
        `../../assets/spotify/Spotify_Full_Logo_RGB_${color}.png`,
        import.meta.url,
      ),
    );
    const { data, info } = await sharp(readFileSync(file))
      .trim({ threshold: 0 })
      .png()
      .toBuffer({ resolveWithObject: true });
    logo = { png: data, width: info.width, height: info.height };
    trimmed.set(color, logo);
  }
  return logo;
}

/** A line of text the logo may sit beside, at the bottom of the text area. */
export interface LogoRow {
  /** Width taken by the text on that line. */
  textWidth: number;
  /** The line's vertical centre on the card. */
  centerY: number;
}

/**
 * Where the logo goes: beside the lowest line that leaves room for it, at the
 * right edge of the text area. Undefined if no line leaves even the smallest
 * size, so the caller can shorten the last line.
 */
export function logoSpot(
  rows: readonly LogoRow[],
  area: { left: number; right: number },
): { width: number; centerY: number } | undefined {
  for (const row of rows) {
    const room = area.right - area.left - row.textWidth - LOGO_GAP;
    if (room >= LOGO_SMALLEST_WIDTH) {
      return {
        width: Math.min(LOGO_PHONE_WIDTH, Math.floor(room)),
        centerY: row.centerY,
      };
    }
  }
  return undefined;
}

/** The logo at a width, right-aligned to `right` and centred on `centerY`. */
export async function spotifyLogo(
  color: LogoColor,
  spot: { width: number; centerY: number },
  right: number,
): Promise<Placed> {
  const logo = await logoFile(color);
  const height = Math.round((logo.height * spot.width) / logo.width);
  const png = await sharp(logo.png)
    .resize(spot.width, height, { kernel: 'lanczos3' })
    .png()
    .toBuffer();
  return {
    png,
    left: Math.round(right - spot.width),
    top: Math.round(spot.centerY - height / 2),
  };
}

/**
 * The logo beside a block of foot lines that sits on the text area's bottom
 * edge, as on the Minimal and Manga Cover layouts. Shortens the last line if
 * none leaves room. Returns the logo and the lines to draw.
 */
export async function logoBesideFoot(options: {
  color: LogoColor;
  area: { left: number; right: number };
  /** The foot block's bottom edge on the card. */
  bottom: number;
  lineHeight: number;
  /** Top to bottom. */
  lines: string[];
  widthOf: (line: string) => number;
  shorten: (line: string, maxWidth: number) => string;
}): Promise<{ logo: Placed; lines: string[] }> {
  const { area, bottom, lineHeight } = options;
  const lines = [...options.lines];
  const rows = lines
    .map((line, index) => ({
      textWidth: options.widthOf(line),
      centerY: bottom - lineHeight * (lines.length - index - 0.5),
    }))
    .reverse();
  if (rows.length === 0)
    rows.push({ textWidth: 0, centerY: bottom - lineHeight / 2 });
  let spot = logoSpot(rows, area);
  if (!spot) {
    const last = lines.length - 1;
    lines[last] = options.shorten(
      lines[last] ?? '',
      area.right - area.left - LOGO_SMALLEST_WIDTH - LOGO_GAP,
    );
    spot = { width: LOGO_SMALLEST_WIDTH, centerY: rows[0]?.centerY ?? bottom };
  }
  return { logo: await spotifyLogo(options.color, spot, area.right), lines };
}

/**
 * The logo for layouts whose last line sits on the text area's bottom edge
 * and whose other text ends higher up (Cinematic and Neon Cover): beside the
 * last line if it leaves room, else just above it at the right edge if the
 * space is free, else beside a shortened last line.
 */
export async function logoAtFoot(options: {
  color: LogoColor;
  area: { left: number; right: number };
  /** The last line: its text width and its box on the card. */
  line: { textWidth: number; top: number; height: number };
  /** Where the text above ends. */
  contentBottom: number;
}): Promise<{ logo: Placed; shortenTo?: number }> {
  const { area, line } = options;
  const areaWidth = area.right - area.left;
  const room = areaWidth - line.textWidth - LOGO_GAP;
  const centerY = line.top + line.height / 2;
  if (room >= LOGO_SMALLEST_WIDTH) {
    const spot = {
      width: Math.min(LOGO_PHONE_WIDTH, Math.floor(room)),
      centerY,
    };
    return { logo: await spotifyLogo(options.color, spot, area.right) };
  }
  const file = await logoFile(options.color);
  const width = Math.min(LOGO_PHONE_WIDTH, areaWidth);
  const height = (file.height * width) / file.width;
  const above = line.top - 14 - height / 2;
  if (above - height / 2 >= options.contentBottom + 14) {
    return {
      logo: await spotifyLogo(
        options.color,
        { width, centerY: above },
        area.right,
      ),
    };
  }
  return {
    logo: await spotifyLogo(
      options.color,
      { width: LOGO_SMALLEST_WIDTH, centerY },
      area.right,
    ),
    shortenTo: areaWidth - LOGO_SMALLEST_WIDTH - LOGO_GAP,
  };
}
