# Bernina

Bernina is a Nuxt 4 web experience where you fly as a golden eagle, switch to a free camera, ride the Bernina Express, or drive along the Alpine pass from St. Moritz to Tirano in Three.js (`WebGPURenderer` and TSL shaders with WebGL2 fallback). Terrain, tracks, lakes, rivers, forests, roads, and buildings come from Copernicus DEM, swisstopo swissALTI3D, and OpenStreetMap.

## Where to look

| Area | Path |
| --- | --- |
| Art direction (light, ground, vegetation, water, trains) | `STYLE.md` and `app/engine/painterly/look/` |
| Models, textures, and licenses | `ASSETS.md` |
| 3D engine module map | `app/engine/README.md` |
| Data pipeline and regenerating `public/data/` | `scripts/README.md` |
| Playwright visual checks and review shots | `scripts/screenshot.md` |

## Architecture rules

1. **World coordinates:** One world unit is one meter, Y is up, and the origin is the center of the bounding box. Use the shared `toWorld()` and `fromWorld()` helpers.
2. **Engine and UI boundary:** Keep all 3D code inside `app/engine/` as plain TypeScript with no Vue imports (except `shallowReactive` in `app/engine/api/state.ts`). Vue components under `app/components/hud/` read the read-only state object and send typed commands without importing Three.js or mutating the scene directly.
3. **Renderer and materials:** Use `WebGPURenderer` (with WebGL2 fallback) and TSL nodes only; do not add new GLSL. Build visible materials from the shared factories in `app/engine/materials/` (`materials/nodes/lib/gouache-light.ts`) rather than ad hoc inside feature modules.
4. **Desktop quality tiers:** Maintain High (upscaled with TAAU, cascaded shadows, GTAO, color grade, and bloom) and Ultra (full scale with TRAA). Changes to Ultra must not regress High frame times.
5. **Asset budgets:** Run `npm run check-budget` before committing so no asset group exceeds its size limit.
6. **GPU lifecycle:** Dispose every GPU resource you create, and allocate nothing inside the per-frame loop.
7. **TypeScript and Vue:** Keep strict TypeScript (no `any`), `<script setup lang="ts">`, and typed props/emits.
8. **Writing and commits:** Use Conventional Commits without AI attribution. Keep comments short and explain why rather than restating the code.

## Resource guardrails

- On low-RAM machines, serialize heavy commands (typecheck, builds, tests, Playwright renders) with `NODE_OPTIONS=--max-old-space-size=2048` and stop dev servers or headless browsers immediately after use.
- Run targeted test suites (`npm run test:<area>`) before full visual renders.

## Commands

- `npm run dev`: Start the Nuxt dev server (`http://localhost:3000`)
- `npm run build`: Generate static output into `.output/public/`
- `npm run typecheck`: Run `nuxt typecheck` and `tsc -p tsconfig.scripts.json`
- `npm run check-budget`: Verify bundle and asset size budgets
- `npm run test:*`: Area test suites (`test:painterly`, `test:bird`, `test:render`, `test:terrain`, `test:foliage`, `test:water`, `test:trains`, `test:weather`, `test:drive`, `test:start`, and others in `package.json`)
- `npm run data`: Regenerate `public/data/` from cached downloads
