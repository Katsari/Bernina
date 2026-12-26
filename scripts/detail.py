#!/usr/bin/env python3
"""swissALTI3D 2 m relief near the line, served under `public/data/detail/`.

The stored value is swissALTI3D minus its own heights at the heightmap pixel centres,
interpolated as the engine triangulates them, so the seam with the coarse terrain is exact. A
plain difference from Copernicus, a surface model, would sink every forest by its canopy height.

Decode: metres = (pixel - offset) / scale, both in index.json.
"""
from __future__ import annotations

import hashlib
import json
import math

import numpy as np
import rasterio
from PIL import Image
from pyproj import Transformer
from rasterio.features import rasterize
from rasterio.transform import Affine
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

import pack
from common import (
    BOX,
    CACHE,
    ELEV_OFFSET,
    HEIGHTMAP_SIZE,
    OUT,
    PNG_ELEV_OFFSET,
    PNG_ELEV_SCALE,
    UTM,
    WGS84,
    cached_get,
    log,
    mark_stage,
    stage_is_current,
    world_to_utm,
)

STAC = "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissalti3d/items"
LV95 = "EPSG:2056"
DETAIL_DIR = OUT / "detail"
INDEX = DETAIL_DIR / "index.json"
RAW_DIR = "swissalti3d"

TILE_PIXELS = 32
PER_PIXEL = 4
CELLS = TILE_PIXELS * PER_PIXEL
SAMPLES = CELLS + 1
GRID = HEIGHTMAP_SIZE // TILE_PIXELS

# 0.05 m per count. The 2 m model is accurate to about 0.5 m in steep ground
# (swisstopo's own figure is 1 to 3 m above the tree line); 0.1 m steps show
# as terraces on flat meadows in the flat facet shading.
SCALE = 20.0
OFFSET = 32768

# The corridor: this far either side of the line, around every Swiss station,
# around Lago Bianco and around the Brusio spiral, in metres.
LINE_HALF_WIDTH = 600.0
STATION_RADIUS = 1000.0
LAKE_MARGIN = 300.0
SPIRAL_RADIUS = 800.0
# Past the corridor edge the relief fades to 0 over this, in metres.
CORRIDOR_FADE = 80.0
# Forests and buildings: relief fades out over this, and buildings get this
# much clear ground around their bounding circle, in metres.
OPEN_FADE = 20.0
BUILDING_MARGIN = 6.0
# Samples of margin around a tile while masks are blurred, so the fades are
# continuous across tile edges.
MARGIN = 24

_to_lv95 = Transformer.from_crs(UTM, LV95, always_xy=True)
_utm_to_wgs = Transformer.from_crs(UTM, WGS84, always_xy=True)


def _spiral_centre(points: np.ndarray, distances: np.ndarray, near: np.ndarray) -> np.ndarray:
    """The Brusio spiral is the one place the line crosses itself: the closest pair of points more than 300 m of chainage apart."""
    xz = points[:, [0, 2]]
    close = np.hypot(xz[:, 0] - near[0], xz[:, 1] - near[1]) < 3000
    idx = np.nonzero(close)[0]
    best = (math.inf, idx[0], idx[0])
    sub = xz[idx]
    for k, i in enumerate(idx):
        d = np.hypot(sub[:, 0] - xz[i, 0], sub[:, 1] - xz[i, 1])
        far = np.abs(distances[idx] - distances[i]) > 300
        if far.any():
            m = int(np.argmin(np.where(far, d, np.inf)))
            if d[m] < best[0]:
                best = (float(d[m]), i, idx[m])
    _, i, j = best
    return (xz[i] + xz[j]) / 2


