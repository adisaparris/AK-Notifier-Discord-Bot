import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { USER_AGENT } from '../providers/http.js';

// Fetches a card's artwork. Sources give a web address; the test source
// gives "fixture:<file>", a picture in fixtures/art/, so the demo, the tests
// and scripts/fake.sh draw real cards with no network.

export type ArtLoader = (url: string) => Promise<Buffer>;

export const ART_TIMEOUT_MS = 10_000;
/** Bigger than any real cover or thumbnail; stops a bad link filling memory. */
export const MAX_ART_BYTES = 15 * 1024 * 1024;

export const DEFAULT_ART_FIXTURES = fileURLToPath(
  new URL('../../fixtures/art/', import.meta.url),
);

const FIXTURE = /^fixture:([a-z0-9-]+\.(?:jpg|png))$/;

export function createArtLoader(
  options: {
    fixturesDir?: string;
    fetch?: typeof fetch;
    timeoutMs?: number;
    maxBytes?: number;
  } = {},
): ArtLoader {
  const fixturesDir = options.fixturesDir ?? DEFAULT_ART_FIXTURES;
  const get = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? ART_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_ART_BYTES;

  return async (url) => {
    const fixture = FIXTURE.exec(url);
    if (fixture?.[1]) return readFile(join(fixturesDir, fixture[1]));

    let address: URL;
    try {
      address = new URL(url);
    } catch {
      throw new Error('The artwork address is not a web address.');
    }
    if (address.protocol !== 'https:' && address.protocol !== 'http:')
      throw new Error('The artwork address is not a web address.');

    // Named, as image hosts such as MangaDex's ask: covers are downloaded
    // here and drawn into the card, never hotlinked.
    const response = await get(address, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'image/*', 'user-agent': USER_AGENT },
    });
    if (!response.ok)
      throw new Error(`The artwork could not be fetched (${response.status}).`);
    const type = response.headers.get('content-type') ?? '';
    if (!type.startsWith('image/'))
      throw new Error(
        `The artwork address gave ${type || 'no type'}, not a picture.`,
      );
    const declared = Number(response.headers.get('content-length') ?? 0);
    if (declared > maxBytes) throw new Error('The artwork is too large.');
    if (!response.body) throw new Error('The artwork was empty.');

    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new Error('The artwork is too large.');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  };
}
