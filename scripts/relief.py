#!/usr/bin/env python3
"""The ground's shape for the terrain shader: `relief.png`, 512 by 512 RGBA, 81 m texels, row 0 north.

  r  curvature: 128 is flat, above is convex, below concave; height over the 200 m mean, tanh over 45 m.
  g  openness, 0 to 1 over 60 to 100 degrees: 90 minus the highest horizon within 600 m, 16 directions.
  b  flow: log2 of the upslope area in 40 m cells, over 14 (multiple flow direction, exponent 1.5).
  a  scree: debris from slopes over about 40 degrees, settling as 1 - exp(-d / 2).

Run alone with `npm run data:offline -- --relief-only`.
"""
from __future__ import annotations

import math
import time

import numpy as np
from PIL import Image

from common import BOX, OUT, PNG_ELEV_OFFSET, PNG_ELEV_SCALE, TILE_GRID, log

TILE_DIR = OUT / "heightmap" / "tiles"
RELIEF = OUT / "relief.png"

WORK_SIZE = 1024
RELIEF_SIZE = 512
# Openness looks this far, in 40 m texels, along each direction (about 600 m).
OPEN_STEPS = (1, 2, 3, 4, 6, 8, 11, 15)
OPEN_DIRECTIONS = 16
# Openness is stored from this many degrees over this range; the box runs
# from about 71 to 90 degrees between its 5th and 95th percentiles.
OPEN_LOW = 60.0
OPEN_RANGE = 40.0
# Multiple flow direction exponent: 1 spreads like a sheet, 8 is nearly one channel.
FLOW_EXPONENT = 1.5
# Upslope area, in cells, that reads as a full channel (16,384 cells, 27 km2).
FLOW_FULL_LOG2 = 14.0
# Cliffs shed debris from here (tan of 40 and 52 degrees).
CLIFF_FROM = math.tan(math.radians(40))
CLIFF_FULL = math.tan(math.radians(52))
# Share of the debris in a cell that moves on: on steep ground most of it,
# on gentle ground little, so fans end within a few cells of the slope foot.
DEBRIS_PASS_STEEP = 0.9
DEBRIS_PASS_GENTLE = 0.45
DEBRIS_STEEP = math.tan(math.radians(33))

def _heights() -> np.ndarray:
    rows = []
    for r in range(TILE_GRID):
        row = []
        for c in range(TILE_GRID):
            tile = np.asarray(Image.open(TILE_DIR / f"r{r}c{c}.png")).astype(np.float64)
            row.append(tile / PNG_ELEV_SCALE - PNG_ELEV_OFFSET)
        rows.append(np.concatenate(row, axis=1))
    return np.concatenate(rows, axis=0)


def _box_blur(a: np.ndarray, r: int) -> np.ndarray:
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (r + 1, r)
        p = np.pad(a, pad, mode="edge")
        c = np.cumsum(p, axis=axis)
        if axis == 0:
            a = (c[2 * r + 1 :, :] - c[: -2 * r - 1, :]) / (2 * r + 1)
        else:
            a = (c[:, 2 * r + 1 :] - c[:, : -2 * r - 1]) / (2 * r + 1)
    return a


def _gauss(a: np.ndarray, r: int) -> np.ndarray:
    for _ in range(3):
        a = _box_blur(a, r)
    return a


def _shift(a: np.ndarray, dy: int, dx: int) -> np.ndarray:
    n, m = a.shape
    ys = np.clip(np.arange(n) + dy, 0, n - 1)
    xs = np.clip(np.arange(m) + dx, 0, m - 1)
    return a[ys][:, xs]


def curvature(h: np.ndarray) -> np.ndarray:
    """Convexity at the heightmap's 20 m pixels, -1 (valley) to 1 (ridge)."""
    return np.tanh((h - _gauss(h, 6)) / 45.0)


def openness(h: np.ndarray, px: float) -> np.ndarray:
    total = np.zeros_like(h)
    for k in range(OPEN_DIRECTIONS):
        a = 2 * math.pi * k / OPEN_DIRECTIONS
        dx, dy = math.cos(a), math.sin(a)
        best = np.full_like(h, -np.inf)
        for s in OPEN_STEPS:
            ox = int(round(dx * s))
            oy = int(round(dy * s))
            dist = math.hypot(ox, oy) * px
            if dist == 0:
                continue
            best = np.maximum(best, (_shift(h, oy, ox) - h) / dist)
        total += np.degrees(np.arctan(best))
    return 90.0 - total / OPEN_DIRECTIONS


