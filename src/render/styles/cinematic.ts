import { blurredBackdrop, photo } from '../art.js';
import type { Drawn, Layer, Scene } from '../card.js';
import {
  CARD,
  Fonts,
  grainOver,
  lines,
  oneLine,
  root,
  someLines,
  svg,
  textStyle,
  textWidth,
  title,
} from '../card.js';
import type { Rgb } from '../color.js';
import {
  ensureContrast,
  fromOklch,
  parseHex,
  toHex,
  toOklch,
} from '../color.js';
import { iconSvg } from '../icons.js';
import { drawList } from './list.js';
import { linearFade, radialGlow } from '../shapes.js';
import { logoAtFoot } from '../spotify.js';
import { titleLineHeight } from '../text.js';
import { h } from '../vector.js';

// Cinematic: design/cards/cinematic-*.html. Big art, dark fades, film grain,
// and a label colour taken from the artwork.

const SPOTIFY_BACKGROUND = '#191414';

/**
 * The label colour: the artwork's most striking hue, at the lightness the
 * approved cards use, then lifted until it reaches 4.5:1 on the background.
 */
export function accentFor(scene: Scene, behind: Rgb): string {
  const { theme, art } = scene;
  const fallback = parseHex(theme.colors.accent);
  const vivid = theme.accentFromArt ? art?.info.vivid : undefined;
  const base = vivid
    ? fromOklch({
        l: 0.84,
        c: Math.min(0.14, Math.max(0.09, vivid.c * 1.3)),
        h: vivid.h,
      })
    : fallback;
  return toHex(ensureContrast(base, behind, 4.5));
}

/** Facts: the text colour, dimmed, tinted like the background if it has a tint. */
function secondaryFor(scene: Scene, background: string): string {
  const back = toOklch(parseHex(background));
  const text = toOklch(parseHex(scene.theme.colors.text));
  const tinted = back.c > 0.015;
  return toHex(
    fromOklch({
      l: tinted ? 0.85 : 0.827,
      c: tinted ? 0.02 : text.c * 1.2,
      h: tinted ? back.h : text.h,
    }),
  );
}

/** Cover: a very dark shade of the cover's main colour. */
function coverBackground(scene: Scene): string {
  const main = scene.art?.info.main;
  if (!main || main.c < 0.02) {
    return scene.card.spotify
      ? SPOTIFY_BACKGROUND
      : scene.theme.colors.background;
  }
  return toHex(
    fromOklch({ l: 0.2, c: Math.min(main.c * 0.55, 0.04), h: main.h }),
  );
}

export async function backdrop(scene: Scene): Promise<Drawn> {
  const { card, theme, art } = scene;
  const background = theme.colors.background;
  const layers: Layer[] = [];
  if (art) {
    layers.push({
      kind: 'image',
      placed: await photo(art.data, {
        left: 0,
        top: 0,
        width: CARD.width,
        height: CARD.height,
      }),
    });
  }
  layers.push({
    kind: 'svg',
    svg: svg(
      linearFade('right', background, [
        [0, 0.94],
        [0.3, 0.78],
        [0.54, 0.28],
        [0.7, 0],
      ]) +
        linearFade('up', background, [
          [0, 0.9],
          [0.3, 0.35],
          [0.52, 0],
        ]),
    ),
  });
  layers.push(...(await grainOver(scene)));
  // Black bars, 28 px, top and bottom.
  layers.push({
    kind: 'svg',
    svg: svg(
      `<rect width="${CARD.width}" height="28" fill="${background}"/><rect y="${CARD.height - 28}" width="${CARD.width}" height="28" fill="${background}"/>`,
    ),
  });

  const fonts = new Fonts();
  const width = 720;
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.backdrop,
    maxWidth: width,
    wrap: 'balance',
    spacing: { letter: -0.01 },
  });
  const subtitle =
    card.subtitle && oneLine(fonts, theme.fonts.body, card.subtitle, 44, width);
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      h(
        'div',
        {
          position: 'absolute',
          left: 64,
          top: 76,
          bottom: 74,
          width,
          flexDirection: 'column',
          justifyContent: 'flex-end',
          color: theme.colors.text,
        },
        h(
          'div',
          {
            ...textStyle(fonts, theme.fonts.label, card.label, 44),
            lineHeight: 1,
            color: accentFor(scene, parseHex(background)),
          },
          card.label,
        ),
        h(
          'div',
          {
            flexDirection: 'column',
            marginTop: 14,
            ...textStyle(fonts, theme.fonts.title, card.heading, heading.size, {
              letter: -0.01,
            }),
            lineHeight: titleLineHeight(card.heading, 0.86),
          },
          ...lines(heading.lines),
        ),
        subtitle &&
          h(
            'div',
            {
              marginTop: 28,
              ...textStyle(fonts, theme.fonts.body, subtitle, 44),
              lineHeight: 1.15,
              whiteSpace: 'nowrap',
            },
            subtitle,
          ),
      ),
    ),
  });
  return { background, layers };
}

