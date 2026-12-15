// brand/ and design/ are supplied by the owner and already approved (PLAN.md, section 6).
// The banner and the category icons were drawn in Phase 2 and approved by the owner.
// These tests confirm they are in the repo and fail if any of them is edited.
//
// If the owner supplies or approves a new version of a file, refresh the manifest with:
//   sha256sum brand/avatar.png brand/avatar.svg design/art-effects.py design/art/* design/cards/* brand/banner.png brand/icons/*.svg > test/supplied-assets.sha256

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Category } from '../src/providers/types.js';
import { iconFile, ICONS } from '../src/render/icons.js';

const ROOT = new URL('../', import.meta.url);
const read = (path: string): Buffer => readFileSync(new URL(path, ROOT));

const THEMES = ['cinematic', 'neon', 'minimal', 'manga'];
const ALERTS = ['episode', 'video', 'podcast'];
const CARDS = THEMES.flatMap((theme) =>
  ALERTS.map((alert) => `design/cards/${theme}-${alert}`),
);

const CATEGORIES = Object.keys(ICONS) as Category[];
const ICON_FILES = CATEGORIES.map((category) => `brand/icons/${category}.svg`);

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

function pngSize(data: Buffer): { width: number; height: number } {
  expect(data.subarray(0, 8).equals(PNG_SIGNATURE), 'not a PNG file').toBe(
    true,
  );
  expect(data.toString('latin1', 12, 16)).toBe('IHDR');
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

const manifest = read('test/supplied-assets.sha256')
  .toString('utf8')
  .trim()
  .split('\n')
  .map((line) => {
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!match?.[1] || !match[2]) throw new Error(`Bad manifest line: ${line}`);
    return { hash: match[1], path: match[2] };
  });

describe('supplied brand and design files', () => {
  it('include the approved profile picture at 1024x1024', () => {
    expect(pngSize(read('brand/avatar.png'))).toEqual({
      width: 1024,
      height: 1024,
    });
    expect(read('brand/avatar.svg').toString('utf8')).toContain('<svg');
  });

  it('include the approved banner at 680x240', () => {
    expect(pngSize(read('brand/banner.png'))).toEqual({
      width: 680,
      height: 240,
    });
  });

  it('draw the approved category icons on cards', () => {
    for (const category of CATEGORIES)
      expect(iconFile(category), category).toBe(
        read(`brand/icons/${category}.svg`).toString('utf8'),
      );
  });

  it.each(CARDS)('include %s as markup and a 1200x630 PNG', (card) => {
    expect(read(`${card}.html`).toString('utf8')).toContain('<');
    expect(pngSize(read(`${card}.png`))).toEqual({ width: 1200, height: 630 });
  });

  it('are all listed in the hash manifest', () => {
    const listed = new Set(manifest.map((entry) => entry.path));
    const required = [
      'brand/avatar.png',
      'brand/avatar.svg',
      'design/art-effects.py',
      'brand/banner.png',
      ...ICON_FILES,
      ...CARDS.flatMap((card) => [`${card}.html`, `${card}.png`]),
    ];
    expect(required.filter((path) => !listed.has(path))).toEqual([]);
  });

  it.each(manifest)('leave $path unchanged', ({ hash, path }) => {
    const actual = createHash('sha256').update(read(path)).digest('hex');
    expect(
      actual,
      `${path} has changed. brand/ and design/ are approved and must not be edited.`,
    ).toBe(hash);
  });
});
