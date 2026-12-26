#!/usr/bin/env python3
"""Main roads as road bodies, written to `roads.bin`.

Hairpins widen so two PostBuses pass (`_pass_needs`), as the real ones do. Roads keep their
width through villages: a house part closer than the verge and `CLEARANCE` is trimmed back.
Roundabouts are one-way rings the car routes drive through (`ring_hop` in `_routes`).
"""
from __future__ import annotations

import json
import math

import numpy as np
from PIL import Image
from shapely import STRtree
from shapely.geometry import LineString, Point

import pack
from common import HEIGHTMAP_SIZE, OUT, TILE_SIZE, ELEV_OFFSET, log
from vectors import ring_world

MAIN_CLASSES = ("primary", "secondary")
# Kept within this distance of the railway, in metres: the valley the line runs
# through, St. Moritz to Tirano, and not the roads over the Julier or to Livigno
# beyond it.
REACH = 2500.0
# Roads kept whole inside the box, wherever they leave the railway: the
# Bernina pass road, which swings 3 km east of the line at La Rosa, and its
# Italian continuation into Tirano.
WHOLE_REFS = {"29", "SS38 dir/A"}
# Pieces kept this far inside the world box edge, in metres.
EDGE_MARGIN = 150.0
# Full asphalt width when OSM gives none, in metres: a Swiss main road, and a
# one-way street of one lane.
NOMINAL = {"primary": 7.0, "secondary": 6.5}
ONE_LANE = 4.0
# Shoulder outside the asphalt on each side, in metres. Drawn as a gravel verge.
SHOULDER = 0.6
# Metres kept between a shoulder's outer edge and a building part.
CLEARANCE = 0.4
# OSM `junction` values that make a way part of a one-way ring.
RING_JUNCTIONS = ("roundabout", "circular")
# Least cosine between the road into a roundabout and the one a route leaves by.
RING_JOIN_COS = 0.0
VILLAGE_SHOULDER = 0.25
VILLAGE_CLEARANCE = 0.1
# A house is trimmed this much further back, for the simplified centre line (`POS_TOL`) and quantisation.
TRIM_SLACK = 0.2
# Most the centre line moves toward the freer side between houses, in metres.
MAX_SHIFT = 1.5
# Least asphalt half-width the cars drive on, in metres: a PostBus is 2.55 m
# wide and keeps 0.1 m from the edge at the least lane offset.
CAR_HALF = 2.8
# Lane offset from the centre line on a straight road, in metres, and the least.
LANE = 1.75
LANE_MIN = 1.4

BUS_LENGTH = 12.0
BUS_WIDTH = 2.55
BUS_WHEELBASE = 6.3
# Gap kept between two vehicles passing in a curve, in metres.
PASS_GAP = 0.3
# Tighter than this centre-line radius, in metres, a hairpin takes one vehicle at a time.
TWO_WAY_RADIUS = 12.0

# Resampling step, in metres.
STEP = 2.0
SMOOTH_WINDOW = 5
SMOOTH_PASSES = 3
# Height profile smoothing window, in metres.
PROFILE_WINDOW = 40.0
# Heights at a junction are pinned; the smoothed profile eases to them over this many metres.
PIN_EASE = 30.0
# Simplification tolerances: position, height, half-width and lane, in metres.
POS_TOL = 0.12
Y_TOL = 0.08
HALF_TOL = 0.1

FLAG_BRIDGE = 1
FLAG_TUNNEL = 2
FLAG_GALLERY = 4
FLAG_VILLAGE = 8
FLAG_ONEWAY = 16
FLAG_NARROW = 32
FLAG_PASSAGE = 64

# Guard rails: where the ground this far past the verge falls more than
# `GUARD_DROP` under the deck, or on the outside of a curve tighter than
# `GUARD_RADIUS`, in metres. Runs shorter than `GUARD_MIN` are dropped and gaps
# shorter than `GUARD_GAP` filled.
GUARD_REACH = 6.0
GUARD_DROP = 2.5
GUARD_RADIUS = 45.0
GUARD_MIN = 16.0
GUARD_GAP = 24.0
SIDE_GUARD_LEFT = 1
SIDE_GUARD_RIGHT = 2
SIDE_HILL_LEFT = 4

VILLAGE_PARTS = 5
VILLAGE_REACH = 70.0
# Mapped lamps further than this from a kept centre line are not ours, in metres.
LAMP_SNAP = 18.0
# Lamps placed where none are mapped: spacing along a village road, in metres.
LAMP_SPACING = 32.0
# A tunnel with more than this much ground over its middle is a tunnel; less,
# it is a gallery in the slope, in metres.
TUNNEL_COVER = 12.0
# Route ends at a junction are pulled back this far, so a car turning there
# stays clear of the road it meets, in metres.
JUNCTION_TRIM = 16.0
# A route goes on into the next piece at a junction only this straight (cosine of the turn).
JOIN_COS = 0.8
# Shortest route the cars drive, in metres.
MIN_ROUTE = 600.0

# The railway's bench, from its centre line: ballast foot, drain and the
# catenary masts, in metres. A road verge keeps `RAIL_MARGIN` more.
RAIL_BENCH = 2.8
RAIL_MARGIN = 1.2
# Where OSM puts the rail inside the asphalt, this far in from its edge, over
# at least `STREET_MIN` metres, the train runs in the street, in metres.
STREET_INSET = 1.0
STREET_MIN = 20.0
# Roads the line runs in over their whole shared length: the Italian main
# road into Tirano, where the train runs in the carriageway to the piazza of
# the Madonna di Tirano. On these the rail may lie up to `STREET_EDGE` past
# the asphalt edge and still be in the street.
STREET_REFS = {"SS38 dir/A"}
STREET_EDGE = 1.5
# A road crossing the rail at more than this angle, in degrees, is a level
# crossing, and it keeps its line within `CROSSING_REACH` metres of the rail.
CROSSING_ANGLE = 20.0
CROSSING_REACH = 25.0
# Rail and road this far apart in height, where either is on a bridge, pass
# over or under each other, in metres.
RAIL_CLEAR_Y = 5.0
# Eased length of the move off the rail bench, in metres; chain ends stay put
# over the first and last `END_HOLD` metres so junctions still meet.
RAIL_EASE = 30.0
END_HOLD = 20.0
FLAG_STREET = 128
# A bank between a road and a railway at different heights: none under
# `BANK_FREE` metres of difference, then this rise per metre across, and at
# most `BANK_MOST` metres more room.
BANK_FREE = 2.0
BANK_SLOPE = 1.5
BANK_MOST = 10.0

# Road profile: most grade, and most change of grade per metre (4 % per 10 m
# is a vertical curve of 250 m radius; 3 % per 10 m in the villages).
GRADE_MAX = 0.12
BEND_MAX = 0.004
VILLAGE_BEND_MAX = 0.003
BEND_ROUNDS = 6000


