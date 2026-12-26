#!/usr/bin/env python3
"""Avalanche galleries inside the tunnel spans of `track.bin`, as chainage ranges.

`track.py` merges every OSM `tunnel=*` way into one tunnel span, so a rock tunnel and the
gallery beside it read as one. The engine draws a gallery with an open valley side, so it
needs the `tunnel=avalanche_protector` stretches on their own. Writes
`app/engine-webgl/tunnels/galleries.json`, small enough to ship in the bundle.
"""
from __future__ import annotations

import json

import osm
import track
from common import ROOT, log


def gallery_spans() -> tuple[list[dict], list[tuple[float, float, str]]]:
    nodes, _node_tags, ways, way_tags, _relation = track.parse(osm.fetch_track())
    chain, _length, _usable = track.longest_path(ways, nodes)
    coords, way_at = track.chain_coords(chain, ways, nodes)
    coords, way_at = track.orient_st_moritz_first(coords, way_at)
    dist = track.cumulative(coords)
    galleries = {wid: tags for wid, tags in way_tags.items() if tags.get("tunnel") == "avalanche_protector"}
    spans = track.spans(way_at, dist, galleries, "tunnel")
    tunnels = track.spans(way_at, dist, way_tags, "tunnel")
    return [{"start": round(s, 1), "end": round(e, 1), "name": n} for s, e, n in spans], tunnels


def main() -> None:
    galleries, tunnels = gallery_spans()
    for g in galleries:
        log(f"  gallery {g['name'] or '(unnamed)'} {g['start']:.0f} to {g['end']:.0f} m")
    for s, e, n in tunnels:
        log(f"  tunnel span {n or '(unnamed)'} {s:.0f} to {e:.0f} m")
    path = ROOT / "app" / "engine" / "tunnels" / "galleries.json"
    path.write_text(json.dumps({"source": "OSM tunnel=avalanche_protector on relation 89842", "galleries": galleries}, indent=1) + "\n")
    log(f"wrote {path}")


if __name__ == "__main__":
    main()
