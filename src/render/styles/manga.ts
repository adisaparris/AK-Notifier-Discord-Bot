import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { framedTilted, mangaPanel, photo } from '../art.js';
import type { Drawn, Layer, Scene, SoundEffect } from '../card.js';
import {
  CARD,
  Fonts,
  lines,
  oneLine,
  root,
  someLines,
  svg,
  textStyle,
  textWidth,
  title,
} from '../card.js';
import { familyFiles, hasGlyphs } from '../fonts.js';
import { iconSvg } from '../icons.js';
import { logoBesideFoot } from '../spotify.js';
import { drawList } from './list.js';
import { splitGraphemes } from '../text.js';
import type { Theme } from '../themes.js';
import type { Node } from '../vector.js';
import { h } from '../vector.js';

// Manga: design/cards/manga-*.html. Black ink panels on white, halftone
// artwork, red label boxes, and a red sound effect on the Backdrop layout.

interface Shapes {
  speedLines: string;
  dots: [number, number, number][];
}

let shapes: Shapes | undefined;
function mangaShapes(): Shapes {
  shapes ??= JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL('../../../assets/manga-shapes.json', import.meta.url),
      ),
      'utf8',
    ),
  ) as Shapes;
  return shapes;
}

const INK = (theme: Theme) => theme.colors.text;
/** The outer frame and the white margin outside it, shared by two layouts. */
const frameAndMargin = (ink: string, paper: string) =>
  `<rect x="24" y="24" width="1152" height="582" fill="none" stroke="${ink}" stroke-width="10"/><path d="M0 0H1200V630H0ZM19 19V611H1181V19Z" fill="${paper}" fill-rule="evenodd"/>`;

/** The red label box. */
function labelBox(
  fonts: Fonts,
  theme: Theme,
  text: string,
  position: { left: number; top: number } | undefined,
  maxWidth: number,
  spacing: { letter?: number; word: number },
  maxLines = 1,
): Node {
  const fitted = someLines(
    fonts,
    theme.fonts.label,
    text,
    40,
    maxWidth - 44,
    maxLines,
    {
      spacing,
      balance: true,
    },
  );
  return h(
    'div',
    {
      ...(position ? { position: 'absolute', ...position } : {}),
      flexDirection: 'column',
      padding: '10px 22px 14px',
      background: theme.colors.accent,
      color: theme.colors.background,
      ...textStyle(fonts, theme.fonts.label, fitted.join(' '), 40, spacing),
      lineHeight: 1,
    },
    ...lines(fitted),
  );
}

// ---- sound effects ------------------------------------------------------

interface Glyph {
  char: string;
  /** Where the glyph's baseline centre goes, in the 300x470 box. */
  x: number;
  y: number;
  rotate: number;
  size?: number;
  /** Baseline shift, as SVG dy. */
  dy?: number;
}

// ゴーン is the approved sample's bell toll. Real alerts use ドーン and キター
// only (PLAN.md section 6); the positions follow the approved sample.
const LONG_VOWEL = {
  char: 'ー',
  x: 212,
  y: 216,
  rotate: 98,
  size: 118,
  dy: 42,
};
const SOUND_EFFECTS: Record<SoundEffect, { glyphs: Glyph[]; says: string }> = {
  bell: {
    says: 'the toll of a bell',
    glyphs: [
      { char: 'ゴ', x: 206, y: 138, rotate: 8 },
      LONG_VOWEL,
      { char: 'ン', x: 196, y: 400, rotate: -6 },
    ],
  },
  boom: {
    says: 'boom',
    glyphs: [
      { char: 'ド', x: 206, y: 138, rotate: 8 },
      LONG_VOWEL,
      { char: 'ン', x: 196, y: 400, rotate: -6 },
    ],
  },
  kita: {
    says: "it's here!",
    glyphs: [
      { char: 'キ', x: 204, y: 138, rotate: 8 },
      { char: 'タ', x: 194, y: 290, rotate: -5 },
      { ...LONG_VOWEL, x: 206, y: 352 },
    ],
  },
};

