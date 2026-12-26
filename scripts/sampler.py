#!/usr/bin/env python3
"""Bilinear lookup on `.cache/heightmap_full.png`, the pure Copernicus grid.

The engine's `sampleHeight` differs within about 140 m of the Swiss line, where `ground.py` puts
swissALTI3D into the served tiles after the stages that use this sampler.
"""
from __future__ import annotations

import json

import numpy as np
from PIL import Image

from common import BOX, CACHE, HEIGHTMAP_SIZE, OUT, PNG_ELEV_OFFSET, PNG_ELEV_SCALE, latlon_to_utm


class Heights:
    def __init__(self):
        img = Image.open(CACHE / "heightmap_full.png")
        self.grid = np.asarray(img).astype(np.float32) / PNG_ELEV_SCALE - PNG_ELEV_OFFSET
        self.meta = json.loads((OUT / "heightmap.json").read_text())

    def at_utm(self, east, north):
        """Bilinear sample. Coordinates outside the box clamp to the edge."""
        east = np.asarray(east, dtype=np.float64)
        north = np.asarray(north, dtype=np.float64)
        px = (east - BOX.east_min) / BOX.metres_per_pixel - 0.5
        py = (BOX.north_max - north) / BOX.metres_per_pixel - 0.5
        px = np.clip(px, 0, HEIGHTMAP_SIZE - 1.001)
        py = np.clip(py, 0, HEIGHTMAP_SIZE - 1.001)
        x0 = np.floor(px).astype(np.int32)
        y0 = np.floor(py).astype(np.int32)
        fx = px - x0
        fy = py - y0
        g = self.grid
        top = g[y0, x0] * (1 - fx) + g[y0, x0 + 1] * fx
        bot = g[y0 + 1, x0] * (1 - fx) + g[y0 + 1, x0 + 1] * fx
        return top * (1 - fy) + bot * fy

    def at_latlon(self, lat, lon):
        e, n = latlon_to_utm(lat, lon)
        return self.at_utm(e, n)

    def __call__(self, lat, lon):
        return self.at_latlon(lat, lon)
