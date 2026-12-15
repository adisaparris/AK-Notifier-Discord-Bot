import type { Card } from './card.js';
import type { Rendered } from './index.js';
import { renderCard } from './index.js';
import type { Renderer } from './pool.js';

/** Draws in this thread, with no worker. For tests, the gallery and tools. */
export class InlineRenderer implements Renderer {
  render(card: Card): Promise<Rendered> {
    return renderCard(card);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
