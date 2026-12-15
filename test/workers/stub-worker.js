// A stand-in render worker for test/cards.test.ts: answers like the real one
// (src/render/worker.ts) without drawing anything.
import process from 'node:process';
import { parentPort } from 'node:worker_threads';

parentPort.on('message', ({ id, card }) => {
  if (card.heading === 'crash') process.exit(3);
  if (card.heading === 'hang') return;
  if (card.heading === 'fail') {
    parentPort.postMessage({ id, error: 'drawing failed' });
    return;
  }
  parentPort.postMessage({
    id,
    png: new Uint8Array([137, 80, 78, 71]),
    alt: `${card.heading} (${card.art ? card.art.data.length : 0} bytes of art)`,
  });
});
