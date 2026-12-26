#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import math

import numpy as np
from shapely.geometry import LineString, MultiPolygon, Polygon, box
from shapely.ops import unary_union

from common import BOX, latlon_to_utm, log, utm_to_world

SIMPLIFY_M = 3.0
MIN_LAKE_AREA_M2 = 10_000.0  # 1 ha

# Kept whatever their area. OSM spells the Swiss side in Romansh: Lago Palü is "Lagh da Palü".
KEEP_BY_NAME = {
    "Lago Bianco",
    "Lago di Poschiavo",
    "Lej da Staz",
    "Lagh da Palü",
    "Lej Nair",
}

NAMED_RIVERS = {"Poschiavino", "Ova da Bernina"}
MIN_RIVER_M = 1500.0

# The longest real forest edge in the box is about 1 km. A longer one is a
# broken ring closed across open country.
FOREST_EDGE_LIMIT_M = 1500.0

WORLD_CLIP = None


def world_clip():
    global WORLD_CLIP
    if WORLD_CLIP is None:
        h = BOX.size_m / 2
        WORLD_CLIP = box(-h, -h, h, h)
    return WORLD_CLIP


def ring_world(geometry):
    if not geometry or len(geometry) < 2:
        return None
    lat = np.array([g["lat"] for g in geometry])
    lon = np.array([g["lon"] for g in geometry])
    e, n = latlon_to_utm(lat, lon)
    x, z = utm_to_world(e, n)
    return np.stack([x, z], axis=1)


def ways_and_relations(raw: dict):
    ways = []
    rels = []
    for e in raw["elements"]:
        if e["type"] == "way" and "geometry" in e:
            ways.append(e)
        elif e["type"] == "relation":
            rels.append(e)
    return ways, rels


def polygons_from(raw: dict, tag_filter):
    """Returns (Polygon in world metres, tags) pairs; a relation member also listed alone is skipped."""
    ways, rels = ways_and_relations(raw)
    out = []
    used_by_relation = set()

    for rel in rels:
        tags = rel.get("tags", {})
        if not tag_filter(tags):
            continue
        outers, inners = [], []
        for m in rel.get("members", []):
            if m["type"] != "way" or "geometry" not in m:
                continue
            used_by_relation.add(m["ref"])
            # A two-node way is still a link in a split boundary. Dropping it
            # leaves the chain open, and closing that chain draws a long wedge.
            ring = ring_world(m["geometry"])
            if ring is None:
                continue
            (inners if m.get("role") == "inner" else outers).append(ring)
        # A multipolygon's outer boundary is often split across several member
        # ways, so the rings are stitched before being closed into a polygon.
        for ring in _stitch(outers):
            try:
                poly = Polygon(ring)
                if not poly.is_valid:
                    poly = poly.buffer(0)
                for hole in _stitch(inners):
                    h = Polygon(hole)
                    if not h.is_valid:
                        h = h.buffer(0)
                    if not h.is_empty and poly.contains(h):
                        poly = poly.difference(h)
                if not poly.is_empty:
                    out.append((poly, tags))
            except Exception:
                continue

    for w in ways:
        if w["id"] in used_by_relation:
            continue
        tags = w.get("tags", {})
        if not tag_filter(tags):
            continue
        geom = w["geometry"]
        if len(geom) < 4:
            continue
        first, last = geom[0], geom[-1]
        if abs(first["lat"] - last["lat"]) > 1e-9 or abs(first["lon"] - last["lon"]) > 1e-9:
            continue
        ring = ring_world(geom)
        if ring is None or len(ring) < 4:
            continue
        try:
            poly = Polygon(ring)
            if not poly.is_valid:
                poly = poly.buffer(0)
            if not poly.is_empty:
                out.append((poly, tags))
        except Exception:
            continue
    return out


