import { parentPort } from 'node:worker_threads';
import { renderCard } from './index.js';
import type { RenderReply, RenderRequest } from './pool.js';
import { reviveCard } from './pool.js';

// The render worker thread (see pool.ts). One card at a time: the pool sends
// the next request only after this one has answered.

parentPort?.on('message', (request: RenderRequest) => {
  renderCard(reviveCard(request.card)).then(
    ({ png, alt }) => {
      const reply: RenderReply = { id: request.id, png, alt };
      parentPort?.postMessage(reply);
    },
    (error: unknown) => {
      const reply: RenderReply = {
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      };
      parentPort?.postMessage(reply);
    },
  );
});
