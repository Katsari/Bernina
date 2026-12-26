#!/usr/bin/env python3
"""Streets, lanes, farm tracks and foot paths in and around the villages, written to `streets.bin`.

The engine draws the ribbons from these vertices and widths without resampling, so what the
test checks is what is drawn.
"""
from __future__ import annotations

import re

import numpy as np
import shapely
import shapely.ops
from shapely import STRtree
from shapely.geometry import LineString, Polygon

import pack
from common import OUT, latlon_to_utm, log, utm_to_world, world_to_utm
import vectors
from vectors import ring_world, world_clip

# Surfaces, as the engine's street shader draws them.
ASPHALT, COBBLES, GRAVEL, DIRT, FOOTPATH = 0, 1, 2, 3, 4

# Class, full width in metres, reach from a building in metres, and the
# surface when OSM gives none. Widths are typical Swiss values: a cantonal
# road 6 to 7 m, a village lane 4 to 5 m, a farm track one vehicle wide.
CLASSES: dict[str, tuple[float, float, int]] = {
    "primary": (7.0, 40.0, ASPHALT),
    "secondary": (6.5, 40.0, ASPHALT),
    "tertiary": (5.5, 50.0, ASPHALT),
    "unclassified": (4.5, 80.0, GRAVEL),
    "residential": (4.5, 100.0, COBBLES),
    "living_street": (4.0, 100.0, COBBLES),
    "pedestrian": (4.5, 100.0, COBBLES),
    "service": (3.2, 60.0, GRAVEL),
    "track": (2.8, 120.0, DIRT),
    "footway": (1.8, 80.0, FOOTPATH),
    "steps": (1.6, 80.0, COBBLES),
    "path": (1.0, 60.0, FOOTPATH),
}
# A village or hamlet: at least this many building parts, each within
# `LINK` metres of the next.
SETTLEMENT = 6
LINK = 60.0
LONE_REACH = {"service": 25.0, "track": 40.0, "unclassified": 25.0}
# Drawn last wins where two ribbons overlap, so a junction shows the bigger road.
ORDER = ["path", "footway", "steps", "track", "service", "unclassified", "living_street",
         "pedestrian", "residential", "tertiary", "secondary", "primary"]

SURFACES = {
    "asphalt": ASPHALT, "paved": ASPHALT, "concrete": ASPHALT, "concrete:plates": ASPHALT,
    "chipseal": ASPHALT, "metal": ASPHALT,
    "sett": COBBLES, "cobblestone": COBBLES, "unhewn_cobblestone": COBBLES,
    "paving_stones": COBBLES, "pebblestone": COBBLES, "stone": COBBLES, "rock": COBBLES,
    "gravel": GRAVEL, "fine_gravel": GRAVEL, "compacted": GRAVEL,
    "dirt": DIRT, "ground": DIRT, "earth": DIRT, "mud": DIRT, "grass": DIRT, "wood": DIRT,
    "unpaved": DIRT, "grass_paver": DIRT,
}

CLEARANCE = 0.3
# A stretch narrower than this half-width, in metres, is cut.
MIN_HALF = 0.35
# Resampling step before the widths are worked out, in metres.
STEP = 1.5
# Simplification tolerances: position error and half-width error, in metres.
POS_TOL = 0.3
HALF_TOL = 0.25
# Pieces shorter than this after the cuts are dropped, in metres.
MIN_PIECE = 6.0
# Longest way kept whole because both its ends meet kept streets, in metres.
LINK_WAY = 400.0

FLAG_BRIDGE = 1
FLAG_JOINED = 2
FLAG_FORD = 4

