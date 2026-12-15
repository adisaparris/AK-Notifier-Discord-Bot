"""Reference for the Neon tint and Manga halftone. Port these to sharp in TypeScript.

Usage: python art-effects.py neon  in.jpg out.jpg
       python art-effects.py manga in.jpg out.png
Needs numpy and Pillow.
"""
import sys
import numpy as np
from PIL import Image

NEON = [(0, '#0B0520'), (.10, '#1B0B45'), (.22, '#4A1590'), (.40, '#C2209F'),
        (.62, '#FF5FC4'), (.82, '#9BE9FF'), (1, '#F1FDFF')]


def neon(im):
    """Replace each pixel with a color picked by its brightness."""
    rgb = np.asarray(im.convert('RGB'), dtype=np.float32) / 255
    light = np.clip(rgb @ np.array([.30, .59, .11], dtype=np.float32) * 1.18, 0, 1)
    stops = [s for s, _ in NEON]
    cols = [[int(c[i:i + 2], 16) for i in (1, 3, 5)] for _, c in NEON]
    out = [np.interp(light, stops, [c[k] for c in cols]) for k in range(3)]
    return Image.fromarray(np.stack(out, -1).astype(np.uint8))


def manga(im, spacing=11.0, scale=2):
    """Black ink dots on a 45 degree grid. Near-white stays white, near-black stays black.
    spacing is in pixels of a 1600 px wide image."""
    w, h = im.size
    g = np.asarray(im.convert('L').resize((w * scale, h * scale), Image.LANCZOS), dtype=np.float32) / 255
    g = np.clip((g - .06) / .64, 0, 1) ** .72
    p = spacing * scale * w / 1600
    y, x = np.mgrid[0:h * scale, 0:w * scale].astype(np.float32)
    c = np.cos(np.pi / 4)
    u, v = (x + y) * c / p, (y - x) * c / p
    dist = np.hypot(u - np.round(u), v - np.round(v))
    radius = np.sqrt(1 - g) * .74
    ink = np.clip((dist - radius) * p / 2.2 + .5, 0, 1)
    ink = np.where(g > .80, 1, np.where(g < .10, 0, ink))
    return Image.fromarray((ink * 245 + 10).astype(np.uint8)).resize((w, h), Image.LANCZOS)


if __name__ == '__main__':
    mode, src, dst = sys.argv[1:4]
    {'neon': neon, 'manga': manga}[mode](Image.open(src)).save(dst)