class Ground:
    """The drawn ground before stamping, sampled bilinearly; the smoothing hides the difference from triangles."""

    def __init__(self):
        meta = json.loads((OUT / "heightmap.json").read_text())
        enc = meta["encoding"]
        grid = np.zeros((HEIGHTMAP_SIZE, HEIGHTMAP_SIZE), dtype=np.float32)
        tiles = HEIGHTMAP_SIZE // TILE_SIZE
        for r in range(tiles):
            for c in range(tiles):
                img = np.asarray(Image.open(OUT / "heightmap" / "tiles" / f"r{r}c{c}.png")).astype(np.float32)
                grid[r * TILE_SIZE:(r + 1) * TILE_SIZE, c * TILE_SIZE:(c + 1) * TILE_SIZE] = img / enc["scale"] - enc["offset"]
        self.grid = grid - ELEV_OFFSET
        self.mpp = meta["metresPerPixel"]
        self.half = HEIGHTMAP_SIZE * self.mpp / 2
        index = json.loads((OUT / "detail" / "index.json").read_text())
        self.dtp = index["tilePixels"]
        self.dpp = index["perPixel"]
        self.dsamples = index["samples"]
        self.dgrid = index["grid"]
        denc = index["encoding"]
        self.relief: dict[tuple[int, int], np.ndarray] = {}
        for r, c in index["tiles"]:
            img = np.asarray(Image.open(OUT / "detail" / f"r{r}c{c}.png")).astype(np.float32)
            self.relief[(r, c)] = (img - denc["offset"]) / denc["scale"]

    def _coarse(self, x: np.ndarray, z: np.ndarray) -> np.ndarray:
        n = HEIGHTMAP_SIZE
        px = np.clip((x + self.half) / self.mpp - 0.5, 0, n - 1.001)
        pz = np.clip((z + self.half) / self.mpp - 0.5, 0, n - 1.001)
        i = np.floor(px).astype(int)
        j = np.floor(pz).astype(int)
        fx = px - i
        fz = pz - j
        g = self.grid
        top = g[j, i] * (1 - fx) + g[j, i + 1] * fx
        bot = g[j + 1, i] * (1 - fx) + g[j + 1, i + 1] * fx
        return top * (1 - fz) + bot * fz

    def _relief(self, x: np.ndarray, z: np.ndarray) -> np.ndarray:
        out = np.zeros(len(x), dtype=np.float64)
        px = (x + self.half) / self.mpp - 0.5
        pz = (z + self.half) / self.mpp - 0.5
        tc = np.floor(px / self.dtp).astype(int)
        tr = np.floor(pz / self.dtp).astype(int)
        for k in range(len(x)):
            tile = self.relief.get((int(tr[k]), int(tc[k])))
            if tile is None:
                continue
            u = (px[k] - tc[k] * self.dtp) * self.dpp
            v = (pz[k] - tr[k] * self.dtp) * self.dpp
            a = min(max(int(u), 0), self.dsamples - 2)
            b = min(max(int(v), 0), self.dsamples - 2)
            fu = u - a
            fv = v - b
            out[k] = (tile[b, a] * (1 - fu) + tile[b, a + 1] * fu) * (1 - fv) + (tile[b + 1, a] * (1 - fu) + tile[b + 1, a + 1] * fu) * fv
        return out

    def __call__(self, x: np.ndarray, z: np.ndarray) -> np.ndarray:
        x = np.asarray(x, dtype=np.float64)
        z = np.asarray(z, dtype=np.float64)
        return self._coarse(x, z) + self._relief(x, z)


def _track_line() -> LineString:
    _, arrays = pack.read(OUT / "track.bin")
    pts = arrays["points"].astype(np.float64) * pack.DM
    return LineString(pts[:, [0, 2]])


class Rail:

    def __init__(self):
        header, arrays = pack.read(OUT / "track.bin")
        scale = {e["name"]: e["scale"] for e in header["arrays"]}
        pts = arrays["points"].astype(np.float64) * scale["points"]
        s = arrays["distances"].astype(np.float64) * scale["distances"]
        tunnel = np.zeros(len(s), dtype=bool)
        bridge = np.zeros(len(s), dtype=bool)
        for span in header.get("tunnels", []):
            tunnel |= (s >= span["start"]) & (s <= span["end"])
        for span in header.get("bridges", []):
            bridge |= (s >= span["start"]) & (s <= span["end"])
        keep = ~tunnel[:-1] & ~tunnel[1:]
        self.a = pts[:-1][keep]
        self.b = pts[1:][keep]
        self.bridge = (bridge[:-1] | bridge[1:])[keep]
        import shapely
        self.tree = STRtree(shapely.linestrings(np.stack([self.a[:, [0, 2]], self.b[:, [0, 2]]], axis=1)))

    def nearest(self, pts: np.ndarray):
        import shapely
        idx = self.tree.query_nearest(shapely.points(pts), all_matches=False)
        seg = np.empty(len(pts), dtype=int)
        seg[idx[0]] = idx[1]
        a = self.a[seg]
        b = self.b[seg]
        ab = b[:, [0, 2]] - a[:, [0, 2]]
        L2 = np.maximum((ab ** 2).sum(axis=1), 1e-9)
        t = np.clip(((pts - a[:, [0, 2]]) * ab).sum(axis=1) / L2, 0, 1)
        foot = a[:, [0, 2]] + ab * t[:, None]
        d = np.hypot(*(pts - foot).T)
        tangent = ab / np.sqrt(L2)[:, None]
        y = a[:, 1] + (b[:, 1] - a[:, 1]) * t
        return d, foot, tangent, y, self.bridge[seg]


def _dilate(mask: np.ndarray, along: np.ndarray, reach: float) -> np.ndarray:
    out = mask.copy()
    for i in np.nonzero(mask)[0]:
        out |= np.abs(along - along[i]) <= reach
    return out


