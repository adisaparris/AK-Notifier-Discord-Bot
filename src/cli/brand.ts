import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp, { type OverlayOptions } from 'sharp';
import type { Category } from '../providers/types.js';
import { iconFile, ICONS } from '../render/icons.js';

// Draws the brand pieces PLAN.md section 6 asks for, into brand/:
//   brand/banner.png    680x240, approved cards fading into black, with the
//                       amber dot and arcs from the profile picture
//   brand/icons/*.svg   the nine category icons
// Run from the repo root: npm run brand. It reads design/cards/, so it is a
// development tool and does not run in the container.

const BANNER = { width: 680, height: 240 } as const;
const BLACK = '#0B0B0E';
const AMBER = '#FFB65C';

/** Overlapping cards, back to front: [file, left, top, width, degrees]. */
const CARDS: [string, number, number, number, number][] = [
  ['minimal-podcast', 214, -34, 300, -6],
  ['manga-episode', 300, 22, 300, -6],
  ['neon-video', 386, 78, 300, -6],
  ['cinematic-episode', 472, 134, 300, -6],
];

async function card(
  root: string,
  [file, left, top, width, degrees]: (typeof CARDS)[number],
): Promise<OverlayOptions> {
  const height = Math.round((width * 630) / 1200);
  const turned = await sharp(
    readFileSync(join(root, 'design/cards', `${file}.png`)),
  )
    .resize(width * 2, height * 2, { kernel: 'lanczos3' })
    .ensureAlpha()
    // A thin dark edge, so each card reads against the one behind it.
    .extend({ top: 2, bottom: 2, left: 2, right: 2, background: BLACK })
    .png()
    .toBuffer();
  const rotated = await sharp(turned)
    .rotate(degrees, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
  const meta = await sharp(rotated).metadata();
  const small = await sharp(rotated)
    .resize(
      Math.round((meta.width ?? 0) / 2),
      Math.round((meta.height ?? 0) / 2),
      {
        kernel: 'lanczos3',
      },
    )
    .png()
    .toBuffer();
  const smallMeta = await sharp(small).metadata();
  // Placed by the unturned card's centre, cropped to the banner.
  const x = Math.round(left + width / 2 - (smallMeta.width ?? 0) / 2);
  const y = Math.round(top + height / 2 - (smallMeta.height ?? 0) / 2);
  const cropLeft = Math.max(0, -x);
  const cropTop = Math.max(0, -y);
  const visible = await sharp(small)
    .extract({
      left: cropLeft,
      top: cropTop,
      width: Math.min(
        (smallMeta.width ?? 0) - cropLeft,
        BANNER.width - Math.max(0, x),
      ),
      height: Math.min(
        (smallMeta.height ?? 0) - cropTop,
        BANNER.height - Math.max(0, y),
      ),
    })
    .png()
    .toBuffer();
  return { input: visible, left: Math.max(0, x), top: Math.max(0, y) };
}

/**
 * The fade to black from the left and the bottom, then the amber dot and its
 * two arcs, drawn as in brand/avatar.svg (dot, glow, arcs at full and 60%).
 */
function overlay(): Buffer {
  const dot = { x: 132, y: 116, scale: 0.3 };
  const s = dot.scale;
  const arc = (radius: number, opacity: number) => {
    // The avatar's arcs run from just right of straight up to just above
    // straight right, round the dot.
    const start = (-83 * Math.PI) / 180;
    const end = (-7 * Math.PI) / 180;
    const r = radius * s;
    const x1 = dot.x + r * Math.cos(start);
    const y1 = dot.y + r * Math.sin(start);
    const x2 = dot.x + r * Math.cos(end);
    const y2 = dot.y + r * Math.sin(end);
    return `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)}A${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${AMBER}" stroke-width="${(32 * s).toFixed(1)}" stroke-linecap="round" opacity="${opacity}"/>`;
  };
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BANNER.width}" height="${BANNER.height}">
<defs>
<linearGradient id="left" x1="0" y1="0" x2="1" y2="0">
<stop offset="0" stop-color="${BLACK}"/><stop offset="0.3" stop-color="${BLACK}"/>
<stop offset="0.6" stop-color="${BLACK}" stop-opacity="0.6"/><stop offset="0.85" stop-color="${BLACK}" stop-opacity="0"/>
</linearGradient>
<linearGradient id="bottom" x1="0" y1="1" x2="0" y2="0">
<stop offset="0" stop-color="${BLACK}" stop-opacity="0.85"/><stop offset="0.45" stop-color="${BLACK}" stop-opacity="0"/>
</linearGradient>
<radialGradient id="warm" gradientUnits="userSpaceOnUse" cx="${dot.x}" cy="${dot.y}" r="190">
<stop offset="0" stop-color="#3A2410"/><stop offset="1" stop-color="#3A2410" stop-opacity="0"/>
</radialGradient>
<radialGradient id="glow"><stop offset="0" stop-color="${AMBER}" stop-opacity=".7"/><stop offset="1" stop-color="${AMBER}" stop-opacity="0"/></radialGradient>
</defs>
<rect width="100%" height="100%" fill="url(#left)"/>
<rect width="100%" height="100%" fill="url(#bottom)"/>
<rect width="100%" height="100%" fill="url(#warm)" opacity="0.7"/>
<circle cx="${dot.x}" cy="${dot.y}" r="${150 * s}" fill="url(#glow)"/>
<circle cx="${dot.x}" cy="${dot.y}" r="${58 * s}" fill="${AMBER}"/>
${arc(106, 1)}
${arc(170, 0.6)}
</svg>`,
  );
}

export async function drawBanner(root: string): Promise<Buffer> {
  const cards = await Promise.all(CARDS.map((entry) => card(root, entry)));
  return sharp({
    create: { ...BANNER, channels: 4, background: BLACK },
  })
    .composite([...cards, { input: overlay(), left: 0, top: 0 }])
    .removeAlpha()
    .png({ compressionLevel: 9 })
    .toBuffer();
}

export async function writeBrand(root: string): Promise<string[]> {
  const written: string[] = [];
  const banner = join(root, 'brand/banner.png');
  writeFileSync(banner, await drawBanner(root));
  written.push(banner);
  mkdirSync(join(root, 'brand/icons'), { recursive: true });
  for (const category of Object.keys(ICONS) as Category[]) {
    const file = join(root, 'brand/icons', `${category}.svg`);
    writeFileSync(file, iconFile(category));
    written.push(file);
  }
  return written;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const file of await writeBrand(process.cwd()))
    console.log(`Wrote ${file}`);
}
