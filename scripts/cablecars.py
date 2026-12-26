#!/usr/bin/env python3
"""The Diavolezza and Lagalb cableways from OSM, as `app/engine/cablecars/lines.json`.

Per line: `points` (kind, x, z, `ele` or null) and `footprints`, the station rings where the
engine replaces the generic house with its own station.
"""
from __future__ import annotations

import json
import math

import osm
from common import ROOT, log, to_world

OUT_PATH = ROOT / "app" / "engine" / "cablecars" / "lines.json"

LINES = {29389746: "diavolezza", 29389767: "lagalb"}
# A station's footprint must hold its node or lie this close to it, in metres.
FOOTPRINT_NEAR = 20.0


def _ele(tags: dict) -> float | None:
    try:
        return float(tags["ele"])
    except (KeyError, ValueError):
        return None


def _world(lat: float, lon: float) -> tuple[float, float]:
    x, _, z = to_world(lat, lon, 0.0)
    return round(float(x), 2), round(float(z), 2)


def _footprint(lat: float, lon: float, buildings: list[dict]) -> list[float]:
    best, best_d = None, FOOTPRINT_NEAR
    for way in buildings:
        g = way["geometry"]
        clat = sum(p["lat"] for p in g) / len(g)
        clon = sum(p["lon"] for p in g) / len(g)
        d = math.hypot((lat - clat) * 111320, (lon - clon) * 111320 * math.cos(math.radians(lat)))
        if d < best_d:
            best, best_d = way, d
    if best is None:
        raise RuntimeError(f"no station footprint within {FOOTPRINT_NEAR} m of {lat}, {lon}")
    ring = best["geometry"][:-1] if best["geometry"][0] == best["geometry"][-1] else best["geometry"]
    out: list[float] = []
    for p in ring:
        out.extend(_world(p["lat"], p["lon"]))
    return out


def build(raw: dict, buildings_raw: list[dict]) -> dict:
    nodes = {e["id"]: e for e in raw["elements"] if e["type"] == "node"}
    ways = {e["id"]: e for e in raw["elements"] if e["type"] == "way"}
    stations = [
        e for part in buildings_raw for e in part["elements"]
        if e["type"] == "way" and e.get("tags", {}).get("building") == "transportation" and "geometry" in e
    ]
    lines = []
    for way_id, name in LINES.items():
        way = ways[way_id]
        ids = list(way["nodes"])
        first = nodes[ids[0]].get("tags", {})
        if first.get("aerialway:station") != "bottom":
            ids.reverse()
        x0, z0 = _world(nodes[ids[0]]["lat"], nodes[ids[0]]["lon"])
        x1, z1 = _world(nodes[ids[-1]]["lat"], nodes[ids[-1]]["lon"])
        span = math.hypot(x1 - x0, z1 - z0)
        points = []
        for k, nid in enumerate(ids):
            node = nodes[nid]
            tags = node.get("tags", {})
            kind = "bottom" if k == 0 else "top" if k == len(ids) - 1 else "pylon"
            x, z = _world(node["lat"], node["lon"])
            if kind == "pylon" and tags.get("aerialway") != "pylon":
                # A rope span is straight in plan, so an untagged inner node
                # is a drawing vertex, not a support. Keep it out.
                off = abs((x - x0) * (z1 - z0) - (z - z0) * (x1 - x0)) / span
                log(f"  {name}: untagged inner node {nid} dropped, {off:.1f} m off the straight line")
                continue
            points.append({"kind": kind, "osm": nid, "x": x, "z": z, "ele": _ele(tags)})
        ends = [nodes[ids[0]], nodes[ids[-1]]]
        lines.append({
            "id": name,
            "name": way["tags"].get("name", name),
            "osmWay": way_id,
            "points": points,
            "footprints": [_footprint(n["lat"], n["lon"], stations) for n in ends],
        })
    return {"source": "OpenStreetMap contributors, ODbL", "lines": lines}


def run() -> dict:
    data = build(osm.fetch_aerialways(), osm.fetch_buildings())
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(data, indent=1) + "\n")
    for line in data["lines"]:
        log(f"  {line['id']}: {len(line['points']) - 2} pylons")
    return data


if __name__ == "__main__":
    run()
