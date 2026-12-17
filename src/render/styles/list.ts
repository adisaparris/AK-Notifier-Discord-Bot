import { photo } from '../art.js';
import type { Drawn, Layer, Scene } from '../card.js';
import {
  Fonts,
  LIST_ROWS,
  lines,
  oneLine,
  root,
  svg,
  textStyle,
  title,
} from '../card.js';
import type { Spacing } from '../card.js';
import type { TextStyle } from '../fonts.js';
import { iconSvg } from '../icons.js';
import { measureText, titleLineHeight } from '../text.js';
import type { Node, Style } from '../vector.js';
import { h } from '../vector.js';

// The List layout (new design), shared by the four themes: a column at the
// left with the label, the heading and "+ N more", and up to six rows at the
// right, each with small art (or the category icon), a title and one fact.
// Each theme supplies its look.

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TextLook {
  role: TextStyle;
  size: number;
  color: string;
  spacing?: Spacing;
  style?: Style;
}

export interface ListLook {
  /** The left column. */
  column: { left: number; top: number; bottom: number; width: number };
  label: (fonts: Fonts, text: string, width: number) => Node;
  heading: TextLook & {
    sizes: [number, number];
    lineHeight: number;
    gap: number;
  };
  /** "+ 3 more", and the facts, at the foot of the column. */
  foot: TextLook;
  /** Wraps the foot text, as Manga's black box does. */
  footBox?: (fonts: Fonts, text: string, look: TextLook) => Node;
  rows: {
    left: number;
    right: number;
    top: number;
    height: number;
    gap: number;
  };
  art: { radius: number; tile: string; icon: string };
  /** SVG drawn behind each row's art, such as a ring. */
  behindArt?: (box: Box) => string;
  title: TextLook;
  detail: TextLook;
}

export interface ListParts {
  /** Layers under everything: backgrounds, frames, panels. */
  under: Layer[];
  /** Layers over the art and text. */
  over?: Layer[];
  background: string;
}

export async function drawList(
  scene: Scene,
  look: ListLook,
  parts: ListParts,
): Promise<Drawn> {
  const { card } = scene;
  const items = (card.items ?? []).slice(0, LIST_ROWS);
  const more =
    (card.more ?? 0) + Math.max(0, (card.items?.length ?? 0) - LIST_ROWS);
  const { rows } = look;
  const artSize = rows.height;
  const layers: Layer[] = [...parts.under];

  // Art, or a tile with the category icon.
  const shapes: string[] = [];
  for (const [index, item] of items.entries()) {
    const box = {
      left: rows.left,
      top: rows.top + index * (rows.height + rows.gap),
      width: artSize,
      height: artSize,
    };
    if (look.behindArt) shapes.push(look.behindArt(box));
    if (!item.art) {
      const inset = artSize * 0.22;
      shapes.push(
        `<rect x="${box.left}" y="${box.top}" width="${artSize}" height="${artSize}" rx="${look.art.radius}" fill="${look.art.tile}"/>` +
          iconSvg(item.icon ?? item.category, {
            x: box.left + inset,
            y: box.top + inset,
            size: artSize - inset * 2,
            color: look.art.icon,
            stroke: 3.5,
          }),
      );
    }
  }
  if (shapes.length > 0)
    layers.push({ kind: 'svg', svg: svg(shapes.join('')) });
  for (const [index, item] of items.entries()) {
    if (!item.art) continue;
    layers.push({
      kind: 'image',
      placed: await photo(item.art, {
        left: rows.left,
        top: rows.top + index * (rows.height + rows.gap),
        width: artSize,
        height: artSize,
        radius: look.art.radius,
      }),
    });
  }

  const fonts = new Fonts();
  const { column } = look;
  const heading = title(fonts, look.heading.role, card.heading, {
    sizes: look.heading.sizes,
    maxWidth: column.width,
    wrap: 'balance',
    ...(look.heading.spacing ? { spacing: look.heading.spacing } : {}),
  });
  const footLines = [
    card.facts.length > 0 ? card.facts.join(', ') : undefined,
    more > 0 ? `+ ${more} more` : undefined,
  ]
    .filter((line): line is string => Boolean(line))
    .map((line) =>
      oneLine(
        fonts,
        look.foot.role,
        line,
        look.foot.size,
        column.width,
        look.foot.spacing,
      ),
    );

  const rowWidth = rows.right - rows.left - artSize - 24;
  const rowNodes = items.map((item, index) => {
    const detail =
      item.detail &&
      oneLine(
        fonts,
        look.detail.role,
        item.detail,
        look.detail.size,
        rowWidth / 2,
        look.detail.spacing,
      );
    const detailWidth = detail
      ? measureText(
          detail,
          fonts.measure(
            look.detail.role,
            detail,
            look.detail.size,
            look.detail.spacing,
          ),
        ) + 24
      : 0;
    const titleText = oneLine(
      fonts,
      look.title.role,
      item.title,
      look.title.size,
      rowWidth - detailWidth - 4,
      look.title.spacing,
    );
    return h(
      'div',
      {
        position: 'absolute',
        left: rows.left + artSize + 24,
        width: rows.right - rows.left - artSize - 24,
        top: rows.top + index * (rows.height + rows.gap),
        height: rows.height,
        alignItems: 'center',
        justifyContent: 'space-between',
      },
      h(
        'div',
        {
          ...textStyle(
            fonts,
            look.title.role,
            titleText,
            look.title.size,
            look.title.spacing,
          ),
          color: look.title.color,
          lineHeight: 1,
          whiteSpace: 'nowrap',
          ...look.title.style,
        },
        titleText,
      ),
      detail &&
        h(
          'div',
          {
            ...textStyle(
              fonts,
              look.detail.role,
              detail,
              look.detail.size,
              look.detail.spacing,
            ),
            color: look.detail.color,
            lineHeight: 1,
            whiteSpace: 'nowrap',
            flexShrink: 0,
            ...look.detail.style,
          },
          detail,
        ),
    );
  });

  const footNodes = footLines.map((line) =>
    look.footBox
      ? look.footBox(fonts, line, look.foot)
      : h(
          'div',
          {
            ...textStyle(
              fonts,
              look.foot.role,
              line,
              look.foot.size,
              look.foot.spacing,
            ),
            color: look.foot.color,
            lineHeight: 1.2,
            whiteSpace: 'nowrap',
            ...look.foot.style,
          },
          line,
        ),
  );

  layers.push({
    kind: 'text',
    fonts: fonts.files,
    node: root(
      h(
        'div',
        {
          position: 'absolute',
          left: column.left,
          top: column.top,
          bottom: column.bottom,
          width: column.width,
          flexDirection: 'column',
          alignItems: 'flex-start',
        },
        look.label(fonts, card.label, column.width),
        h(
          'div',
          {
            flexDirection: 'column',
            marginTop: look.heading.gap,
            ...textStyle(
              fonts,
              look.heading.role,
              card.heading,
              heading.size,
              look.heading.spacing,
            ),
            color: look.heading.color,
            lineHeight: titleLineHeight(card.heading, look.heading.lineHeight),
            ...look.heading.style,
          },
          ...lines(heading.lines),
        ),
        footNodes.length > 0 &&
          h(
            'div',
            {
              flexDirection: 'column',
              marginTop: 'auto',
              alignItems: 'flex-start',
              gap: 10,
            },
            ...footNodes,
          ),
      ),
      ...rowNodes,
    ),
  });
  if (parts.over) layers.push(...parts.over);
  return { background: parts.background, layers };
}
