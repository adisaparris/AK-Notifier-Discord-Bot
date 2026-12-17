import type { Card } from './card.js';

/** What the card says, as one sentence or two, for screen readers. */
export function altText(card: Card): string {
  const parts = [card.what ?? `${card.label}: ${card.heading}`];
  if (card.subtitle) parts.push(card.subtitle);
  const name = card.name;
  if (name && !parts.some((part) => part.includes(name))) parts.push(name);
  if (card.facts.length > 0) parts.push(card.facts.join(', '));
  // Each part ends a sentence, once: "…as before." gets no second stop.
  const text = parts
    .map((part) => (/[.!?…]$/.test(part) ? part : `${part}.`))
    .join(' ');
  return card.art?.alt ? `${text} ${card.art.alt}` : text;
}
