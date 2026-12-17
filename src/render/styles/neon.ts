import { neonPhoto, photo } from '../art.js';
import type { Drawn, Layer, Scene } from '../card.js';
import {
  CARD,
  Fonts,
  lines,
  oneLine,
  rgba,
  root,
  someLines,
  svg,
  textStyle,
  textWidth,
  title,
} from '../card.js';
import { iconSvg } from '../icons.js';
import { drawList } from './list.js';
import { boxGlow, linearFade, radialGlow } from '../shapes.js';
import { logoAtFoot } from '../spotify.js';
import type { Theme } from '../themes.js';
import { titleLineHeight } from '../text.js';
import { h } from '../vector.js';

// Neon: design/cards/neon-*.html. A cut-corner frame glowing from cyan to
// magenta, tinted artwork and glowing titles.

const FRAME_PATH = 'M80 26 H1174 V550 L1120 604 H26 V80 Z';

/** The frame, as in the approved files, in the theme's two colours. */
function frame(theme: Theme): string {
  const from = theme.colors.accent;
  const to = theme.colors.glow ?? theme.colors.secondary;
  return svg(
    `<defs><linearGradient id="edge" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient><filter id="glow" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="9"/></filter></defs><path d="${FRAME_PATH}" fill="none" stroke="url(#edge)" stroke-width="9" opacity="0.75" filter="url(#glow)"/><path d="${FRAME_PATH}" fill="none" stroke="url(#edge)" stroke-width="3.5"/>`,
  );
}

const glowOf = (theme: Theme) => theme.colors.glow ?? theme.colors.accent;