def corridor() -> tuple[Polygon, dict]:
    header, arrays = pack.read(OUT / "track.bin")
    pts = arrays["points"].astype(np.float64) * 0.1
    dist = arrays["distances"].astype(np.float64) * 0.1
    parts = [LineString(pts[:, [0, 2]]).buffer(LINE_HALF_WIDTH, quad_segs=8)]
    stations = [s for s in header["stations"] if s["name"] != "Tirano RhB"]
    for s in stations:
        parts.append(Point(s["world"][0], s["world"][2]).buffer(STATION_RADIUS, quad_segs=16))

    lake_header, lake_arrays = pack.read(OUT / "lakes.bin")
    coords = lake_arrays["coords"].astype(np.float64) * 0.1
    offsets = lake_arrays["offsets"]
    for k, name in enumerate(lake_header["names"]):
        if name == "Lago Bianco":
            ring = coords[offsets[k] : offsets[k + 1]]
            parts.append(Polygon(ring).buffer(LAKE_MARGIN))

    brusio = next(s for s in header["stations"] if s["name"] == "Brusio")
    spiral = _spiral_centre(pts, dist, np.array([brusio["world"][0], brusio["world"][2]]))
    parts.append(Point(*spiral).buffer(SPIRAL_RADIUS, quad_segs=16))
    rule = {
        "lineHalfWidthMetres": LINE_HALF_WIDTH,
        "stationRadiusMetres": STATION_RADIUS,
        "stations": [s["name"] for s in stations],
        "lagoBiancoMarginMetres": LAKE_MARGIN,
        "brusioSpiralRadiusMetres": SPIRAL_RADIUS,
        "brusioSpiralCentreWorld": [round(float(spiral[0]), 1), round(float(spiral[1]), 1)],
        "fadeMetres": CORRIDOR_FADE,
        "note": "Swiss side only: swissALTI3D has no tiles in Italy, so Tirano stays on Copernicus",
    }
    return unary_union(parts), rule


def _get_json(url: str) -> dict:
    key = hashlib.sha256(url.encode()).hexdigest()[:16]
    return json.loads(cached_get(url, f"stac-{key}.json", subdir=RAW_DIR).read_text())


def source_tiles(shape: Polygon) -> dict[str, str]:
    """Returns {"2798-1142": url}. Each STAC page is cached by its URL."""
    x0, z0, x1, z1 = shape.bounds
    e, n = world_to_utm(np.array([x0, x1, x0, x1]), np.array([z0, z0, z1, z1]))
    lon, lat = _utm_to_wgs.transform(e, n)
    url = f"{STAC}?bbox={min(lon):.5f},{min(lat):.5f},{max(lon):.5f},{max(lat):.5f}&limit=100"
    newest: dict[str, tuple[int, str]] = {}
    while url:
        page = _get_json(url)
        for feature in page["features"]:
            _, year, km = feature["id"].split("_")
            for asset in feature["assets"].values():
                href = asset["href"]
                if asset.get("eo:gsd") == 2.0 and href.endswith(".tif"):
                    if km not in newest or int(year) > newest[km][0]:
                        newest[km] = (int(year), href)
        url = next((l["href"] for l in page.get("links", []) if l.get("rel") == "next"), None)

    lv = []
    for km in newest:
        ke, kn = (int(v) * 1000 for v in km.split("-"))
        lv.append((km, ke, kn))
    corridor_lv = _corridor_lv95(shape)
    keep = {}
    for km, ke, kn in lv:
        if corridor_lv.intersects(Polygon([(ke, kn), (ke + 1000, kn), (ke + 1000, kn + 1000), (ke, kn + 1000)])):
            keep[km] = newest[km][1]
    return dict(sorted(keep.items()))


def _corridor_lv95(shape):
    from shapely.ops import transform as shp_transform

    def fn(x, z):
        e, n = world_to_utm(np.asarray(x), np.asarray(z))
        return _to_lv95.transform(e, n)

    return shp_transform(fn, shape)


