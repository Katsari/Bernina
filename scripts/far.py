#!/usr/bin/env python3
"""The far ring: a coarse Copernicus grid about 25 km beyond the world box, drawn as fogged mountains.

The PNG holds grid nodes: node (i, j) sits at x = -half - FAR_PAD_CELLS * spacing + i * spacing, and
the same for z. Nodes on or inside the box edge come from the detailed heightmap, so the meshes meet.

Decode: elevation_metres = pixel / scale - offset.
"""
from __future__ import annotations

import json

import numpy as np
import rasterio
from PIL import Image
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject

from common import (
    BOX,
    HEIGHTMAP_SIZE,
    OUT,
    PNG_ELEV_OFFSET,
    PNG_ELEV_SCALE,
    UTM,
    _to_wgs,
    cached_get,
    log,
    mark_stage,
    stage_is_current,
)
from heightmap import BUCKET, FULL, META, encode, tile_name, write_png

# 176 cells across the box makes one cell 236 m, inside the 200 to 250 m the
# ring needs to show a mountain's shape at 10 km and more. 104 cells of padding
# is 24.5 km on every side.
FAR_INNER_CELLS = 176
FAR_PAD_CELLS = 104
FAR_CELLS = FAR_INNER_CELLS + 2 * FAR_PAD_CELLS
FAR_NODES = FAR_CELLS + 1

# 2 m steps, as on the low-res copy: at 236 m spacing and 10 km away a 2 m
# step is invisible, and the coarser step keeps the file small.
FAR_ELEV_SCALE = 0.5

FAR_PNG = OUT / "heightmap" / "far.png"


def spacing() -> float:
    return BOX.size_m / FAR_INNER_CELLS


def far_box() -> tuple[float, float, float, float]:
    pad = FAR_PAD_CELLS * spacing()
    return BOX.east_min - pad, BOX.east_max + pad, BOX.north_min - pad, BOX.north_max + pad


def needed_tiles() -> list[str]:
    """64 points per side, since the corners alone can miss a bulge of the border into the next degree."""
    e0, e1, n0, n1 = far_box()
    t = np.linspace(0.0, 1.0, 65)
    es = np.concatenate([e0 + (e1 - e0) * t, np.full(65, e1), e1 - (e1 - e0) * t, np.full(65, e0)])
    ns = np.concatenate([np.full(65, n1), n1 - (n1 - n0) * t, np.full(65, n0), n0 + (n1 - n0) * t])
    lons, lats = _to_wgs.transform(es, ns)
    names = set()
    for lat in range(int(np.floor(lats.min())), int(np.floor(lats.max())) + 1):
        for lon in range(int(np.floor(lons.min())), int(np.floor(lons.max())) + 1):
            names.add(tile_name(lat, lon))
    return sorted(names)


def download() -> list:
    return [
        cached_get(f"{BUCKET}/{name}/{name}.tif", f"{name}.tif", subdir="dem")
        for name in needed_tiles()
    ]


def build_grid(dem_paths: list) -> np.ndarray:
    """One tile at a time: four merged GLO-30 tiles are 200 MB of float32."""
    p = spacing()
    e0, _, _, n1 = far_box()
    # Nodes are pixel centres, so the raster starts half a spacing outside.
    transform = from_origin(e0 - p / 2, n1 + p / 2, p, p)
    grid = np.full((FAR_NODES, FAR_NODES), np.nan, dtype=np.float32)
    for path in dem_paths:
        part = np.full_like(grid, np.nan)
        with rasterio.open(path) as src:
            reproject(
                source=rasterio.band(src, 1),
                destination=part,
                dst_transform=transform,
                dst_crs=UTM,
                dst_nodata=np.nan,
                resampling=Resampling.bilinear,
            )
        take = np.isnan(grid) & np.isfinite(part)
        grid[take] = part[take]
    missing = int(np.isnan(grid).sum())
    if missing:
        raise RuntimeError(f"far ring: {missing} nodes have no DEM value; a tile is missing")
    return grid


def overlay_box(grid: np.ndarray) -> None:
    """The far mesh's edge nodes then sit on the detailed surface, not on a second read of the DEM."""
    full = np.asarray(Image.open(FULL)).astype(np.float32) / PNG_ELEV_SCALE - PNG_ELEV_OFFSET
    p = spacing()
    a, b = FAR_PAD_CELLS, FAR_PAD_CELLS + FAR_INNER_CELLS
    k = np.arange(a, b + 1)
    # Node k is at box offset (k - a) * p from the west (or north) edge; the
    # detailed grid has pixel centres, so that is pixel (offset / mpp - 0.5).
    px = np.clip((k - a) * p / BOX.metres_per_pixel - 0.5, 0, HEIGHTMAP_SIZE - 1.001)
    i0 = np.floor(px).astype(np.int32)
    f = px - i0
    rows = full[i0] * (1 - f)[:, None] + full[i0 + 1] * f[:, None]
    both = rows[:, i0] * (1 - f)[None, :] + rows[:, i0 + 1] * f[None, :]
    grid[a : b + 1, a : b + 1] = both
    # The engine draws only the node ring on the edge and the one just inside
    # it. Every node further in repeats its row's last used value, which the
    # PNG filter turns into zeros: about a fifth of the file for nothing.
    grid[a + 2 : b - 1, a + 2 : b - 1] = grid[a + 2 : b - 1, a + 1 : a + 2]


def meta() -> dict:
    e0, e1, n0, n1 = far_box()
    return {
        "file": "heightmap/far.png",
        "nodes": FAR_NODES,
        "cells": FAR_CELLS,
        "innerCells": FAR_INNER_CELLS,
        "padCells": FAR_PAD_CELLS,
        "spacingMetres": spacing(),
        "eastMin": e0,
        "eastMax": e1,
        "northMin": n0,
        "northMax": n1,
        "encoding": {
            "bits": 16,
            "scale": FAR_ELEV_SCALE,
            "offset": PNG_ELEV_OFFSET,
            "stepMetres": 1.0 / FAR_ELEV_SCALE,
            "formula": "elevation_metres = pixel / scale - offset",
        },
        "note": "grid nodes, row 0 north; node padCells and padCells + innerCells lie on the box edge",
        "source": "Copernicus DEM GLO-30, ESA, AWS bucket copernicus-dem-30m",
    }


def write_meta() -> None:
    current = json.loads(META.read_text())
    block = meta()
    if current.get("far") == block:
        return
    current["far"] = block
    META.write_text(json.dumps(current, indent=1))
    log("  heightmap.json: far block written")


def run(force: bool = False) -> None:
    dem_paths = download()
    inputs = dem_paths + [FULL]
    if not force and stage_is_current("far", inputs, [FAR_PNG]):
        log("far ring: up to date")
        write_meta()
        return
    log(f"far ring: {FAR_NODES} by {FAR_NODES} nodes at {spacing():.1f} m from {len(dem_paths)} tiles")
    grid = build_grid(dem_paths)
    overlay_box(grid)
    log(f"  elevation {float(grid.min()):.1f} m to {float(grid.max()):.1f} m")
    write_png(encode(grid, FAR_ELEV_SCALE), FAR_PNG)
    log(f"  far.png: {FAR_PNG.stat().st_size / 1024:.0f} KB raw")
    write_meta()
    mark_stage("far", inputs)


if __name__ == "__main__":
    import sys

    from common import set_offline

    set_offline("--offline" in sys.argv)
    run(force="--force" in sys.argv)
