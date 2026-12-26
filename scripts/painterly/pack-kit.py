"""Usage: python3 -I scripts/painterly/pack-kit.py renders/painterly/kit-cut [ground]

Packs the cut painted kit into the WebP atlases the engine loads from
public/textures/painterly/, and writes the layout the engine reads with them:

- ground.webp: the ground layers, one 512 cell each, and
  app/engine/terrain/painted-ground.ts with their order and mean colours.
  Each layer is flat paint with no light in it: the sun shades the ground.
  Sheets whose objects can go keep their hue and strokes with the shading
  divided out, the lightness squeezed and posterized and specks removed;
  scree and rock are repainted here as strokes in three close tones.
  The flat layers are also written full size to <kit>/ground-flat/.
- meadow.webp: grass tufts and flower dabs, one 128 cell each, and
  app/engine/foliage/painted-kit.ts with each picture's extent.
- brush.webp: a seamless 512 tile of the kit's brush strokes stamped over a
  grey ground: red holds long strokes laid along x, green round dabs.

Re-run after any cut sheet changes; nothing else needs editing. `ground` packs
the ground alone.
"""
import io
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

KIT = os.path.expanduser(sys.argv[1])
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, 'public/textures/painterly')
GROUND_TS = os.path.join(ROOT, 'app/engine/terrain/painted-ground.ts')
KIT_TS = os.path.join(ROOT, 'app/engine/foliage/painted-kit.ts')

# Each kind's variants sit in consecutive layers, so a shader picks one by adding its index to the first.
GROUND = ['meadow', 'meadow-b', 'meadow-c', 'scree', 'rock-a', 'rock-b', 'rock-c', 'snow', 'snow-2', 'forest-top']
GROUND_CELL = 512
MEADOW_CELL = 128
BRUSH_TILE = 512


def load(path):
    return np.asarray(Image.open(path).convert('RGBA')).astype(np.float32) / 255


def files(folder):
    d = os.path.join(KIT, folder)
    return [os.path.join(d, f) for f in sorted(os.listdir(d)) if f.endswith('.png')]