def _stitch(rings, tol=1.0):
    if not rings:
        return []
    closed = []
    open_parts = []
    for r in rings:
        if np.hypot(*(r[0] - r[-1])) < tol:
            closed.append(r)
        else:
            open_parts.append(r)

    while open_parts:
        cur = open_parts.pop(0)
        changed = True
        while changed and np.hypot(*(cur[0] - cur[-1])) >= tol:
            changed = False
            for i, other in enumerate(open_parts):
                if np.hypot(*(cur[-1] - other[0])) < tol:
                    cur = np.vstack([cur, other[1:]])
                elif np.hypot(*(cur[-1] - other[-1])) < tol:
                    cur = np.vstack([cur, other[::-1][1:]])
                elif np.hypot(*(cur[0] - other[-1])) < tol:
                    cur = np.vstack([other[:-1], cur])
                elif np.hypot(*(cur[0] - other[0])) < tol:
                    cur = np.vstack([other[::-1][:-1], cur])
                else:
                    continue
                open_parts.pop(i)
                changed = True
                break
        if len(cur) >= 3:
            closed.append(cur)
    return closed


def clean(polys, min_area=0.0, keep_names=frozenset()):
    result = []
    clip = world_clip()
    for p, tags in polys:
        name = tags.get("name", "")
        try:
            p = p.intersection(clip)
        except Exception:
            continue
        if p.is_empty:
            continue
        parts = p.geoms if isinstance(p, MultiPolygon) else [p]
        for part in parts:
            if part.is_empty or part.area <= 0:
                continue
            if part.area < min_area and name not in keep_names:
                continue
            s = part.simplify(SIMPLIFY_M, preserve_topology=True)
            if s.is_empty or len(s.exterior.coords) < 4:
                continue
            result.append((s, tags))
    return result


def rings_to_arrays(items):
    coords = []
    offsets = [0]
    names = []
    extra = []
    for poly, tags in items:
        ring = np.array(poly.exterior.coords[:-1], dtype=np.float64)
        coords.append(ring)
        offsets.append(offsets[-1] + len(ring))
        names.append(tags.get("name", ""))
        extra.append(tags)
    if not coords:
        return np.zeros((0, 2)), np.array([0], dtype=np.int32), [], []
    return (
        np.concatenate(coords, axis=0),
        np.array(offsets, dtype=np.int32),
        names,
        extra,
    )


def build_lakes(raw: dict):
    def keep(t):
        if t.get("natural") == "water" or t.get("landuse") == "reservoir":
            return t.get("water") not in ("river", "canal", "ditch", "stream")
        return False

    polys = clean(polygons_from(raw, keep), MIN_LAKE_AREA_M2, KEEP_BY_NAME)
    log(f"lakes: {len(polys)} polygons over 1 ha")
    return polys


def build_glaciers(raw: dict):
    polys = clean(polygons_from(raw, lambda t: t.get("natural") == "glacier"), 5000.0)
    log(f"glaciers: {len(polys)} polygons")
    return polys


def build_forests(raw: dict):
    def keep(t):
        return t.get("landuse") == "forest" or t.get("natural") == "wood"

    polys = clean(polygons_from(raw, keep), 2000.0)
    # Neighbouring forest polygons share edges; merging first cuts the vertex
    # count a lot and removes the seams that would show as bald stripes.
    merged = unary_union([p for p, _ in polys])
    parts = merged.geoms if hasattr(merged, "geoms") else [merged]
    out = []
    wedges = 0
    for part in parts:
        if part.is_empty or part.area < 2000.0:
            continue
        s = part.simplify(SIMPLIFY_M, preserve_topology=True)
        if s.is_empty or len(s.exterior.coords) < 4:
            continue
        if longest_inner_edge(s) > FOREST_EDGE_LIMIT_M:
            wedges += 1
            continue
        out.append((s, {}))
    log(f"forests: {len(polys)} polygons merged into {len(out)}, {wedges} wedges left out")
    return out


