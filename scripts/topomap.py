#!/usr/bin/env python3
"""The in-game map: a topographic sheet of the whole world box, drawn once.

Nothing on the sheet is lettered; the game places names live so they stay readable at every
zoom. `npm run data:offline -- --map-only` rewrites the map alone.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

import osm
import pack
from common import BOX, CACHE, OUT, PNG_ELEV_OFFSET, PNG_ELEV_SCALE, ROOT, log, to_world

MAP_DIR = OUT / "map"
IMAGE = MAP_DIR / "map.webp"
META = MAP_DIR / "map.json"

SIZE = 2400
# Vector layers are drawn this many times larger, then reduced, for smooth edges.
SUPER = 2
WEBP_QUALITY = 82

HALF = BOX.size_m / 2
MPP = BOX.size_m / SIZE

# Colours, sRGB. Paper and tints are mixed from the game palette toward cream.
PAPER = (243, 236, 218)
LOW_TINT = (234, 230, 200)
HIGH_TINT = (247, 245, 240)
SHADE = (88, 104, 132)
LIGHT = (255, 246, 222)
ROCK = (185, 180, 169)
FOREST = (190, 212, 150)
GLACIER = (228, 241, 247)
GLACIER_EDGE = (127, 180, 204)
LAKE = (160, 204, 226)
SHORE = (86, 146, 186)
RIVER = (96, 156, 198)
CONTOUR = (170, 138, 96)
GLACIER_CONTOUR = (110, 160, 190)
ROAD = (104, 97, 90)
ROAD_CORE = (252, 248, 238)
MINOR_ROAD = (150, 143, 134)
BUILDING = (86, 78, 70)
RAIL = (200, 16, 46)
RAIL_CASING = (250, 246, 238)
CABLE = (43, 43, 43)

# The light comes from the north-west, as on every Swiss map.
SUN_AZIMUTH = 315.0
SUN_ALTITUDE = 45.0

# A forest edge longer than this, in metres, is a broken OSM multipolygon.
FOREST_EDGE_LIMIT = 1500.0
# Metres above sea where forest has faded out completely.
TREELINE_TOP = 2300.0

CONTOUR_STEP = 100.0
INDEX_STEP = 500.0

MAIN_RIVERS = {"Inn", "En / Inn", "Ova da Bernina", "Flaz", "Poschiavino", "Torrente Poschiavino", "Adda", "Ova da Roseg"}
ROAD_WIDTH = {"primary": 2.8, "secondary": 2.4, "tertiary": 1.1, "unclassified": 0.7}
# Main roads are a pale core inside a grey edge, so they read on dark relief too.
ROAD_CORE_WIDTH = {"primary": 1.2, "secondary": 0.9}
# A pass this close to a main road is a road pass and outranks the hiking cols.
ROAD_PASS_METRES = 250.0
# Two passes closer than this are the same pass tagged twice; the road one stays.
PASS_TWIN_METRES = 2500.0
# The same name twice within this distance, in metres, is one place.
TWIN_METRES = 3000.0


def _served_grid() -> np.ndarray:
    path = CACHE / "heightmap_ground.png"
    if not path.exists():
        path = CACHE / "heightmap_full.png"
    img = np.asarray(Image.open(path)).astype(np.float32)
    return img / PNG_ELEV_SCALE - PNG_ELEV_OFFSET


def _swiss_overlay(shape: tuple[int, int]) -> tuple[np.ndarray, np.ndarray]:
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject, transform_bounds

    heights = np.full(shape, np.nan, dtype=np.float32)
    newest: dict[str, Path] = {}
    for path in sorted((CACHE / "swissalti3d").glob("swissalti3d_*.tif")):
        # swissalti3d_<year>_<east km>-<north km>_2_2056_5728.tif; the newest year wins.
        km = path.name.split("_")[2]
        newest[km] = path
    dst_transform = from_origin(BOX.east_min, BOX.north_max, MPP, MPP)
    for path in newest.values():
        with rasterio.open(path) as src:
            left, bottom, right, top = transform_bounds(src.crs, "EPSG:32632", *src.bounds)
            c0 = max(int((left - BOX.east_min) / MPP) - 2, 0)
            c1 = min(int((right - BOX.east_min) / MPP) + 3, shape[1])
            r0 = max(int((BOX.north_max - top) / MPP) - 2, 0)
            r1 = min(int((BOX.north_max - bottom) / MPP) + 3, shape[0])
            if c0 >= c1 or r0 >= r1:
                continue
            window = np.full((r1 - r0, c1 - c0), np.nan, dtype=np.float32)
            reproject(
                source=rasterio.band(src, 1),
                destination=window,
                dst_transform=dst_transform * dst_transform.translation(c0, r0),
                dst_crs="EPSG:32632",
                dst_nodata=np.nan,
                resampling=Resampling.average,
            )
            sub = heights[r0:r1, c0:c1]
            fill = np.isnan(sub) & ~np.isnan(window)
            sub[fill] = window[fill]
    present = (~np.isnan(heights)).astype(np.float32)
    return heights, present


def _box_blur(a: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0:
        return a
    out = a.astype(np.float32)
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (radius + 1, radius)
        c = np.cumsum(np.pad(out, pad, mode="edge"), axis=axis, dtype=np.float64)
        n = 2 * radius + 1
        hi = np.take(c, np.arange(n, c.shape[axis]), axis=axis)
        lo = np.take(c, np.arange(0, c.shape[axis] - n), axis=axis)
        out = ((hi - lo) / n).astype(np.float32)
    return out


def _gauss(a: np.ndarray, radius: int) -> np.ndarray:
    for _ in range(3):
        a = _box_blur(a, radius)
    return a


def sheet_heights() -> np.ndarray:
    grid = _served_grid()
    dem = np.asarray(Image.fromarray(grid, mode="F").resize((SIZE, SIZE), Image.BICUBIC), dtype=np.float32)
    swiss, present = _swiss_overlay(dem.shape)
    # Feathered over about 300 m, so the finer model has no seam in the shading.
    weight = _gauss(present, 6) * present
    weight = np.clip((weight - 0.5) * 2.0, 0.0, 1.0)
    swiss = np.where(present > 0, swiss, dem)
    log(f"  swissALTI3D covers {present.mean() * 100:.1f} % of the sheet")
    return dem * (1 - weight) + swiss * weight


def _mix(a: np.ndarray, colour, t: np.ndarray) -> np.ndarray:
    c = np.asarray(colour, dtype=np.float32) / 255.0
    return a + (c - a) * t[..., None]


def relief(dem: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    smooth = _gauss(dem, 1)
    gz, gx = np.gradient(smooth, MPP)
    slope = np.degrees(np.arctan(np.hypot(gx, gz)))
    az = math.radians(SUN_AZIMUTH)
    alt = math.radians(SUN_ALTITUDE)
    # Image rows run south, so the sun's north component is minus the row direction.
    lx, ly, lz = math.sin(az) * math.cos(alt), -math.cos(az) * math.cos(alt), math.sin(alt)
    norm = np.sqrt(gx * gx + gz * gz + 1.0)
    lit = (-gx * lx - gz * ly + lz) / norm
    # A second, softer light from overhead keeps shadowed slopes readable.
    shade = 0.8 * lit + 0.2 * (1.0 / norm)
    flat = 0.8 * lz + 0.2
    rel = (shade - flat) / flat

    t_elev = np.clip((dem - 900.0) / 2200.0, 0.0, 1.0)
    base = np.empty(dem.shape + (3,), dtype=np.float32)
    base[:] = np.asarray(LOW_TINT, dtype=np.float32) / 255.0
    base = _mix(base, PAPER, np.clip(t_elev * 2.0, 0, 1))
    base = _mix(base, HIGH_TINT, np.clip(t_elev * 2.0 - 1.0, 0, 1))
    rock = np.clip((slope - 32.0) / 14.0, 0, 1) * np.clip((dem - 1900.0) / 400.0, 0, 1)
    base = _mix(base, ROCK, rock * 0.55)
    dark = np.clip(-rel, 0, 1) ** 0.85
    base = _mix(base, SHADE, dark * 0.62)
    base = _mix(base, LIGHT, np.clip(rel, 0, 1) * 0.5)
    return base, slope, 1.0 + rel


def contours(dem: np.ndarray, slope: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    smooth = _gauss(dem, 2)
    gz, gx = np.gradient(smooth, MPP)
    per_pixel = np.hypot(gx, gz) * MPP
    per_pixel = np.maximum(per_pixel, 1e-3)

    def line(step: float, width: float) -> np.ndarray:
        d = np.abs(smooth / step - np.round(smooth / step)) * step / per_pixel
        return np.clip(width / 2 + 0.5 - d, 0, 1)

    # Contours crowd into black on cliffs and wander on flat valley floors, so both fade.
    keep = np.clip((52.0 - slope) / 14.0, 0, 1) * np.clip((per_pixel - 0.6) / 1.2, 0, 1)
    index = line(INDEX_STEP, 1.2) * keep
    ordinary = line(CONTOUR_STEP, 0.8) * keep * (1 - index)
    return ordinary, index


class Canvas:

    def __init__(self):
        self.img = Image.new("L", (SIZE * SUPER, SIZE * SUPER), 0)
        self.draw = ImageDraw.Draw(self.img)
        self.scale = SUPER / MPP

    def px(self, xz: np.ndarray) -> list[tuple[float, float]]:
        p = (np.asarray(xz, dtype=np.float64) + HALF) * self.scale
        return [tuple(v) for v in p]

    def polygon(self, xz: np.ndarray, fill: int = 255) -> None:
        if len(xz) >= 3:
            self.draw.polygon(self.px(xz), fill=fill)

    def line(self, xz: np.ndarray, width_px: float) -> None:
        if len(xz) >= 2:
            self.draw.line(self.px(xz), fill=255, width=max(1, round(width_px * SUPER)), joint="curve")

    def dot(self, x: float, z: float, radius_px: float) -> None:
        cx, cz = (x + HALF) * self.scale, (z + HALF) * self.scale
        r = radius_px * SUPER
        self.draw.ellipse((cx - r, cz - r, cx + r, cz + r), fill=255)

    def mask(self) -> np.ndarray:
        small = self.img.resize((SIZE, SIZE), Image.BOX)
        return np.asarray(small, dtype=np.float32) / 255.0


def _rings(name: str) -> tuple[dict, list[np.ndarray]]:
    header, arrays = pack.read(OUT / name)
    coords = arrays["coords"].astype(np.float64) * pack.DM
    offsets = arrays["offsets"]
    return header, [coords[offsets[i] : offsets[i + 1]] for i in range(len(offsets) - 1)]


def _forests() -> list:
    """Rebuilt from OSM because forests.bin keeps outer rings only. Broken multipolygons, wedges with an
    edge over `FOREST_EDGE_LIMIT` off the box border, are left out.
    """
    from shapely.ops import unary_union

    import vectors

    def keep(tags: dict) -> bool:
        return tags.get("landuse") == "forest" or tags.get("natural") == "wood"

    def longest_inner_edge(poly) -> float:
        best = 0.0
        for ring in [poly.exterior, *poly.interiors]:
            c = np.asarray(ring.coords)
            a, b = c[:-1], c[1:]
            on_border = ((np.abs(a[:, 0]) > HALF - 5) & (np.abs(b[:, 0]) > HALF - 5)) | (
                (np.abs(a[:, 1]) > HALF - 5) & (np.abs(b[:, 1]) > HALF - 5)
            )
            length = np.hypot(*(b - a).T)
            length[on_border] = 0
            best = max(best, float(length.max()))
        return best

    polys = [p for p, _ in vectors.clean(vectors.polygons_from(osm.fetch_forests(), keep), 2000.0)]
    sound = [p for p in polys if longest_inner_edge(p) <= FOREST_EDGE_LIMIT]
    log(f"  forests: {len(polys) - len(sound)} of {len(polys)} polygons left out as broken")
    merged = unary_union(sound)
    return [p for p in getattr(merged, "geoms", [merged]) if not p.is_empty]


def _roads() -> dict[str, list[np.ndarray]]:
    out: dict[str, list[np.ndarray]] = {k: [] for k in ROAD_WIDTH}
    for el in osm.fetch_streets().get("elements", []):
        tags = el.get("tags", {})
        kind = tags.get("highway")
        if kind not in ROAD_WIDTH or tags.get("tunnel") in ("yes", "building_passage") or "geometry" not in el:
            continue
        lat = np.array([g["lat"] for g in el["geometry"]])
        lon = np.array([g["lon"] for g in el["geometry"]])
        x, _, z = to_world(lat, lon, 0.0)
        out[kind].append(np.column_stack([x, z]))
    return out


def _track() -> tuple[dict, np.ndarray, np.ndarray]:
    header, arrays = pack.read(OUT / "track.bin")
    pts = arrays["points"].astype(np.float64) * pack.DM
    dist = arrays["distances"].astype(np.float64) * pack.DM
    return header, pts[:, [0, 2]], dist


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    runs = []
    start = None
    for i, m in enumerate(mask):
        if m and start is None:
            start = i
        elif not m and start is not None:
            runs.append((start, i))
            start = None
    if start is not None:
        runs.append((start, len(mask)))
    return runs


def _dashes(xz: np.ndarray, dash: float, gap: float) -> list[np.ndarray]:
    seg = np.hypot(*np.diff(xz, axis=0).T)
    along = np.concatenate([[0.0], np.cumsum(seg)])
    out = []
    period = dash + gap
    for s in np.arange(0.0, along[-1], period):
        e = min(s + dash, along[-1])
        inside = (along > s) & (along < e)
        start = np.array([np.interp(s, along, xz[:, 0]), np.interp(s, along, xz[:, 1])])
        end = np.array([np.interp(e, along, xz[:, 0]), np.interp(e, along, xz[:, 1])])
        out.append(np.vstack([start, xz[inside], end]))
    return out


def _cable_lines() -> list[dict]:
    return json.loads((ROOT / "app" / "engine" / "cablecars" / "lines.json").read_text())["lines"]


def _inside(x: float, z: float, margin: float = 0.0) -> bool:
    return abs(x) < HALF - margin and abs(z) < HALF - margin


def _centroid(ring: np.ndarray) -> tuple[float, float, float]:
    x, z = ring[:, 0], ring[:, 1]
    x1, z1 = np.roll(x, -1), np.roll(z, -1)
    cross = x * z1 - x1 * z
    area = cross.sum() / 2
    if abs(area) < 1e-6:
        return float(x.mean()), float(z.mean()), 0.0
    return float(((x + x1) * cross).sum() / (6 * area)), float(((z + z1) * cross).sum() / (6 * area)), abs(float(area))


def labels(roads: dict[str, list[np.ndarray]]) -> list[dict]:
    """`rank` orders the names: lower wins a clash."""
    out: list[dict] = []
    track_header, _, _ = _track()
    for s in track_header["stations"]:
        out.append({"name": s["name"], "kind": "station", "x": round(s["world"][0], 1), "z": round(s["world"][2], 1), "rank": 0})

    places = json.loads((OUT / "places.json").read_text())
    peaks = places["peaks"]
    xz = np.array([[p["x"], p["z"]] for p in peaks])
    ele = np.array([p["ele"] for p in peaks], dtype=np.float64)
    for i, p in enumerate(peaks):
        higher = ele > ele[i]
        isolation = float(np.min(np.hypot(*(xz[higher] - xz[i]).T))) if higher.any() else BOX.size_m
        # Isolation in km counts most, height a little: a lone 3000 m summit beats a 4000 m shoulder.
        score = min(isolation / 1000.0, 12.0) + (p["ele"] - 2000.0) / 800.0
        out.append({"name": p["name"], "kind": "peak", "x": p["x"], "z": p["z"], "ele": p["ele"], "rank": round(40 - score * 2, 2)})

    kind_rank = {"town": 1, "village": 6, "hamlet": 30}
    for p in places["places"]:
        out.append({"name": p["name"], "kind": p["kind"], "x": p["x"], "z": p["z"], "rank": kind_rank[p["kind"]]})

    main = [l for k in ("primary", "secondary") for l in roads[k]]
    road_pts = np.concatenate(main) if main else np.zeros((0, 2))
    passes = []
    for el in osm.fetch_passes().get("elements", []):
        tags = el.get("tags", {})
        x, _, z = (float(v) for v in to_world(el["lat"], el["lon"], 0.0))
        if not _inside(x, z):
            continue
        near_road = len(road_pts) > 0 and float(np.min(np.hypot(road_pts[:, 0] - x, road_pts[:, 1] - z))) < ROAD_PASS_METRES
        try:
            height = round(float(str(tags.get("ele", "")).replace("m", "").strip()))
        except ValueError:
            height = None
        passes.append({"name": tags["name"].split(" / ")[0].split("/")[0].strip(), "kind": "pass", "x": round(x, 1), "z": round(z, 1), "ele": height, "rank": 8 if near_road else 34, "road": near_road})
    passes.sort(key=lambda p: p["rank"])
    kept: list[dict] = []
    for p in passes:
        if any(math.hypot(p["x"] - k["x"], p["z"] - k["z"]) < PASS_TWIN_METRES and k["road"] for k in kept):
            continue
        kept.append(p)
    for p in kept:
        p.pop("road")
        if p["ele"] is None:
            p.pop("ele")
    out.extend(kept)

    for kind, fname, min_area, base in (("lake", "lakes.bin", 20_000.0, 12), ("glacier", "glaciers.bin", 300_000.0, 16)):
        header, rings = _rings(fname)
        best: dict[str, tuple[float, float, float]] = {}
        for name, ring in zip(header["names"], rings):
            if not name or len(ring) < 3:
                continue
            cx, cz, area = _centroid(ring)
            if area >= min_area and (name not in best or area > best[name][2]):
                best[name] = (cx, cz, area)
        for name, (cx, cz, area) in best.items():
            # The largest water and ice rank near the villages; small tarns last.
            rank = base + max(0.0, 12.0 - math.log10(area) * 2.0)
            out.append({"name": name, "kind": kind, "x": round(cx, 1), "z": round(cz, 1), "rank": round(rank, 2)})

    out = [l for l in out if _inside(l["x"], l["z"], 200.0)]
    out.sort(key=lambda l: (l["rank"], l["name"]))
    # OSM sometimes tags one place twice a little apart; the better ranked copy stays.
    unique: list[dict] = []
    for l in out:
        if not any(u["name"] == l["name"] and math.hypot(u["x"] - l["x"], u["z"] - l["z"]) < TWIN_METRES for u in unique):
            unique.append(l)
    return unique


def compose() -> tuple[Image.Image, list[dict]]:
    dem = sheet_heights()
    log(f"  heights {dem.min():.0f} m to {dem.max():.0f} m")
    img, slope, lightness = relief(dem)
    ordinary, index = contours(dem, slope)

    forest = Canvas()
    for poly in _forests():
        forest.polygon(np.asarray(poly.exterior.coords))
        for hole in poly.interiors:
            forest.polygon(np.asarray(hole.coords), fill=0)
    # A few OSM forest areas run far above the treeline; none grows there.
    f = forest.mask() * np.clip((TREELINE_TOP - dem) / 100.0, 0, 1)
    # Multiplied, so the relief shows through the green as on a printed map.
    tint = np.asarray(FOREST, dtype=np.float32) / 255.0
    img = img * (1 - f[..., None] * (1 - tint))

    glacier = Canvas()
    glacier_edge = Canvas()
    for ring in _rings("glaciers.bin")[1]:
        glacier.polygon(ring)
        glacier_edge.line(np.vstack([ring, ring[:1]]), 1.0)
    g = glacier.mask()
    ice = np.asarray(GLACIER, dtype=np.float32) / 255.0
    ice_shaded = ice * np.clip(0.55 + 0.45 * lightness, 0.55, 1.08)[..., None]
    img = img + (np.clip(ice_shaded, 0, 1) - img) * (g * 0.9)[..., None]

    land = 1 - g
    img = _mix(img, CONTOUR, ordinary * 0.30 * land + 0)
    img = _mix(img, CONTOUR, index * 0.48 * land)
    img = _mix(img, GLACIER_CONTOUR, (ordinary * 0.35 + index * 0.5) * g)
    img = _mix(img, GLACIER_EDGE, glacier_edge.mask() * 0.8)

    lake = Canvas()
    shore = Canvas()
    for ring in _rings("lakes.bin")[1]:
        lake.polygon(ring)
        shore.line(np.vstack([ring, ring[:1]]), 1.0)
    rivers = Canvas()
    big_rivers = Canvas()
    header, lines = _rings("rivers.bin")
    for name, line in zip(header["names"], lines):
        (big_rivers if name in MAIN_RIVERS else rivers).line(line, 2.2 if name in MAIN_RIVERS else 1.1)
    img = _mix(img, RIVER, np.maximum(rivers.mask() * 0.85, big_rivers.mask()))
    img = _mix(img, LAKE, lake.mask())
    img = _mix(img, SHORE, shore.mask() * 0.9)

    roads = _roads()
    road_masks = {}
    for kind, width in ROAD_WIDTH.items():
        c = Canvas()
        for line in roads[kind]:
            c.line(line, width)
        road_masks[kind] = c.mask()
    cores = Canvas()
    for kind, width in ROAD_CORE_WIDTH.items():
        for line in roads[kind]:
            cores.line(line, width)
    img = _mix(img, MINOR_ROAD, road_masks["unclassified"] * 0.75)
    img = _mix(img, ROAD, np.maximum.reduce([road_masks[k] for k in ("primary", "secondary", "tertiary")]) * 0.9)
    img = _mix(img, ROAD_CORE, cores.mask())

    header, arrays = pack.read(OUT / "buildings.bin")
    centres = arrays["centres"].astype(np.float64) * pack.DM
    sizes = arrays["size"].astype(np.float64) * pack.DM
    angles = arrays["angle"].astype(np.float64) * 0.001
    houses = Canvas()
    # Real footprints are under one pixel here; a floor size makes villages read as blocks.
    w = np.maximum(sizes[:, 0] * 1.25, 16.0) / 2
    d = np.maximum(sizes[:, 1] * 1.25, 16.0) / 2
    ca, sa = np.cos(angles), np.sin(angles)
    for i in range(len(centres)):
        corners = np.array([[-w[i], -d[i]], [w[i], -d[i]], [w[i], d[i]], [-w[i], d[i]]])
        rot = np.column_stack([corners[:, 0] * ca[i] + corners[:, 1] * sa[i], -corners[:, 0] * sa[i] + corners[:, 1] * ca[i]])
        houses.polygon(rot + centres[i])
    img = _mix(img, BUILDING, houses.mask() * 0.9)

    cable = Canvas()
    for line in _cable_lines():
        pts = np.array([[p["x"], p["z"]] for p in line["points"]])
        cable.line(pts, 1.0)
        for p in line["points"]:
            if p["kind"] != "pylon":
                cable.dot(p["x"], p["z"], 2.2)
    img = _mix(img, CABLE, cable.mask() * 0.85)

    _, track_xz, dist = _track()
    header = _track()[0]
    in_tunnel = np.zeros(len(dist), dtype=bool)
    for t in header["tunnels"]:
        in_tunnel |= (dist >= t["start"]) & (dist <= t["end"])
    casing = Canvas()
    rail = Canvas()
    tunnel = Canvas()
    for a, b in _runs(~in_tunnel):
        seg = track_xz[max(a - 1, 0) : b + 1]
        casing.line(seg, 6.4)
        rail.line(seg, 3.8)
    for a, b in _runs(in_tunnel):
        for dash in _dashes(track_xz[a : b + 1], 90.0, 60.0):
            tunnel.line(dash, 2.2)
    img = _mix(img, RAIL_CASING, casing.mask() * 0.85)
    img = _mix(img, RAIL, np.maximum(rail.mask(), tunnel.mask() * 0.75))

    out = Image.fromarray(np.clip(img * 255.0 + 0.5, 0, 255).astype(np.uint8), mode="RGB")
    return out, labels(roads)


def check_rail(image: Image.Image) -> float:
    """Share of open-air track points drawn red on the saved sheet. Fails under 95 %."""
    pixels = np.asarray(image.convert("RGB")).astype(np.int32)
    header, xz, dist = _track()
    open_air = np.ones(len(dist), dtype=bool)
    for t in header["tunnels"]:
        open_air &= ~((dist >= t["start"] - 30) & (dist <= t["end"] + 30))
    sample = xz[open_air][::20]
    hits = 0
    for x, z in sample:
        c, r = int((x + HALF) / MPP), int((z + HALF) / MPP)
        patch = pixels[max(r - 1, 0) : r + 2, max(c - 1, 0) : c + 2].reshape(-1, 3)
        red = (patch[:, 0] > 150) & (patch[:, 1] < 110) & (patch[:, 2] < 120)
        hits += bool(red.any())
    share = hits / max(len(sample), 1)
    if share < 0.95:
        raise RuntimeError(f"map: only {share:.0%} of the sampled track is red on the sheet")
    return share


def run() -> dict:
    MAP_DIR.mkdir(parents=True, exist_ok=True)
    image, names = compose()
    image.save(IMAGE, "WEBP", quality=WEBP_QUALITY, method=6)
    share = check_rail(Image.open(IMAGE))
    meta = {
        "kind": "map",
        "source": "Copernicus DEM GLO-30 (ESA), swissALTI3D (swisstopo), OpenStreetMap contributors (ODbL)",
        "image": IMAGE.name,
        "size": SIZE,
        "metresPerPixel": MPP,
        # World x and z of the sheet's left, right, top and bottom edges; north is up, so top is -z.
        "extent": {"minX": -HALF, "maxX": HALF, "minZ": -HALF, "maxZ": HALF},
        "labels": names,
    }
    META.write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")))
    counts: dict[str, int] = {}
    for n in names:
        counts[n["kind"]] = counts.get(n["kind"], 0) + 1
    log(f"  map.webp: {SIZE} px square, {IMAGE.stat().st_size / 1024:.0f} KB, {share:.0%} of the track red; "
        f"map.json: {META.stat().st_size / 1024:.0f} KB, labels {counts}")
    return meta


if __name__ == "__main__":
    run()