# Metres kept between a street's centre line and a main road's verge, the
# open track's centre line, and a drawn river's bank.
ROAD_KEEP = 0.2
TRACK_KEEP = 2.8
RIVER_KEEP = 0.4
# Radius around a level crossing's node where a street may cross the track, in metres.
LEVEL_CROSSING = 6.0
# Two OSM vertices closer than this are one node, in metres.
SAME_NODE = 0.3
# A junction node this close to where a street was cut at a road's verge makes that end a join, in metres.
JOIN_REACH = 16.0
# A street running inside a bigger street's ribbon for longer than this many
# of their summed widths, and at least `ALONG_MIN` metres, is a duplicate
# over that stretch; a shorter overlap is a crossing or a junction.
ALONG_WIDTHS = 2.5
ALONG_MIN = 8.0
# Stretches shorter than these, in metres, are dropped: with both ends in
# open ground, or with one.
SLIVER_OPEN = 15.0
SLIVER_DEAD_END = 8.0
# A stretch end within this many metres of another stretch's edge joins it.
END_JOIN = 2.5
# Drawn rivers, as `app/engine/water/river-width.ts` sizes them.
RIVER_MIN_WIDTH, RIVER_MAX_WIDTH = 4.0, 12.0
# Where OSM maps the river as an area, its measured width (`vectors.river_profiles`) wins.
STREAM_MAX_WIDTH = 1.2
RIVER_SOURCE_ELEVATION, RIVER_MOUTH_ELEVATION = 2250.0, 450.0
# A waterway's end this close to another one is carried on to it, in metres
# (the engine's confluence reach plus the widest river's half-width).
RIVER_REACH = 36.0


def _width(tags: dict, nominal: float) -> float:
    raw = tags.get("width", "")
    m = re.match(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*(m)?\s*$", raw)
    if not m:
        return nominal
    return float(np.clip(float(m.group(1)), 0.8, 9.0))


def _surface(highway: str, tags: dict) -> int:
    default = CLASSES[highway][2]
    s = SURFACES.get(tags.get("surface", ""), None)
    if s is None:
        return default
    if highway in ("path", "footway") and s == DIRT:
        return FOOTPATH
    return s


def _settled(parts: list[Polygon]) -> np.ndarray:
    tree = STRtree(parts)
    a, b = tree.query(parts, predicate="dwithin", distance=LINK)
    parent = np.arange(len(parts))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, j in zip(a, b):
        ri, rj = find(int(i)), find(int(j))
        if ri != rj:
            parent[ri] = rj
    roots = np.array([find(i) for i in range(len(parts))])
    _, inverse, counts = np.unique(roots, return_inverse=True, return_counts=True)
    return counts[inverse] >= SETTLEMENT


def _parts() -> list[Polygon]:
    header, arrays = pack.read(OUT / "buildings.bin")
    scale = {e["name"]: e["scale"] for e in header["arrays"]}
    centres = arrays["centres"].astype(np.float64) * scale["centres"]
    size = arrays["size"].astype(np.float64) * scale["size"]
    angle = arrays["angle"].astype(np.float64) * scale["angle"]
    out = []
    for (x, z), (w, d), a in zip(centres, size, angle):
        c, s = np.cos(a), np.sin(a)
        corners = [
            (x + c * u * w / 2 - s * v * d / 2, z + s * u * w / 2 + c * v * d / 2)
            for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1))
        ]
        out.append(Polygon(corners))
    return out


def _resample(coords: np.ndarray, step: float) -> np.ndarray:
    seg = np.diff(coords, axis=0)
    lengths = np.hypot(seg[:, 0], seg[:, 1])
    total = float(lengths.sum())
    if total < 1e-6:
        return coords[:1]
    n = max(1, int(np.ceil(total / step)))
    at = np.linspace(0.0, total, n + 1)
    cum = np.concatenate([[0.0], np.cumsum(lengths)])
    x = np.interp(at, cum, coords[:, 0])
    z = np.interp(at, cum, coords[:, 1])
    return np.stack([x, z], axis=1)