def longest_inner_edge(poly) -> float:
    near = BOX.size_m / 2 - 5.0
    best = 0.0
    for ring in [poly.exterior, *poly.interiors]:
        c = np.asarray(ring.coords)
        a, b = c[:-1], c[1:]
        on_border = ((np.abs(a[:, 0]) > near) & (np.abs(b[:, 0]) > near)) | (
            (np.abs(a[:, 1]) > near) & (np.abs(b[:, 1]) > near)
        )
        length = np.hypot(*(b - a).T)
        length[on_border] = 0.0
        best = max(best, float(length.max()))
    return best


def _river_width(tags: dict) -> float:
    raw = str(tags.get("width", "")).strip().lower().replace(",", ".")
    try:
        w = float(raw.removesuffix("m").strip())
    except ValueError:
        return 0.0
    return w if 0.3 <= w <= 60.0 else 0.0


WATERWAY_RIVER, WATERWAY_STREAM = 0, 1

# A river's width is measured across the OSM water=river areas every
# PROFILE_STEP metres along its line and stored in PROFILE_UNIT steps.
PROFILE_STEP = 20.0
PROFILE_UNIT = 0.2
PROFILE_MAX = 36.0
PROFILE_MIN = 2.0
# Gaps in the areas shorter than this, mostly bridges, take the widths either side.
PROFILE_GAP = 300.0
PROFILE_SMOOTH = 5
CUT_REACH = 120.0


def river_group(name: str) -> str:
    """One river across the border and the language line: "Torrente Poschiavino" is the Poschiavino."""
    for prefix in ("Torrente ", "Fiume "):
        name = name.removeprefix(prefix)
    return {"En / Inn": "Inn"}.get(name, name)


def _measure_widths(line: LineString, area) -> np.ndarray:
    """Width in metres of the water=river area across `line` every PROFILE_STEP, 0 where none."""
    count = max(2, int(math.ceil(line.length / PROFILE_STEP)) + 1)
    out = np.zeros(count)
    if area is None:
        return out
    for k in range(count):
        s = min(line.length, k * PROFILE_STEP)
        p = line.interpolate(s)
        a = line.interpolate(max(0.0, s - 5.0))
        b = line.interpolate(min(line.length, s + 5.0))
        dx, dz = b.x - a.x, b.y - a.y
        norm = math.hypot(dx, dz) or 1.0
        nx, nz = -dz / norm, dx / norm
        cut = LineString([(p.x - nx * CUT_REACH, p.y - nz * CUT_REACH), (p.x + nx * CUT_REACH, p.y + nz * CUT_REACH)])
        hit = cut.intersection(area)
        for g in getattr(hit, "geoms", [hit]):
            if not g.is_empty and g.distance(p) < 1.0:
                out[k] = g.length
    return out


def _fill_gaps(w: np.ndarray) -> np.ndarray:
    known = np.flatnonzero(w > 0)
    out = w.copy()
    for a, b in zip(known[:-1], known[1:]):
        if 1 < b - a <= PROFILE_GAP / PROFILE_STEP:
            out[a + 1 : b] = np.interp(np.arange(a + 1, b), [a, b], [w[a], w[b]])
    return out


def _smooth(w: np.ndarray) -> np.ndarray:
    """A running median over the measured samples only, so one odd cut through a gravel bar or a side arm is dropped."""
    out = w.copy()
    h = PROFILE_SMOOTH // 2
    for k in np.flatnonzero(w > 0):
        window = w[max(0, k - h) : k + h + 1]
        out[k] = np.median(window[window > 0])
    return out


