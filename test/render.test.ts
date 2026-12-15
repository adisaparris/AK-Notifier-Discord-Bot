import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import opentype from 'opentype.js';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { tonalRange } from '../src/render/art.js';
import type { Card } from '../src/render/card.js';
import { LIST_ROWS, sceneFor } from '../src/render/card.js';
import { contrast, parseHex } from '../src/render/color.js';
import { compareImages } from '../src/render/compare.js';
import { familyFiles, woffToSfnt } from '../src/render/fonts.js';
import { drawLayers, prepare, renderCard } from '../src/render/index.js';
import {
  approvedSamples,
  designSamples,
  edgeSamples,
  JAPANESE_TITLE,
  loadSampleArt,
  LONG_TITLE,
  type SampleCard,
} from '../src/render/samples.js';
import {
  LOGO_GAP,
  LOGO_PHONE_WIDTH,
  LOGO_SMALLEST_WIDTH,
  logoSpot,
} from '../src/render/spotify.js';
import { accentFor } from '../src/render/styles/cinematic.js';
import { breakPieces, fitTitle, titleLineHeight } from '../src/render/text.js';
import { THEME_IDS, type Layout } from '../src/render/themes.js';
import type { Child } from '../src/render/vector.js';

// Rendering is slow next to the rest of the tests: a card takes 0.1 to 0.7 s.
const SLOW = 120_000;

const art = loadSampleArt();
const DESIGN = join(import.meta.dirname, '..', 'design', 'cards');

/** Every sample the gallery draws, by name. */
function allSamples(): Record<string, SampleCard> {
  const samples: Record<string, SampleCard> = {
    ...approvedSamples(art),
    ...designSamples(art),
  };
  const layouts: Layout[] = ['backdrop', 'screen', 'cover', 'plain', 'list'];
  for (const layout of layouts)
    for (const [name, card] of Object.entries(edgeSamples(art, layout)))
      samples[`${layout}-${name}`] = card;
  return samples;
}

/** Each run of text in a drawn tree, with the font size it is drawn at. */
function texts(
  node: Child | Child[],
  size: unknown,
  out: { size: unknown; text: string }[],
) {
  if (Array.isArray(node)) {
    for (const child of node) texts(child, size, out);
  } else if (typeof node === 'string') {
    if (node.trim()) out.push({ size, text: node });
  } else if (node) {
    texts(node.props.children, node.props.style?.fontSize ?? size, out);
  }
  return out;
}

async function drawnTexts(card: Card) {
  const drawn = await drawLayers(await prepare(card));
  const out: { size: unknown; text: string }[] = [];
  for (const layer of drawn.layers)
    if (layer.kind === 'text') texts(layer.node, undefined, out);
  return out;
}

describe('the approved cards', () => {
  it(
    'match design/cards in every theme',
    async () => {
      const samples = approvedSamples(art);
      const scores: Record<string, string> = {};
      for (const theme of THEME_IDS) {
        for (const [kind, sample] of Object.entries(samples)) {
          const { png } = await renderCard({ ...sample, theme });
          const approved = readFileSync(join(DESIGN, `${theme}-${kind}.png`));
          const { mean, over40, width, height } = await compareImages(
            approved,
            png,
          );
          expect([width, height]).toEqual([1200, 630]);
          // Measured when they were matched: mean 0.85 to 3.26, and 0.07% to
          // 1.6% of pixels off by more than 40. Anti-aliasing and grain make
          // up the rest.
          if (mean >= 5 || over40 >= 0.025)
            scores[`${theme}-${kind}`] =
              `mean ${mean.toFixed(2)}, ${(over40 * 100).toFixed(2)}% off`;
        }
      }
      expect(scores).toEqual({});
    },
    SLOW,
  );
});

