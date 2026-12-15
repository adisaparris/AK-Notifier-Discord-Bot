import { Worker } from 'node:worker_threads';
import type { Card } from './card.js';
import type { Rendered } from './index.js';

// Cards are drawn in a worker thread, so a render can never hold up Discord
// or the scheduler (PLAN.md section 4). One render runs at a time: the
// container has one CPU, so running two at once would only make both slower.
// This module loads none of the renderer itself: only the worker does.

export interface Renderer {
  render(card: Card): Promise<Rendered>;
  close(): Promise<void>;
}

/** What goes to the worker. */
export interface RenderRequest {
  id: number;
  card: Card;
}

/** What comes back. */
export type RenderReply =
  { id: number; png: Uint8Array; alt: string } | { id: number; error: string };

interface Job {
  id: number;
  card: Card;
  resolve: (rendered: Rendered) => void;
  reject: (error: Error) => void;
}

export const RENDER_TIMEOUT_MS = 30_000;
const DEFAULT_WORKER = new URL('./worker.js', import.meta.url);

export class RenderTimeoutError extends Error {}

/**
 * Sends cards to a worker thread, one at a time. A render that takes longer
 * than the timeout, or a worker that crashes, fails that card only: the
 * worker is replaced for the next one.
 */
export class WorkerRenderer implements Renderer {
  private readonly url: URL;
  private readonly timeoutMs: number;
  private worker: Worker | undefined;
  private readonly queue: Job[] = [];
  private current: Job | undefined;
  private timer: NodeJS.Timeout | undefined;
  private nextId = 1;
  private closed = false;

  constructor(options: { url?: URL; timeoutMs?: number } = {}) {
    this.url = options.url ?? DEFAULT_WORKER;
    this.timeoutMs = options.timeoutMs ?? RENDER_TIMEOUT_MS;
  }

  render(card: Card): Promise<Rendered> {
    if (this.closed)
      return Promise.reject(new Error('The renderer has been closed.'));
    return new Promise((resolve, reject) => {
      this.queue.push({ id: this.nextId++, card, resolve, reject });
      this.pump();
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const job of this.queue.splice(0))
      job.reject(new Error('The renderer has been closed.'));
    const worker = this.worker;
    this.worker = undefined;
    if (worker) await worker.terminate();
  }

  private pump(): void {
    if (this.current || this.closed) return;
    const job = this.queue.shift();
    if (!job) return;
    this.current = job;
    const worker = this.ensureWorker();
    this.timer = setTimeout(() => {
      this.finish(
        new RenderTimeoutError(
          `The card took longer than ${this.timeoutMs / 1000} seconds to draw.`,
        ),
      );
      this.replaceWorker();
    }, this.timeoutMs);
    const request: RenderRequest = { id: job.id, card: job.card };
    worker.postMessage(request);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(this.url);
    worker.unref();
    worker.on('message', (reply: RenderReply) => {
      if (reply.id !== this.current?.id) return;
      if ('error' in reply) this.finish(new Error(reply.error));
      else
        this.finish({
          png: Buffer.from(
            reply.png.buffer,
            reply.png.byteOffset,
            reply.png.byteLength,
          ),
          alt: reply.alt,
        });
    });
    worker.on('error', (error: Error) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.finish(error);
    });
    worker.on('exit', (code) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.finish(new Error(`The render worker stopped (exit code ${code}).`));
    });
    this.worker = worker;
    return worker;
  }

  private replaceWorker(): void {
    const worker = this.worker;
    this.worker = undefined;
    void worker?.terminate();
  }

  private finish(result: Rendered | Error): void {
    const job = this.current;
    if (!job) return;
    clearTimeout(this.timer);
    this.current = undefined;
    if (result instanceof Error) job.reject(result);
    else job.resolve(result);
    this.pump();
  }
}

/** Buffers arrive from another thread as plain Uint8Arrays. */
export function reviveCard(card: Card): Card {
  const buffer = (data: Uint8Array) =>
    Buffer.isBuffer(data)
      ? data
      : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return {
    ...card,
    ...(card.art ? { art: { ...card.art, data: buffer(card.art.data) } } : {}),
    ...(card.items
      ? {
          items: card.items.map((item) =>
            item.art ? { ...item, art: buffer(item.art) } : item,
          ),
        }
      : {}),
  };
}
