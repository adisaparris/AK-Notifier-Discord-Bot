import { createHash } from 'node:crypto';
import sharp, { type Sharp } from 'sharp';
import type { Oklch, Pixels } from './color.js';
import { mainColor, vividColor } from './color.js';

// Everything done to artwork happens here, in sharp: cropping, blurring,
// tinting, halftones, rounded corners, clipping and rotation. Satori never sees
// a photo (PLAN.md section 6: with artwork inside Satori, a card took up to a
// minute; this way it takes well under a second). Results are cached per
// artwork and operation.

/** A processed piece of artwork, ready to place on the card. */
export interface Placed {
  png: Buffer;
  left: number;
  top: number;
}

export interface ArtInfo {
  width: number;
  height: number;
  vivid: Oklch | undefined;
  main: Oklch;
  /** Average lightness, 0 to 1. */
  lightness: number;
}

const CACHE_LIMIT_BYTES = 96 * 1024 * 1024;
const cache = new Map<string, Buffer>();
let cacheBytes = 0;

function remember(key: string, value: Buffer): Buffer {
  cache.set(key, value);
  cacheBytes += value.length;
  for (const [oldKey, oldValue] of cache) {
    if (cacheBytes <= CACHE_LIMIT_BYTES) break;
    cache.delete(oldKey);
    cacheBytes -= oldValue.length;
  }
  return value;
}