describe('every card', () => {
  it(
    'keeps all its text at 40 px or larger',
    async () => {
      const small: string[] = [];
      for (const theme of THEME_IDS)
        for (const [name, sample] of Object.entries(allSamples()))
          for (const { size, text } of await drawnTexts({ ...sample, theme }))
            if (typeof size !== 'number' || size < 40)
              small.push(`${theme} ${name}: "${text}" at ${String(size)}`);
      expect(small).toEqual([]);
    },
    SLOW,
  );

  it(
    'renders the hard cases in every theme',
    async () => {
      for (const theme of THEME_IDS) {
        for (const layout of ['backdrop', 'list'] as const) {
          for (const sample of Object.values(edgeSamples(art, layout))) {
            const { png, alt } = await renderCard({ ...sample, theme });
            const { width, height } = await sharp(png).metadata();
            expect([width, height]).toEqual([1200, 630]);
            expect(alt.length).toBeGreaterThan(0);
          }
        }
      }
    },
    SLOW,
  );
});

describe('the List layout', () => {
  it(
    'shows six rows and counts the rest',
    async () => {
      const digest = designSamples(art)['list-digest']!;
      const extra = edgeSamples(art, 'list').long!.items!.slice(0, 3);
      // Nine alerts in the digest, and two it did not carry.
      const items = [...digest.items!, ...extra];
      const shown = (
        await drawnTexts({ ...digest, theme: 'minimal', items, more: 2 })
      )
        .map(({ text }) => text)
        .join('\n');
      for (const item of items.slice(0, LIST_ROWS))
        expect(shown).toContain(item.title.slice(0, 12));
      expect(shown).not.toContain(LONG_TITLE.slice(0, 12));
      expect(shown).toContain('+ 5 more');
    },
    SLOW,
  );
});

describe('cards without usable art', () => {
  const episode = approvedSamples(art).episode;

  it('draw picture layouts as Plain', async () => {
    const bare: Card = { ...episode, theme: 'cinematic' };
    delete bare.art;
    expect((await prepare(bare)).layout).toBe('plain');
    const broken = await prepare({
      ...episode,
      theme: 'cinematic',
      art: { data: Buffer.from('not a picture') },
    });
    expect(broken.layout).toBe('plain');
    expect(broken.art).toBeUndefined();
  });

  it('leave out only the broken pictures in a list', async () => {
    const digest = designSamples(art)['list-digest']!;
    const items = digest.items!.map((item, index) =>
      index === 0 ? { ...item, art: Buffer.from('junk') } : item,
    );
    const ready = await prepare({ ...digest, theme: 'neon', items });
    expect(ready.layout).toBe('list');
    expect(ready.items?.[0]?.art).toBeUndefined();
    expect(ready.items?.[1]?.art).toBeDefined();
  });
});

