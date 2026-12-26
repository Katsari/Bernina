#!/usr/bin/env python3
"""Chain the Berninabahn relation's ways into one St. Moritz to Tirano polyline.

Relation 89842 is type=site, so its members have no order and include station sidings; the
main line is the longest path through the graph of shared end nodes.
"""
from __future__ import annotations

import math
from collections import defaultdict

import numpy as np

from common import log, to_world

RESAMPLE_M = 5.0

# Chaining tolerance. OSM ways in one relation normally share the exact node id,
# so this only catches the handful of places where two ways meet at coincident
# but distinct nodes.
SNAP_M = 3.0


def _haversine(a, b):
    r = 6371000.0
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp = p2 - p1
    dl = math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def _way_length(coords):
    return sum(_haversine(coords[i], coords[i + 1]) for i in range(len(coords) - 1))


def parse(raw: dict):
    nodes = {}
    node_tags = {}
    ways = {}
    way_tags = {}
    relation = None
    for e in raw["elements"]:
        if e["type"] == "node":
            nodes[e["id"]] = (e["lat"], e["lon"])
            if e.get("tags"):
                node_tags[e["id"]] = e["tags"]
        elif e["type"] == "way":
            if "nodes" in e:
                ways[e["id"]] = e["nodes"]
            if e.get("tags"):
                way_tags[e["id"]] = e["tags"]
        elif e["type"] == "relation":
            relation = e
    # `out tags` on the ways gives tags but no node list, and `>` gives the node
    # list on a second copy of the same id. Merge so every way has both.
    for wid in list(way_tags):
        ways.setdefault(wid, [])
    return nodes, node_tags, ways, way_tags, relation


def _endpoint_key(latlon, grid=SNAP_M):
    deg = grid / 111320.0
    return (round(latlon[0] / deg), round(latlon[1] / deg))


def longest_path(ways: dict, nodes: dict):
    usable = {
        wid: ns for wid, ns in ways.items() if len(ns) >= 2 and all(n in nodes for n in ns)
    }
    length = {wid: _way_length([nodes[n] for n in ns]) for wid, ns in usable.items()}

    at = defaultdict(list)
    ends = {}
    for wid, ns in usable.items():
        a = _endpoint_key(nodes[ns[0]])
        b = _endpoint_key(nodes[ns[-1]])
        ends[wid] = (a, b)
        at[a].append(wid)
        at[b].append(wid)

    best = ([], 0.0)

    def walk(node_key, used, chain, total):
        nonlocal best
        if total > best[1]:
            best = (list(chain), total)
        for wid in at[node_key]:
            if wid in used:
                continue
            a, b = ends[wid]
            other = b if a == node_key else a
            used.add(wid)
            chain.append((wid, a != node_key))
            walk(other, used, chain, total + length[wid])
            chain.pop()
            used.remove(wid)

    degree = defaultdict(int)
    for a, b in ends.values():
        degree[a] += 1
        degree[b] += 1
    starts = [k for k, d in degree.items() if d == 1] or list(at.keys())

    import sys

    sys.setrecursionlimit(10000)
    for start in starts:
        walk(start, set(), [], 0.0)
    return best[0], best[1], usable


def chain_coords(chain, ways, nodes):
    coords = []
    way_at = []
    for wid, reverse in chain:
        ns = list(ways[wid])
        if reverse:
            ns.reverse()
        pts = [nodes[n] for n in ns]
        if coords and _haversine(coords[-1], pts[0]) < SNAP_M:
            pts = pts[1:]
        coords.extend(pts)
        way_at.extend([wid] * len(pts))
    return coords, way_at


def orient_st_moritz_first(coords, way_at):
    if coords[0][0] < coords[-1][0]:
        coords = coords[::-1]
        way_at = way_at[::-1]
    return coords, way_at


def cumulative(coords):
    d = [0.0]
    for i in range(len(coords) - 1):
        d.append(d[-1] + _haversine(coords[i], coords[i + 1]))
    return np.array(d)


def resample(coords, dist, step=RESAMPLE_M):
    target = np.arange(0.0, dist[-1], step)
    lat = np.interp(target, dist, [c[0] for c in coords])
    lon = np.interp(target, dist, [c[1] for c in coords])
    return lat, lon, target


# A track through a building (a shed) is open track under the building's
# roof, not a bored tunnel: no rock tube, no portals, no hill raised over it.
PASSAGE = "building_passage"