def _simplify(pts: np.ndarray, half: np.ndarray) -> list[int]:
    """Simplifying can only narrow a ribbon near a house, never widen it."""
    keep = [0]
    a = 0
    n = len(pts)
    while a < n - 1:
        b = a + 1
        while b + 1 < n:
            c = b + 1
            p0, p1 = pts[a], pts[c]
            d = p1 - p0
            L = float(np.hypot(*d)) or 1e-9
            mid = pts[a + 1 : c]
            t = ((mid - p0) @ d) / (L * L)
            off = np.abs((mid[:, 0] - p0[0]) * d[1] - (mid[:, 1] - p0[1]) * d[0]) / L
            h = half[a] + (half[c] - half[a]) * t
            if off.max() > POS_TOL or np.any(h > half[a + 1 : c] + 1e-3) or np.any(half[a + 1 : c] - h > HALF_TOL):
                break
            b = c
        keep.append(b)
        a = b
    return keep


def _river_half(kind: int, elevation: np.ndarray) -> np.ndarray:
    """Half the drawn width of a river (kind 0) or stream (1) at each elevation, in metres."""
    if kind != 0:
        return np.full(len(elevation), STREAM_MAX_WIDTH / 2)
    t = np.clip((elevation - RIVER_SOURCE_ELEVATION) / (RIVER_MOUTH_ELEVATION - RIVER_SOURCE_ELEVATION), 0.0, 1.0)
    return (RIVER_MIN_WIDTH + (RIVER_MAX_WIDTH - RIVER_MIN_WIDTH) * t * t * (3 - 2 * t)) / 2


def _node_key(x: float, z: float) -> tuple[int, int]:
    return (int(round(x / SAME_NODE)), int(round(z / SAME_NODE)))


def _node_set(points) -> set[tuple[int, int]]:
    out = set()
    for x, z in points:
        kx, kz = _node_key(x, z)
        for dx in (-1, 0, 1):
            for dz in (-1, 0, 1):
                out.add((kx + dx, kz + dz))
    return out


def _segments(coords: np.ndarray, widths: np.ndarray, keep: np.ndarray) -> list[Polygon]:
    out = []
    for k in range(len(coords) - 1):
        if not (keep[k] and keep[k + 1]):
            continue
        a, b = coords[k], coords[k + 1]
        if float(np.hypot(*(b - a))) < 1e-3:
            continue
        out.append(LineString([a, b]).buffer(float(max(widths[k], widths[k + 1])), quad_segs=2))
    return out