describe('title text', () => {
  const files = familyFiles('Hanken Grotesk', 800, LONG_TITLE);

  it('fits a long title on two lines, breaking only between words', () => {
    const fitted = fitTitle(LONG_TITLE, files, {
      sizes: [96, 64],
      maxWidth: 1000,
      wrap: 'balance',
    });
    expect(fitted.size).toBe(64);
    expect(fitted.truncated).toBe(true);
    expect(fitted.lines).toHaveLength(2);
    expect(fitted.lines[1]).toMatch(/…$/);
    const words = new Set(LONG_TITLE.split(' '));
    for (const word of fitted.lines.join(' ').replace('…', '').split(' '))
      expect(words.has(word) || LONG_TITLE.includes(word)).toBe(true);
    expect(fitted.lines[0]?.split(' ').every((word) => words.has(word))).toBe(
      true,
    );
  });

  it('keeps a short title big and on one line', () => {
    const fitted = fitTitle('Saltwater Kings', files, {
      sizes: [96, 64],
      maxWidth: 1000,
      wrap: 'balance',
    });
    expect(fitted).toEqual({
      size: 96,
      lines: ['Saltwater Kings'],
      truncated: false,
    });
  });

  it('breaks Japanese between words, never inside a counter or a bracket', () => {
    const pieces = breakPieces(JAPANESE_TITLE);
    expect(pieces.join('')).toBe(JAPANESE_TITLE);
    expect(pieces).toContain('魔法使い');
    const episode = breakPieces('第2期 第7話「沈んだ鐘」');
    expect(episode.join('')).toBe('第2期 第7話「沈んだ鐘」');
    expect(episode.some((piece) => piece.includes('第7話'))).toBe(true);
    expect(episode.some((piece) => piece.startsWith('」'))).toBe(false);
    expect(episode.some((piece) => piece.endsWith('「'))).toBe(false);
    expect(breakPieces('オフライン中の通知')).toContain('オフライン');
  });

  it('breaks Latin text only at spaces', () => {
    expect(breakPieces('I built a synth')).toEqual([
      'I ',
      'built ',
      'a ',
      'synth',
    ]);
  });

  it('gives CJK titles room between lines', () => {
    expect(titleLineHeight('Saltwater Kings', 0.92)).toBe(0.92);
    expect(titleLineHeight(JAPANESE_TITLE, 0.92)).toBe(1.1);
    expect(titleLineHeight(JAPANESE_TITLE, 1.2)).toBe(1.2);
  });
});

describe('colours', () => {
  it(
    'keeps the artwork’s label colour readable on its background',
    async () => {
      const behind = parseHex('#101014');
      const pictures = [art.scene, art.thumb, art.cover, art.light, art.dark];
      for (const data of pictures) {
        const scene = await sceneFor({
          ...approvedSamples(art).episode,
          theme: 'cinematic',
          art: { data },
        });
        const accent = parseHex(accentFor(scene, behind));
        expect(contrast(accent, behind)).toBeGreaterThanOrEqual(4.5);
      }
    },
    SLOW,
  );

  it('measures how much of the tonal range a picture uses', () => {
    expect(tonalRange(new Uint8Array(1000).fill(128))).toEqual([
      128 / 255,
      128 / 255,
    ]);
    const ramp = Uint8Array.from({ length: 256 }, (_, value) => value);
    const [low, high] = tonalRange(ramp);
    expect(low).toBeCloseTo(0.02, 1);
    expect(high).toBeCloseTo(0.98, 1);
  });
});

describe('the Spotify logo', () => {
  const area = { left: 100, right: 1100 };

  it('sits beside the lowest line with room, no bigger than it needs', () => {
    const spot = logoSpot(
      [
        { textWidth: 950, centerY: 500 },
        { textWidth: 300, centerY: 440 },
      ],
      area,
    );
    expect(spot).toEqual({ width: LOGO_PHONE_WIDTH, centerY: 440 });
  });

  it('shrinks to fit, but not below Spotify’s smallest size', () => {
    const room = LOGO_SMALLEST_WIDTH + 20;
    const textWidth = 1000 - LOGO_GAP - room;
    expect(logoSpot([{ textWidth, centerY: 500 }], area)?.width).toBe(
      Math.min(room, LOGO_PHONE_WIDTH),
    );
    expect(
      logoSpot([{ textWidth: 1000 - LOGO_GAP - 10, centerY: 500 }], area),
    ).toBeUndefined();
  });
});

describe('bundled fonts', () => {
  it('reads the Noto Sans SC slice that opentype.js cannot inflate itself', () => {
    const require = createRequire(import.meta.url);
    const files = join(
      dirname(require.resolve('@fontsource/noto-sans-sc/package.json')),
      'files',
    );
    const woff = readFileSync(join(files, 'noto-sans-sc-101-400-normal.woff'));
    const sfnt = woffToSfnt(woff);
    const font = opentype.parse(
      sfnt.buffer.slice(sfnt.byteOffset, sfnt.byteOffset + sfnt.byteLength),
    );
    expect(font.glyphs.length).toBeGreaterThan(100);
  });
});
