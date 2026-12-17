import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Category } from '../providers/types.js';
import type { Card } from '../render/card.js';
import { compareImages } from '../render/compare.js';
import { cardFor } from '../core/cards.js';
import { withAccent } from '../core/custom-themes.js';
import { openDatabase } from '../db/database.js';
import { Store } from '../db/store.js';
import { openingsCard } from '../providers/robrun/openings.js';
import { serverCard } from '../providers/robrun/server.js';
import type { CardData, Event } from '../providers/types.js';
import { EXTRA_ICONS, ICONS, iconFile } from '../render/icons.js';
import { renderCard } from '../render/index.js';
import type { SampleCard } from '../render/samples.js';
import {
  approvedSamples,
  designSamples,
  edgeSamples,
  loadSampleArt,
} from '../render/samples.js';
import type { Layout, ThemeId } from '../render/themes.js';
import { THEME_IDS, THEMES } from '../render/themes.js';

// npm run gallery: one page with every layout in every theme (PLAN.md
// section 10, Phase 2). Each approved card sits beside its render and the
// difference between them; then the new designs, the edge cases, every card
// at a phone's 315 px, and how long each render took. Written to gallery/,
// which git ignores. A development tool: it reads design/cards/.

const PHONE_WIDTH = 315;

interface Shot {
  name: string;
  theme: ThemeId;
  ms: number;
  alt: string;
  error?: string;
}

const esc = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

class Gallery {
  readonly shots: Shot[] = [];
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  async shoot(
    name: string,
    theme: ThemeId,
    sample: SampleCard,
    /** A source's own label colour, shown on the built-in Cinematic only. */
    accent?: string,
  ): Promise<Shot> {
    const card: Card = {
      ...sample,
      theme:
        accent && theme === 'cinematic' ? withAccent(theme, accent) : theme,
    };
    const started = performance.now();
    try {
      const { png, alt } = await renderCard(card);
      const shot = { name, theme, ms: performance.now() - started, alt };
      writeFileSync(join(this.dir, 'cards', `${name}.png`), png);
      // What Discord shows on a phone: the card scaled to 315 px wide.
      const phone = await sharp(png)
        .resize(PHONE_WIDTH, null, { kernel: 'lanczos3' })
        .png()
        .toBuffer();
      writeFileSync(join(this.dir, 'phone', `${name}.png`), phone);
      this.shots.push(shot);
      return shot;
    } catch (error) {
      const shot = {
        name,
        theme,
        ms: performance.now() - started,
        alt: '',
        error: error instanceof Error ? error.message : String(error),
      };
      this.shots.push(shot);
      return shot;
    }
  }
}

function figure(shot: Shot, caption = shot.name): string {
  if (shot.error) {
    return `<figure class="card"><div class="error">${esc(shot.error)}</div><figcaption>${esc(caption)}</figcaption></figure>`;
  }
  return `<figure class="card"><a href="cards/${shot.name}.png"><img src="cards/${shot.name}.png" alt="${esc(shot.alt)}" loading="lazy"></a><figcaption>${esc(caption)} <span class="ms">${Math.round(shot.ms)} ms</span></figcaption></figure>`;
}

function themeRow(shots: Shot[]): string {
  return `<div class="row">${shots.map((shot) => figure(shot, THEMES[shot.theme].name)).join('')}</div>`;
}

const KINDS = ['episode', 'video', 'podcast'] as const;
const LAYOUTS: Layout[] = ['backdrop', 'screen', 'cover', 'plain', 'list'];