def river_profiles(rivers: list[dict], area) -> None:
    """Adds `profile`, uint8 widths in PROFILE_UNIT, to every river piece: measured, else the OSM tag, else the median of the same river elsewhere, else 0."""
    measured = {}
    for r in rivers:
        if r["waterway"] != WATERWAY_RIVER or r["culvert"]:
            r["profile"] = np.zeros(0, dtype=np.uint8)
            continue
        w = _smooth(_fill_gaps(_measure_widths(LineString(r["coords"]), area)))
        measured.setdefault(river_group(r["name"]), []).extend(w[w > 0].tolist())
        r["_w"] = w
    medians = {g: float(np.median(v)) for g, v in measured.items() if len(v) >= 20}
    for r in rivers:
        w = r.pop("_w", None)
        if w is None:
            continue
        fallback = r["width"] or medians.get(river_group(r["name"]), 0.0)
        w = np.where(w > 0, w, fallback)
        w = np.where(w > 0, np.clip(w, PROFILE_MIN, PROFILE_MAX), 0.0)
        r["profile"] = np.rint(w / PROFILE_UNIT).astype(np.uint8)
    for g, m in sorted(medians.items()):
        log(f"  river width, median of the OSM water=river areas: {g} {m:.1f} m")


def vertex_half_widths(coords: np.ndarray, profile: np.ndarray) -> np.ndarray:
    """Per vertex, half the widest profile width on the segments either side, in metres; 0 where unknown."""
    n = len(coords)
    out = np.zeros(n)
    if len(profile) == 0 or n < 2:
        return out
    widths = profile.astype(np.float64) * PROFILE_UNIT
    along = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(coords, axis=0).T))])
    for v in range(n - 1):
        a = int(math.floor(along[v] / PROFILE_STEP))
        b = min(len(widths) - 1, int(math.ceil(along[v + 1] / PROFILE_STEP)))
        seg = widths[min(a, len(widths) - 1) : b + 1].max(initial=0.0) / 2
        out[v] = max(out[v], seg)
        out[v + 1] = max(out[v + 1], seg)
    return out


def build_rivers(raw: dict, water: dict | None = None):
    """One dict per clipped piece: `coords`, `name`, `waterway`, `width` (OSM tag in metres, 0 when none), `culvert` (heard, not drawn), `intermittent` and `profile` (see `river_profiles`)."""
    ways, _ = ways_and_relations(raw)
    clip = world_clip()
    out = []
    for w in ways:
        tags = w.get("tags", {})
        name = tags.get("name", "")
        ring = ring_world(w["geometry"])
        if ring is None or len(ring) < 2:
            continue
        try:
            line = LineString(ring).intersection(clip)
        except Exception:
            continue
        if line.is_empty:
            continue
        culvert = tags.get("tunnel") not in (None, "no") or tags.get("covered") == "yes"
        parts = line.geoms if hasattr(line, "geoms") else [line]
        for part in parts:
            if part.geom_type != "LineString":
                continue
            # A culvert is short by nature and still has to break the ribbon.
            if part.length < (1.0 if culvert else 50.0):
                continue
            if name not in NAMED_RIVERS and not culvert and part.length < MIN_RIVER_M:
                continue
            s = part.simplify(SIMPLIFY_M, preserve_topology=False)
            out.append({
                "coords": np.array(s.coords, dtype=np.float64),
                "name": name,
                "waterway": WATERWAY_RIVER if tags.get("waterway") == "river" else WATERWAY_STREAM,
                "width": _river_width(tags),
                "culvert": 1 if culvert else 0,
                "intermittent": 1 if tags.get("intermittent") == "yes" else 0,
            })
    area = None
    if water is not None:
        polys = polygons_from(water, lambda t: t.get("water") == "river" or t.get("waterway") == "riverbank")
        area = unary_union([p for p, _ in polys]) if polys else None
    river_profiles(out, area)
    found = sorted({r["name"] for r in out} & NAMED_RIVERS)
    culverts = sum(r["culvert"] for r in out)
    log(f"rivers: {len(out)} segments, {culverts} culverts, of the two the plan names: {found or 'none'}")
    return out


