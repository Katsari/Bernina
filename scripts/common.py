#!/usr/bin/env python3
"""Shared data pipeline pieces. `app/engine/geo.ts` is the TypeScript half of the projection; the two must agree."""
from __future__ import annotations

import hashlib
import json
import os
import sys
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache"
OUT = ROOT / "public" / "data"
RENDERS = ROOT / "renders" / "step2"

WGS84 = "EPSG:4326"
UTM = "EPSG:32632"
_to_utm = Transformer.from_crs(WGS84, UTM, always_xy=True)
_to_wgs = Transformer.from_crs(UTM, WGS84, always_xy=True)

CORNER_NW = (46.498, 9.838)   # St. Moritz
CORNER_SE = (46.217, 10.169)  # Tirano
PAD_M = 5000.0

# World Y is metres above sea level minus this, so Tirano sits near Y = 30.
ELEV_OFFSET = 400.0

HEIGHTMAP_SIZE = 2048
TILE_SIZE = 256
TILE_GRID = HEIGHTMAP_SIZE // TILE_SIZE
LOWRES_SIZE = 512

# Copernicus DEM GLO-30 stores elevation in metres. 16-bit PNG stores integers,
# so a fixed offset keeps the few below-sea-level pixels (there are none here,
# but the DEM's no-data fill is negative) inside the unsigned range.
PNG_ELEV_OFFSET = 500.0

# 0.5 m per count on the tiles, so 0 to 65535 covers -500 m to 32267 m. The DEM
# is 30 m posting resampled to 20 m, so finer vertical steps only store
# resampling noise, and that noise costs about 1.8 MB of brotli across 64 tiles.
PNG_ELEV_SCALE = 2.0

# The low-res copy is a placeholder for the first frame only, at 81 m per pixel.
# 2 m steps are invisible at that size and keep it inside its 250 KB budget.
LOWRES_ELEV_SCALE = 0.5

USER_AGENT = "bernina-data/0.1 (+https://github.com/ bernina; Bernina line hobby project)"


@dataclass(frozen=True)
class WorldBox:
    """The square UTM 32N box; its centre is world (0, 0)."""

    east_min: float
    east_max: float
    north_min: float
    north_max: float

    @property
    def origin_e(self) -> float:
        return (self.east_min + self.east_max) / 2.0

    @property
    def origin_n(self) -> float:
        return (self.north_min + self.north_max) / 2.0

    @property
    def size_m(self) -> float:
        return self.east_max - self.east_min

    @property
    def metres_per_pixel(self) -> float:
        return self.size_m / HEIGHTMAP_SIZE

    def lonlat_bounds(self) -> tuple[float, float, float, float]:
        """A lat/lon box containing the UTM square, for Overpass; stages clip to the real box afterwards."""
        pts = [
            _to_wgs.transform(self.east_min, self.north_min),
            _to_wgs.transform(self.east_min, self.north_max),
            _to_wgs.transform(self.east_max, self.north_min),
            _to_wgs.transform(self.east_max, self.north_max),
        ]
        lons = [p[0] for p in pts]
        lats = [p[1] for p in pts]
        return min(lons), min(lats), max(lons), max(lats)

    def as_json(self) -> dict:
        lon_min, lat_min, lon_max, lat_max = self.lonlat_bounds()
        return {
            "crs": UTM,
            "eastMin": self.east_min,
            "eastMax": self.east_max,
            "northMin": self.north_min,
            "northMax": self.north_max,
            "originEasting": self.origin_e,
            "originNorthing": self.origin_n,
            "sizeMetres": self.size_m,
            "elevationOffset": ELEV_OFFSET,
            "lonLatBounds": [lon_min, lat_min, lon_max, lat_max],
        }


def build_box() -> WorldBox:
    corners = [
        _to_utm.transform(CORNER_NW[1], CORNER_NW[0]),
        _to_utm.transform(CORNER_SE[1], CORNER_SE[0]),
        _to_utm.transform(CORNER_SE[1], CORNER_NW[0]),
        _to_utm.transform(CORNER_NW[1], CORNER_SE[0]),
    ]
    es = [c[0] for c in corners]
    ns = [c[1] for c in corners]
    e0, e1 = min(es) - PAD_M, max(es) + PAD_M
    n0, n1 = min(ns) - PAD_M, max(ns) + PAD_M

    # Square the box around its centre by growing the shorter axis. Growing
    # rather than shrinking keeps the 5 km padding a floor on every side.
    side = max(e1 - e0, n1 - n0)
    ce, cn = (e0 + e1) / 2.0, (n0 + n1) / 2.0
    return WorldBox(ce - side / 2, ce + side / 2, cn - side / 2, cn + side / 2)


BOX = build_box()


def to_world(lat, lon, elev=0.0):
    """Mirrors `toWorld()` in `app/engine/geo.ts`; change both together. z runs south."""
    e, n = _to_utm.transform(lon, lat)
    return (
        np.asarray(e) - BOX.origin_e,
        np.asarray(elev) - ELEV_OFFSET,
        BOX.origin_n - np.asarray(n),
    )


def latlon_to_utm(lat, lon):
    return _to_utm.transform(np.asarray(lon), np.asarray(lat))


