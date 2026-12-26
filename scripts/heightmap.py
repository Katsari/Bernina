#!/usr/bin/env python3
"""Copernicus DEM GLO-30 to a square 16-bit heightmap, its tiles, and a low-res copy.

Decode: elevation_metres = pixel / scale - offset; the tiles and the low-res copy use different
scales, both in heightmap.json.
"""
from __future__ import annotations

import json

import numpy as np
import rasterio
from PIL import Image
from rasterio.merge import merge
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject

from common import (
    BOX,
    CACHE,
    ELEV_OFFSET,
    HEIGHTMAP_SIZE,
    LOWRES_ELEV_SCALE,
    LOWRES_SIZE,
    OUT,
    PNG_ELEV_OFFSET,
    PNG_ELEV_SCALE,
    TILE_GRID,
    TILE_SIZE,
    UTM,
    cached_get,
    log,
    mark_stage,
    stage_is_current,
)

BUCKET = "https://copernicus-dem-30m.s3.amazonaws.com"
HEIGHT_DIR = OUT / "heightmap"
TILE_DIR = HEIGHT_DIR / "tiles"
META = OUT / "heightmap.json"

# Only the Python sampler needs the whole grid, so it lives in the cache, outside the size budget.
FULL = CACHE / "heightmap_full.png"


def tile_name(lat: int, lon: int) -> str:
    ns = "N" if lat >= 0 else "S"
    ew = "E" if lon >= 0 else "W"
    return f"Copernicus_DSM_COG_10_{ns}{abs(lat):02d}_00_{ew}{abs(lon):03d}_00_DEM"


def needed_tiles() -> list[str]:
    lon0, lat0, lon1, lat1 = BOX.lonlat_bounds()
    names = []
    for lat in range(int(np.floor(lat0)), int(np.floor(lat1)) + 1):
        for lon in range(int(np.floor(lon0)), int(np.floor(lon1)) + 1):
            names.append(tile_name(lat, lon))
    return names


def download() -> list:
    paths = []
    for name in needed_tiles():
        paths.append(cached_get(f"{BUCKET}/{name}/{name}.tif", f"{name}.tif", subdir="dem"))
    return paths


def build_grid(dem_paths: list) -> np.ndarray:
    srcs = [rasterio.open(p) for p in dem_paths]
    mosaic, src_transform = merge(srcs)
    src_crs = srcs[0].crs
    nodata = srcs[0].nodata
    for s in srcs:
        s.close()

    dst = np.zeros((HEIGHTMAP_SIZE, HEIGHTMAP_SIZE), dtype=np.float32)
    dst_transform = from_origin(
        BOX.east_min, BOX.north_max, BOX.metres_per_pixel, BOX.metres_per_pixel
    )
    reproject(
        source=mosaic[0],
        destination=dst,
        src_transform=src_transform,
        src_crs=src_crs,
        src_nodata=nodata,
        dst_transform=dst_transform,
        dst_crs=UTM,
        dst_nodata=np.nan,
        resampling=Resampling.bilinear,
    )
    if np.isnan(dst).any():
        # GLO-30 has no gaps over the Alps, so any NaN is an edge artefact from
        # the warp. Filling with the nearest finite value keeps sampleHeight sane.
        filled = np.nan_to_num(dst, nan=float(np.nanmedian(dst)))
        log(f"  warning: {int(np.isnan(dst).sum())} no-data pixels filled with the median")
        dst = filled
    return dst


def encode(grid: np.ndarray, scale: float = PNG_ELEV_SCALE) -> np.ndarray:
    counts = np.rint((grid + PNG_ELEV_OFFSET) * scale)
    return np.clip(counts, 0, 65535).astype(np.uint16)


def write_png(array: np.ndarray, path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(array).save(path, format="PNG", optimize=True)


def run(force: bool = False) -> dict:
    dem_paths = download()
    outputs = [META, FULL, HEIGHT_DIR / "low.png"]
    outputs += [
        TILE_DIR / f"r{r}c{c}.png" for r in range(TILE_GRID) for c in range(TILE_GRID)
    ]
    if not force and stage_is_current("heightmap", dem_paths, outputs):
        log("heightmap: up to date")
        return json.loads(META.read_text())

    log("heightmap: reprojecting")
    grid = build_grid(dem_paths)
    lo, hi = float(grid.min()), float(grid.max())
    log(f"  elevation {lo:.1f} m to {hi:.1f} m")

    encoded = encode(grid)
    write_png(encoded, FULL)

    # Area-average the metres, then encode, so the placeholder is the mean of
    # each 4 by 4 block rather than a resample of already-rounded integers.
    block = HEIGHTMAP_SIZE // LOWRES_SIZE
    low = grid.reshape(LOWRES_SIZE, block, LOWRES_SIZE, block).mean(axis=(1, 3))
    write_png(encode(low, LOWRES_ELEV_SCALE), HEIGHT_DIR / "low.png")

    for r in range(TILE_GRID):
        for c in range(TILE_GRID):
            tile = encoded[
                r * TILE_SIZE : (r + 1) * TILE_SIZE, c * TILE_SIZE : (c + 1) * TILE_SIZE
            ]
            write_png(tile, TILE_DIR / f"r{r}c{c}.png")
    log(f"  wrote {TILE_GRID * TILE_GRID} tiles of {TILE_SIZE} by {TILE_SIZE}")

    hi_idx = np.unravel_index(int(np.argmax(grid)), grid.shape)
    lo_idx = np.unravel_index(int(np.argmin(grid)), grid.shape)

    meta = {
        "world": BOX.as_json(),
        "size": HEIGHTMAP_SIZE,
        "lowResSize": LOWRES_SIZE,
        "tileSize": TILE_SIZE,
        "tileGrid": TILE_GRID,
        "metresPerPixel": BOX.metres_per_pixel,
        "minElevation": lo,
        "maxElevation": hi,
        "minElevationPixel": [int(lo_idx[1]), int(lo_idx[0])],
        "maxElevationPixel": [int(hi_idx[1]), int(hi_idx[0])],
        "worldYAtMin": lo - ELEV_OFFSET,
        "worldYAtMax": hi - ELEV_OFFSET,
        "encoding": {
            "bits": 16,
            "scale": PNG_ELEV_SCALE,
            "offset": PNG_ELEV_OFFSET,
            "stepMetres": 1.0 / PNG_ELEV_SCALE,
            "formula": "elevation_metres = pixel / scale - offset",
        },
        "lowResEncoding": {
            "bits": 16,
            "scale": LOWRES_ELEV_SCALE,
            "offset": PNG_ELEV_OFFSET,
            "stepMetres": 1.0 / LOWRES_ELEV_SCALE,
            "formula": "elevation_metres = pixel / scale - offset",
            "note": "coarser than the tiles on purpose; it is only the first-frame placeholder",
        },
        "source": "Copernicus DEM GLO-30, ESA, AWS bucket copernicus-dem-30m",
        "tiles": [f"r{r}c{c}.png" for r in range(TILE_GRID) for c in range(TILE_GRID)],
    }
    META.write_text(json.dumps(meta, indent=1))
    mark_stage("heightmap", dem_paths)
    return meta


if __name__ == "__main__":
    import sys

    from common import set_offline

    set_offline("--offline" in sys.argv)
    m = run(force="--force" in sys.argv)
    log(json.dumps({k: m[k] for k in ("minElevation", "maxElevation", "metresPerPixel")}, indent=1))
