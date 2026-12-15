import type { Card, Drawn, Scene } from './card.js';
import { compose, sceneFor } from './card.js';
import type { Layout, ThemeId } from './themes.js';
import * as cinematic from './styles/cinematic.js';
import * as manga from './styles/manga.js';
import * as minimal from './styles/minimal.js';
import * as neon from './styles/neon.js';

// The card renderer's entry point: a card in, a 1200x630 PNG and its alt text
// out (PLAN.md section 6).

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

export async function renderCard(card: Card): Promise<Rendered> {
  const scene = await sceneFor(card);
  const draw = STYLES[scene.theme.kind]?.[card.layout];
  if (!draw) {
    throw new Error(
      `The ${scene.theme.name} theme has no ${card.layout} layout yet.`,
    );
  }
  return { png: await compose(await draw(scene)), alt: altText(card) };
}

/** What the card says, as one sentence or two, for screen readers. */
export function altText(card: Card): string {
  const parts = [card.what ?? `${card.label}: ${card.heading}`];
  if (card.subtitle) parts.push(card.subtitle);
  if (card.name && !parts[0]?.includes(card.name)) parts.push(card.name);
  if (card.facts.length > 0) parts.push(card.facts.join(', '));
  const text = parts.join('. ') + '.';
  return card.art?.alt ? `${text} ${card.art.alt}` : text;
}
