import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import type { FontFile } from './fonts.js';

// Shapes, gradients and text are drawn by Satori (to SVG) and resvg (to a
// transparent PNG). Photos and grain never go through here: sharp places them
// (PLAN.md section 6, "How to render").

export type Style = Record<string, string | number>;

/** A Satori element, built without React. */
export interface Node {
  type: string;
  props: {
    style?: Style;
    children?: Child | Child[];
    [key: string]: unknown;
  };
}
export type Child = Node | string | null | undefined | false;

/**
 * Builds an element. Satori needs display: flex on every element with
 * children (PLAN.md section 6, rule 5), so it is added here once.
 */
export function h(type: string, style: Style, ...children: Child[]): Node {
  const kept = children.filter(
    (child): child is Node | string =>
      child !== null && child !== undefined && child !== false && child !== '',
  );
  const withFlex =
    kept.length > 0 && type !== 'svg' && style.display === undefined
      ? { display: 'flex', ...style }
      : style;
  return {
    type,
    props: {
      style: withFlex,
      ...(kept.length > 0 ? { children: kept } : {}),
    },
  };
}

/** An element with extra attributes, such as an inline SVG. */
export function el(
  type: string,
  attributes: Record<string, unknown>,
  ...children: Child[]
): Node {
  const kept = children.filter(
    (child): child is Node | string =>
      child !== null && child !== undefined && child !== false && child !== '',
  );
  return {
    type,
    props: { ...attributes, ...(kept.length > 0 ? { children: kept } : {}) },
  };
}

const require = createRequire(import.meta.url);
const twemojiDir = dirname(require.resolve('@twemoji/svg/package.json'));
const emojiCache = new Map<string, string | undefined>();

/** Twemoji's file name for an emoji: its code points in hex. */
function emojiFile(grapheme: string, keepVariation: boolean): string {
  return [...grapheme]
    .map((char) => char.codePointAt(0) ?? 0)
    .filter((point) => keepVariation || point !== 0xfe0f)
    .map((point) => point.toString(16))
    .join('-');
}

/** An emoji as an SVG data URI, or undefined if Twemoji has no picture for it. */
export function emojiImage(grapheme: string): string | undefined {
  if (emojiCache.has(grapheme)) return emojiCache.get(grapheme);
  let image: string | undefined;
  // Twemoji names keep U+FE0F only inside sequences joined with U+200D.
  for (const name of new Set([
    emojiFile(grapheme, grapheme.includes('‍')),
    emojiFile(grapheme, false),
    emojiFile(grapheme, true),
  ])) {
    try {
      const svg = readFileSync(join(twemojiDir, `${name}.svg`));
      image = `data:image/svg+xml;base64,${svg.toString('base64')}`;
      break;
    } catch {
      // Try the next spelling.
    }
  }
  emojiCache.set(grapheme, image);
  return image;
}

/** Renders a Satori tree to a transparent PNG of the given size. */
export async function renderVector(
  node: Node,
  width: number,
  height: number,
  fonts: readonly FontFile[],
): Promise<Buffer> {
  const unique = new Map(fonts.map((file) => [file.name + file.weight, file]));
  // Satori takes plain element objects; its types say ReactNode, which with
  // React's types installed (for the dashboard) no longer matches Node.
  const svg = await satori(node as unknown as Parameters<typeof satori>[0], {
    width,
    height,
    fonts: [...unique.values()].map((file) => ({
      name: file.name,
      data: file.data,
      weight: file.weight as 400,
      style: 'normal' as const,
    })),
    loadAdditionalAsset: (code, segment) =>
      Promise.resolve(
        code === 'emoji' ? (emojiImage(segment) ?? '') : ([] as never[]),
      ),
  });
  return new Resvg(svg, {
    fitTo: { mode: 'original' },
    font: { loadSystemFonts: false },
  })
    .render()
    .asPng();
}