export async function screen(scene: Scene): Promise<Drawn> {
  const { card, theme, art } = scene;
  const background = theme.colors.background;
  const layers: Layer[] = [];
  if (art) {
    layers.push({
      kind: 'image',
      placed: await blurredBackdrop(art.data, {
        left: -120,
        top: -160,
        width: 1440,
        height: 810,
        blur: 70,
        saturation: 1.2,
        opacity: 0.6,
        canvas: CARD,
      }),
    });
  }
  layers.push({
    kind: 'svg',
    svg: svg(
      linearFade('up', background, [
        [0.04, 1],
        [0.48, 0.72],
        [1, 0.5],
      ]),
    ),
  });
  layers.push(...(await grainOver(scene)));
  if (art) {
    layers.push({
      kind: 'image',
      placed: await photo(art.data, {
        left: CARD.width - 744,
        top: 0,
        width: 744,
        height: 418,
      }),
    });
  }

  const fonts = new Fonts();
  const name =
    card.name && oneLine(fonts, theme.fonts.body, card.name, 48, 360);
  const facts =
    card.facts.length > 0 &&
    oneLine(fonts, theme.fonts.facts, card.facts.join(', '), 50, 360);
  // The starting size fits one line only; two lines must stay clear of the
  // thumbnail, so only at 72 px or smaller (PLAN.md section 6).
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.screen,
    maxWidth: CARD.width - 64 - 40,
    wrap: 'balance',
    twoLinesAt: 72,
    spacing: { letter: -0.01 },
  });
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      h(
        'div',
        {
          position: 'absolute',
          left: 64,
          top: 64,
          width: 360,
          flexDirection: 'column',
          gap: 14,
          color: theme.colors.text,
        },
        h(
          'div',
          {
            ...textStyle(fonts, theme.fonts.label, card.label, 44),
            lineHeight: 1,
            color: accentFor(scene, parseHex(background)),
          },
          card.label,
        ),
        name &&
          h(
            'div',
            {
              ...textStyle(
                fonts,
                { ...theme.fonts.body, weight: 600 },
                name,
                48,
              ),
              lineHeight: 1.1,
              whiteSpace: 'nowrap',
            },
            name,
          ),
        facts &&
          h(
            'div',
            {
              ...textStyle(fonts, theme.fonts.facts, facts, 50),
              lineHeight: 1,
              color: secondaryFor(scene, background),
            },
            facts,
          ),
      ),
      h(
        'div',
        {
          position: 'absolute',
          left: 64,
          right: 40,
          bottom: 52,
          flexDirection: 'column',
          color: theme.colors.text,
          ...textStyle(fonts, theme.fonts.title, card.heading, heading.size, {
            letter: -0.01,
          }),
          lineHeight: 1,
        },
        ...lines(heading.lines),
      ),
    ),
  });
  return { background, layers };
}