class _Obstacles:
    """A street vertex on a main road junction node or a railway level-crossing node is a real crossing."""

    def __init__(self, raw: dict, main_ids: set[int]):
        import osm
        from sampler import Heights

        # Main roads as `roads.py` drew them, less their bridges and tunnels:
        # a street passes under a bridge and over a tunnel.
        header, a = pack.read(OUT / "roads.bin")
        coords = a["coords"].astype(np.float64)[:, [0, 2]] * pack.DM
        offsets = a["offsets"]
        half = a["half"].astype(np.float64) * pack.DM
        flags = a["flags"]
        shoulder = float(header.get("shoulder", 0.6))
        village_shoulder = float(header.get("villageShoulder", 0.25))
        fl = header.get("flags", {})
        through = int(fl.get("bridge", 1)) | int(fl.get("tunnel", 2))
        village = int(fl.get("village", 8))
        self.roads: list[Polygon] = []
        for p in range(len(offsets) - 1):
            i0, i1 = int(offsets[p]), int(offsets[p + 1])
            c = coords[i0:i1]
            f = flags[i0:i1]
            w = half[i0:i1] + np.where(f & village, village_shoulder, shoulder) + ROAD_KEEP
            open_ = (f & through) == 0
            # A segment is a deck by its first vertex, as the engine reads it.
            self.roads += [
                LineString([c[k], c[k + 1]]).buffer(float(max(w[k], w[k + 1])), quad_segs=2)
                for k in range(len(c) - 1)
                if open_[k] and float(np.hypot(*(c[k + 1] - c[k]))) >= 1e-3
            ]
        self.road_tree = STRtree(self.roads)
        self.road_nodes = _node_set(
            pt for e in raw["elements"] if e.get("type") == "way" and int(e.get("id", -1)) in main_ids
            for pt in (ring_world(e.get("geometry")) if ring_world(e.get("geometry")) is not None else [])
        )

        theader, t = pack.read(OUT / "track.bin")
        pts = t["points"].astype(np.float64) * pack.DM
        dist = t["distances"].astype(np.float64) * pack.DM
        open_ = np.ones(len(pts), dtype=bool)
        for span in theader.get("tunnels", []) + theader.get("bridges", []):
            open_ &= ~((dist >= span["start"] - 2) & (dist <= span["end"] + 2))
        self.track = _segments(pts[:, [0, 2]], np.full(len(pts), TRACK_KEEP), open_)
        self.track_tree = STRtree(self.track)
        rail = osm.fetch_track()
        lat = np.array([e["lat"] for e in rail["elements"] if e.get("type") == "node" and "lat" in e])
        lon = np.array([e["lon"] for e in rail["elements"] if e.get("type") == "node" and "lon" in e])
        rx, rz = utm_to_world(*latlon_to_utm(lat, lon))
        self.rail_nodes = _node_set(zip(rx, rz))

        rheader, r = pack.read(OUT / "rivers.bin")
        rcoords = r["coords"].astype(np.float64) * pack.DM
        roffsets = r["offsets"]
        kinds = rheader.get("waterways", [0] * (len(roffsets) - 1))
        poffsets = r.get("profileOffsets")
        culverts = rheader.get("culverts", [0] * (len(roffsets) - 1))
        heights = Heights()
        self.rivers: list[Polygon] = []
        lines = []
        for p in range(len(roffsets) - 1):
            if culverts[p]:
                continue
            c = rcoords[int(roffsets[p]) : int(roffsets[p + 1])]
            if len(c) < 2:
                continue
            elevation = heights.at_utm(*world_to_utm(c[:, 0], c[:, 1]))
            widths = _river_half(int(kinds[p]), np.asarray(elevation))
            if poffsets is not None:
                measured = vectors.vertex_half_widths(c, r["profile"][int(poffsets[p]) : int(poffsets[p + 1])])
                widths = np.where(measured > 0, measured, widths)
            widths = widths + RIVER_KEEP
            self.rivers += _segments(c, widths, np.ones(len(c), dtype=bool))
            lines.append((LineString(c), c, widths))
        # The engine carries a way's end on over a small gap to the next way,
        # and into the waterway it stops beside: water there too.
        tree = STRtree([line for line, _, _ in lines])
        for k, (line, c, widths) in enumerate(lines):
            for end, w in ((c[0], widths[0]), (c[-1], widths[-1])):
                pt = shapely.Point(end)
                best, target = None, None
                for j in tree.query(pt.buffer(RIVER_REACH)):
                    if j == k:
                        continue
                    d = lines[j][0].distance(pt)
                    if d > 0.01 and d < RIVER_REACH and (best is None or d < best):
                        best, target = d, j
                if target is not None:
                    near = shapely.ops.nearest_points(lines[target][0], pt)[0]
                    self.rivers.append(LineString([end, (near.x, near.y)]).buffer(float(w), quad_segs=2))
        self.river_tree = STRtree(self.rivers)

    @staticmethod
    def _near(tree: STRtree, polys: list, geom):
        idx = tree.query(geom)
        return shapely.union_all([polys[i] for i in idx]) if len(idx) else None

    def cut(self, geom, crossings: list[tuple[float, float]], over_water: bool, half: float):
        roads = self._near(self.road_tree, self.roads, geom)
        if roads is not None:
            geom = geom.difference(roads)
        track = self._near(self.track_tree, self.track, geom)
        if track is not None:
            track = track.buffer(half, quad_segs=2)
            if crossings:
                track = track.difference(shapely.union_all([shapely.Point(p).buffer(LEVEL_CROSSING, quad_segs=4) for p in crossings]))
            geom = geom.difference(track)
        if not over_water:
            rivers = self._near(self.river_tree, self.rivers, geom)
            if rivers is not None:
                geom = geom.difference(rivers)
        return geom

    def on_road_edge(self, x: float, z: float) -> bool:
        pt = shapely.Point(x, z)
        for i in self.road_tree.query(pt.buffer(0.3)):
            if self.roads[i].exterior.distance(pt) < 0.3:
                return True
        return False


