import sharp from 'sharp';
import type { PhotoOptions } from '../art.js';
import { photo } from '../art.js';
import type { Drawn, Layer, Scene } from '../card.js';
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
import { iconSvg } from '../icons.js';
import { logoBesideFoot } from '../spotify.js';
import { drawList } from './list.js';
import type { Theme } from '../themes.js';
import type { Node } from '../vector.js';
import { titleLineHeight } from '../text.js';
import { h } from '../vector.js';

// Minimal: design/cards/minimal-*.html. Light paper, one blue dot, tight
// grotesque type and artwork in a rounded box on the right.

const BODY_SPACING = { letter: -0.01 };
const TITLE_SPACING = { letter: -0.045 };

/** Average lightness above which artwork gets a hairline edge. */
const LIGHT_ART = 0.8;

/**
 * The artwork in its rounded box. Very light artwork has no visible edge on
 * the paper background, so it gets a hairline in the text colour. Artwork
 * like the approved samples' is drawn without one.
 */
async function picture(
  theme: Theme,
  art: NonNullable<Scene['art']>,
  options: PhotoOptions,
): Promise<Layer[]> {
  const placed = await photo(art.data, options);
  const layers: Layer[] = [{ kind: 'image', placed }];
  if (art.info.lightness > LIGHT_ART) {
    const { width = 0, height = 0 } = await sharp(placed.png).metadata();
    const radius = options.radius ?? 0;
    layers.push({
      kind: 'svg',
      svg: svg(
        `<rect x="${placed.left + 1}" y="${placed.top + 1}" width="${width - 2}" height="${height - 2}" rx="${Math.max(0, radius - 1)}" fill="none" stroke="${theme.colors.text}" stroke-opacity="0.14" stroke-width="2"/>`,
      ),
    });
  }
  return layers;
}

/** The label: a 30 px dot in the accent colour, then the text. */
function label(
  fonts: Fonts,
  theme: Theme,
  text: string,
  width: number,
  maxLines = 1,
): Node {
  const fitted = someLines(
    fonts,
    theme.fonts.label,
    text,
    40,
    width - 48,
    maxLines,
    {
      balance: true,
    },
  );
  return h(
    'div',
    {
      alignItems: 'flex-start',
      gap: 18,
      ...textStyle(fonts, theme.fonts.label, fitted.join(' '), 40),
      lineHeight: 1,
    },
    h('div', {
      width: 30,
      height: 30,
      marginTop: 5,
      borderRadius: 15,
      background: theme.colors.accent,
      flexShrink: 0,
    }),
    h('div', { flexDirection: 'column', gap: 4 }, ...lines(fitted)),
  );
}

export async function backdrop(scene: Scene): Promise<Drawn> {
  const { card, theme, art } = scene;
  const layers: Layer[] = [];
  const fonts = new Fonts();
  const width = 620;
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.backdrop,
    maxWidth: width,
    wrap: 'balance',
    spacing: TITLE_SPACING,
  });
  const subtitle =
    card.subtitle &&
    oneLine(fonts, theme.fonts.body, card.subtitle, 42, width, BODY_SPACING);
  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      h(
        'div',
        {
          position: 'absolute',
          left: 80,
          top: 80,
          bottom: 76,
          width,
          flexDirection: 'column',
          color: theme.colors.text,
        },
        label(fonts, theme, card.label, width),
        h(
          'div',
          {
            flexDirection: 'column',
            marginTop: 'auto',
            ...textStyle(
              fonts,
              theme.fonts.title,
              card.heading,
              heading.size,
              TITLE_SPACING,
            ),
            lineHeight: titleLineHeight(card.heading, 0.94),
          },
          ...lines(heading.lines),
        ),
        subtitle &&
          h(
            'div',
            {
              marginTop: 30,
              ...textStyle(fonts, theme.fonts.body, subtitle, 42, BODY_SPACING),
              lineHeight: 1.15,
              color: theme.colors.secondary,
              whiteSpace: 'nowrap',
            },
            subtitle,
          ),
      ),
    ),
  });
  if (art) {
    layers.push(
      ...(await picture(theme, art, {
        left: CARD.width - 80 - 330,
        top: 80,
        width: 330,
        height: 470,
        position: { x: 0.8, y: 0.5 },
        radius: theme.corners,
      })),
    );
  }
  return { background: theme.colors.background, layers };
}