def spans(way_at, dist, way_tags, key: str, values=None):
    """Runs of ways whose `key` is set, or, given `values`, set to one of them."""
    out = []
    run_start = None
    run_name = None
    for i, wid in enumerate(way_at):
        tags = way_tags.get(wid, {})
        val = tags.get(key)
        on = bool(val) and val not in ("no", "none") and (values is None or val in values)
        if values is None and key == "tunnel" and val == PASSAGE:
            on = False
        if on and run_start is None:
            run_start = dist[i]
            run_name = tags.get("name") or tags.get("tunnel:name") or ""
        elif not on and run_start is not None:
            out.append((float(run_start), float(dist[i]), run_name))
            run_start = None
    if run_start is not None:
        out.append((float(run_start), float(dist[-1]), run_name))
    # Merge runs separated by a gap under 20 m; OSM splits long tunnels at
    # every change of another tag, which would otherwise read as many tunnels.
    merged = []
    for s, e, n in out:
        if merged and s - merged[-1][1] < 20.0:
            merged[-1] = (merged[-1][0], e, merged[-1][2] or n)
        else:
            merged.append((s, e, n))
    return [(s, e, n) for s, e, n in merged if e - s >= 15.0]


def find_stations(relation, node_tags, nodes, coords, dist, station_raw=None):
    stop_ids = [m["ref"] for m in relation["members"] if m["type"] == "node"]
    extra = {}
    if station_raw:
        for e in station_raw["elements"]:
            c = e.get("center") or ({"lat": e.get("lat"), "lon": e.get("lon")})
            if c.get("lat") is None:
                continue
            name = (e.get("tags") or {}).get("name")
            if name:
                extra[(round(c["lat"], 5), round(c["lon"], 5))] = name

    lat_arr = np.array([c[0] for c in coords])
    lon_arr = np.array([c[1] for c in coords])

    out = []
    for nid in stop_ids:
        if nid not in nodes:
            continue
        lat, lon = nodes[nid]
        name = (node_tags.get(nid) or {}).get("name")
        if not name:
            # Some stops are unnamed platform nodes; borrow the nearest named
            # railway=station within 250 m.
            best, bestd = None, 250.0
            for (elat, elon), ename in extra.items():
                d = _haversine((lat, lon), (elat, elon))
                if d < bestd:
                    best, bestd = ename, d
            name = best
        if not name:
            continue
        mlat = math.cos(math.radians(lat))
        dx = (lon_arr - lon) * mlat * 111320.0
        dy = (lat_arr - lat) * 111320.0
        i = int(np.argmin(dx * dx + dy * dy))
        offset = math.hypot(dx[i], dy[i])
        if offset > 400.0:
            log(f"  station {name} is {offset:.0f} m off the line, dropped")
            continue
        out.append(
            {
                "name": name,
                "id": nid,
                "lat": lat,
                "lon": lon,
                "distance": float(dist[i]),
                "offsetFromLine": float(offset),
            }
        )
    out.sort(key=lambda s: s["distance"])
    # Two platform nodes of one station both snap onto the line; keep the first.
    dedup = []
    for s in out:
        if dedup and s["name"] == dedup[-1]["name"]:
            continue
        dedup.append(s)
    return dedup


def build(raw_track: dict, raw_stations: dict | None, sample_height) -> dict:
    nodes, node_tags, ways, way_tags, relation = parse(raw_track)
    chain, chain_len, usable = longest_path(ways, nodes)
    log(f"track: {len(usable)} usable ways, longest chain {len(chain)} ways, {chain_len / 1000:.2f} km")

    coords, way_at = chain_coords(chain, ways, nodes)
    coords, way_at = orient_st_moritz_first(coords, way_at)
    dist = cumulative(coords)
    log(f"  chained polyline {len(coords)} points, {dist[-1] / 1000:.2f} km")

    tunnels = spans(way_at, dist, way_tags, "tunnel")
    passages = spans(way_at, dist, way_tags, "tunnel", (PASSAGE,))
    bridges = spans(way_at, dist, way_tags, "bridge")
    stations = find_stations(relation, node_tags, nodes, coords, dist, raw_stations)

    lat, lon, along = resample(coords, dist)
    elev = sample_height(lat, lon)
    x, y, z = to_world(lat, lon, elev)
    points = np.stack([np.asarray(x), np.asarray(y), np.asarray(z)], axis=1).astype(np.float32)

    for s in stations:
        sx, sy, sz = to_world(s["lat"], s["lon"], float(sample_height(s["lat"], s["lon"])))
        s["world"] = [float(sx), float(sy), float(sz)]
        s["elevation"] = float(sy) + 400.0

    # The DEM reads the mountainside, not the rail head, wherever the line runs
    # in tunnel or on a viaduct, so the raw profile has grades no railway could
    # climb. The share over 7 % is recorded so the smoothing knows its start.
    grade = np.diff(points[:, 1]) / np.diff(along)
    steep = float(np.mean(np.abs(grade) > 0.07))

    return {
        "points": points,
        "elevationSource": "Copernicus DEM GLO-30 sampled at each point, not smoothed",
        "maxRawGrade": float(np.max(np.abs(grade))),
        "steepFraction": steep,
        "distances": along.astype(np.float32),
        "lengthMetres": float(dist[-1]),
        "stations": stations,
        "tunnels": [{"start": s, "end": e, "name": n, "length": e - s} for s, e, n in tunnels],
        "bridges": [{"start": s, "end": e, "name": n, "length": e - s} for s, e, n in bridges],
        "passages": [{"start": s, "end": e, "name": n, "length": e - s} for s, e, n in passages],
        "rawLatLon": np.stack([lat, lon], axis=1).astype(np.float64),
    }