export async function buildGallery(root: string): Promise<{
  file: string;
  shots: Shot[];
  worst: { name: string; mean: number; over40: number }[];
}> {
  const dir = join(root, 'gallery');
  rmSync(dir, { recursive: true, force: true });
  for (const sub of ['cards', 'phone', 'approved', 'difference'])
    mkdirSync(join(dir, sub), { recursive: true });
  const gallery = new Gallery(dir);
  const art = loadSampleArt(join(root, 'fixtures/art'));
  const approved = approvedSamples(art);
  const designs = designSamples(art);
  const sections: string[] = [];

  // Fonts and shared images load on first use: keep that out of the timings.
  await renderCard({ ...approved.episode, theme: 'cinematic' });

  // 1. The approved designs, side by side with their renders.
  const scores: { name: string; mean: number; over40: number }[] = [];
  const pairs: string[] = [];
  for (const theme of THEME_IDS) {
    for (const kind of KINDS) {
      const name = `${theme}-${kind}`;
      const shot = await gallery.shoot(name, theme, approved[kind]);
      if (shot.error) {
        pairs.push(`<h3>${name}</h3>${figure(shot)}`);
        continue;
      }
      const original = readFileSync(join(root, 'design/cards', `${name}.png`));
      writeFileSync(join(dir, 'approved', `${name}.png`), original);
      const rendered = readFileSync(join(dir, 'cards', `${name}.png`));
      const diff = await compareImages(original, rendered);
      writeFileSync(join(dir, 'difference', `${name}.png`), diff.image);
      scores.push({ name, mean: diff.mean, over40: diff.over40 });
      pairs.push(`<h3>${name} <span class="score">mean difference ${diff.mean.toFixed(2)} of 255, ${(diff.over40 * 100).toFixed(2)}% of pixels off by more than 40, ${Math.round(shot.ms)} ms</span></h3>
<div class="row three">
<figure class="card"><a href="approved/${name}.png"><img src="approved/${name}.png" alt="" loading="lazy"></a><figcaption>Approved: design/cards/${name}.png</figcaption></figure>
<figure class="card"><a href="cards/${name}.png"><img src="cards/${name}.png" alt="${esc(shot.alt)}" loading="lazy"></a><figcaption>Rendered</figcaption></figure>
<figure class="card"><a href="difference/${name}.png"><img src="difference/${name}.png" alt="" loading="lazy"></a><figcaption>Difference, tripled</figcaption></figure>
</div>`);
    }
  }
  sections.push(
    `<section id="approved"><h2>Approved designs</h2><p>Each approved file, the renderer's version of the same alert, and the difference between them, tripled so small shifts show. Black means identical.</p>${pairs.join('\n')}</section>`,
  );

  // 2. The new designs, for the owner to approve.
  const designRows: string[] = [];
  const group = async (title: string, note: string, names: string[]) => {
    designRows.push(`<h3>${esc(title)}</h3><p>${note}</p>`);
    for (const key of names) {
      const sample = designs[key]!;
      const shots: Shot[] = [];
      for (const theme of THEME_IDS)
        shots.push(await gallery.shoot(`${theme}-${key}`, theme, sample));
      designRows.push(`<h4>${esc(key)}</h4>${themeRow(shots)}`);
    }
  };
  await group(
    'Plain',
    'For alerts with no picture: posts, patch notes, anything from a site. The category icon stands in for the art.',
    ['plain-site', 'plain-patch'],
  );
  // Rob Run's alerts, drawn from the same code that posts them.
  const robrunRows: string[] = [];
  for (const [key, data] of Object.entries(robrunSamples())) {
    const shots: Shot[] = [];
    for (const theme of THEME_IDS) {
      const card = cardFor(data, {
        category: 'games',
        theme,
        soundEffects: false,
      });
      shots.push(
        await gallery.shoot(`${theme}-${key}`, theme, card, data.accent),
      );
    }
    robrunRows.push(`<h4>${esc(key)}</h4>${themeRow(shots)}`);
  }
  designRows.push(
    `<h3>Rob Run</h3><p>PLAN-ROBRUN.md section 7: Plain, with the cracked safe. On Cinematic the label is teal for Fresh Fish, amber for Seasoned and red for wipes; the other themes keep their own colours. No clock times on the picture: the text line has them.</p>${robrunRows.join('\n')}`,
  );
  await group(
    'List',
    'Several alerts on one card: the digest after the bot was offline, or a whole season at once. Six rows at most, then "+ N more".',
    ['list-digest', 'list-season'],
  );
  await group(
    'Spotify cover',
    "The Cover layout for a Spotify show: the cover is never cropped, and Spotify's full logo sits at the foot, at least 70 px wide on a phone where there is room.",
    ['cover-spotify'],
  );
  const effects: Shot[] = [];
  for (const key of ['backdrop-boom', 'backdrop-kita'])
    effects.push(await gallery.shoot(`manga-${key}`, 'manga', designs[key]!));
  designRows.push(
    `<h3>Manga sound effects</h3><p>The approved file's ゴーン (a bell's toll) fits only that sample. Episodes, movies and games get ドーン (boom); a stream going live gets キター (it's here).</p><div class="row">${effects.map((shot) => figure(shot)).join('')}</div>`,
  );
  const categories = [
    ...(Object.keys(ICONS) as Category[]),
    ...(Object.keys(EXTRA_ICONS) as (keyof typeof EXTRA_ICONS)[]),
  ];
  const icons = (background: string, color: string, size: number) =>
    `<div class="icons" style="background:${background};color:${color}">${categories
      .map(
        (category) =>
          `<figure>${iconFile(category).replace(' width="48" height="48"', ` width="${size}" height="${size}"`)}<figcaption>${category}</figcaption></figure>`,
      )
      .join('')}</div>`;
  designRows.push(
    `<h3>Category icons</h3><p>brand/icons/*.svg, on a 48 grid with a 3 px stroke, and Rob Run's cracked safe (not in brand/icons). Shown at 48 and 24 px.</p>${icons('#0B0B0E', '#FFB65C', 48)}${icons('#F4F1EA', '#14110F', 48)}${icons('#0B0B0E', '#F4F1EA', 24)}`,
  );
  writeFileSync(
    join(dir, 'banner.png'),
    readFileSync(join(root, 'brand/banner.png')),
  );
  designRows.push(
    `<h3>Banner</h3><p>brand/banner.png, 680x240: approved cards fading into the profile picture's black, with its amber dot.</p><img class="banner" src="banner.png" alt="The AK Notifier banner">`,
  );
  sections.push(
    `<section id="designs"><h2>New designs, for approval</h2>${designRows.join('\n')}</section>`,
  );

  // 3. The edge cases PLAN.md section 10 lists, in every layout and theme.
  const edgeRows: string[] = [];
  for (const layout of LAYOUTS) {
    edgeRows.push(`<h3>${layout}</h3>`);
    for (const [key, sample] of Object.entries(edgeSamples(art, layout))) {
      const shots: Shot[] = [];
      for (const theme of THEME_IDS)
        shots.push(
          await gallery.shoot(`${theme}-${layout}-${key}`, theme, sample),
        );
      edgeRows.push(
        `<h4>${esc(key)}: ${esc(sample.heading)}</h4>${themeRow(shots)}`,
      );
    }
  }
  sections.push(
    `<section id="edges"><h2>Edge cases</h2><p>A 120-character title, a Japanese title, an emoji title, very light art, very dark art and no art.</p>${edgeRows.join('\n')}</section>`,
  );

  // 4. Everything at a phone's width.
  const phone = gallery.shots
    .filter((shot) => !shot.error)
    .filter((shot) => !/-(backdrop|screen|cover|plain|list)-/.test(shot.name))
    .map(
      (shot) =>
        `<figure><img src="phone/${shot.name}.png" alt="${esc(shot.alt)}" width="${PHONE_WIDTH}" loading="lazy"><figcaption>${esc(shot.name)}</figcaption></figure>`,
    );
  sections.push(
    `<section id="phone"><h2>On a phone, 315 px wide</h2><p>Discord shows a card about 315 px wide on a phone. These are scaled down to that size, not by the browser.</p><div class="phone">${phone.join('')}</div></section>`,
  );

  // 5. Timings.
  const rows = THEME_IDS.map((theme) => {
    const times = gallery.shots
      .filter((shot) => shot.theme === theme && !shot.error)
      .map((shot) => shot.ms)
      .sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)] ?? 0;
    return `<tr><th>${THEMES[theme].name}</th><td>${times.length}</td><td>${Math.round(times[0] ?? 0)} ms</td><td>${Math.round(median)} ms</td><td>${Math.round(times.at(-1) ?? 0)} ms</td></tr>`;
  });
  sections.push(
    `<section id="timings"><h2>Render times</h2><p>On this machine, one at a time, after the fonts have loaded.</p><table><tr><th>Theme</th><th>Cards</th><th>Fastest</th><th>Median</th><th>Slowest</th></tr>${rows.join('')}</table></section>`,
  );

  const errors = gallery.shots.filter((shot) => shot.error);
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AK Notifier card gallery</title>
<style>
body { margin: 0; padding: 32px; background: #16161A; color: #E8E6E1; font: 15px/1.5 system-ui, sans-serif; }
h1 { margin: 0 0 4px; } h2 { margin: 48px 0 8px; border-top: 1px solid #333; padding-top: 24px; }
h3 { margin: 28px 0 8px; } h4 { margin: 16px 0 6px; font-weight: 500; color: #B8B5AE; }
nav a { color: #FFB65C; margin-right: 16px; }
p { max-width: 70em; color: #B8B5AE; }
.row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
.row.three { grid-template-columns: repeat(3, 1fr); }
figure { margin: 0; }
.card img { width: 100%; display: block; border-radius: 6px; }
figcaption { font-size: 13px; color: #8F8C86; margin-top: 4px; }
.ms, .score { color: #8F8C86; font-weight: 400; font-size: 13px; }
.error { aspect-ratio: 1200 / 630; background: #4A1010; color: #FFB4B4; padding: 16px; border-radius: 6px; }
.icons { display: flex; flex-wrap: wrap; gap: 24px; padding: 20px; border-radius: 6px; margin-bottom: 8px; }
.icons figure { text-align: center; } .icons figcaption { color: inherit; opacity: .7; }
.banner { display: block; border-radius: 6px; }
.phone { display: flex; flex-wrap: wrap; gap: 16px; }
.phone img { display: block; border-radius: 4px; }
table { border-collapse: collapse; } th, td { text-align: left; padding: 4px 16px 4px 0; }
.problems { background: #4A1010; padding: 12px 16px; border-radius: 6px; }
</style>
</head>
<body>
<h1>AK Notifier card gallery</h1>
<p>${gallery.shots.length} cards. Generated ${new Date().toISOString()} by npm run gallery.</p>
${errors.length > 0 ? `<p class="problems">${errors.length} cards failed to render: ${errors.map((shot) => esc(shot.name)).join(', ')}</p>` : ''}
<nav><a href="#approved">Approved designs</a><a href="#designs">New designs</a><a href="#edges">Edge cases</a><a href="#phone">Phone</a><a href="#timings">Render times</a></nav>
${sections.join('\n')}
</body>
</html>
`;
  const file = join(dir, 'index.html');
  writeFileSync(file, html);
  return { file, shots: gallery.shots, worst: scores };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { file, shots, worst } = await buildGallery(process.cwd());
  const failed = shots.filter((shot) => shot.error);
  for (const shot of failed) console.error(`${shot.name}: ${shot.error}`);
  const slowest = Math.max(...shots.map((shot) => shot.ms));
  const mean = Math.max(...worst.map((score) => score.mean));
  console.log(
    `Rendered ${shots.length} cards (slowest ${Math.round(slowest)} ms). The largest mean difference from an approved file is ${mean.toFixed(2)} of 255.`,
  );
  console.log(`Open ${file}`);
  if (failed.length > 0) process.exitCode = 1;
}

/** Rob Run's alerts as they post: an opening, a reminder, a wipe and more. */
function robrunSamples(): Record<string, CardData> {
  const store = new Store(openDatabase(':memory:'));
  const startTs = Date.UTC(2026, 11, 18, 1);
  const server = {
    region: 'na',
    type: 'first-timers',
    id: 6330,
    name: 'Nuevo Cerro',
    startTs,
    wipeAt: startTs + 168 * 3_600_000,
  };
  const event = (kind: string, details: Record<string, unknown>): Event => ({
    id: 1,
    kind,
    externalId: kind,
    title: 'US 6330 Nuevo Cerro',
    url: null,
    publishedAt: startTs,
    details,
  });
  const samples = {
    'robrun-open-fresh': openingsCard(
      store,
      event('opening', { ...server, scheduled: true }),
    ),
    'robrun-open-seasoned': openingsCard(
      store,
      event('opening', {
        ...server,
        type: 'veterans',
        id: 7101,
        name: 'Pine Tierra',
        scheduled: false,
        more: 3,
      }),
    ),
    'robrun-soon': openingsCard(
      store,
      event('soon', { region: 'eu', type: 'first-timers', opensAt: startTs }),
    ),
    'robrun-wipes-1h': serverCard(
      store,
      event('reminder', { ...server, minutes: 60 }),
    ),
    'robrun-wiped': serverCard(store, event('wiped', server)),
    'robrun-maintenance': openingsCard(
      store,
      event('maintenance', {
        started: true,
        notice: 'Servers are offline for an update.',
      }),
    ),
  };
  store.db.close();
  return samples;
}
