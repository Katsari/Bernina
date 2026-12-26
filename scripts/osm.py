#!/usr/bin/env python3
"""Every Overpass query the project makes, cached by query text; editing the build never refetches."""
from __future__ import annotations

from common import BOX, log, overpass

# 89842 "Berninabahn" is the only relation in the box with route=railway
# and "Bernina" in its name. It is type=site, so its 246 member ways carry no
# order and must be chained by shared end nodes. Its 19 members with role=stop
# are the stations.
BERNINA_RELATION = 89842

TIMEOUT = 180

# The public Overpass instances return 504 on this box often enough that one
# retry is not enough. Each attempt moves to the next mirror.
RETRIES = 4


def bbox() -> str:
    """Overpass bounding box in its own order: south,west,north,east."""
    lon0, lat0, lon1, lat1 = BOX.lonlat_bounds()
    return f"{lat0:.5f},{lon0:.5f},{lat1:.5f},{lon1:.5f}"


def fetch_track() -> dict:
    q = f"""
[out:json][timeout:{TIMEOUT}];
rel({BERNINA_RELATION})->.r;
.r out body;
way(r.r)->.w;
.w out body;
node(w.w);
out skel qt;
node(r.r);
out body;
"""
    return overpass(q, "track", timeout=TIMEOUT, retries=RETRIES)


def fetch_stations() -> dict:
    q = f"""
[out:json][timeout:{TIMEOUT}];
(
  node["railway"~"^(station|halt)$"]({bbox()});
  way["railway"~"^(station|halt)$"]({bbox()});
);
out center tags;
"""
    return overpass(q, "stations", timeout=TIMEOUT, retries=RETRIES)


def fetch_water() -> dict:
    q = f"""
[out:json][timeout:{TIMEOUT}];
(
  way["natural"="water"]({bbox()});
  relation["natural"="water"]({bbox()});
  way["landuse"="reservoir"]({bbox()});
  relation["landuse"="reservoir"]({bbox()});
);
out geom;
"""
    return overpass(q, "water", timeout=TIMEOUT, retries=RETRIES)


def fetch_rivers() -> dict:
    """Named waterways only: every stream would blow the 200 KB track and rivers budget."""
    q = f"""
[out:json][timeout:{TIMEOUT}];
way["waterway"~"^(river|stream)$"]["name"]({bbox()});
out geom;
"""
    return overpass(q, "rivers", timeout=TIMEOUT, retries=RETRIES)


def fetch_glaciers() -> dict:
    q = f"""
[out:json][timeout:{TIMEOUT}];
(
  way["natural"="glacier"]({bbox()});
  relation["natural"="glacier"]({bbox()});
);
out geom;
"""
    return overpass(q, "glaciers", timeout=TIMEOUT, retries=RETRIES)


def fetch_ground_cover() -> dict:
    """Bare rock, scree, shingle and open grassland polygons, for the ground cover bake."""
    q = f"""
[out:json][timeout:{TIMEOUT}];
(
  way["natural"~"^(bare_rock|scree|shingle|grassland|heath|fell)$"]({bbox()});
  relation["natural"~"^(bare_rock|scree|shingle|grassland|heath|fell)$"]({bbox()});
);
out geom;
"""
    return overpass(q, "ground-cover", timeout=TIMEOUT, retries=RETRIES)


def fetch_forests() -> dict:
    q = f"""
[out:json][timeout:{TIMEOUT}];
(
  way["landuse"="forest"]({bbox()});
  way["natural"="wood"]({bbox()});
  relation["landuse"="forest"]({bbox()});
  relation["natural"="wood"]({bbox()});
);
out geom;
"""
    return overpass(q, "forests", timeout=TIMEOUT, retries=RETRIES)


def _quadrants() -> list[tuple[str, str]]:
    lon0, lat0, lon1, lat1 = BOX.lonlat_bounds()
    latm = (lat0 + lat1) / 2.0
    lonm = (lon0 + lon1) / 2.0
    out = []
    for i, (a, b) in enumerate([(lat0, latm), (latm, lat1)]):
        for j, (c, d) in enumerate([(lon0, lonm), (lonm, lon1)]):
            out.append((f"q{i}{j}", f"{a:.5f},{c:.5f},{b:.5f},{d:.5f}"))
    return out


def _buildings_query(box_str: str) -> str:
    return f"""
[out:json][timeout:{TIMEOUT}];
way["building"]({box_str});
out geom;
"""


def fetch_buildings() -> list[dict]:
    """Falls back to four quadrant queries, each cached, when the whole box times out."""
    try:
        return [overpass(_buildings_query(bbox()), "buildings", timeout=TIMEOUT, retries=RETRIES)]
    except RuntimeError as exc:
        log(f"buildings: whole box failed ({exc}); splitting into four quadrants")

    parts = []
    for name, box_str in _quadrants():
        parts.append(
            overpass(_buildings_query(box_str), f"buildings-{name}", timeout=TIMEOUT, retries=RETRIES)
        )
    return parts


# The road classes a village street map needs: the streets and lanes between
# the houses, the tracks out to barns and huts, and the foot paths. The main
# roads come too, because nothing else draws them through the villages.
STREET_CLASSES = (
    "primary|secondary|tertiary|unclassified|residential|living_street|"
    "service|pedestrian|track|footway|path|steps"
)


def fetch_streets() -> dict:
    q = f"""
[out:json][timeout:{TIMEOUT}];
way["highway"~"^({STREET_CLASSES})$"]({bbox()});
out tags geom;
"""
    return overpass(q, "streets", timeout=TIMEOUT, retries=RETRIES)


def fetch_places() -> dict:
    q = f"""
[out:json][timeout:{TIMEOUT}];
(
  node["natural"="peak"]["name"]({bbox()});
  node["place"~"^(village|hamlet|town|isolated_dwelling)$"]["name"]({bbox()});
);
out body;
"""
    return overpass(q, "places", timeout=TIMEOUT, retries=RETRIES)


def fetch_passes() -> dict:
    q = f"""
[out:json][timeout:{TIMEOUT}];
node["mountain_pass"="yes"]["name"]({bbox()});
out body;
"""
    return overpass(q, "passes", timeout=TIMEOUT, retries=RETRIES)


def fetch_aerialways() -> dict:
    q = f"""
[out:json][timeout:{TIMEOUT}];
way["aerialway"="cable_car"]({bbox()})->.w;
.w out body geom;
node(w.w);
out body;
"""
    return overpass(q, "aerialways", timeout=TIMEOUT, retries=RETRIES)


def fetch_street_lamps() -> dict:
    q = f"""
[out:json][timeout:{TIMEOUT}];
node["highway"="street_lamp"]({bbox()});
out body;
"""
    return overpass(q, "street-lamps", timeout=TIMEOUT, retries=RETRIES)
