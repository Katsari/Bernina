#!/usr/bin/env python3
"""swissALTI3D ground under the line, baked into the served heightmap.

Copernicus reads tree tops and averages the rail bench with the slope, some 3 m over the rails on
average and up to 37 m on the Val Poschiavo side, so the engine's bench cut would be a bank.
`.cache/heightmap_full.png` stays pure Copernicus, so the stage can be rerun.
"""
from __future__ import annotations

import json

import numpy as np
from PIL import Image

import pack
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
    log,
    world_to_utm,
)

FULL = CACHE / "heightmap_full.png"
GROUND_FULL = CACHE / "heightmap_ground.png"
TILE_DIR = OUT / "heightmap" / "tiles"
LOW = OUT / "heightmap" / "low.png"

# Pixel centres this close to the line, in metres, are pure swissALTI3D. The
# corridor stamps reach 45 m and the detail relief is zeroed about three
# pixels past them, so the ground the viewer sees next to the track is this
# coarse grid alone.
FULL_METRES = 60.0
# Then back to Copernicus over this, in metres. Under forest Copernicus is the
# canopy, up to 25 m higher, so a shorter ease would draw a step.
EASE_METRES = 80.0
# Along the line, the patch fades out over this much chainage before the end
# of the swissALTI3D coverage, in metres.
END_FADE = 150.0
LAKE_NEAR = FULL_METRES + EASE_METRES


def _smooth(t: np.ndarray) -> np.ndarray:
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3 - 2 * t)


def _nearest(points: np.ndarray, chainage: np.ndarray, reach: float):
    """`points` are 5 m apart, so the nearest point is within 2.5 m of the line."""
    mpp = BOX.metres_per_pixel
    half = BOX.size_m / 2
    size = HEIGHTMAP_SIZE
    dist = np.full((size, size), np.inf, dtype=np.float32)
    owner = np.zeros((size, size), dtype=np.float32)
    r = int(np.ceil(reach / mpp)) + 1
    offs = np.arange(-r, r + 1)
    for (x, z), s in zip(points, chainage):
        pi = int(round((x + half) / mpp - 0.5))
        pj = int(round((z + half) / mpp - 0.5))
        ii = np.clip(pi + offs, 0, size - 1)
        jj = np.clip(pj + offs, 0, size - 1)
        dx = (ii + 0.5) * mpp - half - x
        dz = (jj + 0.5) * mpp - half - z
        d = np.sqrt(dz[:, None] ** 2 + dx[None, :] ** 2).astype(np.float32)
        window = dist[np.ix_(jj, ii)]
        closer = d < window
        if closer.any():
            window[closer] = d[closer]
            dist[np.ix_(jj, ii)] = window
            own = owner[np.ix_(jj, ii)]
            own[closer] = s
            owner[np.ix_(jj, ii)] = own
    return dist, owner


def patch(coarse: np.ndarray, t: dict, sample_lv95, to_lv95) -> tuple[np.ndarray, np.ndarray]:
    pts = t["points"].astype(np.float64)
    along = t["distances"].astype(np.float64)
    reach = FULL_METRES + EASE_METRES
    dist, owner = _nearest(pts[:, [0, 2]], along, reach)
    weight = _smooth(1 - (dist - FULL_METRES) / EASE_METRES)

    # Faded out toward the ends of the swissALTI3D coverage along the line, so
    # the Italian border shows no step between the two models.
    spans = t.get("benchSpans", [])
    inside = np.zeros_like(weight)
    for a, b in spans:
        depth = np.minimum(owner - a, b - owner)
        inside = np.maximum(inside, _smooth(depth / END_FADE))
    weight *= inside

    jj, ii = np.nonzero(weight > 0)
    mpp = BOX.metres_per_pixel
    half = BOX.size_m / 2
    e, n = world_to_utm((ii + 0.5) * mpp - half, (jj + 0.5) * mpp - half)
    le, ln = to_lv95.transform(e, n)
    dtm = sample_lv95(np.asarray(le), np.asarray(ln)).astype(np.float64)
    have = np.isfinite(dtm)
    w = weight[jj, ii]
    w[~have] = 0.0
    weight[jj, ii] = w
    out = coarse.copy()
    out[jj, ii] = coarse[jj, ii] + w * (np.where(have, dtm, 0.0) - coarse[jj, ii])
    return out, weight


