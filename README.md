# Bernina

> Fly as a golden eagle, ride the Bernina Express, or drive the Alpine pass from St. Moritz to Tirano in WebGPU.

![Red Bernina Express train crossing a stone viaduct over a turquoise Alpine river under sunlit mountains](docs/hero.jpg)

**Live site:** [bernina.mgabriela.com](https://bernina.mgabriela.com)

Bernina is a stylized 3D web experience built with Nuxt 4 and Three.js (`WebGPURenderer` and TSL shaders with a WebGL2 fallback). The terrain, railway, lakes, rivers, roads, forests, and villages are built from real elevation and map data across the Bernina valley in the Swiss Alps.

## Features

- **Real Alpine geography:** Terrain uses Copernicus 30 m elevation data with swisstopo swissALTI3D detail along the line; tracks, lakes, rivers, forests, roads, and buildings come from OpenStreetMap.
- **Gouache painterly renderer:** WebGPU render pipeline with WebGL2 fallback, golden-hour light shafts, mirror-like alpine lakes, starry nights, seasons, and dynamic weather.
- **Fly, race, ride, or drive:** Soar as a golden eagle (or free camera), race the train in Eagle vs. Express challenges, ride inside a panorama coach, or switch to drive mode along the mountain roads with suspension, headlights, and traffic.
- **Living valley:** Red Bernina Express trains follow the real service pattern and cross at real stations, alongside yellow PostBuses, Diavolezza cable cars, grazing cows, ibex, chamois, eagles, and paragliders.
- **Photo missions and journal:** Find postcard viewpoints and wildlife for your journal, pause time in photo mode, and export shots with vintage frames and a 1920s railway-poster filter.
- **Keyboard, touch, and controller:** Works with keyboard and mouse, touch controls, or Xbox, PlayStation, and Switch controllers.

## Quick start

Requires Node.js 24.11 or newer. Processed world data in `public/data/` is committed, so the app runs without running the Python pipeline (`npm run data` rebuilds it; see `scripts/README.md`).

```bash
npm install
npm run dev
```

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Nuxt dev server on `http://localhost:3000` |
| `npm run build` | Generate the static site into `.output/public/` |
| `npm run typecheck` | Run `vue-tsc` over the app and engine, plus `tsc` over `scripts/` |
| `npm run check-budget` | Fail if any asset group exceeds its size budget |
| `npm run test:painterly` | Run painterly palette, surface, and atmosphere checks |
| `npm run test:bird` | Run golden eagle flight, motion, and race checks |
| `npm run shots -- <preset>` | Capture Playwright review renders (see `scripts/screenshot.md`) |
| `npm run deploy` | Build and deploy static assets to Cloudflare Workers |

See `package.json` for the full list of per-area `npm run test:*` suites (data, terrain, flight, trains, water, roads, drive, foliage, weather, audio, cameras, missions, buildings).

---

<details>
<summary><strong>Controls (keyboard, touch, and controller)</strong></summary>

The first visit plays a short intro flight over the Brusio spiral. Press `?` in the app for on-screen hints adapted to the last input device you used.

### Keyboard and mouse

| Key | Action |
| --- | --- |
| Drag on the view | Steer, or look around on a train |
| Mouse wheel | Throttle in flight; zoom on a train |
| `Esc` | Close the top panel, or pause and resume |
| `W` / `S` | Throttle faster or slower, down to a hover |
| `A` / `D` | Slide left or right |
| `Space` or `E` / `Shift` or `Q` | Climb or descend |
| Arrow keys | Steer, or look around on a train |
| `1` to `5` | Jump to Lago Bianco, Alp Grüm, Poschiavo, Brusio, or Morteratsch |
| `C` | Next camera (flight, train, ride, cinematic) |
| `F` | Fly beside the nearest train |
| `R` | Ride the train within 150 m; press again to leave |
| `P` | Take a photo |
| `O` | Photo mode (freeze time, free camera, frames and filters) |
| `J` | Open journal (postcards, photos, animals, discoveries) |
| `M` | Open map (zoom, pan, select a place to fly there) |
| `H` | Hide or show the HUD |
| `?` | Show controls |
| `` ` `` | Toggle debug stats (fps, frame time, draw calls, triangles) |

Enable **Steer with the mouse** in the menu to capture the pointer (`Esc` releases it and pauses).

### Touch

| Gesture | Action |
| --- | --- |
| Lower left | Virtual stick to steer or look around |
| Lower right | Drag up or down to climb or sink, sideways to slide |
| Right edge slider | Throttle (double tap for cruise speed) |
| Two-finger tap | Next camera |
| On-screen buttons | Photo button and Menu sheet (Map, Journal, Pause, Camera, Places, Help, Settings) |

### Controller

Supports Xbox, DualShock 4, DualSense, Switch Pro, 8BitDo, and standard XInput pads (listed as PlayStation / Xbox / Nintendo).

| Control | Action |
| --- | --- |
| Left stick | Steer, or look around on a train |
| Right stick | Climb, sink, and slide, or look around on a train |
| `L2`/`LT`/`ZL` and `R2`/`RT`/`ZR` | Slower and faster, or zoom on a train |
| `Cross` / `A` / `B` | Take a photo, or confirm in menus |
| `Circle` / `B` / `A` | Close panel or leave photo mode |
| `Square` / `X` / `Y` | Photo mode |
| `Triangle` / `Y` / `X` | Journal |
| `L1` / `LB` / `L` | Next camera |
| `R1` / `RB` / `R` | Ride train within 150 m, or fly beside it |
| `Options` / `Menu` / `Plus` | Pause |
| `Touchpad` or `Share` / `View` / `Minus` | Map |
| D-pad | Navigate menus, map, and journal |

</details>

<details>
<summary><strong>Deploy on Cloudflare Workers and caching headers</strong></summary>

`npm run build` (`nuxt generate`) outputs a static bundle into `.output/public/` with no server functions. `wrangler.toml` deploys it as Cloudflare Workers static assets:

```bash
npx wrangler login
npm run deploy
```

`public/_headers` sets cache policy at the edge:

- `/_nuxt/*` carries content hashes and caches for 1 year (`immutable`).
- `/draco/*` serves `.wasm` with `Content-Type: application/wasm` and caches for 1 week.
- `/data/*` and `/models/*` keep stable file names and cache for 1 day with 7-day `stale-while-revalidate`.
- `/` uses `no-cache` so new deployments appear on the next visit.

</details>

<details>
<summary><strong>Repository layout</strong></summary>

```text
app/
  pages/index.vue       Main page mounting the 3D canvas
  components/hud/       Vue UI: HUD, dock, menu, journal, photo modal, credits
  engine/               Plain TypeScript 3D engine (no Vue; see app/engine/README.md)
public/data/            Processed Alpine terrain, tracks, water, forests, and buildings
public/models/          Draco-compressed GLB models
scripts/                Data pipeline, Playwright shots, HUD/camera checks, budget check
ASSETS.md               Every model and data source with URL and license
STYLE.md                Art direction for light, ground, vegetation, water, and trains
```

</details>

## Credits

Data sources and 3D model licenses are listed in [ASSETS.md](./ASSETS.md) and inside the app's menu credits. Elevation data is Copernicus DEM GLO-30 and swisstopo swissALTI3D; map data is copyright OpenStreetMap contributors under the ODbL.

## License

[MIT](./LICENSE)