def world_to_utm(x, z):
    return np.asarray(x) + BOX.origin_e, BOX.origin_n - np.asarray(z)


def utm_to_world(e, n):
    return np.asarray(e) - BOX.origin_e, BOX.origin_n - np.asarray(n)


OFFLINE = False
_fetch_log: list[str] = []


def set_offline(value: bool) -> None:
    global OFFLINE
    OFFLINE = value


def fetch_log() -> list[str]:
    return list(_fetch_log)


def _cache_path(*parts: str) -> Path:
    p = CACHE.joinpath(*parts)
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def cached_get(url: str, name: str, subdir: str = "http") -> Path:
    path = _cache_path(subdir, name)
    if path.exists() and path.stat().st_size > 0:
        log(f"cache hit  {subdir}/{name}")
        return path
    if OFFLINE:
        raise RuntimeError(
            f"offline, but {subdir}/{name} is not cached. Run without --offline first."
        )
    import requests

    log(f"DOWNLOAD   {url}")
    _fetch_log.append(url)
    tmp = path.with_suffix(path.suffix + ".part")
    with requests.get(url, stream=True, timeout=180, headers={"User-Agent": USER_AGENT}) as r:
        r.raise_for_status()
        with open(tmp, "wb") as fh:
            for chunk in r.iter_content(1 << 20):
                fh.write(chunk)
    tmp.replace(path)
    return path


def overpass(query: str, label: str, timeout: int = 180, retries: int = 1) -> dict:
    """Runs an Overpass query once, ever, keyed by a hash of its text. Retries cycle through the mirrors."""
    key = hashlib.sha256(query.encode()).hexdigest()[:16]
    path = _cache_path("overpass", f"{label}-{key}.json")
    if path.exists() and path.stat().st_size > 0:
        log(f"cache hit  overpass/{label}")
        return json.loads(path.read_text())
    if OFFLINE:
        raise RuntimeError(f"offline, but overpass/{label} ({key}) is not cached.")

    import requests

    mirrors = [
        "https://overpass-api.de/api/interpreter",
        "https://overpass.kumi.systems/api/interpreter",
        "https://overpass.private.coffee/api/interpreter",
    ]
    last = None
    for attempt in range(retries + 1):
        url = mirrors[attempt % len(mirrors)]
        log(f"OVERPASS   {label} attempt {attempt + 1} via {url}")
        _fetch_log.append(f"{url} [{label}]")
        try:
            r = requests.post(
                url,
                data={"data": query},
                timeout=timeout + 30,
                headers={"User-Agent": USER_AGENT},
            )
            r.raise_for_status()
            data = r.json()
            if "elements" not in data:
                raise ValueError("response has no elements")
            path.write_text(json.dumps(data))
            log(f"           {label}: {len(data['elements'])} elements")
            return data
        except Exception as exc:  # noqa: BLE001 - any failure means try the next mirror
            last = exc
            log(f"           {label} failed: {type(exc).__name__}: {exc}")
            if attempt < retries:
                time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"Overpass query {label} failed after {retries + 1} attempts: {last}")


STAMPS = CACHE / "stamps.json"


def _load_stamps() -> dict:
    if STAMPS.exists():
        try:
            return json.loads(STAMPS.read_text())
        except json.JSONDecodeError:
            return {}
    return {}


def stage_is_current(name: str, inputs: list[Path], outputs: list[Path]) -> bool:
    if any(not o.exists() for o in outputs):
        return False
    stamps = _load_stamps()
    return stamps.get(name) == _fingerprint(inputs)


def mark_stage(name: str, inputs: list[Path]) -> None:
    stamps = _load_stamps()
    stamps[name] = _fingerprint(inputs)
    STAMPS.parent.mkdir(parents=True, exist_ok=True)
    STAMPS.write_text(json.dumps(stamps, indent=1, sort_keys=True))


def _fingerprint(paths: list[Path]) -> str:
    h = hashlib.sha256()
    for p in sorted(paths):
        h.update(str(p).encode())
        if p.exists():
            st = p.stat()
            h.update(f"{st.st_size}:{int(st.st_mtime)}".encode())
        else:
            h.update(b"missing")
    return h.hexdigest()[:24]


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def ensure_dirs() -> None:
    for d in (CACHE, OUT, RENDERS):
        d.mkdir(parents=True, exist_ok=True)


if __name__ == "__main__":
    ensure_dirs()
    b = BOX
    lon0, lat0, lon1, lat1 = b.lonlat_bounds()
    log(f"box {b.size_m / 1000:.2f} km square, {b.metres_per_pixel:.2f} m per pixel")
    log(f"origin UTM32N {b.origin_e:.1f} E {b.origin_n:.1f} N")
    log(f"lon/lat hull {lon0:.4f},{lat0:.4f} to {lon1:.4f},{lat1:.4f}")
    for name, (lat, lon) in [("St. Moritz", CORNER_NW), ("Tirano", CORNER_SE)]:
        x, y, z = to_world(lat, lon, 0)
        log(f"{name:12s} world x={float(x):9.1f} z={float(z):9.1f}")