export async function screen(scene: Scene): Promise<Drawn> {
  const { card, theme, art } = scene;
  const fonts = new Fonts();
  const width = 480;
  const details = [
    card.name &&
      oneLine(fonts, theme.fonts.body, card.name, 42, width, BODY_SPACING),
    card.facts.length > 0 &&
      oneLine(
        fonts,
        theme.fonts.facts,
        card.facts.join(', '),
        42,
        width,
        BODY_SPACING,
      ),
  ].filter((line): line is string => typeof line === 'string');
  const layers: Layer[] = [
    {
      kind: 'text',
      fonts: fonts.files,
      node: root(
        h(
          'div',
          {
            position: 'absolute',
            left: 80,
            top: 80,
            width,
            flexDirection: 'column',
            color: theme.colors.text,
          },
          label(fonts, theme, card.label, width),
          details.length > 0 &&
            h(
              'div',
              {
                flexDirection: 'column',
                marginTop: 34,
                ...textStyle(
                  fonts,
                  theme.fonts.body,
                  details.join(' '),
                  42,
                  BODY_SPACING,
                ),
                lineHeight: 1.25,
                color: theme.colors.secondary,
              },
              ...lines(details),
            ),
        ),
      ),
    },
  ];
  if (art) {
    layers.push(
      ...(await picture(theme, art, {
        left: CARD.width - 80 - 448,
        top: 80,
        width: 448,
        height: 252,
        radius: theme.corners,
      })),
    );
  }

  const titleFonts = new Fonts();
  const heading = title(titleFonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.screen,
    maxWidth: CARD.width - 80 - 60,
    wrap: 'balance',
    spacing: TITLE_SPACING,
  });
  layers.push({
    kind: 'text',
    fonts: titleFonts.files,
    node: root(
      h(
        'div',
        {
          position: 'absolute',
          left: 80,
          right: 60,
          bottom: 72,
          flexDirection: 'column',
          color: theme.colors.text,
          ...textStyle(
            titleFonts,
            theme.fonts.title,
            card.heading,
            heading.size,
            TITLE_SPACING,
          ),
          lineHeight: titleLineHeight(card.heading, 0.98),
        },
        ...lines(heading.lines),
      ),
    ),
  });
  return { background: theme.colors.background, layers };
}

export async function cover(scene: Scene): Promise<Drawn> {
  const { card, theme, art } = scene;
  const fonts = new Fonts();
  const width = 640;
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.cover,
    maxWidth: width,
    wrap: 'greedy',
    spacing: TITLE_SPACING,
  });
  const nameStyle = { ...theme.fonts.body, weight: 600 };
  const name =
    card.name && oneLine(fonts, nameStyle, card.name, 42, width, BODY_SPACING);
  let facts =
    card.facts.length > 0 &&
    oneLine(
      fonts,
      theme.fonts.facts,
      card.facts.join(', '),
      42,
      width,
      BODY_SPACING,
    );
  const logoLayers: Layer[] = [];
  if (card.spotify) {
    const foot = [name, facts].filter((line): line is string => Boolean(line));
    const placed = await logoBesideFoot({
      color: 'Green',
      area: { left: 80, right: 80 + width },
      bottom: CARD.height - 76,
      lineHeight: 42 * 1.25,
      lines: foot,
      widthOf: (line) =>
        textWidth(
          fonts,
          line === name ? nameStyle : theme.fonts.facts,
          line,
          42,
          BODY_SPACING,
        ),
      shorten: (line, maxWidth) =>
        oneLine(
          fonts,
          line === name ? nameStyle : theme.fonts.facts,
          line,
          42,
          maxWidth,
          BODY_SPACING,
        ),
    });
    if (facts) facts = placed.lines.at(-1) ?? facts;
    logoLayers.push({ kind: 'image', placed: placed.logo });
  }
  const layers: Layer[] = [
    {
      kind: 'text',
      fonts: fonts.files,
      node: root(
        h(
          'div',
          {
            position: 'absolute',
            left: 80,
            top: 80,
            bottom: 76,
            width,
            flexDirection: 'column',
            color: theme.colors.text,
          },
          label(fonts, theme, card.label, width),
          h(
            'div',
            {
              flexDirection: 'column',
              marginTop: 52,
              ...textStyle(
                fonts,
                theme.fonts.title,
                card.heading,
                heading.size,
                TITLE_SPACING,
              ),
              lineHeight: titleLineHeight(card.heading, 0.98),
            },
            ...lines(heading.lines),
          ),
          (name || facts) &&
            h(
              'div',
              {
                flexDirection: 'column',
                marginTop: 'auto',
                fontSize: 42,
                lineHeight: 1.25,
                letterSpacing: BODY_SPACING.letter * 42,
              },
              name &&
                h(
                  'div',
                  {
                    ...textStyle(fonts, nameStyle, name, 42, BODY_SPACING),
                    whiteSpace: 'nowrap',
                  },
                  name,
                ),
              facts &&
                h(
                  'div',
                  {
                    ...textStyle(
                      fonts,
                      theme.fonts.facts,
                      facts,
                      42,
                      BODY_SPACING,
                    ),
                    color: theme.colors.secondary,
                    whiteSpace: 'nowrap',
                  },
                  facts,
                ),
            ),
        ),
      ),
    },
  ];
  if (art) {
    layers.push(
      ...(await picture(theme, art, {
        left: CARD.width - 80 - 360,
        top: 80,
        width: 360,
        height: 360,
        radius: 8,
        ...(card.spotify ? { fit: 'contain' as const } : {}),
      })),
    );
  }
  layers.push(...logoLayers);
  return { background: theme.colors.background, layers };
}

