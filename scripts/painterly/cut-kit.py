"""Usage: python3 scripts/painterly/cut-kit.py renders/painterly/kit renders/painterly/kit-cut

Cut out the painted kit: clouds by difference matting, magenta sheets by colour key,
paper sheets by paper key, split into single sprites; recolour autumn larch; make ground seamless."""
import sys, os, numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage
K = sys.argv[1]; OUT = sys.argv[2]
os.makedirs(OUT, exist_ok=True)
def load(f): return np.asarray(Image.open(f'{K}/{f}').convert('RGB')).astype(np.float32) / 255
def save(rgba, path): Image.fromarray((np.clip(rgba, 0, 1) * 255).astype(np.uint8), 'RGBA').save(path)

def split(rgba, name, min_area=900, pad=6):
    a = rgba[..., 3] > 0.04
    lab, n = ndimage.label(ndimage.binary_dilation(a, iterations=8))
    out = []
    for i, sl in enumerate(ndimage.find_objects(lab)):
        ys, xs = sl
        if (ys.stop - ys.start) * (xs.stop - xs.start) < min_area: continue
        y0, y1 = max(0, ys.start - pad), min(rgba.shape[0], ys.stop + pad); x0, x1 = max(0, xs.start - pad), min(rgba.shape[1], xs.stop + pad)
        piece = rgba[y0:y1, x0:x1].copy(); piece[..., 3] *= (lab[y0:y1, x0:x1] == i + 1)
        out.append(piece)
    # reading order: rows then columns
    os.makedirs(f'{OUT}/{name}', exist_ok=True)
    for j, p in enumerate(out): save(p, f'{OUT}/{name}/{name}-{j:02d}.png')
    return len(out)

# Clouds: alpha = 1 - (white - black); colour = black / alpha.
for k in ['noon', 'golden', 'overcast']:
    b, w = load(f'clouds-{k}-black.jpeg'), load(f'clouds-{k}-white.jpeg')
    a = np.clip(1 - (w - b).mean(axis=2), 0, 1)
    a = np.where(a < 0.03, 0, a)
    c = np.where(a[..., None] > 0.01, b / np.maximum(a[..., None], 1e-3), 0)
    print('clouds', k, split(np.dstack([np.clip(c, 0, 1), a]), f'clouds-{k}', min_area=1500))

def key(img, bg, soft=0.10, hard=0.30):
    d = np.linalg.norm(img - np.array(bg), axis=2)
    a = np.clip((d - soft) / (hard - soft), 0, 1)
    # remove the background tint left in the edges: c = (img - (1-a)*bg) / a
    c = np.where(a[..., None] > 0.02, (img - (1 - a[..., None]) * np.array(bg)) / np.maximum(a[..., None], 0.02), img)
    return np.dstack([np.clip(c, 0, 1), a])

def bg_colour(img):  # median of the border pixels
    e = np.concatenate([img[:8].reshape(-1, 3), img[-8:].reshape(-1, 3), img[:, :8].reshape(-1, 3), img[:, -8:].reshape(-1, 3)])
    return np.median(e, axis=0)

def magenta_key(img):
    r, g, b = img[..., 0], img[..., 1], img[..., 2]
    m = np.clip((np.minimum(r, b) - g - 0.12) / 0.25, 0, 1)  # 1 on magenta, any brightness
    a = 1 - m
    bg = np.array([1.0, 0.0, 1.0]) * np.maximum(r, b)[..., None]
    c = np.clip(np.where(a[..., None] > 0.02, (img - (1 - a[..., None]) * bg) / np.maximum(a[..., None], 0.02), img), 0, 1)
    # Despill: wherever red and blue both exceed green (a magenta cast), pull them down to it.
    excess = np.clip(np.minimum(c[..., 0], c[..., 2]) - c[..., 1], 0, None)
    c[..., 0] -= excess; c[..., 2] -= excess
    # Trim one pixel off the edge, where the key leaves blended background.
    a = np.minimum(a, ndimage.grey_erosion(a, size=(5, 5)))
    return np.dstack([np.clip(c, 0, 1), a])

