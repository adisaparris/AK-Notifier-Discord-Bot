import sharp from 'sharp';

// How far a rendered card is from its approved file. Both are flattened to
// RGB at the rendered size; each pixel scores the largest of its three
// channel differences (0 to 255).

export interface Difference {
  /** Mean of the per-pixel scores, 0 to 255. */
  mean: number;
  /** Share of pixels that differ by more than 40, 0 to 1. */
  over40: number;
  width: number;
  height: number;
}

async function rgb(png: Buffer, width: number, height: number) {
  return sharp(png)
    .flatten({ background: '#000000' })
    .resize(width, height, { fit: 'fill', kernel: 'lanczos3' })
    .removeAlpha()
    .raw()
    .toBuffer();
}

export async function compareImages(
  approved: Buffer,
  rendered: Buffer,
): Promise<Difference & { image: Buffer }> {
  const { width = 0, height = 0 } = await sharp(rendered).metadata();
  const [a, b] = await Promise.all([
    rgb(approved, width, height),
    rgb(rendered, width, height),
  ]);
  const pixels = width * height;
  const shown = Buffer.alloc(pixels * 3);
  let total = 0;
  let over = 0;
  for (let i = 0; i < pixels; i++) {
    const at = i * 3;
    const score = Math.max(
      Math.abs(a[at]! - b[at]!),
      Math.abs(a[at + 1]! - b[at + 1]!),
      Math.abs(a[at + 2]! - b[at + 2]!),
    );
    total += score;
    if (score > 40) over++;
    // Tripled, so small differences show.
    shown.fill(Math.min(255, score * 3), at, at + 3);
  }
  const image = await sharp(shown, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
  return { mean: total / pixels, over40: over / pixels, width, height, image };
}