def write_rivers(path, rivers) -> None:
    import pack

    coords = np.concatenate([r["coords"] for r in rivers]) if rivers else np.zeros((0, 2))
    offsets = np.zeros(len(rivers) + 1, dtype=np.int32)
    for i, r in enumerate(rivers):
        offsets[i + 1] = offsets[i] + len(r["coords"])
    profiles = [r.get("profile", np.zeros(0, dtype=np.uint8)) for r in rivers]
    profile_offsets = np.zeros(len(rivers) + 1, dtype=np.int32)
    for i, p in enumerate(profiles):
        profile_offsets[i + 1] = profile_offsets[i] + len(p)
    profile = np.concatenate(profiles).astype(np.uint8) if profiles else np.zeros(0, dtype=np.uint8)
    pack.write(
        path,
        # uint8 last: every array start stays on a 4-byte boundary.
        {
            "coords": (pack.quantise(coords), pack.DM),
            "offsets": (offsets, 1.0),
            "profileOffsets": (profile_offsets, 1.0),
            "profile": (profile, PROFILE_UNIT),
        },
        {
            "profileStep": PROFILE_STEP,
            "kind": "rivers",
            "count": len(rivers),
            "names": [r["name"] for r in rivers],
            "waterways": [r["waterway"] for r in rivers],
            "widths": [round(r["width"], 1) for r in rivers],
            "culverts": [r["culvert"] for r in rivers],
            "intermittent": [r["intermittent"] for r in rivers],
        },
    )
    log(f"  {path.name}: {len(rivers)} lines, {path.stat().st_size / 1024:.0f} KB raw")


# Nothing in the box is taller than this. A tag implying more is a typo, such
# as one OSM way whose height tag holds 2405, the elevation of its site.
MAX_BUILDING_HEIGHT = 100.0
DEFAULT_BUILDING_HEIGHT = 6.0  # two levels at 3 m each


def _levels_to_height(tags) -> tuple[float, bool, str]:
    """Height in metres, whether it came from a tag, and why a tag was set aside: "", "tall" or "nonpositive"."""
    rejected = ""
    for key in ("height", "building:height"):
        v = tags.get(key)
        if v:
            try:
                h = float(str(v).replace("m", "").strip())
            except ValueError:
                continue
            if h <= 0:
                rejected = rejected or "nonpositive"
            elif h > MAX_BUILDING_HEIGHT:
                rejected = rejected or "tall"
            else:
                return h, True, rejected
    for key in ("building:levels", "levels"):
        v = tags.get(key)
        if v:
            try:
                levels = float(v)
            except ValueError:
                continue
            if levels <= 0:
                rejected = rejected or "nonpositive"
            elif levels * 3.0 > MAX_BUILDING_HEIGHT:
                rejected = rejected or "tall"
            else:
                return max(1.0, levels) * 3.0, True, rejected
    return DEFAULT_BUILDING_HEIGHT, False, rejected


KIND_HOUSE = 0
KIND_BARN = 1
KIND_CHURCH = 2
KIND_TOWER = 3
KIND_STATION = 4
KIND_SHED = 5
KIND_LARGE = 6
FLAG_HEIGHT_TAGGED = 8
FLAG_WING = 16

_BARNS = {"barn", "farm_auxiliary", "stable", "cowshed", "sty", "hut", "cabin", "hayloft", "stall"}
_CHURCHES = {"church", "chapel", "cathedral", "religious", "monastery", "shrine"}
_TOWERS = {"bell_tower", "campanile", "tower"}
_SHEDS = {"shed", "garage", "garages", "carport", "roof", "transformer_tower", "service", "kiosk", "toilets", "bunker", "container", "hangar", "greenhouse", "ruins"}
_LARGE = {"industrial", "commercial", "retail", "warehouse", "manufacture", "hospital", "school", "sports_hall", "supermarket", "office", "parking"}


def building_kind(tags) -> int:
    b = tags.get("building", "yes")
    if b in _TOWERS or tags.get("tower:type") == "bell_tower":
        return KIND_TOWER
    if b in _CHURCHES or tags.get("amenity") == "place_of_worship":
        return KIND_CHURCH
    if b == "train_station" or tags.get("railway") == "station" or tags.get("public_transport") == "station":
        return KIND_STATION
    if b in _BARNS:
        return KIND_BARN
    if b in _SHEDS:
        return KIND_SHED
    if b in _LARGE:
        return KIND_LARGE
    return KIND_HOUSE