for f, name in [('grass-flowers.jpeg', 'grass-flowers')]:
    img = load(f); print(name, split(magenta_key(img), name, min_area=200))

def paper_inner(img):  # crop to the paper sheet: the largest bright region
    lum = img.mean(axis=2); m = lum > 0.82
    lab, n = ndimage.label(m); sizes = ndimage.sum(m, lab, range(1, n + 1)); i = int(np.argmax(sizes)) + 1
    ys, xs = ndimage.find_objects((lab == i).astype(int))[0]
    return img[ys.start + 10:ys.stop - 10, xs.start + 10:xs.stop - 10]

img = paper_inner(load('leaf-daubs.jpeg')); paper = np.median(img.reshape(-1, 3), axis=0)
print('leaf-daubs', split(key(img, paper, 0.12, 0.35), 'leaf-daubs'))
img = paper_inner(load('brush-strokes.jpeg')); lum = img.mean(axis=2); paper = np.median(lum)
a = np.clip((paper - lum) / (paper - 0.12), 0, 1)
print('brush-strokes', split(np.dstack([np.zeros_like(img), a]), 'brush-strokes'))

# Ground: seamless by blending with a half-offset copy through a feathered cross.
# Variant sheets keep their own names in the kit and take the ground- prefix here.
VARIANTS = ['rock-a', 'rock-b', 'rock-c', 'meadow-b', 'meadow-c']
# The lush and dry meadow sheets are painted brighter than the palette allows; a quarter of their chroma goes.
CALM = {'meadow-b': 0.25, 'meadow-c': 0.25}
os.makedirs(f'{OUT}/ground', exist_ok=True)
grounds = sorted(x for x in os.listdir(K) if x.startswith('ground-')) + [f'{v}.jpeg' for v in VARIANTS]
for f in grounds:
    img = load(f); h, w = img.shape[:2]
    calm = CALM.get(f.replace('.jpeg', ''), 0)
    img = img * (1 - calm) + (img @ np.array([0.2126, 0.7152, 0.0722], np.float32))[..., None] * calm
    seam = (np.abs(img[:, 0] - img[:, -1]).mean() + np.abs(img[0] - img[-1]).mean()) / 2
    inner = (np.abs(img[:, w // 2 - 1] - img[:, w // 2]).mean() + np.abs(img[h // 2 - 1] - img[h // 2]).mean()) / 2
    if f.replace('.jpeg', '') in VARIANTS and seam < 3 * inner:
        # Painted to tile already: only the last few texels each side meet, so the blocks keep their crisp edges.
        out = img.copy()
        n = 6
        for i in range(n):
            t = 0.5 * (1 - i / n)
            out[:, i], out[:, -1 - i] = (1 - t) * out[:, i] + t * out[:, -1 - i], (1 - t) * out[:, -1 - i] + t * out[:, i]
        for i in range(n):
            t = 0.5 * (1 - i / n)
            out[i], out[-1 - i] = (1 - t) * out[i] + t * out[-1 - i], (1 - t) * out[-1 - i] + t * out[i]
    else:
        sh = np.roll(np.roll(img, h // 2, 0), w // 2, 1)
        yy, xx = np.mgrid[0:h, 0:w]
        dy = np.abs(yy - h / 2) / (h / 2); dx = np.abs(xx - w / 2) / (w / 2)
        edge = np.clip((np.maximum(dx, dy) - 0.55) / 0.35, 0, 1)[..., None]  # 1 near the original edges
        out = img * (1 - edge) + sh * edge
    name = f if f.startswith('ground-') else f'ground-{f}'
    Image.fromarray((out * 255).astype(np.uint8)).save(f'{OUT}/ground/{name.replace(".jpeg", ".png")}')
print('ground', len(grounds))