/** What a sound effect says, for the alt text. */
export function soundEffectMeaning(effect: SoundEffect): string {
  return SOUND_EFFECTS[effect].says;
}

/**
 * The sound effect as SVG paths: each glyph outlined from the font, drawn
 * with a thick white outline under the red fill (paint-order: stroke).
 */
function soundEffect(theme: Theme, effect: SoundEffect): string {
  const { glyphs } = SOUND_EFFECTS[effect];
  const files = familyFiles(
    theme.fonts.title.family,
    theme.fonts.title.weight,
    glyphs.map((glyph) => glyph.char).join(''),
  );
  const parts = glyphs.map((glyph) => {
    const size = glyph.size ?? 138;
    const [char] = splitGraphemes(glyph.char);
    const file =
      files.find((candidate) => char && hasGlyphs(candidate.font, char)) ??
      files[0];
    if (!file || !char) return '';
    const advance = file.font.getAdvanceWidth(char, size);
    const d = file.font
      .getPath(char, -advance / 2, glyph.dy ?? 0, size)
      .toPathData(2);
    return `<g transform="translate(${glyph.x} ${glyph.y}) rotate(${glyph.rotate})"><path d="${d}" fill="none" stroke="${theme.colors.background}" stroke-width="18" stroke-linejoin="round"/><path d="${d}" fill="${theme.colors.accent}"/></g>`;
  });
  // The approved box: 300x470, 20 px from the right, 34 px from the top.
  return `<g transform="translate(${CARD.width - 20 - 300} 34)">${parts.join('')}</g>`;
}

// ---- layouts --------------------------------------------------------------

export async function backdrop(scene: Scene): Promise<Drawn> {
  const { card, theme, art } = scene;
  const ink = INK(theme);
  const paper = theme.colors.background;
  const layers: Layer[] = [];
  if (art) {
    layers.push({
      kind: 'image',
      placed: await mangaPanel(art.data, {
        canvas: CARD,
        art: { left: 12, top: 0, width: CARD.width, height: CARD.height },
        polygon: [
          [660, 24],
          [1176, 24],
          [1176, 606],
          [516, 606],
        ],
      }),
    });
  }
  layers.push({
    kind: 'svg',
    svg: svg(
      `<path d="M660 24H1176V606H516Z" fill="none" stroke="${ink}" stroke-width="10"/><path d="M24 24H632L488 606H24Z" fill="${paper}" stroke="${ink}" stroke-width="10"/>`,
    ),
  });

  const fonts = new Fonts();
  const titleSpacing = { letter: -0.035 };
  // The panel narrows as it goes down; 460 px clears its slanted edge
  // under the second line of the largest title.
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.backdrop,
    maxWidth: 460,
    wrap: 'balance',
    spacing: titleSpacing,
  });
  const subtitleSpacing = { letter: -0.02, word: 0.12 };
  const subtitle = card.subtitle
    ? someLines(fonts, theme.fonts.body, card.subtitle, 40, 420, 2, {
        spacing: subtitleSpacing,
        balance: true,
      })
    : undefined;
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      labelBox(fonts, theme, card.label, { left: 62, top: 62 }, 520, {
        word: 0.1,
      }),
      h(
        'div',
        {
          position: 'absolute',
          left: 62,
          top: 172,
          flexDirection: 'column',
          color: ink,
          ...textStyle(
            fonts,
            theme.fonts.title,
            card.heading,
            heading.size,
            titleSpacing,
          ),
          lineHeight: 1.08,
        },
        ...lines(heading.lines),
      ),
      subtitle &&
        h(
          'div',
          {
            position: 'absolute',
            left: 62,
            bottom: 64,
            width: 420,
            flexDirection: 'column',
            color: ink,
            ...textStyle(
              fonts,
              theme.fonts.body,
              subtitle.join(' '),
              40,
              subtitleSpacing,
            ),
            lineHeight: 1.24,
          },
          ...lines(subtitle),
        ),
    ),
  });
  if (card.soundEffect) {
    layers.push({
      kind: 'svg',
      svg: svg(soundEffect(theme, card.soundEffect)),
    });
  }
  return { background: paper, layers };
}

