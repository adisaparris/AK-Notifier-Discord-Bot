import { altText } from './alt.js';
import { artInfo } from './art.js';
import type { Card, Drawn, Scene } from './card.js';
import { compose, sceneFor } from './card.js';
import type { Layout, ThemeId } from './themes.js';
import * as cinematic from './styles/cinematic.js';
import * as manga from './styles/manga.js';
import * as minimal from './styles/minimal.js';
import * as neon from './styles/neon.js';

// The card renderer's entry point: a card in, a 1200x630 PNG and its alt text
// out (PLAN.md section 6).

export { altText };

type Draw = (scene: Scene) => Promise<Drawn>;
type Style = Partial<Record<Layout, Draw>>;

const STYLES: Partial<Record<ThemeId, Style>> = {
  cinematic,
  neon,
  minimal,
  manga,
};

export interface Rendered {
  png: Buffer;
  /** Alt text for the attachment. */
  alt: string;
}

/** Layouts drawn around a picture. Without one, a card is drawn as Plain. */
const PICTURE_LAYOUTS: readonly Layout[] = ['backdrop', 'screen', 'cover'];

function withoutArt<T extends { art?: unknown }>(value: T): T {
  const copy = { ...value };
  delete copy.art;
  return copy;
}

async function readable(data: Buffer): Promise<boolean> {
  if (data.length === 0) return false;
  try {
    await artInfo(data);
    return true;
  } catch {
    return false;
  }
}

/**
 * The card as it will be drawn: artwork that cannot be read is left out, and
 * a picture layout with no picture becomes Plain.
 */
export async function prepare(card: Card): Promise<Card> {
  let ready =
    card.art && !(await readable(card.art.data)) ? withoutArt(card) : card;
  if (ready.items) {
    const items = await Promise.all(
      ready.items.map(async (item) =>
        item.art && !(await readable(item.art)) ? withoutArt(item) : item,
      ),
    );
    ready = { ...ready, items };
  }
  if (!ready.art && PICTURE_LAYOUTS.includes(ready.layout))
    ready = { ...ready, layout: 'plain' };
  return ready;
}

/** The card's layers, bottom to top, before they are put together. */
export async function drawLayers(card: Card): Promise<Drawn> {
  const scene = await sceneFor(card);
  const draw = STYLES[scene.theme.kind]?.[card.layout];
  if (!draw) {
    throw new Error(
      `The ${scene.theme.name} theme has no ${card.layout} layout yet.`,
    );
  }
  return draw(scene);
}

export async function renderCard(card: Card): Promise<Rendered> {
  const ready = await prepare(card);
  return { png: await compose(await drawLayers(ready)), alt: altText(ready) };
}
