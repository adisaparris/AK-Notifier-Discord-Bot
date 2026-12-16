import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { defineConfig, type Plugin } from 'vite';

// The dashboard (PLAN.md section 8): built into dist/dashboard, which the
// bot's web server serves. Its favicon and app icons are drawn from
// brand/avatar.svg at build time; brand/ itself is never changed.

const root = fileURLToPath(new URL('.', import.meta.url));
const avatar = fileURLToPath(new URL('../brand/avatar.svg', import.meta.url));

function icons(): Plugin {
  return {
    name: 'ak-icons',
    async generateBundle() {
      const svg = readFileSync(avatar);
      this.emitFile({ type: 'asset', fileName: 'favicon.svg', source: svg });
      for (const [fileName, size] of [
        ['apple-touch-icon.png', 180],
        ['icon-192.png', 192],
        ['icon-512.png', 512],
      ] as const) {
        const png = await sharp(svg, { density: 300 })
          .resize(size, size)
          .png()
          .toBuffer();
        this.emitFile({ type: 'asset', fileName, source: png });
      }
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.webmanifest',
        source: JSON.stringify(
          {
            name: 'AK Notifier',
            short_name: 'AK Notifier',
            start_url: '/',
            display: 'standalone',
            background_color: '#0B0B0E',
            theme_color: '#0B0B0E',
            icons: [
              { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
              { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
            ],
          },
          null,
          2,
        ),
      });
    },
  };
}

export default defineConfig({
  root,
  base: '/',
  plugins: [icons()],
  build: {
    outDir: '../dist/dashboard',
    emptyOutDir: true,
    sourcemap: false,
    // Everything from our own origin: no inline scripts for the CSP.
    assetsInlineLimit: 0,
  },
  oxc: { jsx: { runtime: 'automatic' } },
});
