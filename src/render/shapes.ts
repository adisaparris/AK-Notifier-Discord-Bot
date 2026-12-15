import { CARD } from './card.js';

// SVG pieces shared by the layouts: CSS gradients and box shadows, written
// out as SVG so resvg draws them exactly. Each returns markup for svg().

let counter = 0;
const nextId = (prefix: string) => `${prefix}${++counter}`;

export type Stop = [offset: number, alpha: number];

/**
 * A linear-gradient over a box, in one colour at changing opacity. 'right' is
 * CSS 90deg (left to right), 'up' is 0deg (bottom to top).
 */
export function linearFade(
  direction: 'right' | 'up',
  color: string,
  stops: Stop[],
  box = { left: 0, top: 0, width: CARD.width, height: CARD.height },
): string {
  const id = nextId('fade');
  const [x1, y1, x2, y2] = direction === 'right' ? [0, 0, 1, 0] : [0, 1, 0, 0];
  return `<defs><linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stopTags(color, stops)}</linearGradient></defs><rect x="${box.left}" y="${box.top}" width="${box.width}" height="${box.height}" fill="url(#${id})"/>`;
}

/** CSS radial-gradient(closest-side, colour, transparent) over a box. */
export function radialGlow(
  color: string,
  alpha: number,
  box: { left: number; top: number; width: number; height: number },
): string {
  const id = nextId('glow');
  return `<defs><radialGradient id="${id}" cx="0.5" cy="0.5" r="0.5">${stopTags(
    color,
    [
      [0, alpha],
      [1, 0],
    ],
  )}</radialGradient></defs><rect x="${box.left}" y="${box.top}" width="${box.width}" height="${box.height}" fill="url(#${id})"/>`;
}

/**
 * CSS box-shadow: a solid ring of `spread` px, and a soft glow with a blur
 * radius of `blur` px, behind a box.
 */
export function boxGlow(
  box: { left: number; top: number; width: number; height: number },
  ring: { color: string; spread: number } | undefined,
  glow: { color: string; alpha: number; blur: number } | undefined,
  radius = 0,
): string {
  let out = '';
  if (glow) {
    const id = nextId('blur');
    // CSS blur radius is twice the Gaussian standard deviation.
    out += `<defs><filter id="${id}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${glow.blur / 2}"/></filter></defs><rect x="${box.left}" y="${box.top}" width="${box.width}" height="${box.height}" rx="${radius}" fill="${glow.color}" fill-opacity="${glow.alpha}" filter="url(#${id})"/>`;
  }
  if (ring) {
    const { spread } = ring;
    out += `<rect x="${box.left - spread}" y="${box.top - spread}" width="${box.width + spread * 2}" height="${box.height + spread * 2}" rx="${radius > 0 ? radius + spread : 0}" fill="${ring.color}"/>`;
  }
  return out;
}

function stopTags(color: string, stops: Stop[]): string {
  return stops
    .map(
      ([offset, alpha]) =>
        `<stop offset="${offset}" stop-color="${color}" stop-opacity="${alpha}"/>`,
    )
    .join('');
}