export async function screen(scene: Scene): Promise<Drawn> {
  const { card, theme, art } = scene;
  const ink = INK(theme);
  const paper = theme.colors.background;
  const layers: Layer[] = [
    {
      kind: 'svg',
      svg: svg(
        `<path d="${mangaShapes().speedLines}" fill="${ink}"/><path d="M24 440 L1176 392 V606 H24Z" fill="${paper}" stroke="${ink}" stroke-width="10"/>${frameAndMargin(ink, paper)}`,
      ),
    },
  ];
  if (art) {
    layers.push({
      kind: 'image',
      placed: await framedTilted(art.data, {
        left: CARD.width - 64 - 624,
        top: 54,
        width: 624,
        height: 360,
        border: 10,
        color: ink,
        degrees: -2.4,
      }),
    });
  }

  const fonts = new Fonts();
  const nameSpacing = { letter: -0.03 };
  // The name stacks onto two lines, as in the approved file, in a box that
  // stays clear of the thumbnail.
  const name = card.name
    ? title(fonts, theme.fonts.body, card.name, {
        sizes: [44, 44],
        maxWidth: 380,
        wrap: 'balance',
        preferTwoLines: true,
        spacing: nameSpacing,
      }).lines
    : undefined;
  const facts =
    card.facts.length > 0
      ? oneLine(fonts, theme.fonts.facts, card.facts.join(', '), 42, 400)
      : undefined;
  const titleSpacing = { letter: -0.035, word: 0.14 };
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.screen,
    maxWidth: CARD.width - 62 - 50,
    wrap: 'balance',
    preferTwoLines: true,
    spacing: titleSpacing,
  });
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      labelBox(fonts, theme, card.label, { left: 62, top: 62 }, 420, {
        word: 0.1,
      }),
      name &&
        h(
          'div',
          {
            position: 'absolute',
            left: 62,
            top: 166,
            padding: '14px 22px 18px',
            background: paper,
            border: `7px solid ${ink}`,
            flexDirection: 'column',
            color: ink,
            ...textStyle(
              fonts,
              theme.fonts.body,
              name.join(' '),
              44,
              nameSpacing,
            ),
            lineHeight: 1.12,
          },
          ...lines(name),
        ),
      facts &&
        h(
          'div',
          {
            position: 'absolute',
            left: 62,
            top: 334,
            padding: '8px 20px 12px',
            background: ink,
            color: paper,
            ...textStyle(fonts, theme.fonts.facts, facts, 42),
            lineHeight: 1,
            whiteSpace: 'nowrap',
          },
          facts,
        ),
      h(
        'div',
        {
          position: 'absolute',
          left: 62,
          right: 50,
          bottom: 50,
          flexDirection: 'column',
          color: ink,
          ...textStyle(
            fonts,
            theme.fonts.title,
            card.heading,
            heading.size,
            titleSpacing,
          ),
          lineHeight: 1.12,
        },
        ...lines(heading.lines),
      ),
    ),
  });
  return { background: paper, layers };
}

