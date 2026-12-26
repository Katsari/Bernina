# Assets

Every third-party model, font, and geodata source rendered in Bernina, with its URL and license. Required attributions also appear in the in-app credits menu (`app/data/credits.ts`, rendered by `app/components/hud/Credits.vue`).

## 3D models

Trains, tracks, bridges, fences, rocks, trees, shrubs, flowers, buildings, cable cars, soaring birds, and underwater plants are generated in code (`app/engine/`). The six external models below are loaded at runtime from `public/models/`:

### Poly Pizza (CC-BY 3.0, credit required)

| File | Model | Author | Source URL | License |
| --- | --- | --- | --- | --- |
| `animals/ibex.glb` | "Goat" (used as ibex) | Poly by Google | https://poly.pizza/m/d7dImmjtF8E | CC-BY 3.0 |
| `animals/bernese.glb` | "Dog" (Bernese mountain dog) | Poly by Google | https://poly.pizza/m/3fn1S0FAyCI | CC-BY 3.0 |
| `animals/eagle.glb` | "Golden eagle" (perched) | Poly by Google | https://poly.pizza/m/2YF1DGWp4vx | CC-BY 3.0 |

### Poly Pizza (CC0 1.0)

| File | Model | Author | Source URL | License |
| --- | --- | --- | --- | --- |
| `animals/cow.glb` | "Cow", brown | Quaternius | https://poly.pizza/m/26zM1outCr | CC0 1.0 |
| `animals/cow-b.glb` | "Cow", black and white | Quaternius | https://poly.pizza/m/5XSc2Fka3F | CC0 1.0 |

### Sketchfab (CC BY-NC-SA 4.0, credit required)

| File | Model | Author | Source URL | License |
| --- | --- | --- | --- | --- |
| `cars/gr86.glb` | "2022 Toyota GR86 - EU" | Ddiaz Design | https://sketchfab.com/3d-models/2022-toyota-gr86-eu-2724aadbf88b4706a26cf7d1b2332d0c | CC BY-NC-SA 4.0 |

Optimized by `scripts/car-model.ts` (scaled to meters, hidden interior geometry removed, embedded textures stripped for TSL materials, Draco compressed to ~612 KB brotli). Note that CC BY-NC-SA 4.0 restricts use to non-commercial unless replaced.

## Geodata

| Dataset | Source | License |
| --- | --- | --- |
| Elevation | Copernicus DEM GLO-30 (`COP-DEM-GLO-30-F`), AWS bucket `copernicus-dem-30m` | Copernicus DEM GLO-30-F license (adaptation and redistribution allowed with required notices) |
| Track, stations, water, glaciers, forests, buildings | OpenStreetMap contributors via Overpass (`scripts/osm.py`) | ODbL 1.0 |
| Lake beds (Silsersee, Silvaplanersee, Lej da Champfèr) | swissBATHY3D 1 m grids, Federal Office of Topography swisstopo (`scripts/bathymetry.py`) | swisstopo OGD terms (source reference required) |
| Detail relief near the line | swissALTI3D 2 m, Federal Office of Topography swisstopo (`scripts/detail.py`) | swisstopo OGD terms (source reference required) |
| Swiss building eaves and ridge heights | swissBUILDINGS3D 3.0, Federal Office of Topography swisstopo (`scripts/swissbuildings.py`) | swisstopo OGD terms (source reference required) |

### Required geodata notices

The heights are adapted (resampled to 20 m with the railway corridor cut in), so Article 6(b) and 6(c) of the Copernicus license apply. Both notices appear verbatim in `app/data/credits.ts`:

- "produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved"
- "The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30"

swisstopo attribution shown in the credits panel: `"Source: Federal Office of Topography swisstopo"`.
OpenStreetMap attribution shown in the credits panel: `"© OpenStreetMap contributors"`.

Exact Copernicus DEM tiles used (meters above EGM2008 geoid, unexaggerated):

- `Copernicus_DSM_COG_10_N46_00_E009_00_DEM`
- `Copernicus_DSM_COG_10_N46_00_E010_00_DEM`

## Audio and textures

- **Audio:** Zero audio files shipped; every sound and music cue is synthesized at runtime.
- **Textures:** Procedural or baked from the project's own heightmap and landcover pipeline.

## Decoders and fonts

- `public/draco/draco_decoder.wasm` and `draco_wasm_wrapper.js` are Google's Draco 3D mesh decoder copied from `three/examples/jsm/libs/draco/gltf/` by `scripts/copy-draco.mjs`, licensed under Apache License 2.0 (https://github.com/google/draco/blob/master/LICENSE).
- `public/fonts/oswald-bold.woff` is Oswald Bold (The Oswald Project Authors, https://github.com/googlefonts/OswaldFont), SIL Open Font License 1.1 (license shipped in `public/fonts/Oswald-OFL.txt`). Subset to Latin (22 KB) for the railway-poster photo frame, plus a 3.7 KB WOFF2 subset inlined in `app/spa-loading-template.html`.

## Loading screen

`public/loading/{morning,golden,night}.webp` are rendered directly from the app (`npm run loading-art -- --frames`); no third-party artwork is used.