# Every 20 m terrain quad that open track crosses has its corners set to the
# bed, and a corner touches four quads. For the ground under a river to drop
# below a bridge deck, the track must be on the bridge wherever it crosses
# the block of three by three quads around the crossing.
BLOCK_QUADS = 1


def river_crossings(t: dict, rivers: list[np.ndarray]) -> list[dict]:
    from shapely.geometry import LineString, MultiPoint, Point

    xz = t["points"][:, [0, 2]].astype(np.float64)
    along = t["distances"].astype(np.float64)
    flat = np.r_[0.0, np.cumsum(np.hypot(*np.diff(xz, axis=0).T))]
    track = LineString(xz)
    found = []
    for line in rivers:
        if len(line) < 2:
            continue
        hit = track.intersection(LineString(line))
        points = [hit] if isinstance(hit, Point) else list(hit.geoms) if isinstance(hit, MultiPoint) else []
        for point in points:
            s = float(np.interp(track.project(point), flat, along))
            kind, index = "open", -1
            for key in ("tunnels", "bridges"):
                for k, span in enumerate(t[key]):
                    if span["start"] <= s <= span["end"]:
                        kind, index = key[:-1], k
            found.append({"chainage": s, "kind": kind, "span": index, "x": point.x, "z": point.y})
    return sorted(found, key=lambda c: c["chainage"])


def widen_river_bridges(t: dict, rivers: list[np.ndarray], streams: list[np.ndarray] | None = None) -> list[dict]:
    """Each span grows to the first line point outside `BLOCK_QUADS` quads either side of the crossing,
    never into a tunnel. A bridge a stream crosses keeps its length but records the crossing.
    """
    from common import BOX

    mpp = BOX.metres_per_pixel
    half = BOX.size_m / 2
    xz = t["points"][:, [0, 2]].astype(np.float64)
    along = t["distances"].astype(np.float64)
    crossings = river_crossings(t, rivers)
    for c in crossings:
        if c["kind"] != "bridge":
            continue
        # Pixel centres are at (i + 0.5) * mpp - half, so quad i spans centres i and i + 1.
        qi = math.floor((c["x"] + half) / mpp - 0.5)
        qj = math.floor((c["z"] + half) / mpp - 0.5)
        lo = (np.array([qi, qj]) - BLOCK_QUADS + 0.5) * mpp - half
        hi = (np.array([qi, qj]) + BLOCK_QUADS + 1.5) * mpp - half
        inside = np.all((xz >= lo) & (xz <= hi), axis=1)
        k = int(np.searchsorted(along, c["chainage"]))
        first, last = k, min(k, len(along) - 1)
        while first > 0 and inside[first - 1]:
            first -= 1
        while last + 1 < len(along) and inside[last + 1]:
            last += 1
        span = t["bridges"][c["span"]]
        start = min(span["start"], along[max(first - 1, 0)])
        end = max(span["end"], along[min(last + 1, len(along) - 1)])
        for tunnel in t["tunnels"]:
            if tunnel["end"] <= span["start"]:
                start = max(start, tunnel["end"])
            if tunnel["start"] >= span["end"]:
                end = min(end, tunnel["start"])
        span.update(start=float(start), end=float(end), length=float(end - start), river=c["chainage"])
    merged: list[dict] = []
    for span in sorted(t["bridges"], key=lambda b: b["start"]):
        if merged and span["start"] <= merged[-1]["end"]:
            last = merged[-1]
            last["end"] = max(last["end"], span["end"])
            last["length"] = last["end"] - last["start"]
            if "river" in span:
                last.setdefault("river", span["river"])
        else:
            merged.append(span)
    t["bridges"] = merged
    for c in river_crossings(t, streams or []):
        if c["kind"] == "bridge":
            t["bridges"][c["span"]].setdefault("river", c["chainage"])
    return crossings


# Half-width of the cross-section searched for the bench, in metres, sampled
# every metre. The OSM line can sit a metre or two off the rails, onto the
# foot of the cutting face, and the bed itself is about 4 m wide.
BENCH_HALF_WIDTH = 3.0
# Running median along the line, in points (5 m apart). The lowest sample
# across the line drops into every stream gully the track crosses on a
# culvert; a 45 m median steps over them.
BENCH_MEDIAN_POINTS = 9
# Where the 2 m model has no data (Italy), its correction to Copernicus fades
# to 0 over this many metres of chainage, so the profile has no step there.
BENCH_TAPER_M = 400.0