def to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def save_webp(rgba, name, quality, alpha, lossless=False):
    image = Image.fromarray((np.clip(rgba, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGBA')
    if not alpha:
        image = image.convert('RGB')
    buffer = io.BytesIO()
    image.save(buffer, 'WEBP', quality=quality, method=6, alpha_quality=100, exact=True, lossless=lossless)
    with open(os.path.join(OUT, name), 'wb') as f:
        f.write(buffer.getvalue())
    print(f'{name}: {image.width} x {image.height}, {len(buffer.getvalue())} bytes')


def bleed(rgba):
    """Copies each clear texel's colour from the nearest painted one, so mip levels have no dark fringe."""
    clear = rgba[..., 3] < 0.05
    if clear.all() or not clear.any():
        return rgba
    _, (iy, ix) = ndimage.distance_transform_edt(clear, return_indices=True)
    out = rgba.copy()
    out[..., :3] = rgba[iy, ix, :3]
    return out


def fit(rgba, cell, anchor):
    """Scales a sprite to fit a square cell with a small margin; returns the cell and the picture's extent in it."""
    h, w = rgba.shape[:2]
    margin = max(2, cell // 32)
    s = (cell - 2 * margin) / max(w, h)
    nw, nh = max(1, round(w * s)), max(1, round(h * s))
    premultiplied = rgba.copy()
    premultiplied[..., :3] *= rgba[..., 3:4]
    small = np.asarray(Image.fromarray((premultiplied * 255).astype(np.uint8), 'RGBA').resize((nw, nh), Image.LANCZOS)).astype(np.float32) / 255
    alpha = small[..., 3:4]
    small[..., :3] = np.where(alpha > 1e-3, small[..., :3] / np.maximum(alpha, 1e-3), 0)
    out = np.zeros((cell, cell, 4), np.float32)
    x0 = (cell - nw) // 2
    y0 = cell - margin - nh if anchor == 'bottom' else (cell - nh) // 2
    out[y0:y0 + nh, x0:x0 + nw] = small
    # Extent as [left, top, right, bottom] in 0 to 1 cell units.
    return bleed(out), [x0 / cell, y0 / cell, (x0 + nw) / cell, (y0 + nh) / cell]


def atlas(cells, columns):
    size = cells[0].shape[0]
    rows = (len(cells) + columns - 1) // columns
    out = np.zeros((rows * size, columns * size, 4), np.float32)
    for k, c in enumerate(cells):
        out[(k // columns) * size:(k // columns + 1) * size, (k % columns) * size:(k % columns + 1) * size] = c
    return out


LUMA = np.array([0.2126, 0.7152, 0.0722], np.float32)
# Lightness of a flat layer as a ratio to its mean: four values, each the share of the cell below it.
FLAT_VALUES = [0.91, 0.97, 1.03, 1.09]
FLAT_SHARES = [0.2, 0.5, 0.8]
# Layers painted here as strokes: (stroke angle in radians or None for any, stroke length and width in texels, tones as lightness ratios).
STROKED = {
    'scree': (None, (30, 60), (14, 24), [0.89, 1.0, 1.11]),
    'rock-a': (0.35, (70, 130), (12, 22), [0.91, 1.0, 1.09]),
    'rock-b': (-0.45, (70, 130), (12, 22), [0.91, 1.0, 1.09]),
    'rock-c': (0.1, (90, 160), (16, 28), [0.92, 1.0, 1.08]),
}
# Hue of each stroke tone over the layer's own: the dark tone cooler, the light one warmer, as gouache mixes them.
TONE_TINTS = [[0.96, 1.0, 1.07], [1.0, 1.0, 1.0], [1.04, 1.0, 0.94]]
# Snow's blue was its shade; at an even lightness half of it is enough.
HUE_KEPT = {'snow': 0.5, 'snow-2': 0.5}
# The far canopy shell paints its treetops from this layer, so it keeps its light and shade.
AS_PAINTED = {'forest-top'}


def from_linear(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def blur(x, sigma):
    """Gaussian blur that wraps at the edges, so a seamless layer stays seamless."""
    s = (sigma, sigma) + (0,) * (x.ndim - 2)
    return ndimage.gaussian_filter(x, s, mode='wrap')


def soft_steps(z, edges, values, width):
    """Posterizes `z` into `values`, switching at each of `edges` over `width` either side."""
    out = np.full(z.shape, values[0], np.float32)
    for edge, low, high in zip(edges, values, values[1:]):
        t = np.clip((z - edge + width) / (2 * width), 0, 1)
        out += (high - low) * t * t * (3 - 2 * t)
    return out


def flat_paint(lin, hue_kept=1.0):
    """A painted sheet with its light taken out: hue and stroke shapes kept, lightness in four soft values about 1."""
    n = lin.shape[0]
    # Specks (flowers, pebbles and their cast shadows) give way to the paint around them.
    around = ndimage.median_filter(lin, size=(n // 32 + 1, n // 32 + 1, 1), mode='wrap')
    lum, lum_around = np.maximum(lin @ LUMA, 1e-4), np.maximum(around @ LUMA, 1e-4)
    hue_off = np.abs(lin / lum[..., None] - around / lum_around[..., None]).sum(axis=2)
    speck = ndimage.binary_dilation((hue_off > 0.45) | (lum < 0.7 * lum_around), iterations=2)
    lin = np.where(speck[..., None], around, lin)
    lum = np.maximum(lin @ LUMA, 1e-4)
    # The large-scale shading the painter put in, at about a fifth of the cell.
    shading = blur(lum, n / 5 / 2.5)
    ratio = blur(lum / shading, n / 400)
    z = np.argsort(np.argsort(ratio.ravel())).reshape(ratio.shape) / ratio.size
    value = soft_steps(z, FLAT_SHARES, FLAT_VALUES, 0.04)
    hue = blur(lin / lum[..., None], n / 300)
    hue = hue_kept * hue + (1 - hue_kept) * hue.reshape(-1, 3).mean(axis=0)
    hue /= np.maximum(hue @ LUMA, 1e-4)[..., None]
    return hue * (value * lum.mean())[..., None]


def stroke_paint(lin, name, long_stamps, round_stamps, seed):
    """Strokes in three close tones of the sheet's mean colour, its broad hue patches kept, no objects and no light."""
    n = lin.shape[0]
    rng = np.random.default_rng(seed)
    angle, length, width, tones = STROKED[name]
    value = np.full((n, n), tones[1], np.float32)
    tint = np.ones((n, n, 3), np.float32)
    area = 0
    while area < 2.2 * n * n:
        long = angle is None and rng.random() < 0.6
        pool = long_stamps if angle is not None or long else round_stamps
        m = pool[rng.integers(len(pool))]
        size = rng.uniform(*length)
        h = max(4, round(rng.uniform(*width) * (0.6 if long else 1)))
        w = max(4, round(size if angle is not None or long else h * rng.uniform(1, 1.6)))
        turn = rng.uniform(0, 360) if angle is None else np.degrees(angle) + rng.normal(0, 14)
        mask = np.asarray(Image.fromarray((m * 255).astype(np.uint8)).resize((w, h), Image.LANCZOS).rotate(turn, expand=True, resample=Image.BILINEAR)).astype(np.float32) / 255
        x, y, k = rng.integers(n), rng.integers(n), rng.integers(len(tones))
        stamp_into(value, mask, x, y, np.float32(tones[k]))
        for c in range(3):
            stamp_into(tint[..., c], mask, x, y, np.float32(TONE_TINTS[k][c]))
        area += w * h
    value = blur(value, 0.6)
    lum = np.maximum(lin @ LUMA, 1e-4)
    hue = blur(lin / lum[..., None], n / 10)
    hue /= np.maximum(hue @ LUMA, 1e-4)[..., None]
    hue = (0.5 * hue + 0.5 * hue.reshape(-1, 3).mean(axis=0)) * blur(tint, 0.6)
    hue /= np.maximum(hue @ LUMA, 1e-4)[..., None]
    return hue * (value / value.mean() * lum.mean())[..., None]


def pack_ground():
    long_stamps, round_stamps = stamps()
    flat_dir = os.path.join(KIT, 'ground-flat')
    os.makedirs(flat_dir, exist_ok=True)
    cells, means = [], []
    for k, name in enumerate(GROUND):
        rgb = np.asarray(Image.open(os.path.join(KIT, 'ground', f'ground-{name}.png')).convert('RGB').resize((GROUND_CELL, GROUND_CELL), Image.LANCZOS)).astype(np.float32) / 255
        if name not in AS_PAINTED:
            lin = to_linear(rgb)
            lin = stroke_paint(lin, name, long_stamps, round_stamps, seed=11 + k) if name in STROKED else flat_paint(lin, HUE_KEPT.get(name, 1.0))
            rgb = from_linear(lin).astype(np.float32)
            Image.fromarray((rgb * 255 + 0.5).astype(np.uint8)).save(os.path.join(flat_dir, f'ground-{name}.png'))
        means.append(to_linear(rgb).reshape(-1, 3).mean(axis=0))
        cells.append(np.dstack([rgb, np.ones(rgb.shape[:2], np.float32)]))
    save_webp(atlas(cells, 4), 'ground.webp', 90, alpha=False)
    camel = [n.split('-')[0] + ''.join(p.title() for p in n.split('-')[1:]) for n in GROUND]
    lines = [
        '/**',
        ' * The painted ground textures in `public/textures/painterly/ground.webp`,',
        ' * one cell each, in this order, and the mean linear colour of each, so the',
        ' * terrain can set a texture\'s mean to a palette colour. Written by',
        ' * `scripts/painterly/pack-kit.py`; do not edit.',
        ' */',
        "export const PAINTED_GROUND_FILE = '/textures/painterly/ground.webp'",
        f'export const PAINTED_GROUND_CELL = {GROUND_CELL}',
        f'export const PAINTED_GROUND = {{',
    ]
    for k, (n, m) in enumerate(zip(camel, means)):
        lines.append(f'  {n}: {{ layer: {k}, mean: [{m[0]:.4f}, {m[1]:.4f}, {m[2]:.4f}] }},')
    lines += ['} as const', '', 'export type PaintedGround = keyof typeof PAINTED_GROUND', '']
    with open(GROUND_TS, 'w') as f:
        f.write('\n'.join(lines))


def pack_meadow():
    meadow = files('grass-flowers')
    fitted_meadow = [fit(load(p), MEADOW_CELL, 'bottom' if k < 12 else 'centre') for k, p in enumerate(meadow)]
    save_webp(atlas([c for c, _ in fitted_meadow], 8), 'meadow.webp', 88, alpha=True)

    def extents(items):
        return ',\n'.join(f'    [{e[0]:.3f}, {e[1]:.3f}, {e[2]:.3f}, {e[3]:.3f}]' for _, e in items)

    def means(items):
        rows = []
        for c, _ in items:
            painted = c[..., 3] > 0.5
            m = to_linear(c[..., :3][painted]).mean(axis=0)
            rows.append(f'    [{m[0]:.4f}, {m[1]:.4f}, {m[2]:.4f}]')
        return ',\n'.join(rows)

    lines = [
        '/**',
        ' * The painted kit\'s meadow pictures: `meadow.webp` in',
        ' * `public/textures/painterly/`, one square cell each, read left to right',
        ' * and down into texture array layers. Each extent is where the picture',
        ' * sits in its cell, [left, top, right, bottom] from 0 to 1, top down.',
        ' * Written by `scripts/painterly/pack-kit.py`; do not edit.',
        ' */',
        "export const MEADOW_FILE = '/textures/painterly/meadow.webp'",
        f'export const MEADOW_CELL = {MEADOW_CELL}',
        '/** Layers: grass tufts first, then flower dabs. */',
        'export const MEADOW_KIT = {',
        '  tufts: [0, 12],',
        f'  flowers: [12, {len(meadow) - 12}],',
        '} as const satisfies Record<string, readonly [first: number, count: number]>',
        f'export const MEADOW_LAYERS = {len(fitted_meadow)}',
        'export const MEADOW_EXTENTS: readonly (readonly [number, number, number, number])[] = [',
        extents(fitted_meadow),
        ']',
        '/** Mean linear colour of each layer\'s painted texels, to match a flower species to its dab. */',
        'export const MEADOW_MEANS: readonly (readonly [number, number, number])[] = [',
        means(fitted_meadow),
        ']',
        '',
    ]
    with open(KIT_TS, 'w') as f:
        f.write('\n'.join(lines))


def stamps():
    """The kit's brush masks, each turned so its long axis lies along x and cropped; faint scraps are left out."""
    long, round_ = [], []
    for p in files('brush-strokes'):
        a = load(p)[..., 3]
        if (a > 0.5).mean() < 0.05:
            continue
        ys, xs = np.nonzero(a > 0.5)
        cov = np.cov(np.vstack([xs, ys]))
        _, vectors = np.linalg.eigh(cov)
        major = vectors[:, 1]
        angle = np.degrees(np.arctan2(major[1], major[0]))
        turned = ndimage.rotate(a, angle, reshape=True, order=1)
        ys, xs = np.nonzero(turned > 0.1)
        crop = turned[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        aspect = crop.shape[1] / crop.shape[0]
        # A long mask that bends (an s or a c) fills little of its box: kept with the dabs' kind only if it is round.
        fill = (crop > 0.5).mean()
        if aspect >= 2.2 and fill > 0.45:
            long.append(crop)
        elif aspect < 1.5 and fill > 0.6:
            round_.append(crop)
    return long, round_


def stamp_into(tile, mask, x, y, value):
    """Paints `mask` at (x, y) on a wrapping tile: new = mix(old, value, mask)."""
    n = tile.shape[0]
    h, w = mask.shape
    ys = (np.arange(h) + y) % n
    xs = (np.arange(w) + x) % n
    region = tile[np.ix_(ys, xs)]
    tile[np.ix_(ys, xs)] = region + (value - region) * mask


def brush_tile(long, round_, seed=7):
    rng = np.random.default_rng(seed)
    n = BRUSH_TILE
    strokes = np.full((n, n), 0.5, np.float32)
    dabs = np.full((n, n), 0.5, np.float32)
    # About 160 texels long, so a tile holds three strokes end to end and the look's stroke length sets the scale.
    for _ in range(140):
        m = long[rng.integers(len(long))]
        length = rng.uniform(120, 200)
        s = length / m.shape[1]
        h = max(6, round(m.shape[0] * s * rng.uniform(0.7, 1.0)))
        mask = np.asarray(Image.fromarray((m * 255).astype(np.uint8)).resize((round(length), h), Image.LANCZOS)).astype(np.float32) / 255
        if rng.random() < 0.5:
            mask = mask[:, ::-1]
        stamp_into(strokes, mask, rng.integers(n), rng.integers(n), np.float32(np.clip(0.5 + rng.normal(0, 0.28), 0, 1)))
    for _ in range(220):
        m = round_[rng.integers(len(round_))]
        size = rng.uniform(36, 72)
        mask = np.asarray(Image.fromarray((m * 255).astype(np.uint8)).resize((round(size), round(size * m.shape[0] / m.shape[1])), Image.LANCZOS).rotate(rng.uniform(0, 360), expand=True)).astype(np.float32) / 255
        stamp_into(dabs, mask, rng.integers(n), rng.integers(n), np.float32(np.clip(0.5 + rng.normal(0, 0.28), 0, 1)))
    rgba = np.dstack([strokes, dabs, np.full_like(strokes, 0.5), np.ones_like(strokes)])
    # Lossless: lossy WebP halves the colour resolution, which would blur the two masks into each other.
    save_webp(rgba, 'brush.webp', 100, alpha=False, lossless=True)


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    pack_ground()
    if 'ground' in sys.argv[2:]:
        sys.exit(0)
    pack_meadow()
    long, round_ = stamps()
    print(f'brush stamps: {len(long)} long, {len(round_)} round')
    brush_tile(long, round_)
