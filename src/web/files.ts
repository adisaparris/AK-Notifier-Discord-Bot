import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { BUNDLED_WEIGHTS } from '../render/fonts.js';
import type { FontFace } from './api-types.js';

// Files the dashboard needs: the built app (dist/dashboard), the cards the
// bot drew, and the card fonts, so the dashboard looks like its theme.
// Every name is checked against a strict pattern; nothing else is served.

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};

/** Pages of the app: each answers with index.html, and the app shows the page. */
export const APP_PAGES =
  /^\/(?:follows(?:\/\d+)?|themes(?:\/[\w-]+)?|activity|robrun|connections|settings|about)?\/?$/;
const ASSET = /^\/(?:assets\/[\w.-]+|[\w.-]+\.(?:svg|png|ico|webmanifest))$/;
const CARD = /^[0-9a-f]{32}\.png$/;
const FONT = /^([a-z-]+)-latin-(\d{3})-normal\.woff$/;

const require = createRequire(import.meta.url);

/** The fonts themes can use, by @fontsource package. */
const THEME_FONTS: Record<string, string> = {
  barlow: 'Barlow',
  'barlow-condensed': 'Barlow Condensed',
  'chakra-petch': 'Chakra Petch',
  'hanken-grotesk': 'Hanken Grotesk',
  'dela-gothic-one': 'Dela Gothic One',
};

/** The font files the dashboard can ask for: the latin subset of each theme font. */
export function fontFaces(): FontFace[] {
  const faces: FontFace[] = [];
  for (const [id, family] of Object.entries(THEME_FONTS))
    for (const weight of BUNDLED_WEIGHTS[id] ?? [])
      faces.push({
        family,
        weight,
        url: `/fonts/${id}-latin-${weight}-normal.woff`,
      });
  return faces;
}

export function registerFiles(
  app: FastifyInstance,
  options: {
    /** The built app; when missing, `fallback` answers instead. */
    appDir: string | undefined;
    cardsDir: string | undefined;
    /** The page to show when the app isn't built. */
    fallback: () => string;
  },
): void {
  const appDir =
    options.appDir && existsSync(join(options.appDir, 'index.html'))
      ? options.appDir
      : undefined;

  app.get('/*', async (request, reply) => {
    const path = request.url.split('?')[0] ?? '/';
    if (APP_PAGES.test(path)) {
      if (!appDir)
        return reply.type(TYPES['.html'] ?? '').send(options.fallback());
      return reply
        .type(TYPES['.html'] ?? '')
        .send(readFileSync(join(appDir, 'index.html')));
    }
    if (appDir && ASSET.test(path)) {
      const file = inside(appDir, path.slice(1));
      if (file) {
        if (path.startsWith('/assets/'))
          reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        return reply
          .type(TYPES[extname(file)] ?? 'application/octet-stream')
          .send(readFileSync(file));
      }
    }
    return reply.code(404).type('text/plain').send('Not found');
  });

  app.get<{ Params: { file: string } }>(
    '/cards/:file',
    async (request, reply) => {
      const { file } = request.params;
      const path =
        options.cardsDir && CARD.test(file)
          ? inside(options.cardsDir, file)
          : undefined;
      if (!path) return reply.code(404).type('text/plain').send('Not found');
      return reply.type('image/png').send(readFileSync(path));
    },
  );

  app.get<{ Params: { file: string } }>(
    '/fonts/:file',
    async (request, reply) => {
      const match = FONT.exec(request.params.file);
      const id = match?.[1];
      const weight = Number(match?.[2]);
      if (!id || !(id in THEME_FONTS) || !BUNDLED_WEIGHTS[id]?.includes(weight))
        return reply.code(404).type('text/plain').send('Not found');
      const path = join(
        dirname(require.resolve(`@fontsource/${id}/package.json`)),
        'files',
        request.params.file,
      );
      if (!existsSync(path))
        return reply.code(404).type('text/plain').send('Not found');
      reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      return reply.type('font/woff').send(readFileSync(path));
    },
  );
}

/** A file inside the folder, never outside it. */
function inside(dir: string, name: string): string | undefined {
  // resolve() drops a trailing slash, which app.ts's folder has.
  const root = resolve(dir);
  const path = resolve(root, name);
  if (!path.startsWith(root + sep)) return undefined;
  try {
    return statSync(path).isFile() ? path : undefined;
  } catch {
    return undefined;
  }
}