/**
 * Plain (new design): no photo. The label and its dot, the category icon in
 * the text colour at the top right, and the title at the bottom.
 */
export function plain(scene: Scene): Promise<Drawn> {
  const { card, theme } = scene;
  const icon = { x: CARD.width - 80 - 112, y: 80, size: 112 };
  const fonts = new Fonts();
  const width = CARD.width - 160;
  const heading = title(fonts, theme.fonts.title, card.heading, {
    sizes: theme.titleSizes.plain,
    maxWidth: width,
    wrap: 'balance',
    spacing: TITLE_SPACING,
  });
  const details = [
    card.subtitle ?? card.name,
    card.facts.length > 0 ? card.facts.join(', ') : undefined,
  ]
    .filter((line): line is string => Boolean(line))
    .map((line) =>
      oneLine(fonts, theme.fonts.body, line, 42, width, BODY_SPACING),
    );
  return Promise.resolve({
    background: theme.colors.background,
    layers: [
      {
        kind: 'svg',
        svg: svg(
          iconSvg(card.icon ?? card.category, {
            ...icon,
            color: theme.colors.text,
            stroke: 5,
          }),
        ),
      },
      {
        kind: 'text',
        fonts: fonts.files,
        node: root(
          h(
            'div',
            {
              position: 'absolute',
              left: 80,
              top: 80,
              width: width - icon.size - 40,
            },
            label(fonts, theme, card.label, width - icon.size - 40),
          ),
          h(
            'div',
            {
              position: 'absolute',
              left: 80,
              bottom: 76,
              width,
              flexDirection: 'column',
              color: theme.colors.text,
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
                  TITLE_SPACING,
                ),
                lineHeight: titleLineHeight(card.heading, 0.94),
              },
              ...lines(heading.lines),
            ),
            details.length > 0 &&
              h(
                'div',
                {
                  flexDirection: 'column',
                  marginTop: 30,
                  ...textStyle(
                    fonts,
                    theme.fonts.body,
                    details.join(' '),
                    42,
                    BODY_SPACING,
                  ),
                  lineHeight: 1.25,
                  color: theme.colors.secondary,
                },
                ...lines(details),
              ),
          ),
        ),
      },
    ],
  });
}

/** List (new design): the label and its dot, and quiet rows. */
export async function list(scene: Scene): Promise<Drawn> {
  const { theme } = scene;
  return drawList(
    scene,
    {
      column: { left: 80, top: 80, bottom: 76, width: 320 },
      label: (fonts, text, width) => label(fonts, theme, text, width, 2),
      heading: {
        role: theme.fonts.title,
        size: 68,
        sizes: theme.titleSizes.list,
        color: theme.colors.text,
        spacing: TITLE_SPACING,
        lineHeight: 0.98,
        gap: 34,
      },
      foot: {
        role: theme.fonts.body,
        size: 42,
        color: theme.colors.secondary,
        spacing: BODY_SPACING,
      },
      rows: { left: 460, right: CARD.width - 80, top: 80, height: 70, gap: 10 },
      art: { radius: theme.corners, tile: '#EBEBE6', icon: theme.colors.text },
      title: {
        role: { ...theme.fonts.body, weight: 600 },
        size: 40,
        color: theme.colors.text,
        spacing: BODY_SPACING,
      },
      detail: {
        role: theme.fonts.body,
        size: 40,
        color: theme.colors.secondary,
        spacing: BODY_SPACING,
      },
    },
    { under: [], background: theme.colors.background },
  );
}