async function cached(
  key: string,
  make: () => Promise<Buffer>,
): Promise<Buffer> {
  const hit = cache.get(key);
  if (hit) {
    // Most recently used goes to the end.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  return remember(key, await make());
}

export function artKey(source: Buffer): string {
  return createHash('sha256').update(source).digest('hex').slice(0, 24);
}

const infoCache = new Map<string, ArtInfo>();

/** Size and colours of a piece of artwork. */
export async function artInfo(source: Buffer): Promise<ArtInfo> {
  const key = artKey(source);
  const hit = infoCache.get(key);
  if (hit) return hit;
  const image = sharp(source, { failOn: 'none' }).rotate();
  const meta = await image.metadata();
  const { data, info } = await image
    .clone()
    .removeAlpha()
    .toColourspace('srgb')
    .resize(96, 96, { fit: 'inside' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixels: Pixels = { data, channels: info.channels };
  let total = 0;
  for (let i = 0; i + 2 < data.length; i += info.channels) {
    total +=
      ((data[i] ?? 0) * 0.2126 +
        (data[i + 1] ?? 0) * 0.7152 +
        (data[i + 2] ?? 0) * 0.0722) /
      255;
  }
  const width = meta.autoOrient?.width ?? meta.width ?? info.width;
  const height = meta.autoOrient?.height ?? meta.height ?? info.height;
  const result: ArtInfo = {
    width,
    height,
    vivid: vividColor(pixels),
    main: mainColor(pixels),
    lightness: total / (data.length / info.channels),
  };
  infoCache.set(key, result);
  if (infoCache.size > 200) {
    const first = infoCache.keys().next().value;
    if (first !== undefined) infoCache.delete(first);
  }
  return result;
}

/** Scales to cover the box and crops, like CSS object-fit: cover. */
export async function coverCrop(
  source: Buffer,
  width: number,
  height: number,
  position: { x: number; y: number } = { x: 0.5, y: 0.5 },
): Promise<Sharp> {
  const info = await artInfo(source);
  const scale = Math.max(width / info.width, height / info.height);
  const scaledWidth = Math.max(width, Math.round(info.width * scale));
  const scaledHeight = Math.max(height, Math.round(info.height * scale));
  const resized = await sharp(source, { failOn: 'none' })
    .rotate()
    .toColourspace('srgb')
    .resize(scaledWidth, scaledHeight, { fit: 'fill', kernel: 'lanczos3' })
    .toBuffer();
  return sharp(resized).extract({
    left: Math.round((scaledWidth - width) * position.x),
    top: Math.round((scaledHeight - height) * position.y),
    width,
    height,
  });
}

function roundedMask(width: number, height: number, radius: number): Buffer {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`,
  );
}

export interface PhotoOptions {
  left: number;
  top: number;
  width: number;
  height: number;
  position?: { x: number; y: number };
  radius?: number;
  /**
   * 'contain' never crops: the picture is scaled to fit inside the box and
   * centred in it, as Spotify's rules require for podcast covers.
   */
  fit?: 'cover' | 'contain';
}

/** Artwork cropped to a box, optionally with rounded corners. */
export async function photo(
  source: Buffer,
  options: PhotoOptions,
): Promise<Placed> {
  if (options.fit === 'contain') {
    const info = await artInfo(source);
    const scale = Math.min(
      options.width / info.width,
      options.height / info.height,
    );
    const width = Math.round(info.width * scale);
    const height = Math.round(info.height * scale);
    const inner = await photo(source, {
      ...options,
      width,
      height,
      fit: 'cover',
    });
    return {
      png: inner.png,
      left: options.left + Math.round((options.width - width) / 2),
      top: options.top + Math.round((options.height - height) / 2),
    };
  }
  const { width, height, radius = 0 } = options;
  const position = options.position ?? { x: 0.5, y: 0.5 };
  const key = `photo:${artKey(source)}:${width}x${height}:${position.x},${position.y}:${radius}`;
  const png = await cached(key, async () => {
    const image = (
      await coverCrop(source, width, height, position)
    ).ensureAlpha();
    if (radius > 0) {
      image.composite([
        { input: roundedMask(width, height, radius), blend: 'dest-in' },
      ]);
    }
    return image.png().toBuffer();
  });
  return { png, left: options.left, top: options.top };
}

/**
 * A blurred, dimmed copy of the artwork for a background, like CSS
 * filter: blur() saturate() with opacity. Placed partly off the card.
 */
export async function blurredBackdrop(
  source: Buffer,
  options: {
    left: number;
    top: number;
    width: number;
    height: number;
    blur: number;
    saturation: number;
    opacity: number;
    canvas: { width: number; height: number };
  },
): Promise<Placed> {
  const { left, top, width, height, blur, saturation, opacity, canvas } =
    options;
  // A heavy blur looks the same at a quarter of the size, and is far cheaper.
  const factor = 4;
  const smallWidth = Math.round(width / factor);
  const smallHeight = Math.round(height / factor);
  // Transparent margins, so the edges fade out as they do in a browser.
  const pad = Math.ceil((blur * 3) / factor);
  // Where the blurred picture's top-left corner lands on the card.
  const originX = left - pad * factor;
  const originY = top - pad * factor;
  const bigWidth = (smallWidth + pad * 2) * factor;
  const bigHeight = (smallHeight + pad * 2) * factor;
  const x0 = Math.max(0, originX);
  const y0 = Math.max(0, originY);
  const x1 = Math.min(canvas.width, originX + bigWidth);
  const y1 = Math.min(canvas.height, originY + bigHeight);
  const key = `blur:${artKey(source)}:${left},${top},${width}x${height}:${blur}:${saturation}:${opacity}:${canvas.width}x${canvas.height}`;
  const png = await cached(key, async () => {
    const small = await (
      await coverCrop(source, smallWidth, smallHeight)
    )
      .modulate({ saturation })
      .ensureAlpha()
      .png()
      .toBuffer();
    const blurred = await sharp(small)
      .extend({
        top: pad,
        bottom: pad,
        left: pad,
        right: pad,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .blur(blur / factor)
      .png()
      .toBuffer();
    return sharp(blurred)
      .resize(bigWidth, bigHeight, { fit: 'fill' })
      .extract({
        left: x0 - originX,
        top: y0 - originY,
        width: x1 - x0,
        height: y1 - y0,
      })
      .ensureAlpha()
      .linear([1, 1, 1, opacity], [0, 0, 0, 0])
      .png()
      .toBuffer();
  });
  return { png, left: x0, top: y0 };
}

// Neon: each pixel recoloured by its brightness, from deep purple through
// magenta to pale cyan. Ported from design/art-effects.py.
const NEON_STOPS: [number, string][] = [
  [0, '#0B0520'],
  [0.1, '#1B0B45'],
  [0.22, '#4A1590'],
  [0.4, '#C2209F'],
  [0.62, '#FF5FC4'],
  [0.82, '#9BE9FF'],
  [1, '#F1FDFF'],
];

const NEON_LUT = (() => {
  const stops = NEON_STOPS.map(([at, hex]) => {
    const value = Number.parseInt(hex.slice(1), 16);
    return { at, rgb: [(value >> 16) & 255, (value >> 8) & 255, value & 255] };
  });
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const light = i / 255;
    const upper = stops.findIndex((stop) => stop.at >= light);
    const b = stops[Math.max(0, upper)] ?? stops[0];
    const a = stops[Math.max(0, upper - 1)] ?? b;
    const t = a && b && b.at > a.at ? (light - a.at) / (b.at - a.at) : 0;
    for (let k = 0; k < 3; k++) {
      lut[i * 3 + k] = Math.trunc(
        (a?.rgb[k] ?? 0) + ((b?.rgb[k] ?? 0) - (a?.rgb[k] ?? 0)) * t,
      );
    }
  }
  return lut;
})();

/** The Neon tint, applied to artwork already cropped to its box. */
export async function neonTint(image: Sharp): Promise<Sharp> {
  const { data, info } = await image
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(info.width * info.height * 3);
  for (let p = 0, o = 0; p < data.length; p += info.channels, o += 3) {
    const light = Math.min(
      1,
      (((data[p] ?? 0) * 0.3 +
        (data[p + 1] ?? 0) * 0.59 +
        (data[p + 2] ?? 0) * 0.11) /
        255) *
        1.18,
    );
    const index = Math.round(light * 255) * 3;
    out[o] = NEON_LUT[index] ?? 0;
    out[o + 1] = NEON_LUT[index + 1] ?? 0;
    out[o + 2] = NEON_LUT[index + 2] ?? 0;
  }
  return sharp(out, {
    raw: { width: info.width, height: info.height, channels: 3 },
  });
}

/**
 * The 2nd and 98th percentile of a greyscale image's values, 0 to 1. Very
 * light or very dark artwork has them close together.
 */
export function tonalRange(data: Uint8Array): [number, number] {
  const counts = new Uint32Array(256);
  for (const value of data) counts[value] = (counts[value] ?? 0) + 1;
  const percentile = (share: number) => {
    const target = data.length * share;
    let seen = 0;
    for (let value = 0; value < 256; value++) {
      seen += counts[value] ?? 0;
      if (seen >= target) return value / 255;
    }
    return 1;
  };
  return [percentile(0.02), percentile(0.98)];
}

/** Artwork whose tones span less than this is stretched before halftoning. */
const NARROW_RANGE = 0.6;
/** The range stretched artwork is given. */
const STRETCH_WIDTH = 0.45;

/**
 * Manga: black ink dots on a 45 degree grid, near-white left white and
 * near-black left black. Ported from design/art-effects.py. `spacing` is in
 * pixels of a 1600 px wide image, so the dots keep their size on the card.
 * Very light or very dark artwork would come out all white or all black, so
 * its tones are first stretched; artwork with a normal range, like the
 * approved sample's, is left as it is.
 */
export async function halftone(
  image: Sharp,
  width: number,
  height: number,
  spacing = 11,
): Promise<Sharp> {
  const scale = 2;
  const W = width * scale;
  const H = height * scale;
  const { data } = await image
    .greyscale()
    .resize(W, H, { fit: 'fill', kernel: 'lanczos3' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pitch = (spacing * scale * width) / 1600;
  const c = Math.cos(Math.PI / 4);
  const [low, high] = tonalRange(data);
  const span = high - low;
  // A flat image (one colour) has nothing to stretch.
  const stretch = span < NARROW_RANGE && span > 0.015;
  // Stretched into a window that keeps the art's overall lightness: light
  // art stays mostly white, dark art mostly black, and its shapes show.
  const from = 0.06 + ((low + high) / 2) * 0.3;
  const out = Buffer.alloc(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const value = (data[i] ?? 0) / 255;
      const raw = stretch
        ? from + Math.min(1, Math.max(0, (value - low) / span)) * STRETCH_WIDTH
        : value;
      const g = Math.min(1, Math.max(0, (raw - 0.06) / 0.64)) ** 0.72;
      let ink: number;
      if (g > 0.8) ink = 1;
      else if (g < 0.1) ink = 0;
      else {
        const u = ((x + y) * c) / pitch;
        const v = ((y - x) * c) / pitch;
        const dist = Math.hypot(u - Math.round(u), v - Math.round(v));
        const radius = Math.sqrt(1 - g) * 0.74;
        ink = Math.min(1, Math.max(0, ((dist - radius) * pitch) / 2.2 + 0.5));
      }
      out[i] = Math.trunc(ink * 245 + 10);
    }
  }
  const big = await sharp(out, { raw: { width: W, height: H, channels: 1 } })
    .png()
    .toBuffer();
  return sharp(big).resize(width, height, { kernel: 'lanczos3' });
}

/** Full-bleed artwork with the Neon tint. */
export async function neonPhoto(
  source: Buffer,
  options: PhotoOptions,
): Promise<Placed> {
  const { width, height } = options;
  const key = `neon:${artKey(source)}:${width}x${height}`;
  const png = await cached(key, async () =>
    (await neonTint(await coverCrop(source, width, height))).png().toBuffer(),
  );
  return { png, left: options.left, top: options.top };
}

/**
 * Halftone artwork clipped to a polygon on a canvas-sized layer, as the Manga
 * Backdrop's slanted panel does.
 */
export async function mangaPanel(
  source: Buffer,
  options: {
    canvas: { width: number; height: number };
    art: { left: number; top: number; width: number; height: number };
    polygon: [number, number][];
  },
): Promise<Placed> {
  const { canvas, art, polygon } = options;
  const key = `manga-panel:${artKey(source)}:${JSON.stringify(options)}`;
  const png = await cached(key, async () => {
    const dots = await (
      await halftone(
        await coverCrop(source, art.width, art.height),
        art.width,
        art.height,
      )
    )
      .toColourspace('srgb')
      .ensureAlpha()
      .png()
      .toBuffer();
    const points = polygon.map(([x, y]) => `${x},${y}`).join(' ');
    const mask = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas.width}" height="${canvas.height}"><polygon points="${points}" fill="#fff"/></svg>`,
    );
    return sharp({
      create: {
        width: canvas.width,
        height: canvas.height,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        { input: dots, left: art.left, top: art.top },
        { input: mask, blend: 'dest-in' },
      ])
      .png()
      .toBuffer();
  });
  return { png, left: 0, top: 0 };
}

/**
 * A picture in a solid border, turned by a few degrees, as the Manga Screen
 * thumbnail is. The box is the unturned outer box, as in CSS.
 */
export async function framedTilted(
  source: Buffer,
  options: {
    left: number;
    top: number;
    width: number;
    height: number;
    border: number;
    color: string;
    degrees: number;
  },
): Promise<Placed> {
  const { left, top, width, height, border, color, degrees } = options;
  const key = `tilted:${artKey(source)}:${JSON.stringify(options)}`;
  const png = await cached(key, async () => {
    // Drawn at twice the size and scaled down, for smooth turned edges.
    const s = 2;
    const framed = await (
      await coverCrop(
        source,
        (width - border * 2) * s,
        (height - border * 2) * s,
      )
    )
      .extend({
        top: border * s,
        bottom: border * s,
        left: border * s,
        right: border * s,
        background: color,
      })
      .ensureAlpha()
      .png()
      .toBuffer();
    // A separate step: sharp turns an image before extending it, whatever
    // order the calls are in.
    const inner = await sharp(framed)
      .rotate(degrees, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    const meta = await sharp(inner).metadata();
    return sharp(inner)
      .resize(
        Math.round((meta.width ?? width * s) / s),
        Math.round((meta.height ?? height * s) / s),
        { kernel: 'lanczos3' },
      )
      .png()
      .toBuffer();
  });
  const meta = await sharp(png).metadata();
  // CSS turns around the centre of the box.
  return {
    png,
    left: Math.round(left + width / 2 - (meta.width ?? width) / 2),
    top: Math.round(top + height / 2 - (meta.height ?? height) / 2),
  };
}

/** Film grain tiled across the card at an opacity, as a layer. */
export async function grainLayer(
  grain: Buffer,
  width: number,
  height: number,
  opacity: number,
  tile = 256,
): Promise<Placed> {
  const key = `grain:${artKey(grain)}:${width}x${height}:${opacity}:${tile}`;
  const png = await cached(key, async () => {
    const piece = await sharp(grain)
      .resize(tile, tile)
      .ensureAlpha()
      .linear([1, 1, 1, opacity], [0, 0, 0, 0])
      .png()
      .toBuffer();
    return sharp({
      create: {
        width,
        height,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([{ input: piece, tile: true, left: 0, top: 0 }])
      .png()
      .toBuffer();
  });
  return { png, left: 0, top: 0 };
}