export async function cover(scene: Scene): Promise<Drawn> {
  const { card, theme, art } = scene;
  const background = coverBackground(scene);
  const layers: Layer[] = [...(await grainOver(scene))];
  if (art) {
    layers.push({
      kind: 'image',
      placed: await photo(art.data, {
        left: 64,
        top: 75,
        width: 480,
        height: 480,
        radius: theme.corners,
        ...(card.spotify ? { fit: 'contain' as const } : {}),
      }),
    });
  }

  const fonts = new Fonts();
  const width = CARD.width - 604 - 48;
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.cover,
    maxWidth: width,
    wrap: 'greedy',
    spacing: { letter: -0.01 },
  });
  const name =
    card.name &&
    oneLine(fonts, { ...theme.fonts.body, weight: 600 }, card.name, 46, width);
  let facts =
    card.facts.length > 0 &&
    oneLine(fonts, theme.fonts.facts, card.facts.join(', '), 46, width);
  if (card.spotify) {
    // Where the name ends: label, gap, title lines, gap, name.
    const contentBottom =
      75 +
      44 +
      34 +
      heading.lines.length * heading.size * 0.96 +
      (name ? 28 + 46 * 1.1 : 0);
    const placed = await logoAtFoot({
      // Green only on Spotify's own black; white on a tinted background.
      color: background === SPOTIFY_BACKGROUND ? 'Green' : 'White',
      area: { left: 604, right: CARD.width - 48 },
      line: {
        textWidth: facts ? textWidth(fonts, theme.fonts.facts, facts, 46) : 0,
        top: 75 + 480 - 46,
        height: 46,
      },
      contentBottom,
    });
    if (placed.shortenTo !== undefined && facts) {
      facts = oneLine(
        fonts,
        theme.fonts.facts,
        card.facts.join(', '),
        46,
        placed.shortenTo,
      );
    }
    layers.push({ kind: 'image', placed: placed.logo });
  }
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      h(
        'div',
        {
          position: 'absolute',
          left: 604,
          right: 48,
          top: 75,
          height: 480,
          flexDirection: 'column',
          color: theme.colors.text,
        },
        h(
          'div',
          {
            ...textStyle(fonts, theme.fonts.label, card.label, 44),
            lineHeight: 1,
            color: accentFor(scene, parseHex(background)),
          },
          card.label,
        ),
        h(
          'div',
          {
            flexDirection: 'column',
            marginTop: 34,
            ...textStyle(fonts, theme.fonts.title, card.heading, heading.size, {
              letter: -0.01,
            }),
            lineHeight: titleLineHeight(card.heading, 0.96),
          },
          ...lines(heading.lines),
        ),
        name &&
          h(
            'div',
            {
              marginTop: 28,
              ...textStyle(
                fonts,
                { ...theme.fonts.body, weight: 600 },
                name,
                46,
              ),
              lineHeight: 1.1,
              whiteSpace: 'nowrap',
            },
            name,
          ),
        facts &&
          h(
            'div',
            {
              marginTop: 'auto',
              ...textStyle(fonts, theme.fonts.facts, facts, 46),
              lineHeight: 1,
              color: secondaryFor(scene, background),
              whiteSpace: 'nowrap',
            },
            facts,
          ),
      ),
    ),
  });
  return { background, layers };
}

/**
 * Plain (new design): no photo. The Backdrop's bars, grain and type, with
 * the category icon in the label colour and a faint glow behind it, like the
 * profile picture's amber dot.
 */
