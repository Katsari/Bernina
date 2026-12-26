#!/usr/bin/env python3
"""Measured eaves and ridge heights for the Swiss buildings, from swisstopo swissBUILDINGS3D 3.0.

Licence: swisstopo free geodata. Use, redistribution and commercial use are allowed with the
source credit "©swisstopo" (https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices).

Reads the `Roof` layer of every tile over the line (one feature per building; DACH_MAX and
DACH_MIN in metres above sea level), finds the roof whose outline holds each building part's
centre in `buildings.bin`, and writes `building-heights.bin`: per part the eaves and the ridge
in decimetres above sea level, 0 where swisstopo has no roof there (Italy, or a missing building).

Run after the buildings stage: `python scripts/swissbuildings.py`. Needs fiona.
"""
from __future__ import annotations

import re
import time
import zipfile
from pathlib import Path

import fiona
import numpy as np
import requests
import shapely
from pyproj import Transformer

import pack
from common import CACHE, OUT, UTM, log, world_to_utm

STAC = "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissbuildings3d_3_0/items"
# The Swiss part of the line: St. Moritz to the Bernina pass, and Val Poschiavo to the border.
BOXES = ("9.82,46.33,10.10,46.50", "10.02,46.20,10.15,46.36")
DIR = CACHE / "swissbuildings3d"
HEADERS = {"User-Agent": "BerninaData/1.0"}
# A taller roof is a match to the wrong building, metres.
MAX_RISE = 18.0
CREDIT = "Buildings: ©swisstopo (swissBUILDINGS3D 3.0)"


def tile_urls() -> list[str]:
    """The newest per-tile edition of every map sheet over the line."""
    best: dict[str, tuple[str, str]] = {}
    for box in BOXES:
        items = requests.get(STAC, params={"bbox": box, "limit": 100}, headers=HEADERS, timeout=60).json()["features"]
        for item in items:
            for asset in item["assets"].values():
                m = re.search(r"swissbuildings3d_3_0_(\d{4})_(\d{4}-\d{2})/.*\.gdb\.zip$", asset["href"])
                if m and (m.group(2) not in best or m.group(1) > best[m.group(2)][0]):
                    best[m.group(2)] = (m.group(1), asset["href"])
    return sorted(url for _, url in best.values())


def fetch(url: str) -> Path:
    path = DIR / url.rsplit("/", 1)[1]
    if not path.exists() or path.stat().st_size == 0:
        DIR.mkdir(parents=True, exist_ok=True)
        path.write_bytes(requests.get(url, headers=HEADERS, timeout=300).content)
        time.sleep(0.5)
    return path


def roofs(path: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Convex outlines in LV95 and the highest and lowest roof points of every building in one tile."""
    with zipfile.ZipFile(path) as z:
        gdb = next(n.split("/")[0] for n in z.namelist() if ".gdb/" in n)
    shapes, high, low = [], [], []
    # Fiona, not pyogrio: some tiles declare the layer as a TIN, which pyogrio refuses to open.
    with fiona.open(f"/vsizip/{path}/{gdb}", layer="Roof") as layer:
        for feature in layer:
            if feature.geometry is None:
                continue
            points = [xy[:2] for polygon in feature.geometry.coordinates for ring in polygon for xy in ring]
            shapes.append(shapely.convex_hull(shapely.multipoints(points)))
            high.append(feature.properties.get("DACH_MAX") or np.nan)
            low.append(feature.properties.get("DACH_MIN") or np.nan)
    return np.asarray(shapes), np.asarray(high, dtype=np.float64), np.asarray(low, dtype=np.float64)


def main() -> None:
    header, arrays = pack.read(OUT / "buildings.bin")
    count = int(header["count"])
    centres = arrays["centres"].astype(np.float64) * 0.1
    east, north = world_to_utm(centres[:, 0], centres[:, 1])
    lv95 = Transformer.from_crs(UTM, "EPSG:2056", always_xy=True)
    px, py = lv95.transform(east, north)
    points = shapely.points(px, py)

    outlines, ridges, eaves = [], [], []
    for url in tile_urls():
        shapes, high, low = roofs(fetch(url))
        outlines.append(shapes)
        ridges.append(high)
        eaves.append(low)
    shapes = np.concatenate(outlines)
    high = np.concatenate(ridges)
    low = np.concatenate(eaves)
    log(f"swissbuildings: {len(shapes)} roofs in {len(outlines)} tiles")

    tree = shapely.STRtree(shapes)
    part, roof = tree.query(points, predicate="within")
    area = shapely.area(shapes[roof])
    # Where outlines overlap, the smallest roof round the centre is the part's own.
    order = np.lexsort((area, part))
    part, roof = part[order], roof[order]
    first = np.ones(len(part), dtype=bool)
    first[1:] = part[1:] != part[:-1]
    part, roof = part[first], roof[first]

    eaves_dm = np.zeros(count, dtype=np.uint16)
    ridge_dm = np.zeros(count, dtype=np.uint16)
    ok = np.isfinite(low[roof]) & np.isfinite(high[roof]) & (high[roof] >= low[roof]) & (high[roof] - low[roof] <= MAX_RISE)
    part, roof = part[ok], roof[ok]
    eaves_dm[part] = np.rint(low[roof] * 10).astype(np.uint16)
    ridge_dm[part] = np.rint(high[roof] * 10).astype(np.uint16)
    log(f"swissbuildings: {len(part)} of {count} parts measured")
    pack.write(
        OUT / "building-heights.bin",
        {"eaves": (eaves_dm, 0.1), "ridge": (ridge_dm, 0.1)},
        {
            "kind": "building-heights",
            "count": count,
            "source": CREDIT,
            "licence": "https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices",
        },
    )


if __name__ == "__main__":
    main()