export async function backdrop(scene: Scene): Promise<Drawn> {
  const { card, theme, art } = scene;
  const background = theme.colors.background;
  const layers: Layer[] = [];
  if (art) {
    layers.push({
      kind: 'image',
      placed: await neonPhoto(art.data, {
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
        [0, 0.9],
        [0.36, 0.66],
        [0.64, 0],
      ]),
    ),
  });
  layers.push({ kind: 'svg', svg: frame(theme) });

  const fonts = new Fonts();
  const width = 720;
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.backdrop,
    maxWidth: width,
    wrap: 'balance',
    spacing: { letter: -0.025 },
  });
  const subtitle =
    card.subtitle && oneLine(fonts, theme.fonts.body, card.subtitle, 42, width);
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      h(
        'div',
        {
          position: 'absolute',
          left: 78,
          top: 84,
          bottom: 76,
          width,
          flexDirection: 'column',
          color: theme.colors.text,
        },
        h(
          'div',
          {
            ...textStyle(fonts, theme.fonts.label, card.label, 42),
            lineHeight: 1,
            color: theme.colors.accent,
          },
          card.label,
        ),
        h(
          'div',
          {
            flexDirection: 'column',
            marginTop: 'auto',
            ...textStyle(fonts, theme.fonts.title, card.heading, heading.size, {
              letter: -0.025,
            }),
            lineHeight: titleLineHeight(card.heading, 0.94),
            textShadow: `0 0 34px ${rgba(glowOf(theme), 0.75)}`,
          },
          ...lines(heading.lines),
        ),
        subtitle &&
          h(
            'div',
            {
              marginTop: 26,
              ...textStyle(fonts, theme.fonts.body, subtitle, 42),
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
  const glow = glowOf(theme);
  const thumb = {
    left: CARD.width - 70 - 644,
    top: 70,
    width: 644,
    height: 362,
  };
  const layers: Layer[] = [
    {
      kind: 'svg',
      svg: svg(
        radialGlow(glow, 0.34, {
          left: 480,
          top: -220,
          width: 900,
          height: 700,
        }),
      ),
    },
    { kind: 'svg', svg: frame(theme) },
  ];

  const fonts = new Fonts();
  const name =
    card.name && oneLine(fonts, theme.fonts.body, card.name, 46, 340);
  const facts =
    card.facts.length > 0 &&
    oneLine(fonts, theme.fonts.facts, card.facts.join(', '), 46, 340);
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      h(
        'div',
        {
          position: 'absolute',
          left: 78,
          top: 84,
          width: 340,
          flexDirection: 'column',
          gap: 16,
          color: theme.colors.text,
        },
        h(
          'div',
          {
            ...textStyle(fonts, theme.fonts.label, card.label, 42),
            lineHeight: 1,
            color: theme.colors.accent,
          },
          card.label,
        ),
        name &&
          h(
            'div',
            {
              ...textStyle(fonts, theme.fonts.body, name, 46),
              lineHeight: 1.08,
              whiteSpace: 'nowrap',
            },
            name,
          ),
        facts &&
          h(
            'div',
            {
              ...textStyle(fonts, theme.fonts.facts, facts, 46),
              lineHeight: 1,
              color: theme.colors.secondary,
              whiteSpace: 'nowrap',
            },
            facts,
          ),
      ),
    ),
  });

  if (art) {
    layers.push({
      kind: 'svg',
      svg: svg(
        boxGlow(
          thumb,
          { color: glow, spread: 3 },
          { color: glow, alpha: 0.7, blur: 44 },
        ),
      ),
    });
    layers.push({ kind: 'image', placed: await photo(art.data, thumb) });
  }

  // Drawn after the thumbnail, as in the approved file. Two lines only at
  // 60 px or smaller, below the thumbnail (PLAN.md section 6).
  const titleFonts = new Fonts();
  const heading = title(titleFonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.screen,
    maxWidth: CARD.width - 78 - 70,
    wrap: 'balance',
    twoLinesAt: 60,
    spacing: { letter: -0.035 },
  });
  layers.push({
    kind: 'text',
    fonts: titleFonts.files,
    node: root(
      h(
        'div',
        {
          position: 'absolute',
          left: 78,
          right: 70,
          bottom: 72,
          flexDirection: 'column',
          color: theme.colors.text,
          ...textStyle(
            titleFonts,
            theme.fonts.title,
            card.heading,
            heading.size,
            {
              letter: -0.035,
            },
          ),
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
  const background = theme.colors.background;
  const layers: Layer[] = [
    {
      kind: 'svg',
      svg: svg(
        radialGlow(theme.colors.accent, 0.3, {
          left: -160,
          top: -60,
          width: 940,
          height: 760,
        }),
      ),
    },
    { kind: 'svg', svg: frame(theme) },
  ];
  if (art) {
    layers.push({
      kind: 'image',
      placed: await photo(art.data, {
        left: 84,
        top: 95,
        width: 440,
        height: 440,
        radius: theme.corners,
        ...(card.spotify ? { fit: 'contain' as const } : {}),
      }),
    });
  }

  const fonts = new Fonts();
  const width = CARD.width - 580 - 64;
  const label = oneLine(fonts, theme.fonts.label, card.label, 42, width);
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.cover,
    maxWidth: width,
    wrap: 'greedy',
    spacing: { letter: -0.03 },
  });
  const name =
    card.name && oneLine(fonts, theme.fonts.body, card.name, 46, width);
  let facts =
    card.facts.length > 0 &&
    oneLine(fonts, theme.fonts.facts, card.facts.join(', '), 42, width);
  if (card.spotify) {
    // Where the name ends: label, gap, title lines, gap, name.
    const contentBottom =
      95 +
      42 +
      34 +
      heading.lines.length * heading.size +
      (name ? 26 + 46 * 1.1 : 0);
    const placed = await logoAtFoot({
      color: 'White',
      area: { left: 580, right: CARD.width - 64 },
      line: {
        textWidth: facts ? textWidth(fonts, theme.fonts.facts, facts, 42) : 0,
        top: 95 + 440 - 42,
        height: 42,
      },
      contentBottom,
    });
    if (placed.shortenTo !== undefined && facts) {
      facts = oneLine(
        fonts,
        theme.fonts.facts,
        card.facts.join(', '),
        42,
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
          left: 580,
          right: 64,
          top: 95,
          height: 440,
          flexDirection: 'column',
          color: theme.colors.text,
        },
        h(
          'div',
          {
            ...textStyle(fonts, theme.fonts.label, label, 42),
            lineHeight: 1,
            color: theme.colors.accent,
            whiteSpace: 'nowrap',
          },
          label,
        ),
        h(
          'div',
          {
            flexDirection: 'column',
            marginTop: 34,
            ...textStyle(fonts, theme.fonts.title, card.heading, heading.size, {
              letter: -0.03,
            }),
            lineHeight: 1,
            textShadow: `0 0 30px ${rgba(theme.colors.accent, 0.6)}`,
          },
          ...lines(heading.lines),
        ),
        name &&
          h(
            'div',
            {
              marginTop: 26,
              ...textStyle(fonts, theme.fonts.body, name, 46),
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
              ...textStyle(fonts, theme.fonts.facts, facts, 42),
              lineHeight: 1,
              color: theme.colors.secondary,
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
 * Plain (new design): no photo. The frame and a magenta glow, with the
 * category icon glowing in cyan at the top right.
 */
export function plain(scene: Scene): Promise<Drawn> {
  const { card, theme } = scene;
  const background = theme.colors.background;
  const glow = glowOf(theme);
  const icon = { x: 1174 - 84 - 132, y: 84, size: 132 };
  const iconMarkup = (extra?: string) =>
    iconSvg(card.icon ?? card.category, {
      ...icon,
      color: theme.colors.accent,
      stroke: 6,
      ...(extra ? { extra } : {}),
    });
  const layers: Layer[] = [
    {
      kind: 'svg',
      svg: svg(
        radialGlow(glow, 0.3, {
          left: 560,
          top: -200,
          width: 900,
          height: 760,
        }),
      ),
    },
    { kind: 'svg', svg: frame(theme) },
    {
      kind: 'svg',
      svg: svg(
        `<defs><filter id="iconglow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="9"/></filter></defs>${iconMarkup('opacity="0.8" filter="url(#iconglow)"')}${iconMarkup()}`,
      ),
    },
  ];

  const fonts = new Fonts();
  const width = 1118 - 78;
  const label = oneLine(
    fonts,
    theme.fonts.label,
    card.label,
    42,
    width - icon.size - 40,
  );
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.plain,
    maxWidth: width,
    wrap: 'balance',
    spacing: { letter: -0.025 },
  });
  const line = card.subtitle ?? card.name;
  const subtitle = line && oneLine(fonts, theme.fonts.body, line, 42, width);
  const facts =
    card.facts.length > 0 &&
    oneLine(fonts, theme.fonts.facts, card.facts.join(', '), 42, width);
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      h(
        'div',
        {
          position: 'absolute',
          left: 78,
          top: 84,
          ...textStyle(fonts, theme.fonts.label, label, 42),
          lineHeight: 1,
          color: theme.colors.accent,
          whiteSpace: 'nowrap',
        },
        label,
      ),
      h(
        'div',
        {
          position: 'absolute',
          left: 78,
          bottom: 76,
          width,
          flexDirection: 'column',
          color: theme.colors.text,
        },
        h(
          'div',
          {
            flexDirection: 'column',
            ...textStyle(fonts, theme.fonts.title, card.heading, heading.size, {
              letter: -0.025,
            }),
            lineHeight: titleLineHeight(card.heading, 0.94),
            textShadow: `0 0 34px ${rgba(glow, 0.75)}`,
          },
          ...lines(heading.lines),
        ),
        subtitle &&
          h(
            'div',
            {
              marginTop: 26,
              ...textStyle(fonts, theme.fonts.body, subtitle, 42),
              lineHeight: 1.15,
              whiteSpace: 'nowrap',
            },
            subtitle,
          ),
        facts &&
          h(
            'div',
            {
              marginTop: subtitle ? 12 : 26,
              ...textStyle(fonts, theme.fonts.facts, facts, 42),
              lineHeight: 1,
              color: theme.colors.secondary,
              whiteSpace: 'nowrap',
            },
            facts,
          ),
      ),
    ),
  });
  return Promise.resolve({ background, layers });
}

/** List (new design): the frame and glow, rows with magenta-ringed art. */
export async function list(scene: Scene): Promise<Drawn> {
  const { theme } = scene;
  const background = theme.colors.background;
  const glow = glowOf(theme);
  return drawList(
    scene,
    {
      column: { left: 78, top: 84, bottom: 76, width: 320 },
      label: (fonts, text, width) => {
        const fitted = someLines(fonts, theme.fonts.label, text, 42, width, 2, {
          balance: true,
        });
        return h(
          'div',
          {
            flexDirection: 'column',
            ...textStyle(fonts, theme.fonts.label, fitted.join(' '), 42),
            lineHeight: 1.05,
            color: theme.colors.accent,
          },
          ...lines(fitted),
        );
      },
      heading: {
        role: theme.fonts.title,
        size: 64,
        sizes: theme.titleSizes.list,
        color: theme.colors.text,
        spacing: { letter: -0.025 },
        lineHeight: 0.98,
        gap: 22,
        style: { textShadow: `0 0 30px ${rgba(glow, 0.75)}` },
      },
      foot: {
        role: theme.fonts.facts,
        size: 42,
        color: theme.colors.secondary,
      },
      rows: { left: 452, right: 1110, top: 70, height: 72, gap: 14 },
      art: { radius: 0, tile: '#1F1240', icon: theme.colors.accent },
      behindArt: (box) => boxGlow(box, { color: glow, spread: 2 }, undefined),
      title: { role: theme.fonts.body, size: 40, color: theme.colors.text },
      detail: {
        role: theme.fonts.facts,
        size: 40,
        color: theme.colors.secondary,
      },
    },
    {
      under: [
        {
          kind: 'svg',
          svg: svg(
            radialGlow(glow, 0.26, {
              left: 460,
              top: -160,
              width: 900,
              height: 900,
            }),
          ),
        },
        { kind: 'svg', svg: frame(theme) },
      ],
      background,
    },
  );
}