def _dedupe(candidates: list[dict]) -> int:
    buffers = [c["geom"].buffer(c["width"] / 2 + 0.3, quad_segs=2) for c in candidates]
    tree = STRtree(buffers)
    removed = 0.0
    for k, c in enumerate(candidates):
        if c["bridge"]:
            continue
        over = [j for j in tree.query(c["geom"]) if j != k and (candidates[j]["rank"] > c["rank"] or (candidates[j]["rank"] == c["rank"] and j < k)) and not candidates[j]["bridge"]]
        if not over:
            continue
        inside = c["geom"].intersection(shapely.union_all([buffers[j] for j in over]))
        parts = inside.geoms if hasattr(inside, "geoms") else [inside]
        widest = max(candidates[j]["width"] for j in over)
        limit = max(ALONG_MIN, ALONG_WIDTHS * (c["width"] + widest) / 2)
        cut = [g for g in parts if g.geom_type == "LineString" and g.length > limit]
        if cut:
            before = c["geom"].length
            c["geom"] = c["geom"].difference(shapely.union_all([g.buffer(0.05, cap_style="flat") for g in cut]))
            removed += before - c["geom"].length
    return removed


def build_streets(raw: dict):
    """Returns (coords, half-widths, vertex flags, surface, class) sorted by drawing order, bigger roads last."""
    parts = _parts()
    tree = STRtree(parts)
    settled = _settled(parts)
    log(f"streets: {int(settled.sum())} of {len(parts)} building parts in villages and hamlets")
    clip = world_clip()
    import roads

    main_roads = roads.main_way_ids(raw)
    pieces = []
    stats = {"ways": 0, "kept_m": 0.0, "cut": 0, "links": 0}
    ways = []
    for e in raw["elements"]:
        if e.get("type") != "way" or "geometry" not in e:
            continue
        tags = e.get("tags", {})
        highway = tags.get("highway", "")
        if highway not in CLASSES:
            continue
        if tags.get("tunnel") not in (None, "no") or tags.get("covered") == "yes" or tags.get("area") == "yes":
            continue
        if tags.get("footway") == "sidewalk" or int(e["id"]) in main_roads:
            continue
        ring = ring_world(e["geometry"])
        if ring is None or len(ring) < 2:
            continue
        nominal, reach, _ = CLASSES[highway]
        width = _width(tags, nominal)
        surface = _surface(highway, tags)
        bridge = tags.get("bridge") not in (None, "no")
        stats["ways"] += 1
        line = LineString(ring)
        lone = LONE_REACH.get(highway, 0.0)
        near = tree.query(line, predicate="dwithin", distance=reach)
        near = [j for j in near if settled[j] or lone > 0]
        ford = tags.get("ford") not in (None, "no")
        if len(near) == 0:
            ways.append([line, LineString(), width, surface, bridge, highway, ford])
            continue
        zone = shapely.union_all([parts[j].buffer(reach if settled[j] else lone, quad_segs=2) for j in near])
        kept = line.intersection(zone).intersection(clip)
        ways.append([line, kept, width, surface, bridge, highway, ford])

    # A short lane or path whose two ends meet kept streets is kept whole, so
    # the streets of a scattered hamlet join up.
    kept_tree = STRtree([w[1] for w in ways])
    for k, w in enumerate(ways):
        line, kept = w[0], w[1]
        if line.length > LINK_WAY or kept.length > line.length - 1.0 or w[5] in ("primary", "secondary"):
            continue
        ends = [shapely.Point(line.coords[0]), shapely.Point(line.coords[-1])]
        joined = [any(j != k and not ways[j][1].is_empty for j in kept_tree.query(p, predicate="dwithin", distance=2.0)) for p in ends]
        if all(joined):
            w[1] = line.intersection(clip)
            stats["links"] += 1

    obstacles = _Obstacles(raw, main_roads)
    candidates = []
    for line, kept, width, surface, bridge, highway, ford in ways:
        if kept.is_empty:
            continue
        coords = np.asarray(line.coords)
        crossings = [(float(x), float(z)) for x, z in coords if _node_key(x, z) in obstacles.rail_nodes]
        junctions = np.array([(x, z) for x, z in coords if _node_key(x, z) in obstacles.road_nodes]).reshape(-1, 2)
        geom = kept if bridge else obstacles.cut(kept, crossings, ford, width / 2)
        for g in geom.geoms if hasattr(geom, "geoms") else [geom]:
            if g.geom_type == "LineString" and g.length >= MIN_PIECE:
                candidates.append({"geom": g, "width": width, "surface": surface, "bridge": bridge, "ford": ford, "rank": ORDER.index(highway), "junctions": junctions})
    stats["obstacle_m"] = sum(w[1].length for w in ways if not w[1].is_empty) - sum(c["geom"].length for c in candidates)
    stats["duplicate_m"] = _dedupe(candidates)

    for c in candidates:
        geoms = c["geom"].geoms if hasattr(c["geom"], "geoms") else [c["geom"]]
        width, surface, bridge = c["width"], c["surface"], c["bridge"]
        for g in geoms:
            if g.geom_type != "LineString" or g.length < MIN_PIECE:
                continue
            # An end cut back to a main road's verge near one of the street's
            # own junction nodes meets that road: it is joined, not faded.
            ends = np.asarray(g.coords)[[0, -1]]
            joined = [
                len(c["junctions"]) > 0
                and float(np.min(np.hypot(*(c["junctions"] - end).T))) < JOIN_REACH
                and obstacles.on_road_edge(float(end[0]), float(end[1]))
                for end in ends
            ]
            pts = _resample(np.asarray(g.coords), STEP)
            if len(pts) < 2:
                continue
            segs = shapely.linestrings(np.stack([pts[:-1], pts[1:]], axis=1))
            idx, dist = tree.query_nearest(segs, return_distance=True, all_matches=False)
            seg_d = np.full(len(segs), np.inf)
            seg_d[idx[0]] = dist
            allowed_seg = seg_d - CLEARANCE
            allowed = np.minimum(np.concatenate([[np.inf], allowed_seg]), np.concatenate([allowed_seg, [np.inf]]))
            half = np.minimum(width / 2, allowed)
            ok = half >= MIN_HALF
            start = None
            for i in range(len(pts) + 1):
                good = i < len(pts) and ok[i]
                if good and start is None:
                    start = i
                elif not good and start is not None:
                    if i - start >= 2:
                        run = slice(start, i)
                        p, h = pts[run], half[run]
                        if float(np.hypot(*np.diff(p, axis=0).T).sum()) >= MIN_PIECE:
                            k = _simplify(p, h)
                            flags = np.full(len(k), (FLAG_BRIDGE if bridge else 0) | (FLAG_FORD if c["ford"] else 0), dtype=np.uint8)
                            if start == 0 and joined[0]:
                                flags[0] |= FLAG_JOINED
                            if i == len(pts) and joined[1]:
                                flags[-1] |= FLAG_JOINED
                            pieces.append((p[k], h[k], flags, surface, c["rank"]))
                            stats["kept_m"] += float(np.hypot(*np.diff(p, axis=0).T).sum())
                    if i < len(pts):
                        stats["cut"] += 1
                    start = None
    # Dropping a sliver can leave the one it joined loose, so until none go.
    slivers = 0
    while True:
        pieces, dropped = _drop_slivers(pieces)
        slivers += dropped
        if dropped == 0:
            break
    pieces.sort(key=lambda p: p[4])
    log(f"streets: {stats['ways']} ways, {len(pieces)} stretches kept, "
        f"{stats['kept_m'] / 1000:.0f} km, {stats['cut']} cuts at houses, {stats['links']} linking ways kept whole, "
        f"{stats['obstacle_m'] / 1000:.1f} km off roads, track and rivers, {stats['duplicate_m'] / 1000:.1f} km of duplicates, "
        f"{slivers} slivers dropped")
    return pieces