def flow_and_debris(h: np.ndarray, px: float) -> tuple[np.ndarray, np.ndarray]:
    n = h.shape[0]
    offsets = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]
    weights = np.zeros((8, n, n))
    for k, (dy, dx) in enumerate(offsets):
        other = _shift(h, dy, dx)
        drop = (h - other) / (px * math.hypot(dx, dy))
        w = np.where(drop > 0, drop, 0.0) ** FLOW_EXPONENT
        # Nothing flows off the box: the flat index would wrap to the far side.
        if dy < 0:
            w[0, :] = 0
        if dy > 0:
            w[-1, :] = 0
        if dx < 0:
            w[:, 0] = 0
        if dx > 0:
            w[:, -1] = 0
        weights[k] = w
    total = weights.sum(axis=0)
    weights = np.where(total > 0, weights / np.maximum(total, 1e-12), 0.0)

    gy, gx = np.gradient(h, px)
    slope = np.hypot(gx, gy)
    cliff = np.clip((slope - CLIFF_FROM) / (CLIFF_FULL - CLIFF_FROM), 0.0, 1.0)
    passing = np.where(slope > DEBRIS_STEEP, DEBRIS_PASS_STEEP, DEBRIS_PASS_GENTLE)

    # Plain lists: a Python loop over a million cells is several times faster
    # on lists than on numpy scalars.
    w = [weights[k].ravel().tolist() for k in range(8)]
    step = [dy * n + dx for dy, dx in offsets]
    area = [1.0] * (n * n)
    debris = [0.0] * (n * n)
    cliff_l = cliff.ravel().tolist()
    pass_l = passing.ravel().tolist()
    order = np.argsort(-h.ravel(), kind="stable").tolist()
    for i in order:
        a = area[i]
        d = (debris[i] + cliff_l[i]) * pass_l[i]
        for k in range(8):
            f = w[k][i]
            if f > 0.0:
                j = i + step[k]
                area[j] += a * f
                debris[j] += d * f
    area_a = np.array(area).reshape(n, n)
    settled = np.array(debris).reshape(n, n) * (1.0 - cliff)
    return area_a, settled


def _down(a: np.ndarray, n: int) -> np.ndarray:
    block = a.shape[0] // n
    return a.reshape(n, block, n, block).mean(axis=(1, 3))


def bake_relief(h20: np.ndarray, px20: float) -> np.ndarray:
    n = WORK_SIZE
    block = h20.shape[0] // n
    curv = _down(curvature(h20), n)
    h = _down(h20, n)
    px = px20 * block
    t = time.time()
    open_deg = openness(h, px)
    log(f"  relief: openness {time.time() - t:.1f} s, "
        f"{np.percentile(open_deg, 5):.0f} to {np.percentile(open_deg, 95):.0f} degrees (5th to 95th percentile)")
    t = time.time()
    area, debris = flow_and_debris(h, px)
    log(f"  relief: flow {time.time() - t:.1f} s, largest catchment {area.max() * px * px / 1e6:.0f} km2, "
        f"scree over 0.5 on {(1 - np.exp(-debris / 2) > 0.5).mean() * 100:.1f} % of texels")
    m = RELIEF_SIZE
    out = np.zeros((m, m, 4), dtype=np.uint8)
    out[..., 0] = np.clip(np.rint(128 + _down(curv, m) * 127), 0, 255)
    out[..., 1] = np.clip(np.rint(_down((open_deg - OPEN_LOW) / OPEN_RANGE, m) * 255), 0, 255)
    out[..., 2] = np.clip(np.rint(_down(np.log2(area) / FLOW_FULL_LOG2, m) * 255), 0, 255)
    out[..., 3] = np.clip(np.rint(_down(1 - np.exp(-debris / 2.0), m) * 255), 0, 255)
    return out


def _write(array: np.ndarray, path) -> None:
    Image.fromarray(array, mode="RGBA").save(path, format="PNG", optimize=True)
    log(f"  {path.name}: {path.stat().st_size / 1024:.0f} KB raw")


def run() -> None:
    started = time.time()
    h20 = _heights()
    px20 = BOX.size_m / h20.shape[0]
    _write(bake_relief(h20, px20), RELIEF)
    log(f"  relief in {time.time() - started:.1f} s")


if __name__ == "__main__":
    run()
