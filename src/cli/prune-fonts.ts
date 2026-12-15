import { readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { BUNDLED_WEIGHTS } from '../render/fonts.js';

// Run by the Dockerfile after `npm prune`: deletes the font files the cards
// never use, which are most of the @fontsource packages (about 215 MB of
// Chinese, Japanese and Korean slices in every weight, italics and WOFF2).
// What stays is the WOFF file of each subset at each bundled weight.

const require = createRequire(import.meta.url);
let kept = 0;
let removed = 0;
for (const [id, weights] of Object.entries(BUNDLED_WEIGHTS)) {
  const files = join(
    dirname(require.resolve(`@fontsource/${id}/package.json`)),
    'files',
  );
  const wanted = new RegExp(
    `^${id}-.+-(?:${weights.join('|')})-normal\\.woff$`,
  );
  for (const name of readdirSync(files)) {
    if (wanted.test(name)) {
      kept++;
    } else {
      rmSync(join(files, name));
      removed++;
    }
  }
}
console.log(`Fonts: kept ${kept} files, removed ${removed}.`);
