#!/usr/bin/env python3
"""Real lake beds from swisstopo's swissBATHY3D, as `public/data/bathymetry.bin`.

swissBATHY3D covers only some Swiss lakes; in this box that is the Silsersee
and the Silvaplanersee, whose grid also holds the Lej da Champfèr. Every other
lake gets a bed built in the engine from its known depths
(`app/engine/water/bathymetry.ts`).

Each lake is stored on a 16 m grid in world metres, as its depth under the
lake's own surface in 0.25 m steps (uint16, 0 where the grid has no data).
The surface is the deepest point plus the published maximum depth, so the
stored maximum matches the cited figure and not the DEM's water level.

Source: swissBATHY3D, © swisstopo, open government data, free use with credit.
Tiles are 1 m ESRI ASCII grids in LV95 (EPSG:2056), heights in LN02.
"""
from __future__ import annotations

import json
import sys
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
from pyproj import Transformer

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import CACHE, OUT, USER_AGENT, world_to_utm  # noqa: E402
import pack  # noqa: E402

STAC = "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissbathy3d/items/"
CELL = 16.0
STEP = 0.25
# OSM name, swissBATHY3D item, published maximum depth in metres.
LAKES = [
    ("Lej da Segl", "swissbathy3d_silsersee", 71.0),
    ("Lej da Silvaplauna", "swissbathy3d_silvaplanersee", 77.0),
    ("Lej da Champfèr", "swissbathy3d_silvaplanersee", 34.0),
]
# Metres of grid kept round each OSM ring, so the shore ramp has data to meet.
PAD = 48.0
# Block size, in 1 m cells, averaged into each 4 m sample before the 16 m grid reads it.
BLOCK = 4


def fetch(url: str, path: Path) -> Path:
    if path.exists():
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    print(f"GET {url}", flush=True)
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=120) as response:
        path.write_bytes(response.read())
    return path


def item_grid(item: str) -> Path:
    folder = CACHE / "swissbathy3d"
    listing = fetch(STAC + item, folder / f"{item}.json")
    assets = json.loads(listing.read_text())["assets"]
    href = next(a["href"] for a in assets.values() if "esriasciigrid" in a["href"])
    return fetch(href, folder / Path(href).name)