class Mosaic:
    """The downloaded 2 m tiles, sampled bilinearly in LV95 metres. NaN where there is none."""

    def __init__(self, paths: dict[str, object]):
        self.paths = paths
        self.arrays: dict[str, np.ndarray] = {}

    def _tile(self, km: str):
        if km not in self.arrays:
            path = self.paths.get(km)
            if path is None:
                self.arrays[km] = None
            else:
                with rasterio.open(path) as src:
                    a = src.read(1).astype(np.float32)
                    if src.nodata is not None:
                        a[a == src.nodata] = np.nan
                    t = src.transform
                    # 500 by 500 at 2 m; pixel (0, 0) centre is 1 m inside the corner.
                    assert abs(t.a - 2.0) < 1e-6 and a.shape == (500, 500), (km, t, a.shape)
                self.arrays[km] = a
        return self.arrays[km]

    def sample(self, e: np.ndarray, n: np.ndarray) -> np.ndarray:
        # Continuous pixel coordinates on a global 2 m grid whose pixel centres
        # are at odd metres, so a bilinear stencil can straddle two km tiles.
        gx = (e - 1.0) / 2.0
        gy = (n - 1.0) / 2.0
        ix = np.floor(gx).astype(np.int64)
        iy = np.floor(gy).astype(np.int64)
        fx = (gx - ix).astype(np.float32)
        fy = (gy - iy).astype(np.float32)
        out = np.zeros(e.shape, dtype=np.float32)
        for dy, wy in ((0, 1 - fy), (1, fy)):
            for dx, wx in ((0, 1 - fx), (1, fx)):
                out += self._at(ix + dx, iy + dy) * wx * wy
        return out

    def _at(self, ix: np.ndarray, iy: np.ndarray) -> np.ndarray:
        # Global 2 m pixel (ix, iy) covers easting 2 ix to 2 ix + 2 and
        # northing 2 iy to 2 iy + 2. In a km tile, row 0 is the north edge.
        ke = ix // 500
        kn = iy // 500
        out = np.full(ix.shape, np.nan, dtype=np.float32)
        keys = ke * 100000 + kn
        for key in np.unique(keys):
            e_km, n_km = int(key // 100000), int(key % 100000)
            a = self._tile(f"{e_km}-{n_km}")
            if a is None:
                continue
            sel = keys == key
            col = ix[sel] - e_km * 500
            row = 499 - (iy[sel] - n_km * 500)
            out[sel] = a[row, col]
        return out


def _imul(a: np.ndarray, b: int) -> np.ndarray:
    return (a.astype(np.uint64) * np.uint64(b) & np.uint64(0xFFFFFFFF)).astype(np.uint32)


def splits_on_main(i: np.ndarray, j: np.ndarray, a, b, c, d) -> np.ndarray:
    """`splitsOnMain` from `app/engine/terrain/heightfield.ts`, bit for bit."""
    main = np.abs(a - d)
    cross = np.abs(b - c)
    i = np.asarray(i).astype(np.int64).astype(np.uint32)
    j = np.asarray(j).astype(np.int64).astype(np.uint32)
    h = _imul(i, 0x27D4EB2D) ^ _imul(j, 0x165667B1)
    h = _imul(h ^ (h >> np.uint32(15)), 0x85EBCA6B)
    h = h ^ (h >> np.uint32(13))
    tie = ((h >> np.uint32(9)) & np.uint32(1)) == 1
    return np.where(main + 0.5 < cross, True, np.where(cross + 0.5 < main, False, tie))


def tri_interp(corners: np.ndarray, diag: np.ndarray) -> np.ndarray:
    """`corners` is (P + 1, P + 1) pixel-centre values, `diag` (P, P) True where a quad splits on the main diagonal."""
    u = (np.arange(SAMPLES) % PER_PIXEL) / PER_PIXEL
    q = np.minimum(np.arange(SAMPLES) // PER_PIXEL, TILE_PIXELS - 1)
    # The last sample row and column sit on the far side of the last quad.
    u[-1] = 1.0
    U, V = np.meshgrid(u, u)
    QI, QJ = np.meshgrid(q, q)
    a = corners[QJ, QI]
    b = corners[QJ, QI + 1]
    c = corners[QJ + 1, QI]
    d = corners[QJ + 1, QI + 1]
    m = diag[QJ, QI]
    main_upper = a + (b - a) * U + (d - b) * V
    main_lower = a + (c - a) * V + (d - c) * U
    cross_near = a + (b - a) * U + (c - a) * V
    cross_far = d + (c - d) * (1 - U) + (b - d) * (1 - V)
    return np.where(m, np.where(U >= V, main_upper, main_lower), np.where(U + V <= 1, cross_near, cross_far))


def _box_blur(a: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0:
        return a
    k = 2 * radius + 1
    for axis in (0, 1):
        p = np.pad(a, [(radius, radius) if ax == axis else (0, 0) for ax in (0, 1)], mode="edge")
        c = np.cumsum(p, axis=axis, dtype=np.float64)
        c = np.concatenate([np.zeros_like(c.take([0], axis=axis)), c], axis=axis)
        n = a.shape[axis]
        a = ((c.take(np.arange(k, k + n), axis=axis) - c.take(np.arange(0, n), axis=axis)) / k).astype(np.float32)
    return a


class Obstacles:

    def __init__(self):
        from shapely import STRtree

        h, a = pack.read(OUT / "forests.bin")
        coords = a["coords"].astype(np.float64) * 0.1
        off = a["offsets"]
        polys = []
        for k in range(len(off) - 1):
            ring = coords[off[k] : off[k + 1]]
            if len(ring) >= 3:
                p = Polygon(ring)
                polys.append(p if p.is_valid else p.buffer(0))
        self.forests = polys
        self.forest_tree = STRtree(polys)
        h, a = pack.read(OUT / "buildings.bin")
        centres = a["centres"].astype(np.float64) * 0.1
        size = a["size"].astype(np.float64) * 0.1
        radius = 0.5 * np.hypot(size[:, 0], size[:, 1]) + BUILDING_MARGIN
        self.houses = [Point(c).buffer(r, quad_segs=4) for c, r in zip(centres, radius)]
        self.house_tree = STRtree(self.houses)

    def mask(self, shape, transform, bounds) -> np.ndarray:
        from shapely.geometry import box

        area = box(*bounds)
        geoms = [self.forests[i] for i in self.forest_tree.query(area)]
        geoms += [self.houses[i] for i in self.house_tree.query(area)]
        if not geoms:
            return np.zeros(shape, dtype=np.float32)
        return rasterize(((g, 1) for g in geoms), out_shape=shape, transform=transform, fill=0, dtype="uint8").astype(np.float32)


def tile_samples(tr: int, tc: int, margin: int = 0):
    mpp = BOX.metres_per_pixel
    half = BOX.size_m / 2
    k = np.arange(-margin, SAMPLES + margin)
    x = (tc * TILE_PIXELS + k / PER_PIXEL + 0.5) * mpp - half
    z = (tr * TILE_PIXELS + k / PER_PIXEL + 0.5) * mpp - half
    return x, z


def build_tile(tr, tc, mosaic, coarse, corridor_shape, obstacles):
    """One tile's stored relief in metres (SAMPLES square), or None if it is all zero."""
    m = MARGIN
    xs, zs = tile_samples(tr, tc, m)
    X, Z = np.meshgrid(xs, zs)
    e, n = world_to_utm(X, Z)
    le, ln = _to_lv95.transform(e, n)
    dtm = mosaic.sample(np.asarray(le), np.asarray(ln))

    cell = BOX.metres_per_pixel / PER_PIXEL
    transform = Affine(cell, 0, xs[0] - cell / 2, 0, cell, zs[0] - cell / 2)
    shape = X.shape
    bounds = (xs[0] - cell, zs[0] - cell, xs[-1] + cell, zs[-1] + cell)

    fade = int(round(CORRIDOR_FADE / cell / 2))
    inside = rasterize([(corridor_shape.buffer(CORRIDOR_FADE / 2), 1)], out_shape=shape, transform=transform, fill=0, dtype="uint8").astype(np.float32)
    w_corridor = _box_blur(_box_blur(inside, fade // 2), fade // 2)
    w_corridor = np.clip((w_corridor - 0.02) / 0.96, 0, 1)

    r = int(round(OPEN_FADE / cell / 2))
    blocked = obstacles.mask(shape, transform, bounds)
    missing = np.isnan(dtm).astype(np.float32)
    # Grown by the fade radius first, so the fade happens outside the forest
    # or the no-data edge, never inside it.
    grown = np.maximum(_box_blur(blocked, r) > 0.01, _box_blur(missing, r) > 0.01).astype(np.float32)
    w_open = 1 - _box_blur(grown, r)

    weight = (w_corridor * w_open)[m:-m, m:-m]
    if weight.max() <= 1e-3:
        return None, 0.0

    dtm = dtm[m:-m, m:-m]
    # The model at the pixel centres, triangulated as the engine triangulates
    # the Copernicus heights there.
    corners = dtm[::PER_PIXEL, ::PER_PIXEL]
    i0, j0 = tc * TILE_PIXELS, tr * TILE_PIXELS
    last = HEIGHTMAP_SIZE - 1
    ii = np.minimum(np.arange(i0, i0 + TILE_PIXELS + 1), last)
    jj = np.minimum(np.arange(j0, j0 + TILE_PIXELS + 1), last)
    dsm = coarse[np.ix_(jj, ii)]
    qi, qj = np.meshgrid(ii[:-1], jj[:-1])
    diag = splits_on_main(qi, qj, dsm[:-1, :-1], dsm[:-1, 1:], dsm[1:, :-1], dsm[1:, 1:])
    filled = np.where(np.isnan(corners), 0.0, corners)
    base = tri_interp(filled, diag)
    relief = np.where(np.isnan(dtm) | np.isnan(base), 0.0, dtm - base) * weight
    # A NaN corner poisons every sample of its quads; the weight is 0 there anyway.
    for q in np.argwhere(np.isnan(corners)):
        relief[max(q[0] * PER_PIXEL - PER_PIXEL, 0) : q[0] * PER_PIXEL + PER_PIXEL + 1,
               max(q[1] * PER_PIXEL - PER_PIXEL, 0) : q[1] * PER_PIXEL + PER_PIXEL + 1] = 0.0
    counts = np.rint(relief * SCALE)
    if not np.any(counts):
        return None, 0.0
    return relief, float(weight.mean())


def run(force: bool = False) -> dict:
    shape, rule = corridor()
    urls = source_tiles(shape)
    log(f"detail: {len(urls)} swissALTI3D tiles in the corridor")
    paths = {km: cached_get(u, u.rsplit("/", 1)[1], subdir=RAW_DIR) for km, u in urls.items()}
    inputs = list(paths.values()) + [CACHE / "heightmap_ground.png", OUT / "track.bin", OUT / "lakes.bin", OUT / "forests.bin", OUT / "buildings.bin"]
    if not force and stage_is_current("detail", inputs, [INDEX]):
        log("detail: up to date")
        return json.loads(INDEX.read_text())

    coarse = np.asarray(Image.open(CACHE / "heightmap_ground.png")).astype(np.float64) / PNG_ELEV_SCALE - PNG_ELEV_OFFSET - ELEV_OFFSET
    mosaic = Mosaic(paths)
    obstacles = Obstacles()
    for old in DETAIL_DIR.glob("r*c*.png"):
        old.unlink()
    DETAIL_DIR.mkdir(parents=True, exist_ok=True)

    tile_metres = TILE_PIXELS * BOX.metres_per_pixel
    half = BOX.size_m / 2
    x0, z0, x1, z1 = shape.bounds
    tiles = []
    largest = 0.0
    stats = []
    for tr in range(max(0, int((z0 + half) // tile_metres)), min(GRID, int((z1 + half) // tile_metres) + 1)):
        for tc in range(max(0, int((x0 + half) // tile_metres)), min(GRID, int((x1 + half) // tile_metres) + 1)):
            relief, cover = build_tile(tr, tc, mosaic, coarse, shape, obstacles)
            if relief is None:
                continue
            counts = np.clip(np.rint(relief * SCALE) + OFFSET, 0, 65535).astype(np.uint16)
            Image.fromarray(counts).save(DETAIL_DIR / f"r{tr}c{tc}.png", format="PNG", optimize=True)
            tiles.append([tr, tc])
            largest = max(largest, float(np.abs(relief).max()))
            stats.append(float(np.sqrt(np.mean(relief**2))))
    log(f"  wrote {len(tiles)} detail tiles, largest relief {largest:.1f} m, "
        f"mean rms {np.mean(stats):.2f} m")

    meta = {
        "source": "swissALTI3D 2 m, Federal Office of Topography swisstopo, via the STAC API at data.geo.admin.ch",
        "attribution": "Federal Office of Topography swisstopo",
        "licence": "swisstopo free geodata (OGD) terms of use: free use, including commercial, with the source named",
        "tilePixels": TILE_PIXELS,
        "perPixel": PER_PIXEL,
        "samples": SAMPLES,
        "grid": GRID,
        "spacingMetres": BOX.metres_per_pixel / PER_PIXEL,
        "encoding": {
            "bits": 16,
            "scale": SCALE,
            "offset": OFFSET,
            "formula": "relief_metres = (pixel - offset) / scale",
            "meaning": "swissALTI3D minus its own 20 m grid as the engine triangulates it, faded to 0 off the corridor, under forest and near buildings",
        },
        "corridor": rule,
        "tiles": tiles,
        "sourceTiles": {km: u.rsplit("/", 1)[1] for km, u in urls.items()},
    }
    INDEX.write_text(json.dumps(meta, indent=1))
    mark_stage("detail", inputs)
    return meta


if __name__ == "__main__":
    import sys

    from common import fetch_log, set_offline

    set_offline("--offline" in sys.argv)
    run(force="--force" in sys.argv)
    log(f"{len(fetch_log())} network call(s)")
