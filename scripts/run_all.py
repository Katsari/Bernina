#!/usr/bin/env python3
"""The data pipeline. `npm run data`. Every download is cached under `.cache/`; `--offline` turns a
cache miss into an error.

  npm run data -- --force          rebuild every stage from the cache
  npm run data -- --skip-map       no debug render
  npm run data:offline -- --rivers-only    rewrite rivers.bin, then streets.bin
  npm run data:offline -- --streets-only   rewrite streets.bin alone
  npm run data:offline -- --places-only    rewrite places.json alone
  npm run data:offline -- --roads-only     rewrite roads.bin, then streets.bin
  npm run data:offline -- --cablecars-only rewrite cablecars/lines.json alone
  npm run data:offline -- --relief-only    rewrite relief.png alone
  npm run data:offline -- --land-cover-only     rewrite landcover.png alone
  npm run data:offline -- --forests-only   rewrite forests.bin alone
  npm run data:offline -- --bathymetry-only rewrite bathymetry.bin alone
"""
from __future__ import annotations

import sys
import time

import numpy as np

import osm
import pack
import track as track_mod
import vectors
from common import OUT, cached_get, ensure_dirs, fetch_log, log, set_offline, world_to_utm


def stage_track(force: bool):
    from sampler import Heights

    heights = Heights()
    raw = osm.fetch_track()
    stations = osm.fetch_stations()
    t = track_mod.build(raw, stations, heights)
    write_track(t)
    return t


def write_track(t):
    pack.write(
        OUT / "track.bin",
        {
            "points": (pack.quantise(t["points"]), pack.DM),
            "distances": (pack.quantise(t["distances"]), pack.DM),
        },
        {
            "kind": "track",
            "lengthMetres": t["lengthMetres"],
            "resampleMetres": track_mod.RESAMPLE_M,
            "relation": osm.BERNINA_RELATION,
            "elevationSource": t["elevationSource"],
            "benchSpans": t.get("benchSpans", []),
            "maxRawGrade": t["maxRawGrade"],
            "steepFraction": t["steepFraction"],
            "stations": t["stations"],
            "tunnels": t["tunnels"],
            "bridges": t["bridges"],
            "passages": t.get("passages", []),
        },
    )
    log(f"  track.bin: {(OUT / 'track.bin').stat().st_size / 1024:.0f} KB raw")


def stage_bench(t):
    """Runs after the vectors: the detail corridor, which decides which 2 m tiles are cached, needs `lakes.bin`."""
    import detail

    shape, _ = detail.corridor()
    urls = detail.source_tiles(shape)
    paths = {km: cached_get(u, u.rsplit("/", 1)[1], subdir=detail.RAW_DIR) for km, u in urls.items()}
    mosaic = detail.Mosaic(paths)
    header, rivers = pack.read(OUT / "rivers.bin")
    coords = rivers["coords"].astype(np.float64) * pack.DM
    offsets = rivers["offsets"]
    lines = [coords[offsets[k] : offsets[k + 1]] for k in range(len(offsets) - 1)]
    # The rivers `app/engine/water/rivers.ts` draws; the other streams are only heard.
    drawn = {"Ova da Bernina", "Poschiavino", "Torrente Poschiavino"}
    culverts = header.get("culverts", [0] * len(lines))
    crossings = track_mod.widen_river_bridges(
        t,
        [l for l, name, c in zip(lines, header["names"], culverts) if name in drawn and not c],
        [l for l, name, c in zip(lines, header["names"], culverts) if name not in drawn and not c],
    )
    listed = ", ".join(f"{c['chainage']:.0f} m {c['kind']}" for c in crossings)
    log(f"  drawn river crossings: {listed}")
    track_mod.fit_bench(t, mosaic.sample, detail._to_lv95)
    write_track(t)
    # The ground within 60 m of the line from the same model the rails now
    # follow, so the corridor cuts a small bench and not a Copernicus bank.
    import ground

    ground.run(t, mosaic.sample, detail._to_lv95)


def _write_polys(path, polys, kind, extra=None):
    coords, offsets, names, tags = vectors.rings_to_arrays(polys)
    meta = {"kind": kind, "count": len(offsets) - 1, "names": names}
    if extra:
        meta.update(extra)
    pack.write(
        path,
        {"coords": (pack.quantise(coords), pack.DM), "offsets": (offsets, 1.0)},
        meta,
    )
    log(f"  {path.name}: {len(offsets) - 1} polygons, {len(coords)} vertices, "
        f"{path.stat().st_size / 1024:.0f} KB raw")


def stage_vectors(heights):
    raw_water = osm.fetch_water()
    lakes = vectors.build_lakes(raw_water)
    # The median along the shoreline, which is at water level; on Lago Bianco, a dammed lake, the
    # centroid sample is 11 m below its shore.
    surfaces = []
    for poly, _ in lakes:
        ring = np.array(poly.exterior.coords)
        shore = heights.at_utm(*world_to_utm(ring[:, 0], ring[:, 1]))
        surfaces.append(float(np.median(shore)))
    _write_polys(OUT / "lakes.bin", lakes, "lakes", {"surfaceElevation": surfaces})
    stage_bathymetry()

    _write_polys(OUT / "glaciers.bin", vectors.build_glaciers(osm.fetch_glaciers()), "glaciers")
    _write_polys(OUT / "forests.bin", vectors.build_forests(osm.fetch_forests()), "forests")

    vectors.write_rivers(OUT / "rivers.bin", vectors.build_rivers(osm.fetch_rivers(), osm.fetch_water()))

    stage_buildings(heights)
    stage_places()

    import cablecars

    cablecars.run()


