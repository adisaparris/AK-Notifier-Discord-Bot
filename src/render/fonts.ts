import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import opentype from 'opentype.js';

// Fonts come from the @fontsource packages as static WOFF files (Satori draws
// variable fonts at their default weight only). Each package splits a family
// into subsets by Unicode range: latin, latin-ext, and for CJK fonts about a
// hundred numbered slices. Every file is registered under its own family name,
// because Satori silently falls back to another font when several files share
// one name (PLAN.md section 6, rules 3 and 4).

export type Family =
  | 'Barlow'
  | 'Barlow Condensed'
  | 'Chakra Petch'
  | 'Hanken Grotesk'
  | 'Dela Gothic One'
  | 'Noto Sans JP'
  | 'Noto Sans KR'
  | 'Noto Sans SC';

const PACKAGES: Record<Family, { id: string; weights: number[] }> = {
  Barlow: { id: 'barlow', weights: [500, 600] },
  'Barlow Condensed': { id: 'barlow-condensed', weights: [600, 700] },
  'Chakra Petch': { id: 'chakra-petch', weights: [600, 700] },
  'Hanken Grotesk': { id: 'hanken-grotesk', weights: [500, 600, 700] },
  'Dela Gothic One': { id: 'dela-gothic-one', weights: [400] },
  'Noto Sans JP': { id: 'noto-sans-jp', weights: [500, 700] },
  'Noto Sans KR': { id: 'noto-sans-kr', weights: [500, 700] },
  'Noto Sans SC': { id: 'noto-sans-sc', weights: [500, 700] },
};

/** The weights bundled for each family, for the Docker image's font pruning. */
export const BUNDLED_WEIGHTS = Object.fromEntries(
  Object.values(PACKAGES).map(({ id, weights }) => [id, weights]),
);

/** One font file: a family's subset at one weight. */
export interface FontFile {
  /** Unique family name for Satori: "Barlow Condensed latin". */
  name: string;
  family: Family;
  subset: string;
  weight: number;
  data: Buffer;
  font: opentype.Font;
}

interface Subset {
  name: string;
  ranges: [number, number][];
}

const require = createRequire(import.meta.url);
const subsetCache = new Map<Family, Subset[]>();
const fileCache = new Map<string, FontFile>();

function packageDir(family: Family): string {
  const { id } = PACKAGES[family];
  return dirname(require.resolve(`@fontsource/${id}/package.json`));
}

function subsets(family: Family): Subset[] {
  const cached = subsetCache.get(family);
  if (cached) return cached;
  const map = JSON.parse(
    readFileSync(join(packageDir(family), 'unicode.json'), 'utf8'),
  ) as Record<string, string>;
  const list = Object.entries(map).map(([key, value]) => ({
    // "[12]" is slice 12, as in the file names.
    name: key.replace(/^\[(\d+)\]$/, '$1'),
    ranges: value.split(',').map((part): [number, number] => {
      const [start, end] = part.trim().replace(/^U\+/i, '').split('-');
      const from = Number.parseInt(start ?? '', 16);
      return [from, end ? Number.parseInt(end, 16) : from];
    }),
  }));
  subsetCache.set(family, list);
  return list;
}

function covers(subset: Subset, codePoint: number): boolean {
  return subset.ranges.some(
    ([from, to]) => codePoint >= from && codePoint <= to,
  );
}

/** The bundled weight closest to the one asked for, as CSS would pick it. */
export function closestWeight(family: Family, weight: number): number {
  const weights = PACKAGES[family].weights;
  return weights.reduce((best, candidate) =>
    Math.abs(candidate - weight) < Math.abs(best - weight) ? candidate : best,
  );
}

function loadFile(family: Family, subset: string, weight: number): FontFile {
  const key = `${family}|${subset}|${weight}`;
  const cached = fileCache.get(key);
  if (cached) return cached;
  const { id } = PACKAGES[family];
  const data = readFileSync(
    join(packageDir(family), 'files', `${id}-${subset}-${weight}-normal.woff`),
  );
  const font = opentype.parse(
    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
  );
  const file: FontFile = {
    name: `${family} ${subset}`,
    family,
    subset,
    weight,
    data,
    font,
  };
  fileCache.set(key, file);
  return file;
}

/**
 * The files of one family that a text needs, at the bundled weight nearest
 * to `weight`, in the package's own order: latin first.
 */
export function familyFiles(
  family: Family,
  weight: number,
  text: string,
): FontFile[] {
  const actual = closestWeight(family, weight);
  const codePoints = new Set<number>();
  for (const char of text) codePoints.add(char.codePointAt(0) ?? 0);
  return subsets(family)
    .filter(
      (subset) =>
        subset.name === 'latin' ||
        [...codePoints].some((point) => covers(subset, point)),
    )
    .map((subset) => loadFile(family, subset.name, actual));
}

const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힯]/u;
const KANA = /[぀-ヿㇰ-ㇿｦ-ﾟ]/u;
const HAN = /[㐀-鿿豈-﫿\u{20000}-\u{3134f}]/u;

/**
 * The CJK fonts to fall back on for a text, best first: Korean when it has
 * Hangul, Japanese when it has kana, and Simplified Chinese for Chinese
 * characters on their own.
 */
export function cjkFallbacks(text: string): Family[] {
  if (!HANGUL.test(text) && !KANA.test(text) && !HAN.test(text)) return [];
  if (HANGUL.test(text))
    return ['Noto Sans KR', 'Noto Sans JP', 'Noto Sans SC'];
  if (KANA.test(text)) return ['Noto Sans JP', 'Noto Sans SC', 'Noto Sans KR'];
  return ['Noto Sans SC', 'Noto Sans JP', 'Noto Sans KR'];
}

/** A run of text in one style, for choosing fonts. */
export interface TextStyle {
  family: Family;
  weight: number;
}

/**
 * The font files a piece of text is drawn with, in fallback order: the
 * family's own subsets, then CJK fonts if the text needs them.
 */
export function stackFor(style: TextStyle, text: string): FontFile[] {
  return [
    ...familyFiles(style.family, style.weight, text),
    ...cjkFallbacks(text).flatMap((family) =>
      familyFiles(family, style.weight, text),
    ),
  ];
}

/** CSS font-family value for a stack. */
export function cssFamily(files: readonly FontFile[]): string {
  return [...new Set(files.map((file) => `'${file.name}'`)), 'sans-serif'].join(
    ', ',
  );
}

/** Whether a font has a glyph for every code point of a grapheme. */
export function hasGlyphs(font: opentype.Font, grapheme: string): boolean {
  for (const char of grapheme) {
    const point = char.codePointAt(0) ?? 0;
    // Joiners and variation selectors draw nothing on their own.
    if (point === 0x200d || (point >= 0xfe00 && point <= 0xfe0f)) continue;
    if (font.charToGlyphIndex(char) === 0) return false;
  }
  return true;
}
