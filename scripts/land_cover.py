#!/usr/bin/env python3
"""What the ground is made of, for the terrain shader: `landcover.png`, 2048 by 2048 RGBA, 20 m texels, row 0 north.

  r  bare rock: OSM natural=bare_rock, and slopes past about 42 degrees (steeper low down and in forest).
  g  loose stone: OSM scree and shingle, the debris fans of `relief.png`, a stony band round the high
     lakes, and the bare ground in front of the glaciers. The shader calls it gravel where it lies flat.
  b  moraine: how much of the loose stone is glacial silt and boulders, 1 near a glacier, 0 past 900 m.
  a  dry grass: golden alpine turf, most on sunny, convex and dry slopes between 1900 and 2700 m.

Meadow is what the four leave. Snow and glacier ice are not here: the shader takes them from the
snow line and the glacier polygons. Run alone with `npm run data:offline -- --land-cover-only`.
"""
from __future__ import annotations

import time

import numpy as np
from PIL import Image, ImageDraw

import osm
import vectors
from common import BOX, OUT, log
from relief import RELIEF, _box_blur, _heights

COVER = OUT / "landcover.png"
SIZE = 2048

ROCK_SLOPE = (40.0, 46.0)
# Below the treeline the 20 m grid makes an embankment look steeper than it is.
LOWLAND_EXTRA = 6.0
LOWLAND = (1300.0, 1600.0)
FOREST_EXTRA = 6.0
SCREE_SLOPE = (30.0, 36.0)
# High ground past the last turf is stony even where it is gentle.
ALPINE_STONE = (2650.0, 2950.0)
SHORE_BAND_M = 60.0
SHORE_LAKE_ABOVE = 1800.0
MORAINE_REACH_M = 900.0
MORAINE_BELOW_M = 1900.0
DRY_BAND = (1800.0, 2000.0, 2650.0, 2850.0)


