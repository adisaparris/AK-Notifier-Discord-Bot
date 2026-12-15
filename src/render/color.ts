// Colour maths for the cards: OKLCH (to change lightness without shifting
// hue), WCAG contrast, and picking colours out of artwork.

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface Oklch {
  l: number;
  c: number;
  h: number;
}

export function parseHex(hex: string): Rgb {
  const value = hex.replace('#', '');
  const full =
    value.length === 3
      ? [...value].map((char) => char + char).join('')
      : value.slice(0, 6);
  const number = Number.parseInt(full, 16);
  return { r: (number >> 16) & 255, g: (number >> 8) & 255, b: number & 255 };
}

export function toHex({ r, g, b }: Rgb): string {
  const part = (value: number) =>
    Math.round(Math.min(255, Math.max(0, value)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${part(r)}${part(g)}${part(b)}`;
}

function toLinear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function fromLinear(value: number): number {
  const clamped = Math.min(1, Math.max(0, value));
  return (
    255 *
    (clamped <= 0.0031308
      ? clamped * 12.92
      : 1.055 * clamped ** (1 / 2.4) - 0.055)
  );
}

export function toOklch({ r, g, b }: Rgb): Oklch {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(
    0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb,
  );
  const m = Math.cbrt(
    0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb,
  );
  const s = Math.cbrt(
    0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb,
  );
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const hue = (Math.atan2(B, A) * 180) / Math.PI;
  return { l: L, c: Math.hypot(A, B), h: hue < 0 ? hue + 360 : hue };
}

function oklchToLinear({ l: L, c, h }: Oklch): [number, number, number] {
  const A = c * Math.cos((h * Math.PI) / 180);
  const B = c * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function inGamut(color: Oklch): boolean {
  return oklchToLinear(color).every(
    (value) => value >= -0.0001 && value <= 1.0001,
  );
}

/** Converts to sRGB, lowering chroma until the colour exists in sRGB. */
export function fromOklch(color: Oklch): Rgb {
  let fitted = color;
  if (!inGamut(fitted)) {
    let low = 0;
    let high = color.c;
    for (let i = 0; i < 24; i++) {
      const mid = (low + high) / 2;
      if (inGamut({ ...color, c: mid })) low = mid;
      else high = mid;
    }
    fitted = { ...color, c: low };
  }
  const [r, g, b] = oklchToLinear(fitted);
  return { r: fromLinear(r), g: fromLinear(g), b: fromLinear(b) };
}

export function luminance({ r, g, b }: Rgb): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG contrast ratio, from 1 to 21. */
export function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

/**
 * Lightens (on a dark background) or darkens (on a light one) until the
 * colour reaches the contrast asked for: 4.5:1 for text, 3:1 for shapes.
 */
export function ensureContrast(
  color: Rgb,
  background: Rgb,
  minimum: number,
): Rgb {
  if (contrast(color, background) >= minimum) return color;
  const lch = toOklch(color);
  const lighten = luminance(background) < 0.18;
  for (let step = 1; step <= 100; step++) {
    const l = lighten
      ? lch.l + ((1 - lch.l) * step) / 100
      : lch.l - (lch.l * step) / 100;
    const candidate = fromOklch({ ...lch, l });
    if (contrast(candidate, background) >= minimum) return candidate;
  }
  return lighten ? { r: 255, g: 255, b: 255 } : { r: 0, g: 0, b: 0 };
}

/** Mixes two colours in OKLab; t = 0 gives a, t = 1 gives b. */
export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  const x = toOklch(a);
  const y = toOklch(b);
  const ax = x.c * Math.cos((x.h * Math.PI) / 180);
  const ay = x.c * Math.sin((x.h * Math.PI) / 180);
  const bx = y.c * Math.cos((y.h * Math.PI) / 180);
  const by = y.c * Math.sin((y.h * Math.PI) / 180);
  const A = ax + (bx - ax) * t;
  const B = ay + (by - ay) * t;
  const hue = (Math.atan2(B, A) * 180) / Math.PI;
  return fromOklch({
    l: x.l + (y.l - x.l) * t,
    c: Math.hypot(A, B),
    h: hue < 0 ? hue + 360 : hue,
  });
}

/** Pixels as packed RGB or RGBA bytes, as sharp's raw output gives them. */
export interface Pixels {
  data: Uint8Array;
  channels: number;
}

/**
 * The artwork's most striking colour: the hue with the most saturated area,
 * averaged in OKLab. Undefined for black-and-white art.
 */
export function vividColor(pixels: Pixels): Oklch | undefined {
  const bins = Array.from({ length: 24 }, () => ({
    weight: 0,
    a: 0,
    b: 0,
    l: 0,
  }));
  for (let i = 0; i + 2 < pixels.data.length; i += pixels.channels) {
    const color = toOklch({
      r: pixels.data[i] ?? 0,
      g: pixels.data[i + 1] ?? 0,
      b: pixels.data[i + 2] ?? 0,
    });
    if (color.c < 0.04 || color.l < 0.25) continue;
    // Bright, saturated pixels count most.
    const weight = color.c * color.c * color.l;
    const bin = bins[Math.floor(color.h / 15) % 24];
    if (!bin) continue;
    bin.weight += weight;
    bin.l += color.l * weight;
    bin.a += color.c * Math.cos((color.h * Math.PI) / 180) * weight;
    bin.b += color.c * Math.sin((color.h * Math.PI) / 180) * weight;
  }
  // Neighbouring hues belong together: score each bin with its neighbours.
  let bestIndex = -1;
  let bestScore = 0;
  bins.forEach((_, index) => {
    const score =
      (bins[(index + 23) % 24]?.weight ?? 0) / 2 +
      (bins[index]?.weight ?? 0) +
      (bins[(index + 1) % 24]?.weight ?? 0) / 2;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  });
  const best = bins[bestIndex];
  if (!best || best.weight === 0) return undefined;
  const hue = (Math.atan2(best.b, best.a) * 180) / Math.PI;
  return {
    l: best.l / best.weight,
    c: Math.hypot(best.a, best.b) / best.weight,
    h: hue < 0 ? hue + 360 : hue,
  };
}

/** The artwork's main colour: the average of its most common hue, any brightness. */
export function mainColor(pixels: Pixels): Oklch {
  const bins = Array.from({ length: 24 }, () => ({ n: 0, l: 0, a: 0, b: 0 }));
  let grey = { n: 0, l: 0 };
  for (let i = 0; i + 2 < pixels.data.length; i += pixels.channels) {
    const color = toOklch({
      r: pixels.data[i] ?? 0,
      g: pixels.data[i + 1] ?? 0,
      b: pixels.data[i + 2] ?? 0,
    });
    if (color.c < 0.02) {
      grey = { n: grey.n + 1, l: grey.l + color.l };
      continue;
    }
    const bin = bins[Math.floor(color.h / 15) % 24];
    if (!bin) continue;
    bin.n += 1;
    bin.l += color.l;
    bin.a += color.c * Math.cos((color.h * Math.PI) / 180);
    bin.b += color.c * Math.sin((color.h * Math.PI) / 180);
  }
  const best = bins.reduce((a, b) => (b.n > a.n ? b : a));
  if (best.n === 0 || grey.n > best.n * 3) {
    return { l: grey.n ? grey.l / grey.n : 0.5, c: 0, h: 0 };
  }
  const hue = (Math.atan2(best.b, best.a) * 180) / Math.PI;
  return {
    l: best.l / best.n,
    c: Math.hypot(best.a, best.b) / best.n,
    h: hue < 0 ? hue + 360 : hue,
  };
}
