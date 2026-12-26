#!/usr/bin/env python3
"""Named peaks and settlements from OSM nodes, as `public/data/places.json`.

Lone farms are left out, and a name repeated within 200 m is kept once.
"""
from __future__ import annotations

import json
import re

import osm
from common import BOX, OUT, log, to_world
from sampler import Heights

KIND_ORDER = {"town": 0, "village": 1, "hamlet": 2}


def _ele(tag: str | None) -> float | None:
    """OSM `ele` in metres; tags like "4049 m" and "4'049" occur."""
    if not tag:
        return None
    m = re.match(r"^\s*(\d+(?:[.,]\d+)?)", tag.replace("'", ""))
    return float(m.group(1).replace(",", ".")) if m else None


def build(raw: dict, heights: Heights) -> dict:
    half = BOX.size_m / 2
    peaks: list[dict] = []
    places: list[dict] = []
    seen: set[tuple[str, int, int]] = set()
    for el in raw.get("elements", []):
        tags = el.get("tags", {})
        name = (tags.get("name") or "").strip()
        if el.get("type") != "node" or not name:
            continue
        lat, lon = el["lat"], el["lon"]
        ground = float(heights(lat, lon))
        is_peak = tags.get("natural") == "peak"
        kind = tags.get("place", "")
        if not is_peak and kind not in KIND_ORDER:
            continue
        ele = _ele(tags.get("ele")) if is_peak else None
        # A peak tag below 200 m or above the Alps is a typo, not a height.
        if ele is None or not 200 < ele < 5000:
            ele = ground
        x, y, z = (float(v) for v in to_world(lat, lon, ele))
        if abs(x) > half or abs(z) > half:
            continue
        key = (name, round(x / 200), round(z / 200))
        if key in seen:
            continue
        seen.add(key)
        at = {"x": round(x, 1), "y": round(y, 1), "z": round(z, 1)}
        if is_peak:
            peaks.append({"name": name, "ele": round(ele), **at})
        else:
            places.append({"name": name, "kind": kind, **at})
    peaks.sort(key=lambda p: -p["ele"])
    places.sort(key=lambda p: (KIND_ORDER[p["kind"]], p["name"]))
    return {"kind": "places", "source": "OpenStreetMap contributors, ODbL", "peaks": peaks, "places": places}


def run() -> dict:
    data = build(osm.fetch_places(), Heights())
    path = OUT / "places.json"
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    log(f"  places.json: {len(data['peaks'])} peaks, {len(data['places'])} places, "
        f"{path.stat().st_size / 1024:.0f} KB")
    return data