def smooth(a: float | np.ndarray, b: float | np.ndarray, v: np.ndarray) -> np.ndarray:
    t = np.clip((v - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def rasterise(polys) -> np.ndarray:
    """1 inside any polygon, sampled at pixel centres; holes are cut out."""
    px = BOX.size_m / SIZE
    half = BOX.size_m / 2
    image = Image.new("L", (SIZE, SIZE), 0)
    draw = ImageDraw.Draw(image)

    def ring(coords):
        c = np.asarray(coords)
        return [((x + half) / px - 0.5, (z + half) / px - 0.5) for x, z in c]

    for poly in polys:
        parts = poly.geoms if hasattr(poly, "geoms") else [poly]
        for p in parts:
            if p.is_empty or len(p.exterior.coords) < 3:
                continue
            draw.polygon(ring(p.exterior.coords), fill=255)
            for hole in p.interiors:
                draw.polygon(ring(hole.coords), fill=0)
    return np.asarray(image, dtype=np.float64) / 255.0


def grow(mask: np.ndarray, steps: int) -> list[np.ndarray]:
    """The mask dilated by 0 to `steps` pixels (8 neighbours), so a distance can be read off the rings."""
    rings = [mask > 0.5]
    cur = rings[0]
    for _ in range(steps):
        nxt = cur.copy()
        nxt[1:, :] |= cur[:-1, :]
        nxt[:-1, :] |= cur[1:, :]
        nxt[:, 1:] |= cur[:, :-1]
        nxt[:, :-1] |= cur[:, 1:]
        cur = nxt
        rings.append(cur)
    return rings


def distance(mask: np.ndarray, steps: int, px: float) -> np.ndarray:
    """Metres to the nearest pixel inside `mask`, capped at `steps` pixels."""
    rings = grow(mask, steps)
    d = np.full(mask.shape, steps * px)
    for k in range(len(rings) - 1, -1, -1):
        d[rings[k]] = k * px
    return d


def value_noise(size: int, cells: int, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    lattice = rng.random((cells + 1, cells + 1))
    t = (np.arange(size) + 0.5) / size * cells
    i = np.floor(t).astype(int)
    f = t - i
    f = f * f * (3 - 2 * f)
    a = lattice[np.ix_(i, i)]
    b = lattice[np.ix_(i, i + 1)]
    c = lattice[np.ix_(i + 1, i)]
    d = lattice[np.ix_(i + 1, i + 1)]
    fy = f[:, None]
    fx = f[None, :]
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy


def upsample_relief(channel: int) -> np.ndarray:
    relief = np.asarray(Image.open(RELIEF), dtype=np.float64)[..., channel] / 255.0
    k = SIZE // relief.shape[0]
    return _box_blur(np.kron(relief, np.ones((k, k))), k // 2)


def bake(h: np.ndarray) -> np.ndarray:
    px = BOX.size_m / SIZE
    elevation = h
    gz, gx = np.gradient(h, px)
    grad = np.hypot(gx, gz)
    # Slope over 60 m, as the painter reads it, so single 20 m facets do not flip the class.
    wide = _box_blur(h, 1)
    wz, wx = np.gradient(wide, px)
    slope = np.degrees(np.arctan(np.hypot(wx, wz)))
    # Row index grows southward, so ground facing south falls as the row grows.
    south = np.where(grad > 1e-3, -gz / np.maximum(grad, 1e-3), 0.0)
    curvature = h - _box_blur(h, 3)

    log("  cover: polygons")
    raw = osm.fetch_ground_cover()
    rock_osm = rasterise([p for p, _ in vectors.polygons_from(raw, lambda t: t.get("natural") == "bare_rock")])
    scree_osm = rasterise([p for p, _ in vectors.polygons_from(raw, lambda t: t.get("natural") in ("scree", "shingle"))])
    grass_osm = rasterise([p for p, _ in vectors.polygons_from(raw, lambda t: t.get("natural") in ("grassland", "fell"))])
    glacier = rasterise([p for p, _ in vectors.build_glaciers(osm.fetch_glaciers())])
    forest = rasterise([p for p, _ in vectors.build_forests(osm.fetch_forests())])
    lakes_list = vectors.build_lakes(osm.fetch_water())
    high_lakes = rasterise([p for p, _ in lakes_list if _lake_elevation(p, h) > SHORE_LAKE_ABOVE])
    forest = _box_blur(forest, 1)

    log("  cover: rules")
    lowland = 1 - smooth(*LOWLAND, elevation)
    rock_from = ROCK_SLOPE[0] + LOWLAND_EXTRA * lowland + FOREST_EXTRA * forest
    rock_slope = smooth(rock_from, rock_from + (ROCK_SLOPE[1] - ROCK_SLOPE[0]), slope)
    ridge = smooth(2, 12, curvature) * smooth(2500, 2900, elevation) * smooth(25, 35, slope)
    # Above the trees, rounded knolls break through the turf as outcrops; the shader turns a partial share into scattered rocks.
    knoll = smooth(1, 6, curvature) * smooth(2050, 2300, elevation) * smooth(12, 25, slope) * (1 - forest)
    rock = np.maximum.reduce([rock_osm * 0.92, rock_slope, ridge * 0.6, knoll * 0.5])

    debris = upsample_relief(3)
    scree_slope = smooth(*SCREE_SLOPE, slope) * (1 - lowland) * (1 - forest)
    alpine = smooth(*ALPINE_STONE, elevation) * 0.75
    shore = (distance(high_lakes, int(SHORE_BAND_M / px) + 2, px) <= SHORE_BAND_M) & (high_lakes < 0.5)
    shore = shore.astype(np.float64) * 0.9
    glacier_distance = distance(glacier, int(MORAINE_REACH_M / px) + 1, px)
    moraine = smooth(MORAINE_REACH_M, 150, glacier_distance) * smooth(MORAINE_BELOW_M - 200, MORAINE_BELOW_M, elevation)
    moraine *= 1 - (glacier > 0.5)
    loose = np.maximum.reduce([
        scree_osm * 0.95,
        debris * 0.85 * (1 - forest),
        scree_slope * 0.55,
        alpine,
        shore,
        moraine * 0.7 * (1 - smooth(34, 42, slope)),
    ])
    loose *= 1 - forest * 0.85

    lo0, lo1, hi0, hi1 = DRY_BAND
    band = smooth(lo0, lo1, elevation) * (1 - smooth(hi0, hi1, elevation))
    flow = upsample_relief(2)
    dryness = 0.35 + 0.35 * smooth(-0.2, 0.8, south) + 0.2 * smooth(0, 6, curvature) - 0.35 * smooth(0.45, 0.75, flow)
    patches = value_noise(SIZE, 96, 7) * 0.6 + value_noise(SIZE, 384, 8) * 0.4
    dry = band * np.clip(dryness + (patches - 0.5) * 0.5 + grass_osm * 0.1, 0, 1)
    # Low south slopes above the valley towns bleach in late summer too, a little.
    dry = np.maximum(dry, 0.3 * smooth(0.3, 0.9, south) * smooth(20, 30, slope) * (1 - forest) * smooth(1000, 1300, elevation))
    dry *= 1 - forest * 0.9

    # The four layers share the ground: rock first, then loose stone, then dry grass.
    loose = loose * (1 - rock)
    dry = dry * (1 - rock - loose).clip(0, 1)

    out = np.zeros((SIZE, SIZE, 4), dtype=np.uint8)
    for k, a in enumerate((rock, loose, moraine, dry)):
        out[..., k] = np.clip(np.rint(a * 255), 0, 255)
    log(f"  cover: rock {rock.mean() * 100:.1f} %, loose {loose.mean() * 100:.1f} %, dry grass {dry.mean() * 100:.1f} % of the box")
    return out


def _lake_elevation(poly, h: np.ndarray) -> float:
    px = BOX.size_m / SIZE
    half = BOX.size_m / 2
    c = poly.representative_point()
    i = int(np.clip((c.x + half) / px, 0, SIZE - 1))
    j = int(np.clip((c.y + half) / px, 0, SIZE - 1))
    return float(h[j, i])


def run() -> None:
    started = time.time()
    h = _heights()
    if h.shape[0] != SIZE:
        raise ValueError(f"heightmap is {h.shape[0]} square, not {SIZE}")
    out = bake(h)
    # Quantised to 1/32 steps: the shader smooths the edges with noise, and the steps
    # it leaves cost less than half the PNG.
    out = (np.rint(out / 8.0) * 8).clip(0, 255).astype(np.uint8)
    Image.fromarray(out, mode="RGBA").save(COVER, format="PNG", optimize=True)
    log(f"  {COVER.name}: {COVER.stat().st_size / 1024:.0f} KB raw, in {time.time() - started:.1f} s")


if __name__ == "__main__":
    run()