# Rectangles are found on a grid of about this many metres in the footprint's
# own frame, at most GRID_CELLS cells a side.
PART_CELL = 0.5
PART_GRID_CELLS = 40
MAX_PARTS = 3
MIN_PART_SIDE = 2.5
# A footprint no further than this from its bounding rectangle anywhere is
# that rectangle: one part, in metres.
RECT_MATCH = 0.25
PART_SLACK = 0.2
# How far clearance is measured past a wall, in metres. A roof takes at most
# 0.4 of it, so this allows a full 1 m overhang.
MAX_CLEARANCE = 2.5
# Each wall is measured as if this much longer at both ends, in metres, so the
# corners of a roof, which reach past the walls both ways, are covered too.
CLEARANCE_REACH = 1.0


def _largest_rectangle(grid: np.ndarray) -> tuple[int, int, int, int, int]:
    """Returns (area, row0, row1, col0, col1), inclusive, or an area of 0 when no cell is true."""
    rows, cols = grid.shape
    heights = np.zeros(cols + 1, dtype=np.int32)
    best = (0, 0, 0, 0, 0)
    for r in range(rows):
        row = grid[r]
        heights[:cols] = np.where(row, heights[:cols] + 1, 0)
        stack: list[int] = []
        h = heights.tolist()
        for c in range(cols + 1):
            while stack and h[stack[-1]] >= h[c]:
                top = stack.pop()
                height = h[top]
                left = stack[-1] + 1 if stack else 0
                area = height * (c - left)
                if area > best[0]:
                    best = (area, r - height + 1, r, left, c - 1)
            stack.append(c)
    return best


def _frame(poly):
    """Returns (angle, rect) or None; the angle is the longer side's, in the x, z plane from +x toward +z."""
    rect = poly.minimum_rotated_rectangle
    if rect.geom_type != "Polygon":
        return None
    c = np.array(rect.exterior.coords[:-1])
    if len(c) != 4:
        return None
    e0 = c[1] - c[0]
    e1 = c[2] - c[1]
    if np.hypot(*e1) > np.hypot(*e0):
        e0 = e1
    return math.atan2(float(e0[1]), float(e0[0])), rect


def rect_parts(poly, angle: float) -> list[tuple[float, float, float, float, float]]:
    """Split greedily, the largest fitting rectangle first, so an L-shaped house becomes two boxes."""
    from shapely import affinity, contains_xy, prepare

    ca, sa = math.cos(angle), math.sin(angle)
    ox, oz = poly.centroid.x, poly.centroid.y
    local = affinity.affine_transform(poly, [ca, sa, -sa, ca, -(ca * ox + sa * oz), sa * ox - ca * oz])
    u0, v0, u1, v1 = local.bounds

    def world(uc, vc, w, d):
        return (ox + ca * uc - sa * vc, oz + sa * uc + ca * vc, w, d, angle)

    if box(u0, v0, u1, v1).hausdorff_distance(local) <= RECT_MATCH:
        return [world((u0 + u1) / 2, (v0 + v1) / 2, u1 - u0, v1 - v0)]

    cols = max(1, min(PART_GRID_CELLS, math.ceil((u1 - u0) / PART_CELL)))
    rows = max(1, min(PART_GRID_CELLS, math.ceil((v1 - v0) / PART_CELL)))
    su = (u1 - u0) / cols
    sv = (v1 - v0) / rows
    loose = local.buffer(PART_SLACK)
    prepare(loose)
    prepare(local)
    uc = u0 + (np.arange(cols) + 0.5) * su
    vc = v0 + (np.arange(rows) + 0.5) * sv
    U, V = np.meshgrid(uc, vc)
    inside = contains_xy(local, U, V)
    for du in (-0.5, 0.5):
        for dv in (-0.5, 0.5):
            inside &= contains_xy(loose, U + du * su, V + dv * sv)

    parts = []
    covered = 0.0
    while len(parts) < MAX_PARTS:
        area, r0, r1, c0, c1 = _largest_rectangle(inside)
        if area == 0:
            break
        w = (c1 - c0 + 1) * su
        d = (r1 - r0 + 1) * sv
        if min(w, d) < MIN_PART_SIDE or (parts and w * d < max(10.0, 0.12 * poly.area)):
            break
        parts.append(world(u0 + (c0 + c1 + 1) / 2 * su, v0 + (r0 + r1 + 1) / 2 * sv, w, d))
        covered += w * d
        inside[r0 : r1 + 1, c0 : c1 + 1] = False
        if covered > 0.9 * poly.area:
            break
    return parts