def _runs_at_least(mask: np.ndarray, along: np.ndarray, length: float) -> np.ndarray:
    out = mask.copy()
    n = len(mask)
    i = 0
    while i < n:
        if not mask[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and mask[j + 1]:
            j += 1
        if along[j] - along[i] < length:
            out[i:j + 1] = False
        i = j + 1
    return out


def _clear_rail(pts, edge, flags, ground, street_ref, rail: Rail, hold_head: bool, hold_tail: bool):
    """`edge` is the asphalt half-width plus the verge per vertex, in metres. Returns the new points and the street-running mask."""
    n = len(pts)
    hidden = (flags & (FLAG_TUNNEL | FLAG_PASSAGE)) != 0
    street = np.zeros(n, dtype=bool)
    for _ in range(3):
        seg = np.hypot(*np.diff(pts, axis=0).T)
        along = np.concatenate([[0.0], np.cumsum(seg)])
        d, foot, tangent, rail_y, rail_bridge = rail.nearest(pts)
        heading = np.gradient(pts, axis=0)
        heading /= np.maximum(np.hypot(*heading.T), 1e-9)[:, None]
        cos = np.abs((heading * tangent).sum(axis=1))
        parallel = cos > math.cos(math.radians(CROSSING_ANGLE))
        rise = np.abs(ground(pts[:, 0], pts[:, 1]) - rail_y)
        apart = (rail_bridge | ((flags & FLAG_BRIDGE) != 0)) & (rise > RAIL_CLEAR_Y)
        need = edge + RAIL_BENCH + RAIL_MARGIN + np.minimum(np.maximum(rise - BANK_FREE, 0.0) / BANK_SLOPE, BANK_MOST)
        if not street.any():
            inside = parallel & (d < edge - STREET_INSET) & ~hidden
            inside |= parallel & street_ref & (d < edge + STREET_EDGE) & ~hidden
            street = _dilate(_runs_at_least(inside, along, STREET_MIN), along, 10.0)
        crossing = _dilate(~parallel & (d < need) & ~apart & ~hidden, along, CROSSING_REACH)
        short = np.where((d < need) & ~street & ~crossing & ~apart & ~hidden, need - d, 0.0)
        if not short.any():
            break
        normal = np.stack([-heading[:, 1], heading[:, 0]], axis=1)
        side = np.sign(((pts - foot) * normal).sum(axis=1))
        # On the rail itself the side is the one the road keeps nearby.
        side = np.where(side == 0, np.sign(_running(side, 15, np.mean)), side)
        side = np.where(side == 0, 1.0, side)
        shift = short * side
        win = int(round(RAIL_EASE / STEP)) * 2 + 1
        big = _running(np.abs(shift), win, np.max) * np.sign(_running(shift, win, np.mean))
        eased = _running(big, win, np.mean)
        hold = np.ones(n)
        if hold_head:
            hold = np.minimum(hold, np.clip(along / END_HOLD, 0, 1))
        if hold_tail:
            hold = np.minimum(hold, np.clip((along[-1] - along) / END_HOLD, 0, 1))
        pts = pts + normal * (eased * hold)[:, None]
    return pts, street


def is_main(tags: dict) -> bool:
    return tags.get("highway") in MAIN_CLASSES and tags.get("area") != "yes"


def main_way_ids(raw: dict) -> set[int]:
    """OSM ids of the ways drawn here, so `streets.py` leaves them out."""
    track = _track_line()
    zone = track.buffer(REACH, quad_segs=4)
    out = set()
    for e in raw["elements"]:
        if e.get("type") != "way" or "geometry" not in e or not is_main(e.get("tags", {})):
            continue
        ring = ring_world(e["geometry"])
        if ring is None or len(ring) < 2:
            continue
        if e.get("tags", {}).get("ref", "") in WHOLE_REFS or LineString(ring).intersects(zone):
            out.add(int(e["id"]))
    return out


def _width(tags: dict) -> float:
    raw = tags.get("width", "")
    try:
        w = float(raw.replace("m", "").strip())
        if 3.0 <= w <= 14.0:
            return w
    except ValueError:
        pass
    if tags.get("oneway") in ("yes", "-1") and tags.get("lanes", "1") == "1":
        return ONE_LANE
    return NOMINAL[tags["highway"]]


def _kind_flags(tags: dict) -> int:
    f = 0
    if tags.get("bridge") not in (None, "no"):
        f |= FLAG_BRIDGE
    tunnel = tags.get("tunnel")
    if tunnel == "building_passage":
        f |= FLAG_PASSAGE
    elif tunnel == "avalanche_protector" or tags.get("covered") == "yes":
        f |= FLAG_GALLERY
    elif tunnel not in (None, "no"):
        f |= FLAG_TUNNEL
    if tags.get("oneway") in ("yes", "-1"):
        f |= FLAG_ONEWAY
    return f


def _key(p) -> tuple[int, int]:
    return (int(round(p[0] * 20)), int(round(p[1] * 20)))


def _rings(ways: list[dict]) -> list[tuple[float, float, float]]:
    """Groups the roundabout ways that share a node into rings, sets each way's
    `ring` index, and returns each ring's centre x, z and centre-line radius, in metres."""
    members = [i for i, w in enumerate(ways) if w["junction"] in RING_JUNCTIONS]
    parent = {i: i for i in members}

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    owner: dict[tuple[int, int], int] = {}
    for i in members:
        for q in ways[i]["coords"]:
            k = _key(q)
            if k in owner:
                parent[root(i)] = root(owner[k])
            else:
                owner[k] = i
    groups: dict[int, list[int]] = {}
    for i in members:
        groups.setdefault(root(i), []).append(i)
    rings = []
    for group in groups.values():
        pts = np.concatenate([ways[i]["coords"] for i in group])
        centre = pts.mean(axis=0)
        radius = float(np.hypot(*(pts - centre).T).mean())
        for i in group:
            ways[i]["ring"] = len(rings)
        rings.append((float(centre[0]), float(centre[1]), radius))
    return rings


def _narrow_runs(pts, half, narrow, tight, along) -> list[dict]:
    """Each single-lane run as its middle x, z, length and least half-width in
    metres, and why: `hairpin` for a bend too tight for two vehicles, `width` for
    an asphalt too narrow for two lanes."""
    out = []
    n = len(narrow)
    i = 0
    while i < n:
        if not narrow[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and narrow[j + 1]:
            j += 1
        m = (i + j) // 2
        out.append({
            "x": round(float(pts[m][0]), 1), "z": round(float(pts[m][1]), 1),
            "length": round(float(along[j] - along[i]) + STEP, 1),
            "half": round(float(half[i:j + 1].min()), 2),
            "cause": "hairpin" if tight[i:j + 1].any() else "width",
        })
        i = j + 1
    return out


def _chains(ways: list[dict]):
    """Returns chains of (coords, flags, width, class, ids) pieces oriented head to tail, and each node key's degree."""
    count: dict[tuple[int, int], int] = {}
    for w in ways:
        for p in w["coords"]:
            k = _key(p)
            count[k] = count.get(k, 0) + 1
    pieces = []
    for w in ways:
        c = w["coords"]
        start = 0
        for i in range(1, len(c)):
            if i == len(c) - 1 or count[_key(c[i])] > 1:
                pieces.append({**w, "coords": c[start:i + 1]})
                start = i
    degree: dict[tuple[int, int], int] = {}
    ends: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for n, p in enumerate(pieces):
        for side, pt in ((0, p["coords"][0]), (1, p["coords"][-1])):
            k = _key(pt)
            degree[k] = degree.get(k, 0) + 1
            ends.setdefault(k, []).append((n, side))
    used = [False] * len(pieces)
    chains = []

    def walk(n: int, side: int) -> list:
        out = []
        while True:
            used[n] = True
            p = pieces[n]
            coords = p["coords"] if side == 0 else p["coords"][::-1]
            out.append({**p, "coords": coords, "reversed": side == 1})
            k = _key(coords[-1])
            if degree[k] != 2:
                return out
            nxt = [(m, s) for m, s in ends[k] if not used[m]]
            if not nxt:
                return out
            n, side = nxt[0]

    for n, p in enumerate(pieces):
        if used[n]:
            continue
        k0 = _key(p["coords"][0])
        k1 = _key(p["coords"][-1])
        if degree[k0] != 2:
            chains.append(walk(n, 0))
        elif degree[k1] != 2:
            chains.append(walk(n, 1))
    for n in range(len(pieces)):
        if not used[n]:
            chains.append(walk(n, 0))
    return chains, degree


def _resample(coords: np.ndarray, attrs: np.ndarray, step: float):
    seg = np.diff(coords, axis=0)
    lengths = np.hypot(seg[:, 0], seg[:, 1])
    keep = lengths > 1e-6
    total = float(lengths.sum())
    n = max(1, int(np.ceil(total / step)))
    at = np.linspace(0.0, total, n + 1)
    cum = np.concatenate([[0.0], np.cumsum(lengths)])
    x = np.interp(at, cum, coords[:, 0])
    z = np.interp(at, cum, coords[:, 1])
    seg_of = np.clip(np.searchsorted(cum, at, side="right") - 1, 0, len(lengths) - 1)
    if not keep.all():
        seg_of = np.clip(seg_of, 0, len(lengths) - 1)
    return np.stack([x, z], axis=1), attrs[seg_of]


def _smooth_line(pts: np.ndarray, passes: int, window: int) -> np.ndarray:
    out = pts.copy()
    h = window // 2
    n = len(out)
    if n <= 2 * h + 1:
        return out
    kernel = np.ones(window) / window
    for _ in range(passes):
        padded = np.concatenate([2 * out[:1] - out[h:0:-1], out, 2 * out[-1:] - out[-2:-h - 2:-1]])
        sx = np.convolve(padded[:, 0], kernel, mode="valid")
        sz = np.convolve(padded[:, 1], kernel, mode="valid")
        sm = np.stack([sx, sz], axis=1)
        # Ends held, and eased in over the window, so a junction stays put.
        w = np.minimum(1.0, np.minimum(np.arange(n), np.arange(n)[::-1]) / max(h, 1))[:, None]
        out = out * (1 - w) + sm * w
    return out


def _curvature(pts: np.ndarray) -> np.ndarray:
    """Signed curvature per vertex, 1/m, from the heading change over ±3 samples."""
    n = len(pts)
    d = np.gradient(pts, axis=0)
    heading = np.unwrap(np.arctan2(d[:, 1], d[:, 0]))
    k = 3
    out = np.zeros(n)
    for i in range(n):
        a = max(0, i - k)
        b = min(n - 1, i + k)
        if b == a:
            continue
        seg = np.hypot(*np.diff(pts[a:b + 1], axis=0).T).sum()
        out[i] = (heading[b] - heading[a]) / max(seg, 1e-6)
    return out


def _pass_needs(radius: float) -> tuple[float, float]:
    """Least lane offset and asphalt half-width, in metres, for two PostBuses to pass on a curve of this radius."""
    half_l = BUS_LENGTH / 2
    half_w = BUS_WIDTH / 2
    half_b = BUS_WHEELBASE / 2
    o = LANE
    while o < radius - half_b - 0.5:
        ri = radius - o
        ro = radius + o
        ci = math.sqrt(max(ri * ri - half_b * half_b, 0.0))
        co = math.sqrt(max(ro * ro - half_b * half_b, 0.0))
        inner_far = math.hypot(ci + half_w, half_l)
        outer_near = co - half_w
        if inner_far + PASS_GAP <= outer_near:
            inner_near = ci - half_w
            outer_far = math.hypot(co + half_w, half_l)
            half = max(radius - inner_near, outer_far - radius) + 0.1
            return o, half
        o += 0.05
    return math.inf, math.inf


def _single_needs(radius: float) -> float:
    """Asphalt half-width one PostBus needs driving the centre line of a curve of this radius, in metres."""
    half_l = BUS_LENGTH / 2
    half_w = BUS_WIDTH / 2
    half_b = BUS_WHEELBASE / 2
    c = math.sqrt(max(radius * radius - half_b * half_b, 0.0))
    return max(radius - (c - half_w), math.hypot(c + half_w, half_l) - radius) + 0.1


def _running(values: np.ndarray, window: int, fn) -> np.ndarray:
    h = window // 2
    return np.array([fn(values[max(0, i - h):i + h + 1]) for i in range(len(values))])


def _smooth_profile(y: np.ndarray, along: np.ndarray, window: float) -> np.ndarray:
    n = len(y)
    if n < 3:
        return y.copy()
    step = max((along[-1] - along[0]) / (n - 1), 1e-6)
    h = max(1, min(int(round(window / 2 / step)), n - 1))
    # Mirrored through the end values, so a steady grade runs on past the end.
    padded = np.concatenate([2 * y[0] - y[h:0:-1], y, 2 * y[-1] - y[-2:-h - 2:-1]])
    c = np.concatenate([[0.0], np.cumsum(padded)])
    return (c[2 * h + 1:] - c[:-2 * h - 1]) / (2 * h + 1)


def _straight_runs(y: np.ndarray, mask: np.ndarray, along: np.ndarray) -> np.ndarray:
    out = y.copy()
    n = len(y)
    i = 0
    while i < n:
        if not mask[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and mask[j + 1]:
            j += 1
        a = max(i - 1, 0)
        b = min(j + 1, n - 1)
        if b > a:
            t = (along[i:j + 1] - along[a]) / max(along[b] - along[a], 1e-6)
            out[i:j + 1] = y[a] + (y[b] - y[a]) * t
        i = j + 1
    return out


def _limit_profile(y: np.ndarray, along: np.ndarray, bend: np.ndarray, hold: list[int]) -> np.ndarray:
    """Alternating projections onto each vertex's grade and bend limits; `hold` vertices never move."""
    y = y.astype(np.float64).copy()
    n = len(y)
    if n < 3:
        return y
    h = np.maximum(np.diff(along), 1e-3)
    free = np.ones(n, dtype=bool)
    free[hold] = False
    inner = np.arange(1, n - 1)
    most = bend[inner] * (h[:-1] + h[1:]) / 2
    lim = GRADE_MAX * h
    for _ in range(BEND_ROUNDS):
        worst = 0.0
        for parity in (0, 1):
            k = inner[parity::2]
            k = k[free[k]]
            if len(k) == 0:
                continue
            change = (y[k + 1] - y[k]) / h[k] - (y[k] - y[k - 1]) / h[k - 1]
            e = change - np.clip(change, -most[k - 1], most[k - 1])
            y[k] += e / (1 / h[k] + 1 / h[k - 1])
            worst = max(worst, float(np.abs(e).max()))
        for parity in (0, 1):
            k = np.arange(parity, n - 1, 2)
            dy = y[k + 1] - y[k]
            e = dy - np.clip(dy, -lim[k], lim[k])
            a = free[k].astype(float)
            b = free[k + 1].astype(float)
            share = np.maximum(a + b, 1e-9)
            y[k] += e * a / share * (a + b > 0)
            y[k + 1] -= e * b / share * (a + b > 0)
            worst = max(worst, float(np.abs(e).max()) if len(e) else 0.0)
        if worst < 1e-4:
            break
    return y


def _simplify(pts, y, half, lane, flags) -> list[int]:
    keep = [0]
    a = 0
    n = len(pts)
    while a < n - 1:
        b = a + 1
        while b + 1 < n:
            c = b + 1
            if flags[c - 1] != flags[a]:
                break
            d = pts[c] - pts[a]
            L = float(np.hypot(*d)) or 1e-9
            mid = pts[a + 1:c]
            t = ((mid - pts[a]) @ d) / (L * L)
            off = np.abs((mid[:, 0] - pts[a][0]) * d[1] - (mid[:, 1] - pts[a][1]) * d[0]) / L
            ey = np.abs(y[a] + (y[c] - y[a]) * t - y[a + 1:c])
            eh = np.abs(half[a] + (half[c] - half[a]) * t - half[a + 1:c])
            el = np.abs(lane[a] + (lane[c] - lane[a]) * t - lane[a + 1:c])
            over = half[a] + (half[c] - half[a]) * t - half[a + 1:c]
            if off.max() > POS_TOL or ey.max() > Y_TOL or eh.max() > HALF_TOL or el.max() > HALF_TOL or over.max() > 1e-3:
                break
            b = c
        keep.append(b)
        a = b
    return keep


def _parts():
    from streets import _parts as parts
    return parts()


def build(raw: dict, raw_lamps: dict):
    track = _track_line()
    rail = Rail()
    zone = track.buffer(REACH, quad_segs=4)
    parts = _parts()
    tree = STRtree(parts)
    centres = np.array([[p.centroid.x, p.centroid.y] for p in parts])
    centre_tree = STRtree([Point(c) for c in centres])
    ground = Ground()
    h = ground.half - EDGE_MARGIN

    ways = []
    for e in raw["elements"]:
        if e.get("type") != "way" or "geometry" not in e:
            continue
        tags = e.get("tags", {})
        if not is_main(tags):
            continue
        ring = ring_world(e["geometry"])
        if ring is None or len(ring) < 2:
            continue
        whole = tags.get("ref", "") in WHOLE_REFS
        if not whole and not LineString(ring).intersects(zone):
            continue
        if tags.get("oneway") == "-1":
            ring = ring[::-1]
        ways.append({
            "coords": ring,
            "flags": _kind_flags(tags),
            "width": _width(tags),
            "klass": MAIN_CLASSES.index(tags["highway"]),
            "whole": 1 if whole else 0,
            "id": int(e["id"]),
            "ref": tags.get("ref", ""),
            "ring": -1,
            "junction": tags.get("junction", ""),
        })
    rings = _rings(ways)
    chains, degree = _chains(ways)
    log(f"roads: {len(ways)} OSM ways in {len(chains)} chains")

    stretches = []
    trims: dict[int, object] = {}
    stats = {"narrow_m": 0.0, "house_pinch_m": 0.0, "crowded_m": 0.0, "tunnel": 0, "gallery": 0, "widened_m": 0.0, "street_m": 0.0}
    narrows: list[dict] = []
    for chain in chains:
        coords = np.concatenate([p["coords"] if i == 0 else p["coords"][1:] for i, p in enumerate(chain)])
        seg_attrs = []
        for p in chain:
            street_ref = 1 if p["ref"] in STREET_REFS else 0
            seg_attrs += [(p["flags"], p["width"], p["klass"], p["whole"], street_ref, p["ring"])] * (len(p["coords"]) - 1)
        seg_attrs = np.array(seg_attrs, dtype=np.float64)
        head_junction = degree[_key(coords[0])] > 1
        tail_junction = degree[_key(coords[-1])] > 1
        if len(coords) < 2:
            continue
        pts, attrs = _resample(coords, seg_attrs, STEP)
        if len(pts) < 3:
            continue
        pts = _smooth_line(pts, SMOOTH_PASSES, SMOOTH_WINDOW)
        flags = attrs[:, 0].astype(np.int32)
        width = attrs[:, 1]
        ring_of = attrs[:, 5].astype(np.int32)
        ring = ring_of >= 0
        # A roundabout is one way whether or not OSM says so.
        flags = np.where(ring, flags | FLAG_ONEWAY, flags)
        klass = int(np.bincount(attrs[:, 2].astype(int)).argmax())
        seg = np.hypot(*np.diff(pts, axis=0).T)
        along = np.concatenate([[0.0], np.cumsum(seg)])

        inside = (np.abs(pts[:, 0]) < h) & (np.abs(pts[:, 1]) < h)
        inside &= _within(zone, pts) | (attrs[:, 3] > 0)

        y_ground = ground(pts[:, 0], pts[:, 1])
        _tunnels_to_galleries(pts, flags, y_ground, ground, stats)

        k = np.abs(_curvature(pts))
        radius = np.where(k > 1e-6, 1.0 / np.maximum(k, 1e-6), np.inf)
        lane = np.full(len(pts), LANE)
        half = width / 2.0
        oneway = (flags & FLAG_ONEWAY) != 0
        for i in range(len(pts)):
            if oneway[i] or not np.isfinite(radius[i]) or radius[i] > 150:
                continue
            o, need = _pass_needs(float(radius[i])) if radius[i] >= TWO_WAY_RADIUS else (math.inf, math.inf)
            if np.isfinite(o):
                lane[i] = max(lane[i], o)
                half[i] = max(half[i], need)
            else:
                lane[i] = np.nan
                half[i] = max(half[i], _single_needs(float(radius[i])))
        win = int(round(24 / STEP)) * 2 + 1
        too_tight = _running(np.isnan(lane).astype(float), win, np.max) > 0
        lane = np.where(np.isnan(lane), LANE, lane)
        lane = _running(_running(lane, win, np.max), win, np.mean)
        half = _running(_running(half, win, np.max), win, np.mean)
        lane[oneway] = 0.0
        stats["widened_m"] += float(seg[(half[:-1] > width[:-1] / 2 + 0.2)].sum()) if len(seg) else 0.0

        import shapely
        near = centre_tree.query(shapely.points(pts), predicate="dwithin", distance=VILLAGE_REACH)
        counts = np.bincount(near[0], minlength=len(pts))
        village = counts >= VILLAGE_PARTS
        flags = np.where(village, flags | FLAG_VILLAGE, flags)
        shoulder = np.where(village, VILLAGE_SHOULDER, SHOULDER)
        clearance = np.where(village, VILLAGE_CLEARANCE, CLEARANCE)
        # A covered road with a house over it runs through that house, not a gallery.
        flags = _covered_by_houses(pts, flags, tree, half)
        passage = (flags & FLAG_PASSAGE) != 0

        pts = _shift_from_houses(pts, parts, tree, half + shoulder + clearance, passage)
        pts, street = _clear_rail(pts, half + shoulder, flags, ground, attrs[:, 4] > 0, rail, head_junction, tail_junction)
        flags = np.where(street, flags | FLAG_STREET, flags)
        stats["street_m"] += float(STEP * np.count_nonzero(street))
        seg = np.hypot(*np.diff(pts, axis=0).T)
        along = np.concatenate([[0.0], np.cumsum(seg)])

        lines = shapely.linestrings(np.stack([pts[:-1], pts[1:]], axis=1))
        idx, dist = tree.query_nearest(lines, return_distance=True, all_matches=False)
        seg_d = np.full(len(lines), np.inf)
        seg_d[idx[0]] = dist
        vd = np.minimum(np.concatenate([[np.inf], seg_d]), np.concatenate([seg_d, [np.inf]]))
        allowed = np.where(passage, np.inf, vd - clearance - shoulder)
        # The road keeps its width and the house steps back, so no house makes a single-lane pinch.
        crowded = inside & (allowed < half + TRIM_SLACK)
        would_pinch = crowded & ~oneway & ~too_tight & (half >= CAR_HALF) & (np.maximum(allowed, 0) < CAR_HALF)
        stats["house_pinch_m"] += float(STEP * np.count_nonzero(would_pinch))
        stats["crowded_m"] += float(STEP * np.count_nonzero(crowded))
        for i in np.nonzero(crowded)[0]:
            reach = half[i] + shoulder[i] + clearance[i] + TRIM_SLACK
            a = max(i - 1, 0)
            b = min(i + 1, len(pts) - 1)
            piece = LineString(pts[a:b + 1])
            for j in tree.query(piece.buffer(reach)):
                trims[int(j)] = _trim_part(parts[int(j)], trims.get(int(j)), piece, reach)
        too_tight &= ~ring
        thin = (half < CAR_HALF) & ~ring
        narrow = thin | too_tight
        lane_ok = np.minimum(lane, np.maximum(half - BUS_WIDTH / 2 - 0.1, 0))
        narrow |= (lane_ok < LANE_MIN) & ~oneway
        lane = np.where(oneway | narrow, 0.0, np.maximum(lane_ok, 0.0))
        flags = np.where(narrow, flags | FLAG_NARROW, flags)
        stats["narrow_m"] += float(STEP * np.count_nonzero(narrow & inside))
        narrows += _narrow_runs(pts, half, narrow & inside & ~oneway, too_tight, along)
        drawn = inside

        y_ground = ground(pts[:, 0], pts[:, 1])
        y = _smooth_profile(y_ground, along, PROFILE_WINDOW)
        y = _straight_runs(y, (flags & (FLAG_BRIDGE | FLAG_TUNNEL)) != 0, along)
        y = _smooth_profile(y, along, 12.0)
        bend = np.where(village, VILLAGE_BEND_MAX, BEND_MAX)
        y = _limit_profile(y, along, bend, [])
        sides = _guard_sides(pts, y, half + shoulder, flags, radius, ground, along, ring)
        stretches.append({
            "pts": pts, "y": y, "half": half, "lane": lane, "flags": flags, "klass": klass, "sides": sides,
            "drawn": drawn, "along": along, "bend": bend, "ring": ring_of,
            "head_junction": head_junction, "tail_junction": tail_junction,
            "ids": sorted({p["id"] for p in chain}),
        })

    _pin_junctions(stretches, ground)
    for s in stretches:
        s["y"] = _limit_profile(s["y"], s["along"], s["bend"], [0, len(s["y"]) - 1])

    pieces = []
    for si, s in enumerate(stretches):
        drawn = s["drawn"]
        n = len(drawn)
        i = 0
        while i < n:
            if not drawn[i]:
                i += 1
                continue
            j = i
            while j + 1 < n and drawn[j + 1]:
                j += 1
            if j - i >= 2:
                sl = slice(i, j + 1)
                pts, y, half, lane, flags = s["pts"][sl], s["y"][sl], s["half"][sl], s["lane"][sl], s["flags"][sl]
                sides = s["sides"][sl]
                keep = _simplify(pts, y, half, lane, flags | (sides.astype(np.int64) << 8))
                on_ring = s["ring"][sl]
                pieces.append({
                    "pts": pts[keep], "y": y[keep], "half": half[keep], "lane": lane[keep], "flags": flags[keep],
                    "sides": sides[keep],
                    "ring": int(np.bincount(on_ring + 1).argmax()) - 1,
                    "klass": s["klass"], "stretch": si,
                    "head_open": i > 0 or not s["head_junction"], "tail_open": j < n - 1 or not s["tail_junction"],
                })
            i = j + 1

    routes = _routes(pieces)
    trimmed = _trim_rows(trims)
    through = sum(1 for r in routes for m, _ in r["parts"] if pieces[m]["ring"] >= 0)
    lamps = _lamps(pieces, raw_lamps, tree, rail)
    km = sum(float(np.hypot(*np.diff(p["pts"], axis=0).T).sum()) for p in pieces) / 1000
    log(f"roads: {len(pieces)} pieces, {km:.1f} km, {len(routes)} car routes "
        f"({sum(r['length'] for r in routes) / 1000:.1f} km), {len(lamps)} lamps; "
        f"widened {stats['widened_m']:.0f} m for hairpins, "
        f"{stats['narrow_m']:.0f} m single-lane in {len(narrows)} runs ({stats['house_pinch_m']:.0f} m houses would have pinched, "
        f"{stats['crowded_m']:.0f} m with houses trimmed back), {len(rings)} roundabouts ({through} ring pieces on routes), "
        f"{stats['gallery']} tunnels read as galleries, {stats['tunnel']} kept as tunnels, "
        f"{stats['street_m']:.0f} m with the train in the street")
    log(f"roads: {len(trimmed)} house parts trimmed back from the road")
    return pieces, routes, lamps, trimmed, rings, narrows


def _trim_part(poly, current, road: LineString, reach: float):
    from shapely.geometry import Polygon
    poly = current if current is not None else poly
    if poly is None or poly.distance(road) >= reach:
        return poly
    c = np.array(poly.exterior.coords)[:4]
    centre = c.mean(axis=0)
    u = c[1] - c[0]
    v = c[3] - c[0]
    near = np.array(road.interpolate(road.project(Point(centre))).coords[0])
    to_road = near - centre
    best = None
    for axis, other in ((u, v), (v, u)):
        L = float(np.hypot(*axis))
        if L < 1e-6:
            continue
        a = axis / L
        side = 1.0 if float(a @ to_road) > 0 else -1.0
        score = abs(float(a @ to_road)) / (np.hypot(*to_road) or 1)
        if best is None or score > best[0]:
            best = (score, a, L, side, other)
    _, a, L, side, other = best
    lo, hi = 0.0, L
    for _ in range(24):
        t = (lo + hi) / 2
        new = _rect(centre - a * side * t / 2, a, L - t, other)
        if new.distance(road) >= reach:
            hi = t
        else:
            lo = t
    if L - hi < 2.0:
        return None
    return _rect(centre - a * side * hi / 2, a, L - hi, other)


def _rect(centre, a, length, other):
    from shapely.geometry import Polygon
    half_a = a * length / 2
    half_b = other / 2
    return Polygon([centre - half_a - half_b, centre + half_a - half_b, centre + half_a + half_b, centre - half_a + half_b])


def _trim_rows(trims: dict) -> np.ndarray:
    header, arrays = pack.read(OUT / "buildings.bin")
    scale = {e["name"]: e["scale"] for e in header["arrays"]}
    angle = arrays["angle"].astype(np.float64) * scale["angle"]
    rows = []
    for j, poly in sorted(trims.items()):
        if poly is None:
            rows.append((j, 0.0, 0.0, 0.0, 0.0))
            continue
        c = np.array(poly.exterior.coords)[:4]
        centre = c.mean(axis=0)
        ux, uz = math.cos(angle[j]), math.sin(angle[j])
        w = max(abs((c[k] - centre) @ np.array([ux, uz])) for k in range(4)) * 2
        d = max(abs((c[k] - centre) @ np.array([-uz, ux])) for k in range(4)) * 2
        rows.append((j, centre[0], centre[1], w, d))
    return np.array(rows, dtype=np.float64).reshape(-1, 5)


def _within(zone, pts: np.ndarray) -> np.ndarray:
    import shapely
    return shapely.contains_xy(zone, pts[:, 0], pts[:, 1])


def _guard_sides(pts, y, edge, flags, radius, ground, along, ring) -> np.ndarray:
    n = len(pts)
    d = np.gradient(pts, axis=0)
    d /= np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)[:, None]
    left = np.stack([d[:, 1], -d[:, 0]], axis=1)
    reach = (edge + GUARD_REACH)[:, None]
    gl = ground(*(pts + left * reach).T)
    gr = ground(*(pts - left * reach).T)
    want_l = y - gl > GUARD_DROP
    want_r = y - gr > GUARD_DROP
    turn = np.gradient(d, axis=0)
    turning_left = (turn * left).sum(axis=1) > 0
    tight = radius < GUARD_RADIUS
    want_l |= tight & ~turning_left
    want_r |= tight & turning_left
    # A roundabout's rail would close the roads that join it.
    none = ((flags & (FLAG_VILLAGE | FLAG_BRIDGE | FLAG_TUNNEL | FLAG_GALLERY | FLAG_PASSAGE)) != 0) | ring
    out = np.zeros(n, dtype=np.uint8)
    for bit, want in ((SIDE_GUARD_LEFT, want_l), (SIDE_GUARD_RIGHT, want_r)):
        run = _tidy_runs(want & ~none, along)
        out |= np.where(run & ~none, bit, 0).astype(np.uint8)
    # A gallery's wall is on the uphill side, judged over its whole run.
    gallery = (flags & FLAG_GALLERY) != 0
    i = 0
    while i < n:
        if not gallery[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and gallery[j + 1]:
            j += 1
        if float(np.mean(gl[i:j + 1] - gr[i:j + 1])) > 0:
            out[i:j + 1] |= SIDE_HILL_LEFT
        i = j + 1
    return out


def _tidy_runs(mask: np.ndarray, along: np.ndarray) -> np.ndarray:
    out = mask.copy()
    for value, limit in ((False, GUARD_GAP), (True, GUARD_MIN)):
        n = len(out)
        i = 0
        while i < n:
            if out[i] != value:
                i += 1
                continue
            j = i
            while j + 1 < n and out[j + 1] == value:
                j += 1
            inner = i > 0 and j < n - 1
            if along[j] - along[i] < limit and (inner or value):
                out[i:j + 1] = not value
            i = j + 1
    return out


def _covered_by_houses(pts, flags, tree, half) -> np.ndarray:
    import shapely
    out = flags.copy()
    n = len(flags)
    i = 0
    while i < n:
        if not flags[i] & FLAG_GALLERY:
            i += 1
            continue
        j = i
        while j + 1 < n and flags[j + 1] & FLAG_GALLERY:
            j += 1
        line = LineString(pts[max(i - 1, 0):min(j + 2, n)])
        if len(tree.query(line.buffer(float(np.min(half[i:j + 1]))), predicate="intersects")) > 0:
            out[i:j + 1] = (flags[i:j + 1] & ~FLAG_GALLERY) | FLAG_PASSAGE
        i = j + 1
    return out


def _shift_from_houses(pts, parts, tree, need, skip) -> np.ndarray:
    n = len(pts)
    d = np.gradient(pts, axis=0)
    d /= np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)[:, None]
    normal = np.stack([-d[:, 1], d[:, 0]], axis=1)
    shift = np.zeros(n)
    reach = float(np.max(need)) + 3.0
    for i in range(n):
        if skip[i]:
            continue
        p = Point(pts[i])
        left = right = reach
        for j in tree.query(p.buffer(reach)):
            c = parts[j].centroid
            dist = parts[j].distance(p)
            if (c.x - pts[i][0]) * normal[i][0] + (c.y - pts[i][1]) * normal[i][1] > 0:
                left = min(left, dist)
            else:
                right = min(right, dist)
        if min(left, right) >= need[i]:
            continue
        shift[i] = np.clip((left - right) / 2, -MAX_SHIFT, MAX_SHIFT)
    if not shift.any():
        return pts
    win = int(round(16 / STEP)) * 2 + 1
    # Largest move nearby first, so the eased move still clears the house.
    big = _running(np.abs(shift), win, np.max) * np.sign(_running(shift, win, np.mean))
    eased = _running(big, win, np.mean)
    return pts + normal * eased[:, None]


def _tunnels_to_galleries(pts, flags, y_ground, ground, stats) -> None:
    """A mapped road tunnel whose middle has less than `TUNNEL_COVER` of ground
    over the straight line between its portals is an avalanche gallery built
    into the slope, drawn open on the valley side."""
    n = len(flags)
    i = 0
    while i < n:
        if not flags[i] & FLAG_TUNNEL:
            i += 1
            continue
        j = i
        while j + 1 < n and flags[j + 1] & FLAG_TUNNEL:
            j += 1
        a = max(i - 1, 0)
        b = min(j + 1, n - 1)
        t = np.linspace(0, 1, b - a + 1)
        line = y_ground[a] + (y_ground[b] - y_ground[a]) * t
        cover = float(np.median(y_ground[a:b + 1] - line))
        if cover < TUNNEL_COVER:
            flags[i:j + 1] = (flags[i:j + 1] & ~FLAG_TUNNEL) | FLAG_GALLERY
            stats["gallery"] += 1
        else:
            stats["tunnel"] += 1
        i = j + 1


def _pin_junctions(stretches, ground) -> None:
    ends: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for si, s in enumerate(stretches):
        ends.setdefault(_key(s["pts"][0]), []).append((si, 0))
        ends.setdefault(_key(s["pts"][-1]), []).append((si, -1))
    for key, members in ends.items():
        if len(members) < 2:
            continue
        target = float(np.mean([stretches[si]["y"][end] for si, end in members]))
        for si, end in members:
            s = stretches[si]
            along = s["along"]
            d = along if end == 0 else along[-1] - along
            w = np.clip(1 - d / PIN_EASE, 0, 1)
            w = w * w * (3 - 2 * w)
            s["y"] = s["y"] + (target - s["y"][end]) * w


def _routes(pieces):
    """A node is passed through by one route at most, so routes never cross; the other roads end there.
    A route meets a roundabout and goes on round it by the road out that is straightest ahead."""
    on_ring = [p["ring"] >= 0 for p in pieces]
    usable = [not on_ring[n] and not np.any(p["flags"] & FLAG_ONEWAY) for n, p in enumerate(pieces)]
    ring_nodes: dict[tuple[int, int], int] = {}
    for n, p in enumerate(pieces):
        if on_ring[n]:
            ring_nodes[_key(p["pts"][0])] = p["ring"]
            ring_nodes[_key(p["pts"][-1])] = p["ring"]
    ends: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for n, p in enumerate(pieces):
        ends.setdefault(_key(p["pts"][0]), []).append((n, 0))
        ends.setdefault(_key(p["pts"][-1]), []).append((n, 1))
    degree = {k: len(v) for k, v in ends.items()}
    used = [False] * len(pieces)
    passed: set[tuple[int, int]] = set()

    def direction(n: int, at_end: int, inward: bool) -> np.ndarray:
        pts = pieces[n]["pts"]
        if at_end == 0:
            d = pts[min(3, len(pts) - 1)] - pts[0]
        else:
            d = pts[max(len(pts) - 4, 0)] - pts[-1]
        d = d / (np.hypot(*d) or 1)
        return d if inward else -d

    def extend(n: int, side: int) -> list[tuple[int, bool]]:
        out = []
        cur, cur_side = n, side
        while True:
            k = _key(pieces[cur]["pts"][0 if cur_side == 0 else -1])
            if k in passed:
                return out
            heading = direction(cur, cur_side, inward=False)
            best = None
            for m, s in ends[k]:
                if m == cur or used[m] or not usable[m]:
                    continue
                far = _key(pieces[m]["pts"][-1 if s == 0 else 0])
                if far in route_nodes:
                    continue
                c = float(heading @ direction(m, s, inward=True))
                if c > JOIN_COS and (best is None or c > best[0]):
                    best = (c, m, s)
            if best is None and k in ring_nodes:
                hop = ring_hop(k, heading)
                if hop is not None:
                    path, m, s = hop
                    for r, rev in path:
                        used[r] = True
                        passed.add(_key(pieces[r]["pts"][-1 if rev else 0]))
                        out.append((r, rev))
                    k = _key(pieces[m]["pts"][0 if s == 0 else -1])
                    best = (0.0, m, s)
            if best is None:
                return out
            passed.add(k)
            _, m, s = best
            used[m] = True
            route_nodes.add(_key(pieces[m]["pts"][-1 if s == 0 else 0]))
            out.append((m, s == 1))
            cur, cur_side = m, 1 - s

    def ring_path(start, goal):
        """Shortest run of unused ring pieces from node `start` to node `goal`, as (piece, reversed)."""
        best = {start: (0.0, [])}
        todo = [start]
        while todo:
            todo.sort(key=lambda q: -best[q][0])
            k = todo.pop()
            dist, path = best[k]
            for m, s in ends[k]:
                if not on_ring[m] or used[m]:
                    continue
                far = _key(pieces[m]["pts"][-1 if s == 0 else 0])
                d = dist + float(np.hypot(*np.diff(pieces[m]["pts"], axis=0).T).sum())
                if far not in best or d < best[far][0]:
                    best[far] = (d, path + [(m, s == 1)])
                    todo.append(far)
        return best[goal][1] if goal in best and goal != start else None

    def ring_hop(k, heading):
        """The ring pieces from node `k` to the road out straightest ahead, and that road's piece and end."""
        ring = ring_nodes[k]
        best = None
        for j, r in ring_nodes.items():
            if r != ring or j == k or j in passed:
                continue
            for m, s in ends[j]:
                if on_ring[m] or used[m] or not usable[m]:
                    continue
                if _key(pieces[m]["pts"][-1 if s == 0 else 0]) in route_nodes:
                    continue
                c = float(heading @ direction(m, s, inward=True))
                if c > RING_JOIN_COS and (best is None or c > best[0]):
                    best = (c, m, s, j)
        if best is None:
            return None
        path = ring_path(k, best[3])
        if not path:
            return None
        return path, best[1], best[2]

    order = sorted(range(len(pieces)), key=lambda n: -float(np.hypot(*np.diff(pieces[n]["pts"], axis=0).T).sum()))
    routes = []
    for n in order:
        if used[n] or not usable[n]:
            continue
        used[n] = True
        route_nodes = {_key(pieces[n]["pts"][0]), _key(pieces[n]["pts"][-1])}
        forward = extend(n, 1)
        backward = extend(n, 0)
        chain = [(m, not rev) for m, rev in reversed(backward)] + [(n, False)] + forward
        length = 0.0
        for m, _ in chain:
            length += float(np.hypot(*np.diff(pieces[m]["pts"], axis=0).T).sum())
        first, first_rev = chain[0]
        last, last_rev = chain[-1]
        head = pieces[first]["pts"][-1 if first_rev else 0]
        tail = pieces[last]["pts"][0 if last_rev else -1]
        trim0 = JUNCTION_TRIM if degree.get(_key(head), 1) > 1 else 0.0
        trim1 = JUNCTION_TRIM if degree.get(_key(tail), 1) > 1 else 0.0
        if length - trim0 - trim1 < MIN_ROUTE:
            continue
        routes.append({"parts": chain, "trim": (trim0, trim1), "length": length - trim0 - trim1})
    return routes


def _lamps(pieces, raw_lamps, tree, rail: Rail) -> np.ndarray:
    """Returns rows of x, z and the arm heading (radians, toward the road)."""
    import shapely
    lines = []
    for p in pieces:
        lines.append(LineString(p["pts"]))
    line_tree = STRtree(lines)
    mapped = []
    for e in raw_lamps.get("elements", []):
        r = ring_world([{"lat": e["lat"], "lon": e["lon"]}, {"lat": e["lat"], "lon": e["lon"]}])
        if r is None:
            continue
        mapped.append(r[0])
    rows = []
    covered = []
    for q in mapped:
        n = line_tree.query_nearest(Point(q), max_distance=LAMP_SNAP)
        if len(n) == 0:
            continue
        p = pieces[int(n[0])]
        line = lines[int(n[0])]
        s = line.project(Point(q))
        side = _side(line, q, s)
        rows.append(_lamp_at(p, line, s, side, tree, rail) or _lamp_at(p, line, s, -side, tree, rail))
        covered.append((int(n[0]), s))
    for pi, p in enumerate(pieces):
        village = (p["flags"] & FLAG_VILLAGE) != 0
        if not village.any():
            continue
        line = lines[pi]
        seg = np.hypot(*np.diff(p["pts"], axis=0).T)
        along = np.concatenate([[0.0], np.cumsum(seg)])
        s = LAMP_SPACING / 2
        while s < along[-1]:
            k = min(np.searchsorted(along, s), len(along) - 1)
            if village[k] and not p["flags"][k] & (FLAG_BRIDGE | FLAG_TUNNEL | FLAG_GALLERY):
                if not any(c == pi and abs(cs - s) < LAMP_SPACING * 0.7 for c, cs in covered):
                    row = _lamp_at(p, line, s, None, tree, rail)
                    if row is not None:
                        rows.append(row)
            s += LAMP_SPACING
    rows = [r for r in rows if r is not None]
    return np.array(rows, dtype=np.float64).reshape(-1, 3)


def _side(line: LineString, q, s: float) -> int:
    a = line.interpolate(max(s - 1, 0))
    b = line.interpolate(min(s + 1, line.length))
    dx, dz = b.x - a.x, b.y - a.y
    cross = dx * (q[1] - a.y) - dz * (q[0] - a.x)
    return 1 if cross > 0 else -1


def _lamp_at(p, line: LineString, s: float, side, tree, rail: Rail):
    a = line.interpolate(max(s - 1, 0))
    b = line.interpolate(min(s + 1, line.length))
    dx, dz = b.x - a.x, b.y - a.y
    L = math.hypot(dx, dz) or 1
    nx, nz = -dz / L, dx / L
    c = line.interpolate(s)
    seg = np.hypot(*np.diff(p["pts"], axis=0).T)
    along = np.concatenate([[0.0], np.cumsum(seg)])
    half = float(np.interp(s, along, p["half"]))
    reach = half + SHOULDER + 1.0
    best = None
    for sd in ([side] if side else [1, -1]):
        x = c.x + nx * reach * sd
        z = c.y + nz * reach * sd
        n = tree.query_nearest(Point(x, z), return_distance=True)
        d = float(n[1][0]) if len(n[1]) else np.inf
        if d < 0.6 or rail.nearest(np.array([[x, z]]))[0][0] < RAIL_BENCH:
            continue
        if best is None or d > best[0]:
            best = (d, x, z, math.atan2(-nz * sd, -nx * sd))
    if best is None:
        return None
    return (best[1], best[2], best[3])


def write(pieces, routes, lamps, trimmed, rings, narrows) -> None:
    coords = np.concatenate([np.column_stack([p["pts"][:, 0], p["y"], p["pts"][:, 1]]) for p in pieces])
    offsets = np.zeros(len(pieces) + 1, dtype=np.int32)
    for i, p in enumerate(pieces):
        offsets[i + 1] = offsets[i] + len(p["pts"])
    half = np.concatenate([p["half"] for p in pieces])
    lane = np.concatenate([p["lane"] for p in pieces])
    flags = np.concatenate([p["flags"] for p in pieces]).astype(np.uint8)
    sides = np.concatenate([p["sides"] for p in pieces]).astype(np.uint8)
    route_offsets = np.zeros(len(routes) + 1, dtype=np.int32)
    parts = []
    for i, r in enumerate(routes):
        route_offsets[i + 1] = route_offsets[i] + len(r["parts"])
        parts += [m * 2 + (1 if rev else 0) for m, rev in r["parts"]]
    trims = np.array([r["trim"] for r in routes], dtype=np.float64).reshape(-1, 2)
    path = OUT / "roads.bin"
    pack.write(
        path,
        {
            "coords": (pack.quantise(coords), pack.DM),
            "offsets": (offsets, 1.0),
            "routeOffsets": (route_offsets, 1.0),
            "routeParts": (np.array(parts, dtype=np.int32), 1.0),
            "routeTrim": (pack.quantise(trims), pack.DM),
            "lamps": (pack.quantise(lamps[:, :2]), pack.DM),
            "lampHeading": (np.rint(lamps[:, 2] * 1000).astype(np.int32), 0.001),
            "trimParts": (trimmed[:, 0].astype(np.int32), 1.0),
            "trimRects": (pack.quantise(trimmed[:, 1:5]), pack.DM),
            # Byte columns last, so every int32 column stays 4-byte aligned.
            "half": (np.clip(np.floor(half / pack.DM), 0, 255).astype(np.uint8), pack.DM),
            "lane": (np.clip(np.rint(lane / pack.DM), 0, 255).astype(np.uint8), pack.DM),
            "flags": (flags, 1.0),
            "sides": (sides, 1.0),
            "klass": (np.array([p["klass"] for p in pieces], dtype=np.uint8), 1.0),
            "ends": (np.array([(1 if p["head_open"] else 0) | (2 if p["tail_open"] else 0) for p in pieces], dtype=np.uint8), 1.0),
            "ring": (np.array([p["ring"] + 1 for p in pieces], dtype=np.uint8), 1.0),
        },
        {
            "kind": "roads",
            "count": len(pieces),
            "routes": len(routes),
            "classes": list(MAIN_CLASSES),
            "clearance": CLEARANCE,
            "sides": {"guardLeft": SIDE_GUARD_LEFT, "guardRight": SIDE_GUARD_RIGHT, "hillLeft": SIDE_HILL_LEFT},
            "flags": {"bridge": FLAG_BRIDGE, "tunnel": FLAG_TUNNEL, "gallery": FLAG_GALLERY, "village": FLAG_VILLAGE, "oneway": FLAG_ONEWAY, "narrow": FLAG_NARROW, "passage": FLAG_PASSAGE, "street": FLAG_STREET},
            "shoulder": SHOULDER,
            "villageShoulder": VILLAGE_SHOULDER,
            "rings": [[round(x, 2), round(z, 2), round(r, 2)] for x, z, r in rings],
            "narrows": narrows,
            "source": "OpenStreetMap contributors (ODbL): highway=primary and secondary within 2.5 km of the line; heights from the served terrain",
        },
    )
    log(f"  roads.bin: {len(pieces)} pieces, {len(coords)} vertices, {len(routes)} routes, "
        f"{len(lamps)} lamps, {path.stat().st_size / 1024:.0f} KB raw")


def run() -> None:
    import osm

    write(*build(osm.fetch_streets(), osm.fetch_street_lamps()))


if __name__ == "__main__":
    run()