def _running_median(values: np.ndarray, size: int) -> np.ndarray:
    from numpy.lib.stride_tricks import sliding_window_view

    import warnings

    half = size // 2
    padded = np.pad(values, half, mode="edge")
    with warnings.catch_warnings():
        # Windows wholly outside the Swiss data are all NaN, and stay NaN.
        warnings.simplefilter("ignore", RuntimeWarning)
        return np.nanmedian(sliding_window_view(padded, size), axis=1)


def _true_runs(mask: np.ndarray, along: np.ndarray) -> list[list[float]]:
    edges = np.diff(np.r_[0, mask.astype(np.int8), 0])
    starts = np.nonzero(edges == 1)[0]
    ends = np.nonzero(edges == -1)[0] - 1
    return [[float(along[a]), float(along[b])] for a, b in zip(starts, ends)]


def fit_bench(t: dict, sample_lv95, to_lv95) -> dict:
    """Copernicus reads tree tops and averages a narrow bench with the slope, some 3 m over the rails
    on average and over 20 m on the steep Val Poschiavo side.

    `sample_lv95(e, n)` returns swissALTI3D metres, NaN where there is none. Updates `t` in place.
    """
    from common import ELEV_OFFSET, world_to_utm

    pts = t["points"].astype(np.float64)
    along = t["distances"].astype(np.float64)
    xz = pts[:, [0, 2]]
    tangent = np.gradient(xz, axis=0)
    tangent /= np.maximum(np.linalg.norm(tangent, axis=1, keepdims=True), 1e-9)
    normal = np.stack([-tangent[:, 1], tangent[:, 0]], axis=1)
    offsets = np.arange(-BENCH_HALF_WIDTH, BENCH_HALF_WIDTH + 1e-6, 1.0)
    x = xz[:, 0:1] + normal[:, 0:1] * offsets
    z = xz[:, 1:2] + normal[:, 1:2] * offsets
    e, n = to_lv95.transform(*world_to_utm(x.ravel(), z.ravel()))
    cross = sample_lv95(np.asarray(e), np.asarray(n)).reshape(x.shape)
    have = np.isfinite(cross).all(axis=1)
    if not have.any():
        log("  bench: no swissALTI3D under the line, Copernicus kept")
        t["benchSpans"] = []
        return t
    lowest = np.where(have, cross.min(axis=1, initial=np.inf, where=np.isfinite(cross)), np.nan)
    # Only open track has a bench. In a tunnel the model reads the hill above
    # it and on a bridge the valley below, which the median must not mix into
    # the portals and abutments; those points keep their own sample.
    on_span = np.zeros(len(pts), dtype=bool)
    for span in t["tunnels"] + t["bridges"]:
        on_span |= (along >= span["start"]) & (along <= span["end"])
    bench = np.where(on_span, lowest, _running_median(np.where(on_span, np.nan, lowest), BENCH_MEDIAN_POINTS))
    bench -= ELEV_OFFSET

    correction = bench - pts[:, 1]
    idx = np.nonzero(have)[0]
    filled = np.interp(along, along[idx], correction[idx])
    gap = np.minimum(np.abs(along - along[idx[0]]), np.abs(along - along[idx[-1]]))
    outside = (along < along[idx[0]]) | (along > along[idx[-1]])
    fade = np.where(outside, np.clip(1 - gap / BENCH_TAPER_M, 0, 1), 1.0)
    pts[:, 1] += filled * fade
    t["points"] = pts.astype(np.float32)
    t["benchSpans"] = _true_runs(have, along)
    t["elevationSource"] = (
        f"swissALTI3D 2 m rail bench (lowest sample within {BENCH_HALF_WIDTH:.0f} m across the line, "
        f"{BENCH_MEDIAN_POINTS * RESAMPLE_M:.0f} m running median) inside benchSpans; Copernicus DEM "
        f"GLO-30 elsewhere, the correction faded over {BENCH_TAPER_M:.0f} m"
    )
    grade = np.diff(pts[:, 1]) / np.diff(along)
    t["maxRawGrade"] = float(np.max(np.abs(grade)))
    t["steepFraction"] = float(np.mean(np.abs(grade) > 0.07))
    log(f"  bench: {have.mean() * 100:.0f} % of points on swissALTI3D in {len(t['benchSpans'])} span(s), "
        f"correction mean {np.mean(correction[have]):+.1f} m, range {np.nanmin(correction):+.1f} "
        f"to {np.nanmax(correction):+.1f} m")
    return t