def _corners(part):
    x, z, w, d, a = part
    ca, sa = math.cos(a), math.sin(a)
    return [(x + ca * u - sa * v, z + sa * u + ca * v) for u, v in ((-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2))]


def _separate(parts: list, owners: list[int]) -> int:
    """Terrace houses sharing a wall give parts that overlap by centimetres; each pair is cut along its cheapest axis."""
    from shapely import STRtree

    # Centres and sizes are stored to 0.1 m, which can close a smaller gap.
    gap = 0.15
    cuts = 0
    for _ in range(4):
        shapes = [Polygon(_corners(p)) for p in parts]
        tree = STRtree(shapes)
        moved = 0
        for i, j in zip(*tree.query(shapes, predicate="dwithin", distance=gap)):
            if i >= j or owners[i] == owners[j]:
                continue
            best = None
            for k, other in ((i, j), (j, i)):
                x, z, w, d, a = parts[k]
                ca, sa = math.cos(a), math.sin(a)
                for axis, (ax, az), half in ((0, (ca, sa), w / 2), (1, (-sa, ca), d / 2)):
                    mine = [(cx - x) * ax + (cz - z) * az for cx, cz in _corners(parts[k])]
                    theirs = [(cx - x) * ax + (cz - z) * az for cx, cz in _corners(parts[other])]
                    toward = 1 if sum(theirs) > 0 else -1
                    depth = (half - min(theirs)) if toward > 0 else (max(theirs) + half)
                    if depth + gap <= 0:
                        best = None
                        break
                    if best is None or depth < best[0]:
                        best = (depth, k, axis, toward)
                else:
                    continue
                break
            if best is None:
                continue
            depth, k, axis, toward = best
            x, z, w, d, a = parts[k]
            cut = depth + gap
            if (w if axis == 0 else d) - cut < 1.0:
                continue
            ca, sa = math.cos(a), math.sin(a)
            ax, az = (ca, sa) if axis == 0 else (-sa, ca)
            x -= ax * toward * cut / 2
            z -= az * toward * cut / 2
            parts[k] = (x, z, w - cut, d, a) if axis == 0 else (x, z, w, d - cut, a)
            moved += 1
        cuts += moved
        if moved == 0:
            break
    return cuts


def _long_side_first(part):
    x, z, w, d, a = part
    if d > w:
        return (x, z, d, w, a + math.pi / 2)
    return part


def _clearances(part, others) -> list[float]:
    """Order: +width end, -width end, +depth side, -depth side, each capped at MAX_CLEARANCE metres."""
    x, z, w, d, a = part
    ca, sa = math.cos(a), math.sin(a)

    def p(u, v):
        return (x + ca * u - sa * v, z + sa * u + ca * v)

    hw, hd = w / 2, d / 2
    ew, ed = hw + CLEARANCE_REACH, hd + CLEARANCE_REACH
    sides = [
        LineString([p(hw, -ed), p(hw, ed)]),
        LineString([p(-hw, -ed), p(-hw, ed)]),
        LineString([p(-ew, hd), p(ew, hd)]),
        LineString([p(-ew, -hd), p(ew, -hd)]),
    ]
    out = []
    for side in sides:
        gap = MAX_CLEARANCE
        for other in others:
            gap = min(gap, side.distance(other))
        out.append(gap)
    return out


