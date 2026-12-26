# Scripts

| Script | Run with | What it does |
|---|---|---|
| `run_all.py` | `npm run data` | The whole pipeline: heightmap, far ring, track, vectors, rail bench and bridges over the drawn rivers, swissALTI3D ground near the line, detail terrain, debug map |
| `common.py` | imported | The world box, the projection, the cache, logged HTTP |
| `heightmap.py` | imported or direct | Copernicus DEM to a 2048 square 16-bit PNG, 64 tiles, a low-res copy |
| `far.py` | imported or direct | The far ring: the same DEM on a 385 square node grid at 236 m, 24.5 km past every box edge, as `heightmap/far.png`, bounds under `far` in `heightmap.json` |
| `sampler.py` | imported | Bilinear elevation lookup on the packed heightmap |
| `osm.py` | imported | Every Overpass query, cached by query text |
| `track.py` | imported | Chains relation 89842 into one St. Moritz to Tirano polyline; `fit_bench` then sets its heights to the swissALTI3D rail bench (lowest 2 m sample within 3 m across the line, 45 m running median), Copernicus only past the Swiss data; `widen_river_bridges` stretches each bridge the Poschiavino or the Ova da Bernina crosses over the 3 by 3 terrain quads around the crossing (so the grid can draw a gully under the deck) and records the crossing as `river` |
| `vectors.py` | imported | Lakes, glaciers, forests, rivers (each river's width measured across the OSM water=river areas every 20 m, the `profile` array of `rivers.bin`), building parts (rectangles inside each footprint, kind, clearance to the neighbours). Forests with an edge over 1.5 km, a broken ring, are left out. `npm run data:offline -- --forests-only` rewrites `forests.bin` alone |
| `streets.py` | imported | Streets, tracks and paths in and around the villages from the OSM centre lines: surface and width per class, cut back from every building part, as `streets.bin`. `npm run data:offline -- --streets-only` rewrites it alone, after `buildings.bin` |
| `roads.py` | imported or direct | The main roads (primary and secondary within 2.5 km of the line, and the whole of main road 29 and SS38 dir/A) as road pieces between junctions: centre lines rounded through the hairpins and moved off the houses, heights read off the served ground and smoothed, straight over bridges and through tunnels, then held to 12 % grade and 4 % change of grade per 10 m (3 % in villages), moved off the railway's bench where road and rail run side by side (not at level crossings, nor where OSM puts the rail in the street: Le Prese, S. Antonio, Tirano), hairpins widened for two PostBuses (one at a time under 12 m radius), single-lane stretches flagged and listed with their cause, roundabouts (`junction=roundabout`) as one-way rings with no guard rail that the car routes drive round, guard rail and gallery sides, car routes, street lamps (OSM `highway=street_lamp` where mapped, else every 32 m in villages, never on the rail bench), and the house parts trimmed back so the road keeps its width, as `roads.bin`. Runs after the detail tiles. `npm run data:offline -- --roads-only` rewrites it, then `streets.bin`, which keeps off the roads |
| `places.py` | imported | Named peaks (with `ele`) and towns, villages and hamlets from OSM nodes, as `places.json` in world metres, for photo names and later panorama labels. `npm run data:offline -- --places-only` rewrites it alone |
| `cablecars.py` | imported or direct | The Diavolezza and Lagalb `aerialway=cable_car` ways (stations and pylons) and the OSM footprint of each station, as `app/engine/cablecars/lines.json`. `npm run data:offline -- --cablecars-only` rewrites it alone |
| `ground.py` | imported or direct | swissALTI3D at every heightmap pixel centre within 60 m of the line, eased back to Copernicus over 80 m more, written into the served tiles and `low.png`; `.cache/heightmap_full.png` stays Copernicus. Also lowers lake surfaces near the line to the swissALTI3D water level where that is lower (Lago di Poschiavo by 4.5 m) |
| `detail.py` | imported or direct | Step 13: swissALTI3D 2 m tiles in a corridor along the Swiss part of the line, listed through swisstopo's STAC API, to the relief the 20 m grid cannot draw, as 5.07 m tiles in `detail/` with `detail/index.json` |
| `topomap.py` | imported or direct | The in-game map: a 2400 px square WebP sheet of the whole box in the style of a Swiss topographic map (hillshade from the served grid with the cached swissALTI3D tiles averaged in, contours, forests with their clearings, glaciers, lakes, rivers, roads, building blocks, cable cars, the railway in red, dashed in tunnels) and `map.json` with its extent and every label (stations, peaks, places, passes, lakes, glaciers) ranked for placement. OSM forest polygons with an edge over 1.5 km are broken multipolygons and left out. `npm run data:offline -- --map-only` rewrites it alone |
| `bathymetry.py` | imported or direct | The measured lake beds swissBATHY3D has in the box (Silsersee, Silvaplanersee, which also holds the Lej da Champfèr) on a 16 m world grid, as depth under each lake's surface, `bathymetry.bin`. Every other lake's bed is shaped in the engine from its published depths (`app/engine/water/bathymetry.ts`). `npm run data:offline -- --bathymetry-only` rewrites it alone |
| `relief.py` | imported or direct | The ground shape for the terrain shader from the served heights: broad curvature, openness, flow and cliff debris as `relief.png`, 512 square RGBA at 81 m. `npm run data:offline -- --relief-only` rewrites it alone |
| `pack.py` | imported | The SERP binary container |
| `debug_map.py` | imported or direct | The step 2 review PNGs |
| `models.ts` | `npm run models` | Raw glTF in `assets/raw/` to Draco GLB in `public/models/`, driven by `models.manifest.json` |
| `lib/color.ts` | imported | The one sRGB to linear conversion the pipeline and its test share |
| `fixtures/test-cube.ts` | imported | The stripping and mirror fixture |
| `fixtures/test-railcar.ts` | imported | The one-material, missing-texture, region-rule fixture |
| `copy-draco.mjs` | `npm run draco` | Copies the Draco decoder out of `three` into `public/draco/` |
| `check-budget.mjs` | `npm run check-budget` | Brotli-compresses every served asset group against its configured size limit |
| `falls.ts` | `npm run falls` | Finds the waterfalls on the served `public/data/` and writes `app/engine/waterfalls/sites.json`. Rerun after `npm run data`; `npm run test:falls` fails while it is stale |
| `shots.ts` | `npm run shots -- <preset>` | Renders review PNGs with Playwright. See `screenshot.md` |
| `tests/start-webgpu.test.ts` | `npm run test:start` | The fast check for every change, about 30 s on the built site: the engine starts on WebGPU without a load error, the High graph and the systems, a whole opening view, no WebGPU validation or page errors, and the no-WebGPU notice. It times nothing |
| `tests/world-webgpu.test.ts` | `npm run test:world -- [--only=line,water,trains,foliage,life,towns,weather,compat]` | The rest of the game in groups, teleporting between sites and waiting for the engine to settle: run the group a change touches, and every group (about 11 minutes) before a big merge. The `line` and `weather` groups hold the fps checks |
| `lib/game-page.ts` | imported | What the two share: server, browser, error watch, and waits on engine frames, ticks and settling |
| `tests/terrain.test.ts` | `npm run test:terrain` | Step 4: the 2 m terrain clamp on 10,000 random points and the preset camera paths, `sampleHeight` against the drawn triangles, track grade, bench and Brusio clearance |

## Setup

The pipeline runs in its own virtualenv, because the system Python has no
rasterio, pyproj or shapely.

```bash
uv venv
uv pip install -r scripts/requirements.txt
```

`npm run data` calls `.venv/bin/python` directly.

## The cache

Nothing is downloaded twice.

| Path | Holds |
|---|---|
| `.cache/dem/*.tif` | Copernicus DEM GLO-30 one-degree tiles: N46 E009 and E010 for the box, N45 E009 and E010 as well for the far ring |
| `.cache/swissbathy3d/` | swissBATHY3D ESRI ASCII grid archives and their STAC items |
| `.cache/swissalti3d/` | swissALTI3D 2 m GeoTIFFs, one per 1 km tile, and the STAC listing pages, each keyed by a hash of its URL |
| `.cache/overpass/<label>-<hash>.json` | One file per Overpass query, keyed by a hash of the query text |
| `.cache/stamps.json` | Input fingerprints per stage, so an unchanged stage is skipped |

Editing a query changes its hash and so refetches. Rerunning an unchanged query
never touches the network. Nothing in `.cache/` is committed.

## Proving the second run is offline

```bash
npm run data
npm run data:offline
```

`--offline` turns any cache miss into an error, and `run_all.py` exits non-zero
if the run made even one network call. Every real fetch is also printed as a
`DOWNLOAD` or `OVERPASS` line, and the run ends with a count, so the log itself
is the proof.

`npm run data:offline -- --buildings-only` rewrites `buildings.bin` alone, in
about a minute. The detail tiles fade their relief around the buildings, so
after a large change to the buildings run the whole pipeline once.

## Overpass

The public instances return 504 on this bounding box often. `common.overpass()`
retries four times, moving to the next mirror each attempt:
overpass-api.de, overpass.kumi.systems, overpass.private.coffee. The buildings
query has a further fallback: if the whole box fails it splits into four
quadrants, each cached on its own, so a later run only refetches the quadrant
that failed.

## Models

`npm run models` reads `scripts/models.manifest.json` and, per entry, strips the
source down to positions, normals and vertex colours, bakes node transforms,
writes palette colours into `COLOR_0`, merges every part into one primitive,
optionally writes a pre-mirrored copy with the winding reversed, and saves a
Draco GLB. It prints raw and brotli sizes per file against the 3 MB limit.

Blender, the gltf-transform CLI and gltfpack are not installed here, so it all
runs through the `@gltf-transform` libraries. That means **glTF and GLB input
only**. FBX, OBJ, DAE and .blend cannot be read.

### Colouring a model

`colors.byMaterial` and `colors.byMesh` paint whole primitives from the names
the source carries. Most kits give you nothing to work with there: Kenney's
models are one material called `colormap` and three meshes called things like
`wheels-front`, with every part's colour held in its UVs. `colors.byRegion`
covers that case. Each rule names an axis and a slab of the model's bounding
box in fractions, so "the roof is the top eighth" becomes
`{ "axis": "y", "from": 0.88, "to": 1, "color": "coachRoof" }`.

A rule cannot paint what has no vertices, and a low-poly coach side is two
triangles from floor to roof. So the pipeline first cuts every triangle that
crosses a band edge, then paints one colour per triangle from its centroid. The
cut is what puts a vertex on the edge; the per-triangle colour is what keeps the
edge hard instead of fading across the quad between two bands.

### Missing texture files

A downloaded GLB often points at an external `Textures/colormap.png`, and a
plain reader dies with ENOENT on one of those. `LenientIO` in `models.ts` skips
a missing image, names it in the log and carries on, because every texture is
stripped a moment later anyway. A missing `.bin` is still fatal: that one holds
the geometry.

### Fixtures

The two test models are generated in code and written to
`public/models/fixtures/`, which is git-ignored and skipped by
`check-budget.mjs`, so they never reach the repo or the budget. Real converted
models go directly in `public/models/` and are committed.

`npm run test:models` checks both: no animations, skins, cameras, textures or
texture coordinates, one primitive, the palette colours the manifest asked for,
transforms baked, the winding outward on every triangle, the mirrored copy's
marked face on the far side, and each of the railcar's bands where the manifest
put it.

### Which way a model faces, and how big it is

Every output model faces **+z** with **+y** up, and is in metres. The manifest
says what the source file did and the pipeline turns it:

```json
"orient": { "forward": "+x", "up": "+y" },
"scale": 2.0
```

`forward` and `up` have to be perpendicular. The rotation is built from the
source's own right, up and forward vectors, so it has determinant +1 and the
triangle winding survives; a reflection would turn the inverted-hull outline
inside out.

`scale` is metres per source unit. One number scales uniformly. Three, as
`[x, y, z]`, scale the axes separately, which distorts the model, so an entry
that uses three has to say why in its own `$comment`. Normals are divided by
the same factors and renormalised, because a non-uniform scale bends a normal
the other way from its surface.

Both run before the colour rules, so `byRegion` axes and any measurement in the
run log are in output axes and metres.

One trap worth knowing: `strip()` runs `dedup()`, which collapses identical
accessors so several primitives share one array. Anything that rewrites
positions or normals has to walk each accessor once, not once per primitive.
The railcar fixture's three boxes have identical normals, and rotating them
three times while rotating positions once turned 136 of 148 triangles inward.

### Colouring from the kit's own texture

Kenney's kits give a model one material and one 512 by 512 palette texture, and
carry the design in the UVs: window, door, stripe and underframe are separate
swatches on one mesh. `colors.byTexture` samples that texture, so every one of
those shapes stays exactly where the kit put it.

```json
"colors": {
  "byTexture": { "cells": { "1": "coachWindow", "9": "bogie", "11": "rhbRed" } }
}
```

A key is a texture cell: a column, `"11"`, or a column and row, `"11,3"`. The
more specific one wins. The value is a palette name or a literal `#rrggbb`.

Two things had to be right.

The grid is **16 by 4**, not 16 by 16. Each cell holds a vertical gradient that
the UVs walk to shade a face, so counting sixteen rows splits one swatch across
four cells and most faces read as spanning two. With 16 by 4, `train-electric-city-a`
uses seven swatches and no triangle spans two.

The swatch is identified by its **cell**, never by the sampled pixel. Inside one
cell the colours run a long way: the lightest body grey `#bdc5ed` is nearer the
window blue `#b7d4f6` in RGB than it is to the rest of its own swatch, so a
nearest-colour match would paint body panels as glass.

glTF puts the texture coordinate origin at the **top left**, so v grows
downward. Reading it the other way up samples the wrong swatch, and on a Kenney
colormap that is silent rather than an error, because the top third of the image
is solid black.

To write the rules, list what the file really uses:

```
npm run models -- --swatches=track-tile
```

It prints every cell with its triangle count, the pixels sampled inside it, and
where those triangles sit in the model, which is how a cell is recognised as a
roof, a bogie or a window band. An unmapped swatch is an error that prints the
same list rather than a silent default.

A mesh named in `colors.byMesh` is skipped by the swatch pass and painted whole
by name. Kenney puts the bogie frames on the same swatch as the car body, so
the swatch alone cannot tell a red body side from a dark bogie.

### Taking one part out of a model

`drop` deletes a node and everything under it. Kenney parents the bogies and the
pantograph under the car body, so dropping the body to get at a bogie leaves
nothing. `keep` is the other way round: it names the meshes to keep and deletes
every other mesh, leaving the node tree alone so a kept child survives its
parent losing its geometry. A model that ends up with no geometry is an error.

### Models written in code

A manifest id with a generator registered in `GENERATORS` writes its own source
into `assets/raw/` when the file is missing (used by test fixtures).

## Brotli

`check-budget.mjs` calls Node's `zlib.brotliCompressSync` with
`BROTLI_PARAM_QUALITY: 5`, matching `brotli -q 5` without requiring a local CLI.

## The binary format

`pack.py` writes and `app/engine/data/unpack.ts` reads the SERP container:

```
bytes 0..3    magic "SERP"
bytes 4..7    uint32 little-endian header length
bytes 8..     header, UTF-8 JSON, zero-padded to a 4-byte boundary
then          each array's bytes, in header order, little-endian
```

The header lists every array as `{name, dtype, shape, offset, length, scale}`.
Multiply by `scale` to get metres. Coordinates are world metres quantised to
0.1 m and stored as int32, which compresses far better than float32 and is finer
than anything visible at one world unit per metre.
Names, station records and tunnel spans live in the header as JSON.