export async function cover(scene: Scene): Promise<Drawn> {
  const { card, theme, art } = scene;
  const ink = INK(theme);
  const paper = theme.colors.background;
  const dots = mangaShapes()
    .dots.map(
      ([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r.toFixed(1)}"/>`,
    )
    .join('');
  const layers: Layer[] = [
    {
      kind: 'svg',
      svg: svg(
        `<g fill="${ink}">${dots}</g><path d="M560 24H1176V606H470Z" fill="${paper}" stroke="${ink}" stroke-width="10"/>${frameAndMargin(ink, paper)}`,
      ),
    },
  ];
  // The cover's two rings: box-shadow 0 0 0 10px paper, 0 0 0 20px ink.
  layers.push({
    kind: 'svg',
    svg: svg(
      `<rect x="50" y="85" width="460" height="460" rx="28" fill="${ink}"/><rect x="60" y="95" width="440" height="440" rx="18" fill="${paper}"/>`,
    ),
  });
  if (art) {
    layers.push({
      kind: 'image',
      placed: await photo(art.data, {
        left: 70,
        top: 105,
        width: 420,
        height: 420,
        radius: theme.corners,
        ...(card.spotify ? { fit: 'contain' as const } : {}),
      }),
    });
  }

  const fonts = new Fonts();
  const titleSpacing = { letter: -0.04, word: 0.14 };
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.cover,
    maxWidth: CARD.width - 572 - 36,
    wrap: 'greedy',
    spacing: titleSpacing,
  });
  const footSpacing = { letter: -0.025, word: 0.1 };
  const footWidth = CARD.width - 556 - 36;
  let foot = [
    card.name &&
      oneLine(fonts, theme.fonts.body, card.name, 41, footWidth, footSpacing),
    card.facts.length > 0 &&
      oneLine(
        fonts,
        theme.fonts.facts,
        card.facts.join(', '),
        41,
        footWidth,
        footSpacing,
      ),
  ].filter((line): line is string => typeof line === 'string');
  if (card.spotify) {
    const placed = await logoBesideFoot({
      color: 'Black',
      area: { left: 556, right: CARD.width - 36 },
      bottom: CARD.height - 60,
      lineHeight: 41 * 1.32,
      lines: foot,
      widthOf: (line) =>
        textWidth(fonts, theme.fonts.body, line, 41, footSpacing),
      shorten: (line, maxWidth) =>
        oneLine(fonts, theme.fonts.body, line, 41, maxWidth, footSpacing),
    });
    foot = placed.lines;
    layers.push({ kind: 'image', placed: placed.logo });
  }
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      labelBox(
        fonts,
        theme,
        card.label,
        { left: 588, top: 62 },
        CARD.width - 588 - 36,
        {
          letter: -0.03,
          word: 0.14,
        },
      ),
      h(
        'div',
        {
          position: 'absolute',
          left: 572,
          right: 36,
          top: 168,
          flexDirection: 'column',
          color: ink,
          ...textStyle(
            fonts,
            theme.fonts.title,
            card.heading,
            heading.size,
            titleSpacing,
          ),
          lineHeight: 1.14,
        },
        ...lines(heading.lines),
      ),
      foot.length > 0 &&
        h(
          'div',
          {
            position: 'absolute',
            left: 556,
            bottom: 60,
            flexDirection: 'column',
            color: ink,
            ...textStyle(
              fonts,
              theme.fonts.body,
              foot.join(' '),
              41,
              footSpacing,
            ),
            lineHeight: 1.32,
          },
          ...lines(foot),
        ),
    ),
  });
  return { background: paper, layers };
}

/**
 * Plain (new design): no photo. A slanted white panel for the text, the
 * Cover layout's halftone dots behind it on the right, and the category icon
 * in an ink ring.
 */