def _drop_slivers(pieces):
    lines = [LineString(p[0]) for p in pieces]
    tree = STRtree(lines)
    kept = []
    dropped = 0
    for k, (coords, half, flags, surface, rank) in enumerate(pieces):
        length = lines[k].length
        if length >= SLIVER_OPEN:
            kept.append(pieces[k])
            continue
        # Stored coordinates round to 0.1 m, which can bring a piece just
        # over `MIN_PIECE` under it.
        if length < MIN_PIECE + 0.3:
            dropped += 1
            continue
        loose = 0
        for e, v in ((coords[0], 0), (coords[-1], -1)):
            if flags[v] & FLAG_JOINED:
                continue
            pt = shapely.Point(e)
            # As the engine judges it (`planStreets`): the other's edge, at its
            # narrowest, with the width as stored (floored to 0.1 m).
            if not any(j != k and lines[j].distance(pt) < END_JOIN + float(np.floor(pieces[j][1].min() / pack.DM) * pack.DM) - 0.05 for j in tree.query(pt.buffer(END_JOIN + 10))):
                loose += 1
        if loose == 2 or (loose == 1 and length < SLIVER_DEAD_END):
            dropped += 1
            continue
        kept.append(pieces[k])
    return kept, dropped


def write_streets(pieces) -> None:
    coords = np.concatenate([p[0] for p in pieces]) if pieces else np.zeros((0, 2))
    half = np.concatenate([p[1] for p in pieces]) if pieces else np.zeros(0)
    vflags = np.concatenate([p[2] for p in pieces]) if pieces else np.zeros(0, dtype=np.uint8)
    offsets = np.zeros(len(pieces) + 1, dtype=np.int32)
    for i, p in enumerate(pieces):
        offsets[i + 1] = offsets[i] + len(p[0])
    # Floor, not round: rounding up could put an edge past the clearance.
    half_dm = np.clip(np.floor(half / pack.DM), 0, 255).astype(np.uint8)
    path = OUT / "streets.bin"
    pack.write(
        path,
        {
            "coords": (pack.quantise(coords), pack.DM),
            "offsets": (offsets, 1.0),
            # Byte columns last, so every int32 column stays 4-byte aligned.
            "half": (half_dm, pack.DM),
            "vflags": (vflags.astype(np.uint8), 1.0),
            "surface": (np.array([p[3] for p in pieces], dtype=np.uint8), 1.0),
            "klass": (np.array([p[4] for p in pieces], dtype=np.uint8), 1.0),
        },
        {
            "kind": "streets",
            "count": len(pieces),
            "classes": ORDER,
            "surfaces": ["asphalt", "cobbles", "gravel", "dirt", "footpath"],
            "clearance": CLEARANCE,
        },
    )
    log(f"  streets.bin: {len(pieces)} stretches, {len(coords)} vertices, "
        f"{path.stat().st_size / 1024:.0f} KB raw")


def run() -> None:
    import osm

    write_streets(build_streets(osm.fetch_streets()))