def stage_bathymetry():
    import bathymetry

    bathymetry.main()


def stage_places():
    import places

    places.run()


def stage_streets():
    import streets

    streets.run()


def stage_buildings(heights):
    rows, names, tagged = vectors.build_buildings(osm.fetch_buildings())
    if rows:
        arr = np.array(rows, dtype=np.float64)
        centres = arr[:, 0:2]
        size = arr[:, 2:4]
        ground = heights.at_utm(*world_to_utm(centres[:, 0], centres[:, 1]))
    else:
        centres = np.zeros((0, 2))
        size = np.zeros((0, 2))
        arr = np.zeros((0, 12))
        ground = np.zeros(0)
    pack.write(
        OUT / "buildings.bin",
        {
            "centres": (pack.quantise(centres), pack.DM),
            "size": (pack.quantise(size), pack.DM),
            # 0.001 rad is 0.06 degrees, far finer than a building box needs.
            "angle": (np.rint(arr[:, 4] * 1000).astype(np.int32), 0.001),
            "height": (pack.quantise(arr[:, 5]), pack.DM),
            "ground": (pack.quantise(ground), pack.DM),
            "idHash": (arr[:, 6].astype(np.int32), 1.0),
            # Byte columns last, so every int32 column stays 4-byte aligned.
            "flags": (arr[:, 7].astype(np.uint8), 1.0),
            "clearance": (np.clip(np.rint(arr[:, 8:12] / pack.DM), 0, 255).astype(np.uint8), pack.DM),
        },
        {
            "kind": "buildings",
            "count": len(arr),
            "withHeightTag": tagged,
            "defaultHeightMetres": vectors.DEFAULT_BUILDING_HEIGHT,
            "namedIndices": [i for i, n in enumerate(names) if n],
            "names": [n for n in names if n],
        },
    )
    log(f"  buildings.bin: {len(arr)} parts, "
        f"{(OUT / 'buildings.bin').stat().st_size / 1024:.0f} KB raw")


def main() -> int:
    args = set(sys.argv[1:])
    offline = "--offline" in args
    force = "--force" in args
    set_offline(offline)
    ensure_dirs()

    started = time.time()
    log(f"pipeline start{' (offline)' if offline else ''}")

    if "--buildings-only" in args:
        from sampler import Heights

        stage_buildings(Heights())
        stage_streets()
        log(f"buildings done in {time.time() - started:.1f} s")
        return 0

    if "--rivers-only" in args:
        vectors.write_rivers(OUT / "rivers.bin", vectors.build_rivers(osm.fetch_rivers(), osm.fetch_water()))
        stage_streets()
        log(f"rivers done in {time.time() - started:.1f} s")
        return 0

    if "--streets-only" in args:
        stage_streets()
        log(f"streets done in {time.time() - started:.1f} s")
        return 0

    if "--cablecars-only" in args:
        import cablecars

        cablecars.run()
        log(f"cablecars done in {time.time() - started:.1f} s")
        return 0

    if "--roads-only" in args:
        import roads

        roads.run()
        stage_streets()
        log(f"roads done in {time.time() - started:.1f} s")
        return 0

    if "--map-only" in args:
        import topomap

        topomap.run()
        log(f"map done in {time.time() - started:.1f} s")
        return 0

    if "--relief-only" in args:
        import relief

        relief.run()
        log(f"relief done in {time.time() - started:.1f} s")
        return 0

    if "--land-cover-only" in args:
        import land_cover

        land_cover.run()
        log(f"land cover done in {time.time() - started:.1f} s")
        return 0

    if "--forests-only" in args:
        _write_polys(OUT / "forests.bin", vectors.build_forests(osm.fetch_forests()), "forests")
        log(f"forests done in {time.time() - started:.1f} s")
        return 0

    if "--bathymetry-only" in args:
        stage_bathymetry()
        log(f"bathymetry done in {time.time() - started:.1f} s")
        return 0

    if "--places-only" in args:
        stage_places()
        log(f"places done in {time.time() - started:.1f} s")
        return 0

    import heightmap

    meta = heightmap.run(force=force)
    log(f"heightmap: {meta['minElevation']:.1f} m to {meta['maxElevation']:.1f} m")

    import far

    far.run(force=force)

    from sampler import Heights

    heights = Heights()

    log("track:")
    t = stage_track(force)

    log("vectors:")
    stage_vectors(heights)

    log("bench:")
    stage_bench(t)

    # After the vectors: the detail layer is faded out under the forests and
    # around the buildings those write.
    import detail

    log("detail:")
    detail.run(force=force)

    # After the detail tiles: the road profiles are read off the drawn ground.
    log("roads:")
    import roads

    roads.run()

    # After the roads and the bench: streets keep off both.
    log("streets:")
    stage_streets()

    # After the ground stage: the bake reads the served tiles it patched.
    import relief

    log("relief:")
    relief.run()

    # After relief: the land cover reads its flow and debris.
    import land_cover

    log("land cover:")
    land_cover.run()

    import topomap

    log("map:")
    topomap.run()

    if "--skip-map" not in args:
        log("debug map:")
        import debug_map

        debug_map.run()

    calls = fetch_log()
    log(f"pipeline done in {time.time() - started:.1f} s, {len(calls)} network call(s)")
    for c in calls:
        log(f"  network: {c}")
    if offline and calls:
        log("FAIL: --offline run made network calls")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
