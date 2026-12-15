import type { Card } from './card.js';

/** What the card says, as one sentence or two, for screen readers. */
export function altText(card: Card): string {
  const parts = [card.what ?? `${card.label}: ${card.heading}`];
  if (card.subtitle) parts.push(card.subtitle);
  if (card.name && !parts[0]?.includes(card.name)) parts.push(card.name);
  if (card.facts.length > 0) parts.push(card.facts.join(', '));
  const text = parts.join('. ') + '.';
  return card.art?.alt ? `${text} ${card.art.alt}` : text;
}