def lower_lake_surfaces(line_xz: np.ndarray, sample_lv95, to_lv95) -> None:
    """Lake surfaces near the line down to the swissALTI3D water level, where that is lower.

    `lakes.bin` takes each surface as the median Copernicus height along the
    shore. swissALTI3D draws water flat, so its shore median is the water
    level itself. Near the line the ground is swissALTI3D, and a surface
    above that water level would stand over the patched ground (by 4.5 m at
    Lago di Poschiavo). The surface is never raised, because the rail
    bench along Lago Bianco fits the waterline and would then be flooded.
    """
    from shapely import STRtree
    from shapely.geometry import LineString, Polygon

    path = OUT / "lakes.bin"
    header, arrays = pack.read(path)
    coords = arrays["coords"].astype(np.float64) * pack.DM
    offsets = arrays["offsets"]
    line = LineString(line_xz)
    tree = STRtree([line])
    surfaces = list(header["surfaceElevation"])
    changed = []
    for k, name in enumerate(header["names"]):
        ring = coords[offsets[k] : offsets[k + 1]]
        if len(ring) < 3 or not len(tree.query(Polygon(ring).buffer(LAKE_NEAR))):
            continue
        e, n = world_to_utm(ring[:, 0], ring[:, 1])
        water = sample_lv95(*map(np.asarray, to_lv95.transform(e, n)))
        if np.isfinite(water).mean() < 0.5:
            continue
        level = float(np.nanmedian(water))
        if level < surfaces[k]:
            changed.append(f"{name} {surfaces[k] - level:.1f} m")
            surfaces[k] = level
    if not changed:
        return
    header["surfaceElevation"] = surfaces
    entries = {e["name"]: e for e in header.pop("arrays")}
    pack.write(path, {name: (a, entries[name]["scale"]) for name, a in arrays.items()}, header)
    log(f"  lakes lowered to the swissALTI3D water level: {', '.join(changed)}")


def _encode(grid: np.ndarray, scale: float) -> np.ndarray:
    return np.clip(np.rint((grid + PNG_ELEV_OFFSET) * scale), 0, 65535).astype(np.uint16)


def _write(array: np.ndarray, path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(array).save(path, format="PNG", optimize=True)


def run(t: dict, sample_lv95, to_lv95) -> None:
    """Always reruns: a few seconds."""
    lower_lake_surfaces(t["points"][:, [0, 2]].astype(np.float64), sample_lv95, to_lv95)
    coarse = np.asarray(Image.open(FULL)).astype(np.float64) / PNG_ELEV_SCALE - PNG_ELEV_OFFSET
    patched, weight = patch(coarse, t, sample_lv95, to_lv95)
    delta = (patched - coarse)[weight > 0]
    log(f"  ground: {int((weight > 0).sum())} pixels on swissALTI3D near the line, "
        f"{int((weight >= 1).sum())} at full weight, change {delta.min():+.1f} to {delta.max():+.1f} m, "
        f"mean {delta.mean():+.2f} m")

    encoded = _encode(patched, PNG_ELEV_SCALE)
    _write(encoded, GROUND_FULL)
    block = HEIGHTMAP_SIZE // LOWRES_SIZE
    low = patched.reshape(LOWRES_SIZE, block, LOWRES_SIZE, block).mean(axis=(1, 3))
    _write(_encode(low, LOWRES_ELEV_SCALE), LOW)
    rewritten = 0
    for r in range(TILE_GRID):
        for c in range(TILE_GRID):
            window = (slice(r * TILE_SIZE, (r + 1) * TILE_SIZE), slice(c * TILE_SIZE, (c + 1) * TILE_SIZE))
            _write(encoded[window], TILE_DIR / f"r{r}c{c}.png")
            rewritten += int((weight[window] > 0).any())
    log(f"  ground: {rewritten} of {TILE_GRID * TILE_GRID} heightmap tiles changed")
    meta = OUT / "heightmap.json"
    info = json.loads(meta.read_text())
    info["groundNearLine"] = {
        "source": "swissALTI3D 2 m at each pixel centre",
        "fullWithinMetres": FULL_METRES,
        "easeMetres": EASE_METRES,
        "note": "Copernicus elsewhere; see scripts/ground.py",
    }
    meta.write_text(json.dumps(info, indent=1))


if __name__ == "__main__":
    import sys

    import detail
    from common import cached_get, set_offline

    set_offline("--offline" in sys.argv)
    header, arrays = pack.read(OUT / "track.bin")
    track = {
        "points": arrays["points"].astype(np.float64) * pack.DM,
        "distances": arrays["distances"].astype(np.float64) * pack.DM,
        "benchSpans": header.get("benchSpans", []),
    }
    shape, _ = detail.corridor()
    urls = detail.source_tiles(shape)
    mosaic = detail.Mosaic({km: cached_get(u, u.rsplit("/", 1)[1], subdir=detail.RAW_DIR) for km, u in urls.items()})
    run(track, mosaic.sample, detail._to_lv95)