export async function plain(scene: Scene): Promise<Drawn> {
  const { card, theme } = scene;
  const background = theme.colors.background;
  const accent = accentFor(scene, parseHex(background));
  const icon = { x: CARD.width - 64 - 132, y: 64, size: 132 };
  const layers: Layer[] = [
    {
      kind: 'svg',
      svg: svg(
        radialGlow(accent, 0.16, {
          left: icon.x + icon.size / 2 - 560,
          top: icon.y + icon.size / 2 - 440,
          width: 1120,
          height: 880,
        }),
      ),
    },
    ...(await grainOver(scene)),
    {
      kind: 'svg',
      svg: svg(
        `<rect width="${CARD.width}" height="28" fill="${background}"/><rect y="${CARD.height - 28}" width="${CARD.width}" height="28" fill="${background}"/>${iconSvg(card.icon ?? card.category, { ...icon, color: accent, stroke: 7 })}`,
      ),
    },
  ];

  const fonts = new Fonts();
  const width = CARD.width - 128;
  const label = oneLine(
    fonts,
    theme.fonts.label,
    card.label,
    44,
    width - icon.size - 40,
  );
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.plain,
    maxWidth: width,
    wrap: 'balance',
    spacing: { letter: -0.01 },
  });
  const line = card.subtitle ?? card.name;
  const subtitle = line && oneLine(fonts, theme.fonts.body, line, 44, width);
  const facts =
    card.facts.length > 0 &&
    oneLine(fonts, theme.fonts.facts, card.facts.join(', '), 44, width);
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      h(
        'div',
        {
          position: 'absolute',
          left: 64,
          top: 76,
          ...textStyle(fonts, theme.fonts.label, label, 44),
          lineHeight: 1,
          color: accent,
          whiteSpace: 'nowrap',
        },
        label,
      ),
      h(
        'div',
        {
          position: 'absolute',
          left: 64,
          bottom: 74,
          width,
          flexDirection: 'column',
          color: theme.colors.text,
        },
        h(
          'div',
          {
            flexDirection: 'column',
            ...textStyle(fonts, theme.fonts.title, card.heading, heading.size, {
              letter: -0.01,
            }),
            lineHeight: titleLineHeight(card.heading, 0.86),
          },
          ...lines(heading.lines),
        ),
        subtitle &&
          h(
            'div',
            {
              marginTop: 28,
              ...textStyle(fonts, theme.fonts.body, subtitle, 44),
              lineHeight: 1.15,
              whiteSpace: 'nowrap',
            },
            subtitle,
          ),
        facts &&
          h(
            'div',
            {
              marginTop: subtitle ? 10 : 28,
              ...textStyle(fonts, theme.fonts.facts, facts, 44),
              lineHeight: 1,
              color: secondaryFor(scene, background),
              whiteSpace: 'nowrap',
            },
            facts,
          ),
      ),
    ),
  });
  return { background, layers };
}

/**
 * List (new design): the first picture blurred behind, as on Screen, with
 * the rows on the right.
 */
export async function list(scene: Scene): Promise<Drawn> {
  const { theme, art } = scene;
  const background = theme.colors.background;
  const accent = accentFor(scene, parseHex(background));
  const secondary = secondaryFor(scene, background);
  const under: Layer[] = [];
  if (art) {
    under.push({
      kind: 'image',
      placed: await blurredBackdrop(art.data, {
        left: -120,
        top: -160,
        width: 1440,
        height: 810,
        blur: 70,
        saturation: 1.2,
        opacity: 0.45,
        canvas: CARD,
      }),
    });
  }
  under.push(
    {
      kind: 'svg',
      svg: svg(
        `<rect width="${CARD.width}" height="${CARD.height}" fill="${background}" fill-opacity="0.45"/>` +
          linearFade('right', background, [
            [0, 0.85],
            [0.38, 0.5],
            [0.7, 0.2],
          ]),
      ),
    },
    ...(await grainOver(scene)),
  );
  return drawList(
    scene,
    {
      column: { left: 64, top: 76, bottom: 74, width: 330 },
      label: (fonts, text, width) => {
        const fitted = someLines(fonts, theme.fonts.label, text, 44, width, 2, {
          balance: true,
        });
        return h(
          'div',
          {
            flexDirection: 'column',
            ...textStyle(fonts, theme.fonts.label, fitted.join(' '), 44),
            lineHeight: 1.05,
            color: accent,
          },
          ...lines(fitted),
        );
      },
      heading: {
        role: theme.fonts.title,
        size: 84,
        sizes: theme.titleSizes.list,
        color: theme.colors.text,
        spacing: { letter: -0.01 },
        lineHeight: 0.9,
        gap: 18,
      },
      foot: { role: theme.fonts.facts, size: 44, color: secondary },
      rows: { left: 460, right: CARD.width - 64, top: 64, height: 72, gap: 14 },
      art: { radius: theme.corners, tile: '#1C1C22', icon: accent },
      title: {
        role: { ...theme.fonts.body, weight: 600 },
        size: 40,
        color: theme.colors.text,
      },
      detail: { role: theme.fonts.facts, size: 44, color: secondary },
    },
    { under, background },
  );
}