def read_tiles(archive: Path) -> tuple[np.ndarray, float, float]:
    """Mosaic of every tile, block-averaged to BLOCK metres. Returns (grid, west, north) in LV95, NaN for no data."""
    tiles = []
    with zipfile.ZipFile(archive) as z:
        for name in z.namelist():
            if not name.endswith(".asc"):
                continue
            with z.open(name) as fh:
                head = {}
                for _ in range(6):
                    key, value = fh.readline().decode().split()
                    head[key.lower()] = float(value)
                data = np.array(fh.read().split(), dtype=np.float32).reshape(int(head["nrows"]), int(head["ncols"]))
            data[data == head["nodata_value"]] = np.nan
            tiles.append((head, data))
    west = min(h["xllcorner"] for h, _ in tiles)
    south = min(h["yllcorner"] for h, _ in tiles)
    east = max(h["xllcorner"] + h["ncols"] for h, _ in tiles)
    north = max(h["yllcorner"] + h["nrows"] for h, _ in tiles)
    w = int(np.ceil((east - west) / BLOCK))
    h = int(np.ceil((north - south) / BLOCK))
    total = np.zeros((h, w), np.float64)
    count = np.zeros((h, w), np.int32)
    for head, data in tiles:
        rows, cols = data.shape
        ys, xs = np.nonzero(~np.isnan(data))
        # Row 0 of an ASCII grid is its north edge.
        e = head["xllcorner"] + xs + 0.5
        n = head["yllcorner"] + rows - ys - 0.5
        bi = ((e - west) // BLOCK).astype(np.int64)
        bj = ((north - n) // BLOCK).astype(np.int64)
        np.add.at(total, (bj, bi), data[ys, xs])
        np.add.at(count, (bj, bi), 1)
    grid = np.where(count > 0, total / np.maximum(count, 1), np.nan)
    return grid, west, north


def ring(header: dict, arrays: dict, name: str) -> np.ndarray:
    offsets = arrays["offsets"]
    coords = arrays["coords"].reshape(-1, 2) * header["arrays"][0]["scale"]
    p = header["names"].index(name)
    return coords[offsets[p] : offsets[p + 1]]


def inside(ring_xz: np.ndarray, x: np.ndarray, z: np.ndarray) -> np.ndarray:
    result = np.zeros(x.shape, bool)
    n = len(ring_xz)
    for a in range(n):
        ax, az = ring_xz[a]
        bx, bz = ring_xz[(a + 1) % n]
        crosses = (az > z) != (bz > z)
        with np.errstate(divide="ignore", invalid="ignore"):
            at = ax + (z - az) / (bz - az) * (bx - ax)
        result ^= crosses & (x < at)
    return result


def main() -> None:
    header, arrays = pack.read(OUT / "lakes.bin")
    to_lv95 = Transformer.from_crs("EPSG:32632", "EPSG:2056", always_xy=True)
    mosaics: dict[str, tuple[np.ndarray, float, float]] = {}
    entries = []
    blobs = []
    for name, item, max_depth in LAKES:
        if item not in mosaics:
            mosaics[item] = read_tiles(item_grid(item))
        grid, west, north = mosaics[item]
        r = ring(header, arrays, name)
        x0 = np.floor((r[:, 0].min() - PAD) / CELL) * CELL
        z0 = np.floor((r[:, 1].min() - PAD) / CELL) * CELL
        w = int(np.ceil((r[:, 0].max() + PAD - x0) / CELL)) + 1
        h = int(np.ceil((r[:, 1].max() + PAD - z0) / CELL)) + 1
        gx, gz = np.meshgrid(x0 + np.arange(w) * CELL, z0 + np.arange(h) * CELL)
        e, n = world_to_utm(gx, gz)
        le, ln = to_lv95.transform(e, n)
        fi = (le - west) / BLOCK - 0.5
        fj = (north - ln) / BLOCK - 0.5
        i = np.clip(np.floor(fi).astype(int), 0, grid.shape[1] - 2)
        j = np.clip(np.floor(fj).astype(int), 0, grid.shape[0] - 2)
        tx = np.clip(fi - i, 0, 1)
        tz = np.clip(fj - j, 0, 1)
        bed = (
            grid[j, i] * (1 - tx) * (1 - tz)
            + grid[j, i + 1] * tx * (1 - tz)
            + grid[j + 1, i] * (1 - tx) * tz
            + grid[j + 1, i + 1] * tx * tz
        )
        # The Silvaplanersee grid holds the Lej da Champfèr too: only this lake's own water counts.
        own = inside(r, gx, gz)
        near = np.zeros_like(own)
        reach = int(PAD // CELL)
        for dj in range(-reach, reach + 1):
            for di in range(-reach, reach + 1):
                near |= np.roll(np.roll(own, dj, 0), di, 1)
        bed = np.where(near, bed, np.nan)
        deepest = float(np.nanmin(bed[own]))
        surface = deepest + max_depth
        depth = np.clip(surface - bed, 0, None)
        stored = np.where(np.isnan(depth), 0, np.clip(np.rint(depth / STEP), 1, 65535)).astype(np.uint16)
        mean = float(np.nanmean(depth[own]))
        print(f"{name}: {w}x{h} cells, deepest bed {deepest:.1f} m, surface {surface:.1f} m, mean depth {mean:.1f} m over the OSM water", flush=True)
        entries.append({"name": name, "x0": float(x0), "z0": float(z0), "w": w, "h": h, "offset": sum(b.size for b in blobs), "surface": round(surface, 2), "mean": round(mean, 1)})
        blobs.append(stored.ravel())
    pack.write(
        OUT / "bathymetry.bin",
        {"depth": (np.concatenate(blobs), STEP)},
        {"kind": "bathymetry", "cell": CELL, "lakes": entries, "source": "swissBATHY3D, © swisstopo"},
    )
    print(f"wrote {OUT / 'bathymetry.bin'}", flush=True)


if __name__ == "__main__":
    main()