def build_buildings(raws: list[dict]):
    """Footprints are taken largest first and give up what an earlier one covers, so no two buildings share ground.

    A row per part: centre x, z, width, depth, angle (radians), height, id hash, flags and the four
    clearances. The id hash is shared by a building's parts so they take the same colours.
    """
    from shapely import STRtree

    clip = world_clip()
    found = []
    implausible = 0
    nonpositive = 0
    for raw in raws:
        ways, _ = ways_and_relations(raw)
        for w in ways:
            tags = w.get("tags", {})
            if "building" not in tags:
                continue
            ring = ring_world(w["geometry"])
            if ring is None or len(ring) < 3:
                continue
            try:
                poly = Polygon(ring)
                if not poly.is_valid:
                    poly = poly.buffer(0)
                poly = poly.intersection(clip)
            except Exception:
                continue
            if poly.is_empty or poly.area < 6.0:
                continue
            if isinstance(poly, MultiPolygon):
                poly = max(poly.geoms, key=lambda g: g.area)
            if poly.geom_type != "Polygon":
                continue
            found.append((poly, w, tags))

    found.sort(key=lambda f: -f[0].area)
    tree = STRtree([f[0] for f in found])
    kept = [None] * len(found)
    for k, (poly, _, _) in enumerate(found):
        for j in tree.query(poly):
            if j < k and kept[j] is not None and kept[j].intersects(poly):
                poly = poly.difference(kept[j])
        if isinstance(poly, MultiPolygon):
            poly = max(poly.geoms, key=lambda g: g.area)
        if poly.is_empty or poly.geom_type != "Polygon" or poly.area < 6.0:
            continue
        kept[k] = poly

    final = [(kept[k], w, tags) for k, (_, w, tags) in enumerate(found) if kept[k] is not None]
    shapes = [f[0] for f in final]
    tree = STRtree(shapes)
    rows = []
    names = []
    tagged = 0
    for k, (poly, w, tags) in enumerate(final):
        framed = _frame(poly)
        if framed is None:
            continue
        parts = [_long_side_first(p) for p in rect_parts(poly, framed[0])]
        if not parts:
            continue
        kind = building_kind(tags)
        height, from_tag, rejected = _levels_to_height(tags)
        tagged += int(from_tag)
        implausible += int(rejected == "tall")
        nonpositive += int(rejected == "nonpositive")
        # 31 bits, not 32: the packed column is int32.
        hid = int(hashlib.sha1(str(w["id"]).encode()).hexdigest()[:8], 16) & 0x7FFFFFFF
        near = [shapes[j] for j in tree.query(poly.buffer(MAX_CLEARANCE)) if j != k]
        for n, part in enumerate(parts):
            flags = kind | (FLAG_HEIGHT_TAGGED if from_tag else 0) | (FLAG_WING if n > 0 else 0)
            rows.append((*part, height, hid, flags, *_clearances(part, near)))
            names.append(tags.get("name", "") if n == 0 else "")
    shapes_of_parts = [r[:5] for r in rows]
    cuts = _separate(shapes_of_parts, [r[6] for r in rows])
    rows = [(*part, *row[5:]) for part, row in zip(shapes_of_parts, rows)]
    log(f"buildings: {len(final)} footprints as {len(rows)} parts, {tagged} with a height or levels tag, {cuts} cuts where neighbours touched")
    log(
        f"buildings: {implausible} with a height or levels tag over "
        f"{MAX_BUILDING_HEIGHT:.0f} m, set aside for their other tag or the "
        f"{DEFAULT_BUILDING_HEIGHT:.0f} m default"
    )
    log(
        f"buildings: {nonpositive} with a height or levels tag of zero or less, "
        f"set aside the same way"
    )
    return rows, names, tagged