export function plain(scene: Scene): Promise<Drawn> {
  const { card, theme } = scene;
  const ink = INK(theme);
  const paper = theme.colors.background;
  const dots = mangaShapes()
    .dots.map(
      ([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r.toFixed(1)}"/>`,
    )
    .join('');
  const ring = { x: 968, y: 315, r: 118 };
  const iconSize = 132;
  const layers: Layer[] = [
    {
      kind: 'svg',
      svg: svg(
        // The dots, mirrored so they grow towards the right edge.
        `<g fill="${ink}" transform="translate(${CARD.width} 0) scale(-1 1)">${dots}</g>` +
          `<path d="M24 24H740L640 606H24Z" fill="${paper}" stroke="${ink}" stroke-width="10"/>` +
          `<circle cx="${ring.x}" cy="${ring.y}" r="${ring.r + 10}" fill="${ink}"/><circle cx="${ring.x}" cy="${ring.y}" r="${ring.r}" fill="${paper}"/>` +
          iconSvg(card.icon ?? card.category, {
            x: ring.x - iconSize / 2,
            y: ring.y - iconSize / 2,
            size: iconSize,
            color: ink,
            stroke: 9,
          }) +
          frameAndMargin(ink, paper),
      ),
    },
  ];

  const fonts = new Fonts();
  const titleSpacing = { letter: -0.035 };
  // The panel's slanted edge reaches x = 680 at the second line's foot.
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.plain,
    maxWidth: 580,
    wrap: 'balance',
    spacing: titleSpacing,
  });
  const facts =
    card.facts.length > 0
      ? oneLine(fonts, theme.fonts.facts, card.facts.join(', '), 42, 480)
      : undefined;
  const subtitleSpacing = { letter: -0.02, word: 0.12 };
  const line = card.subtitle ?? card.name;
  const subtitle = line
    ? someLines(fonts, theme.fonts.body, line, 40, 500, 2, {
        spacing: subtitleSpacing,
        balance: true,
      })
    : undefined;
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      labelBox(fonts, theme, card.label, { left: 62, top: 62 }, 600, {
        word: 0.1,
      }),
      h(
        'div',
        {
          position: 'absolute',
          left: 62,
          top: 172,
          bottom: 64,
          flexDirection: 'column',
          alignItems: 'flex-start',
          color: ink,
        },
        h(
          'div',
          {
            flexDirection: 'column',
            ...textStyle(
              fonts,
              theme.fonts.title,
              card.heading,
              heading.size,
              titleSpacing,
            ),
            lineHeight: 1.08,
          },
          ...lines(heading.lines),
        ),
        facts &&
          h(
            'div',
            {
              marginTop: 'auto',
              padding: '8px 20px 12px',
              background: ink,
              color: paper,
              ...textStyle(fonts, theme.fonts.facts, facts, 42),
              lineHeight: 1,
              whiteSpace: 'nowrap',
            },
            facts,
          ),
        subtitle &&
          h(
            'div',
            {
              marginTop: facts ? 22 : 'auto',
              flexDirection: 'column',
              ...textStyle(
                fonts,
                theme.fonts.body,
                subtitle.join(' '),
                40,
                subtitleSpacing,
              ),
              lineHeight: 1.24,
            },
            ...lines(subtitle),
          ),
      ),
    ),
  });
  return Promise.resolve({ background: paper, layers });
}

/** List (new design): two ink panels, the rows in the wide one. */
export async function list(scene: Scene): Promise<Drawn> {
  const { theme } = scene;
  const ink = INK(theme);
  const paper = theme.colors.background;
  return drawList(
    scene,
    {
      column: { left: 62, top: 62, bottom: 64, width: 316 },
      label: (fonts, text, width) =>
        labelBox(fonts, theme, text, undefined, width, { word: 0.1 }, 2),
      heading: {
        role: theme.fonts.title,
        size: 56,
        sizes: theme.titleSizes.list,
        color: ink,
        spacing: { letter: -0.035 },
        lineHeight: 1.1,
        gap: 40,
      },
      foot: { role: theme.fonts.facts, size: 40, color: paper },
      footBox: (fonts, text, look) =>
        h(
          'div',
          {
            padding: '8px 20px 12px',
            background: ink,
            color: look.color,
            ...textStyle(fonts, look.role, text, look.size),
            lineHeight: 1,
            whiteSpace: 'nowrap',
          },
          text,
        ),
      rows: { left: 484, right: 1140, top: 64, height: 72, gap: 14 },
      art: { radius: 0, tile: paper, icon: ink },
      behindArt: (box) =>
        `<rect x="${box.left - 5}" y="${box.top - 5}" width="${box.width + 10}" height="${box.height + 10}" fill="${ink}"/>`,
      title: {
        role: theme.fonts.body,
        size: 40,
        color: ink,
        spacing: { letter: -0.03 },
      },
      detail: {
        role: theme.fonts.facts,
        size: 40,
        color: ink,
        spacing: { letter: -0.02 },
      },
    },
    {
      under: [
        {
          kind: 'svg',
          svg: svg(
            `<path d="M24 24H432L400 606H24Z" fill="${paper}" stroke="${ink}" stroke-width="10"/><path d="M460 24H1176V606H428Z" fill="${paper}" stroke="${ink}" stroke-width="10"/>`,
          ),
        },
      ],
      background: paper,
    },
  );
}
