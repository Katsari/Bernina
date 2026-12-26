// Run with `npm run test:foliage`.
import { GouacheMaterial } from '../../app/engine/materials/nodes/lib/gouache-light'
import { readFileSync } from 'node:fs'
import { Box3, Color, DataTexture, Frustum, Matrix4, PerspectiveCamera, StorageBufferAttribute, Vector3, Vector4 } from 'three/webgpu'
import { uniform } from 'three/tsl'
import { advanceGust, gustAt, GUST_SPEED_CALM, GUST_SPEED_STORM, GUST_TILE_ALONG, TREE_GUST_LEAN, windShow, type GustDrift } from '../../app/engine/weather/wind'
import { NOISE_SIZE, noiseTexels } from '../../app/engine/materials/nodes/lib/noise'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { createRockMaterial } from '../../app/engine/materials/nodes/foliage'
import { createImpostorMaterial } from '../../app/engine/materials/nodes/foliage-impostors'
import { createPlantMaterial } from '../../app/engine/materials/nodes/foliage-plants'
import { createBladeMaterial, createTuftField } from '../../app/engine/materials/nodes/foliage-blades'
import { WEATHER, windStrength } from '../../app/engine/weather/director'
import { FootprintIndex } from '../../app/engine/foliage/footprints'
import { planStreets, StreetCover, SURFACE } from '../../app/engine/buildings/streets'
import { roadCover } from '../../app/engine/roads/cover'
import { EMPTY_SLOT, LayerPages, PAGE_INSTANCES, PagePool, rankOf } from '../../app/engine/foliage/pages'
import type { Cell } from '../../app/engine/foliage/cells'
import { keepAt, type DrawSettings } from '../../app/engine/foliage/cells'
import { villageMask } from '../../app/engine/foliage/village'
import { BROADLEAF_JITTER, BROADLEAF_TOP, VINEYARD_CENTRE, VINEYARD_REACH, VINEYARD_SUN, VINEYARD_TOP } from '../../app/engine/foliage/south'
import { buildChunkArrays, CHUNK_PIXELS, GroundPainter, VERTEX_FIELDS } from '../../app/engine/terrain/chunk-build'
import { palette } from '../../app/engine/palette'
import { flightPreset, flightStart, FLIGHT_PRESETS } from '../../app/engine/flight/presets'
import { FOLIAGE_QUALITY, FoliageLayers, inBand, TREE_SWAY, type Band } from '../../app/engine/foliage/layers'
import {
  BOULDER_MAX_BURIAL,
  BOULDER_SHAPES,
  BOULDER_TRACK_CLEARANCE,
  BOULDERS,
  BOULDERS_STEP,
  COVER_MARGIN,
  createSite,
  decodeRockKind,
  generateCell,
  hash01,
  MEADOW,
  MEADOW_HIGH,
  MEADOW_LOW,
  pointInRing,
  ROCK_RIVER_CLEARANCE,
  ROCK_STRETCHES,
  rockHeight,
  rockRadius,
  rockSeat,
  terrainShape,
  type RockPose,
  SCATTER_TRACK_CLEARANCE,
  SHORE_LAKES,
  shoreLakeBox,
  SHRUB_HIGH,
  SHRUB_LOW,
  SHRUB_TRACK_CLEARANCE,
  SHRUBS,
  STREAM_BED_REACH,
  TREE_TRACK_CLEARANCE,
  TREES,
  VARIANTS,
  vineyardSite,
  type CellData,
  type LayerSpec,
} from '../../app/engine/foliage/placement'
import { toWorld, WORLD } from '../../app/engine/geo'
import type { PolygonHeader } from '../../app/engine/data/unpack'
import { unpack } from '../../app/engine/data/unpack'
import { loadWorldData } from '../../app/engine/world-data'
import { BOULDER_MODELS, FIRST_CASTING_STONE, FIRST_STONE, FIRST_WHALEBACK, ROCK_MODELS, rockShapes } from '../../app/engine/foliage/rock-shapes'
import { PEBBLE_SIZE, STONE_CELL, STONE_SIZE, STONES } from '../../app/engine/foliage/stones'
import { inFlowerPasture, looseWeight } from '../../app/engine/foliage/ground-rules'
import type { LandCoverSample } from '../../app/engine/terrain/land-cover'
import {
  RIPRAP_LAKE_REACH,
  RIPRAP_OUTER,
  RIPRAP_TRACK_CLEARANCE,
  SHORE_STONE_LAND,
  SHORE_STONE_WATER,
  SHORE_STONES,
  WHALEBACK_LAND,
  WHALEBACK_MAX_BURIAL,
  WHALEBACK_WATER,
  WHALEBACKS,
} from '../../app/engine/foliage/shore'
import { lakeSurfaces } from '../../app/engine/water/lakes'
import { BROADLEAF_GROUP, BROADLEAF_KINDS, broadleafKind, FLOWER_GROUP, isBentPine, packTrees, SHRUB_GROUP, SHRUB_NEAR_GROUP, TREE_GROUPS, treeShapes, TUFT_GROUP } from '../../app/engine/foliage/plants'
import { GROUND_MEADOW, GROUND_ROCK, slopeClass } from '../../app/engine/terrain/chunk-build'
import { bladeColours, bladeCount, BLADE_GRIDS, GRASS_SWAY, bladeHeight, bladeTuft, TUFT_TRIANGLES, GRASS_TEXEL_METRES, GrassMap, grassAt, orderRadius, SKIRT_REACH, tuftCount, type GrassSample, type TuftPlace } from '../../app/engine/foliage/grass-map'
import { resnap } from '../../app/engine/water/rivers'
import { isSlim, WATERWAY } from '../../app/engine/water/river-width'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const started = performance.now()
const data = await loadWorldData(fetchBytes)
const field = data.field
const footprints = new FootprintIndex(data.buildings, field.size * field.metresPerPixel)
const site = createSite(field, data.forest, data.glacier, data.lakes, data.line, (x, z) => footprints.covers(x, z), data.rivers, data.atlas)
// As the foliage system does once the land cover arrives.
if (data.landCover) site.landCover = data.landCover
site.noise = { data: noiseTexels(), size: NOISE_SIZE }
console.log(`world loaded in ${((performance.now() - started) / 1000).toFixed(1)} s`)

/**
 * Triangles each tree or shrub instance costs: its group's padded vertex
 * count, which is what the GPU runs and `renderer.info` reports.
 */
const TREE_TRIANGLES = packTrees(TREE_GROUPS.map((group) => treeShapes(group))).groups.map((g) => g.vertices / 3)
const SCATTER_TRIANGLES = [TREE_TRIANGLES[TUFT_GROUP]!, TREE_TRIANGLES[FLOWER_GROUP]!]
const ROCK_TRIANGLES = rockShapes().map((shape) => shape.triangles)

const glaciers = unpack<PolygonHeader>(readFileSync('public/data/glaciers.bin').buffer as ArrayBuffer)
function inPolygons(packed: ReturnType<typeof unpack<PolygonHeader>>, x: number, z: number): boolean {
  const coords = packed.metres('coords')
  const offsets = packed.raw.offsets as Int32Array
  for (let p = 0; p + 1 < offsets.length; p++) {
    if (pointInRing(coords, offsets[p]!, offsets[p + 1]!, x, z)) return true
  }
  return false
}
function trackDistance(x: number, z: number): number {
  const p = data.line.points
  const kinds = data.line.kinds
  let best = Infinity
  for (let i = 0; i + 1 < kinds.length; i++) {
    // Tunnels are allowed above, except the first and last 20 m at a portal.
    const tunnel = kinds[i] === 1 && kinds[Math.max(0, i - 4)] === 1 && kinds[Math.min(kinds.length - 1, i + 5)] === 1
    if (tunnel) continue
    const ax = p[i * 3]!
    const az = p[i * 3 + 2]!
    const bx = p[(i + 1) * 3]!
    const bz = p[(i + 1) * 3 + 2]!
    if (Math.abs(ax - x) > 60 || Math.abs(az - z) > 60) continue
    const dx = bx - ax
    const dz = bz - az
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)))
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz))
  }
  return best
}
const bc = data.buildings.metres('centres')
const bs = data.buildings.metres('size')
const ba = data.buildings.metres('angle')
function inBuilding(x: number, z: number): boolean {
  for (let i = 0; i < data.buildings.header.count; i++) {
    const dx = x - bc[i * 2]!
    const dz = z - bc[i * 2 + 1]!
    const w = bs[i * 2]!
    const d = bs[i * 2 + 1]!
    if (Math.abs(dx) > w + d || Math.abs(dz) > w + d) continue
    const c = Math.cos(ba[i]!)
    const s = Math.sin(ba[i]!)
    const u = dx * c + dz * s
    const v = -dx * s + dz * c
    if (Math.abs(u) <= w / 2 && Math.abs(v) <= d / 2) return true
  }
  return false
}

interface Stats {
  count: number
  track: number
  lake: number
  glacier: number
  building: number
  worstCellMs: number
  totalMs: number
  cells: number
}

function sweep(spec: LayerSpec, cx0: number, cz0: number, span: number, clearance: number, visit?: (cell: CellData, i: number) => void): Stats {
  const stats: Stats = { count: 0, track: 0, lake: 0, glacier: 0, building: 0, worstCellMs: 0, totalMs: 0, cells: 0 }
  for (let cz = cz0 - span; cz <= cz0 + span; cz++) {
    for (let cx = cx0 - span; cx <= cx0 + span; cx++) {
      const t = performance.now()
      const cell = generateCell(spec, site, cx, cz, 1)
      const took = performance.now() - t
      // The first cell of a layer pays for the JIT; skip it for the worst case.
      if (stats.cells > 0) stats.worstCellMs = Math.max(stats.worstCellMs, took)
      stats.totalMs += took
      stats.cells++
      for (let i = 0; i < cell.count; i++) {
        const x = cell.instances[i * 4]!
        const z = cell.instances[i * 4 + 2]!
        stats.count++
        if (trackDistance(x, z) < clearance - 0.01) stats.track++
        if (inPolygons(data.lakes, x, z)) stats.lake++
        if (inPolygons(glaciers, x, z)) stats.glacier++
        if (inBuilding(x, z)) stats.building++
        visit?.(cell, i)
      }
    }
  }
  return stats
}

/** Fixed views over two stations, world metres: from above, from the ground by the track, and from a hillside. */
const VIEWS: Record<string, { position: [number, number, number]; target: [number, number, number] }> = {
  'alpgrum-aerial': { position: [1775.7, 1990.1, -1904.3], target: [2075.7, 1690.4, -1904.3] },
  'alpgrum-ground': { position: [1898.9, 1697.7, -2081.1], target: [2075.7, 1690.4, -1904.3] },
  'alpgrum-high': { position: [1706.1, 1890.1, -2057.4], target: [2075.7, 1690.4, -1904.3] },
  'poschiavo-aerial': { position: [3939.8, 913.3, 3913], target: [3939.8, 613.6, 3613] },
  'poschiavo-ground': { position: [4309.3, 613.6, 3766.1], target: [3939.8, 613.6, 3613] },
  'poschiavo-high': { position: [4309.3, 813.3, 3766.1], target: [3939.8, 613.6, 3613] },
}
function presetCamera(name: string, view: 'aerial' | 'ground' | 'high'): { position: Vector3; target: Vector3 } {
  const v = VIEWS[`${name}-${view}`]!
  return { position: new Vector3(...v.position), target: new Vector3(...v.target) }
}
const places = { alpgrum: presetCamera('alpgrum', 'aerial'), poschiavo: presetCamera('poschiavo', 'aerial') }
for (const [name, view] of Object.entries(places)) {
  const cellOf = (spec: LayerSpec) => [
    Math.floor((view.target.x + field.half) / spec.cellSize),
    Math.floor((view.target.z + field.half) / spec.cellSize),
  ] as const
  let highest = -Infinity
  let pineLow = Infinity
  let otherHigh = -Infinity
  let bentLow = Infinity
  let bent = 0
  let pines = 0
  const [tx, tz] = cellOf(TREES)
  const trees = sweep(TREES, tx, tz, 4, TREE_TRACK_CLEARANCE, (cell, i) => {
    const e = cell.instances[i * 4 + 1]! + WORLD.elevationOffset
    const species = Math.floor(cell.kinds[i]! / VARIANTS)
    highest = Math.max(highest, e)
    if (species === 2) {
      pineLow = Math.min(pineLow, e)
      pines++
      if (isBentPine(cell.kinds[i]! % VARIANTS)) {
        bent++
        bentLow = Math.min(bentLow, e)
      }
    } else otherHigh = Math.max(otherHigh, e)
  })
  check(`${name}: trees placed`, trees.count > 1000, `${trees.count} in 2.3 km square`)
  check(`${name}: no tree on open track`, trees.track === 0, `${trees.track}`)
  check(`${name}: no tree in a lake`, trees.lake === 0, `${trees.lake}`)
  check(`${name}: no tree on a glacier`, trees.glacier === 0, `${trees.glacier}`)
  check(`${name}: no tree in a building`, trees.building === 0, `${trees.building}`)
  // Trees stand up to 1 m under the ground, so compare the ground.
  check(`${name}: no tree above the treeline`, highest < 2300, `highest ${highest.toFixed(0)} m`)
  check(`${name}: stone pine only high`, pineLow >= 2040 - 1, `lowest ${pineLow.toFixed(0)} m`)
  check(`${name}: spruce and larch not high`, otherHigh <= 2160, `highest ${otherHigh.toFixed(0)} m`)
  if (pines > 0) check(`${name}: some stone pines wind-bent, none low`, bent > 0 && bent < pines && bentLow >= 2040 - 1, `${bent} of ${pines}, lowest ${bentLow.toFixed(0)} m`)
  check(`${name}: tree cell under 8 ms`, trees.worstCellMs < 8, `worst ${trees.worstCellMs.toFixed(1)} ms, mean ${(trees.totalMs / trees.cells).toFixed(2)} ms`)

  let meadowLow = Infinity
  let meadowHigh = -Infinity
  const [mx, mz] = cellOf(MEADOW)
  const meadow = sweep(MEADOW, mx, mz, 6, SCATTER_TRACK_CLEARANCE, (cell, i) => {
    const e = cell.instances[i * 4 + 1]! + WORLD.elevationOffset
    meadowLow = Math.min(meadowLow, e)
    meadowHigh = Math.max(meadowHigh, e)
  })
  const meadowDetail = `${meadow.count} tufts and flowers`
  check(`${name}: meadow clear of track, lakes, glaciers, buildings`, meadow.track + meadow.lake + meadow.glacier + meadow.building === 0,
    `${meadowDetail}; ${meadow.track}/${meadow.lake}/${meadow.glacier}/${meadow.building}`)
  if (meadow.count > 0) {
    check(`${name}: meadow between 1600 and 2500 m`, meadowLow >= MEADOW_LOW - 1 && meadowHigh <= MEADOW_HIGH, `${meadowLow.toFixed(0)} to ${meadowHigh.toFixed(0)} m`)
  }
  check(`${name}: meadow cell under 8 ms`, meadow.worstCellMs < 8, `worst ${meadow.worstCellMs.toFixed(1)} ms, mean ${(meadow.totalMs / meadow.cells).toFixed(2)} ms`)

  let shrubLow = Infinity
  let shrubHigh = -Infinity
  const perKind = [0, 0, 0]
  const [sx, sz] = cellOf(SHRUBS)
  const shrubs = sweep(SHRUBS, sx, sz, 8, SHRUB_TRACK_CLEARANCE, (cell, i) => {
    const e = cell.instances[i * 4 + 1]! + WORLD.elevationOffset
    shrubLow = Math.min(shrubLow, e)
    shrubHigh = Math.max(shrubHigh, e)
    perKind[cell.kinds[i]! % 3]!++
  })
  check(`${name}: shrubs clear of track, lakes, glaciers, buildings`, shrubs.track + shrubs.lake + shrubs.glacier + shrubs.building === 0,
    `${shrubs.count} (alder ${perKind[0]}, mountain pine ${perKind[1]}, juniper ${perKind[2]}); ${shrubs.track}/${shrubs.lake}/${shrubs.glacier}/${shrubs.building}`)
  if (shrubs.count > 0) {
    // Shrubs stand up to 0.35 m under the ground.
    check(`${name}: shrubs inside their band`, shrubLow >= SHRUB_LOW - 1 && shrubHigh <= SHRUB_HIGH, `${shrubLow.toFixed(0)} to ${shrubHigh.toFixed(0)} m`)
  }
  if (name === 'alpgrum') check(`${name}: shrubs of every kind at the treeline`, perKind.every((n) => n > 20), perKind.join(', '))
  check(`${name}: shrub cell under 8 ms`, shrubs.worstCellMs < 8, `worst ${shrubs.worstCellMs.toFixed(1)} ms, mean ${(shrubs.totalMs / shrubs.cells).toFixed(2)} ms`)
}

{
  const place: TuftPlace = { i: 0, j: 0, order: 0, drawn: true }
  for (const level of ['high', 'medium'] as const) {
    const grid = BLADE_GRIDS[level]!
    const s0 = grid.spacing
    let duplicates = 0
    let missing = 0
    let drawn = 0
    for (let k = 0; k < 6; k++) {
      const camX = (hash01(k, 1, 77) - 0.5) * 30000
      const camZ = (hash01(k, 2, 77) - 0.5) * 30000
      const seen = new Set<string>()
      for (let id = 0; id < tuftCount(grid); id++) {
        bladeTuft(id, camX, camZ, grid, place)
        if (!place.drawn) continue
        const key = `${place.i},${place.j}`
        if (seen.has(key)) duplicates++
        seen.add(key)
        if (Math.hypot((place.i + 0.5) * s0 - camX, (place.j + 0.5) * s0 - camZ) < orderRadius(grid, place.order)) drawn++
      }
      const reach = Math.ceil(grid.radius / s0)
      const ci = Math.floor(camX / s0)
      const cj = Math.floor(camZ / s0)
      for (let j = cj - reach; j <= cj + reach; j++) {
        for (let i = ci - reach; i <= ci + reach; i++) {
          let order = 0
          while (order < grid.rings - 1 && (((i | j) >> order) & 1) === 0) order++
          if (Math.hypot((i + 0.5) * s0 - camX, (j + 0.5) * s0 - camZ) > orderRadius(grid, order) * 0.7) continue
          if (!seen.has(`${i},${j}`)) missing++
        }
      }
    }
    const outer = (grid.cells / 2 - 1) * s0 * 2 ** (grid.rings - 1)
    check(`blades ${level}: each lattice point drawn by one ring, none missing`, duplicates === 0 && missing === 0 && grid.radius <= outer,
      `${duplicates} twice, ${missing} missing, ${(drawn / 6).toFixed(0)} tufts in reach, radius ${grid.radius} of ${outer.toFixed(1)} m`)
    const triangles = tuftCount(grid) * TUFT_TRIANGLES
    console.log(`     blades ${level}: ${bladeCount(grid)} blades at most in ${tuftCount(grid)} tufts, ${(triangles / 1000).toFixed(0)}k triangles drawn, to ${grid.radius} m`)
  }

  const lakes = data.lakes
  for (const name of ['lagobianco', 'alpgrum']) {
    const start = flightStart(flightPreset(name), (x, z) => field.sampleHeight(x, z))
    const at = name === 'alpgrum' ? { x: start.lookX, z: start.lookZ } : start
    const map = new GrassMap(site)
    const reach = 50
    const t = performance.now()
    map.plan(at.x, at.z, reach)
    map.work(Infinity)
    const ms = performance.now() - t
    const bad = { track: 0, lake: 0, glacier: 0, building: 0, rock: 0 }
    let grass = 0
    let texels = 0
    let forest = 0
    const i0 = Math.floor((at.x - reach) / GRASS_TEXEL_METRES)
    const j0 = Math.floor((at.z - reach) / GRASS_TEXEL_METRES)
    const span = Math.ceil((2 * reach) / GRASS_TEXEL_METRES)
    for (let j = j0; j < j0 + span; j++) {
      for (let i = i0; i < i0 + span; i++) {
        const texel = map.texel(i, j)
        if (!texel.valid) continue
        texels++
        if (texel.density <= 0) continue
        grass++
        if (texel.forest > 0) forest++
        const x = (i + 0.5) * GRASS_TEXEL_METRES
        const z = (j + 0.5) * GRASS_TEXEL_METRES
        if (trackDistance(x, z) < 3) bad.track++
        if (inPolygons(lakes, x, z)) bad.lake++
        if (inPolygons(glaciers, x, z)) bad.glacier++
        if (inBuilding(x, z)) bad.building++
        if (texel.forest === 0 ? slopeClass(field, x, z, 0) !== GROUND_MEADOW : slopeClass(field, x, z, 0, (6 * Math.PI) / 180) === GROUND_ROCK) bad.rock++
      }
    }
    check(`${name}: blade ground map filled round the camera`, texels > span * span * 0.95 && grass > 0,
      `${texels} texels, grass on ${grass} (${forest} forest floor)`)
    check(`${name}: no blades on track, lakes, glaciers, buildings, rock or scree`, Object.values(bad).every((n) => n === 0),
      Object.entries(bad).map(([k, v]) => `${k} ${v}`).join(', '))
    check(`${name}: blade ground map cell under 2 ms`, ms / map.generated < 2, `${map.generated} cells in ${ms.toFixed(0)} ms`)
  }
}

{
  // Alpine turf: 15 to 40 cm in a meadow, clumps of 50 to 70 cm, shorter where grazed.
  const heights = (clump: number, grazed: number) => {
    const out: number[] = []
    for (let a = 0; a < 20; a++) for (let b = 0; b < 20; b++) out.push(bladeHeight((a + 0.5) / 20, (b + 0.5) / 20, clump, grazed))
    return out.sort((x, y) => x - y)
  }
  const at = (list: number[], q: number) => list[Math.floor(q * (list.length - 1))]!
  const meadow = heights(0, 0)
  const clump = heights(1, 0)
  const grazed = heights(0, 1)
  check('grass: meadow blades 15 to 40 cm', at(meadow, 0.1) >= 0.15 && at(meadow, 0.9) <= 0.4 && at(meadow, 0.5) >= 0.2,
    `10 % ${at(meadow, 0.1).toFixed(2)}, median ${at(meadow, 0.5).toFixed(2)}, 90 % ${at(meadow, 0.9).toFixed(2)} m`)
  check('grass: clumps 50 to 70 cm', at(clump, 0.5) >= 0.5 && at(clump, 0.5) <= 0.7 && at(clump, 0.9) <= 0.8,
    `median ${at(clump, 0.5).toFixed(2)}, 90 % ${at(clump, 0.9).toFixed(2)} m`)
  check('grass: shorter on grazed pasture', at(grazed, 0.5) <= at(meadow, 0.5) * 0.7, `median ${at(grazed, 0.5).toFixed(2)} m`)
  const hay: number[] = []
  for (let a = 0; a < 20; a++) for (let b = 0; b < 20; b++) hay.push(bladeHeight((a + 0.5) / 20, (b + 0.5) / 20, 0, 0, 1))
  hay.sort((x, y) => x - y)
  check('grass: knee high in the hay meadows, 30 to 70 cm', at(hay, 0.5) >= 0.35 && at(hay, 0.9) <= 0.7 && at(hay, 0.1) >= 0.25,
    `10 % ${at(hay, 0.1).toFixed(2)}, median ${at(hay, 0.5).toFixed(2)}, 90 % ${at(hay, 0.9).toFixed(2)} m`)
  const ground = new Color(palette.grassBlade)
  const { root, tip } = bladeColours([ground.r, ground.g, ground.b])
  const luma = (c: number[]) => c[0]! * 0.3 + c[1]! * 0.59 + c[2]! * 0.11
  check('grass: tips brighter than the base and still green, never a yellow wash', luma(tip) > luma(root) * 1.8 && tip[1]! > tip[0]! * 1.4 && tip[0]! / tip[1]! <= root[0]! / root[1]! + 0.01,
    `red over green ${(root[0]! / root[1]!).toFixed(2)} to ${(tip[0]! / tip[1]!).toFixed(2)}, brightness ${luma(root).toFixed(3)} to ${luma(tip).toFixed(3)}`)
  // Grass moves slowly and smoothly: waves roll downwind, nothing flicks back and forth.
  const waves = GUST_TILE_ALONG / GRASS_SWAY.waveMetres
  check('grass sway: a whole number of waves per gust tile, so the drift wraps unseen', Number.isInteger(waves), `${waves}`)
  check('grass sway: waves pass a blade every 8 s or slower in a light wind, 2 s or slower in a storm',
    GRASS_SWAY.waveMetres / GUST_SPEED_CALM >= 8 && GRASS_SWAY.waveMetres / GUST_SPEED_STORM >= 2,
    `${(GRASS_SWAY.waveMetres / GUST_SPEED_CALM).toFixed(1)} and ${(GRASS_SWAY.waveMetres / GUST_SPEED_STORM).toFixed(1)} s`)
  check('grass sway: the wind only pushes downwind', GRASS_SWAY.rest > 0 && GRASS_SWAY.wave > 0 && GRASS_SWAY.gust > 0 && GRASS_SWAY.across < GRASS_SWAY.rest)
  const bladeSource = readFileSync('app/engine/materials/nodes/foliage-blades.ts', 'utf8')
  const clockRates = [...bladeSource.matchAll(/\bt\.mul\(([\d.]+)\)/g)].map((m) => Number(m[1]))
  const fastest = Math.max(GRASS_SWAY.drift, GRASS_SWAY.nod, ...clockRates)
  check('grass sway: no motion in the blades faster than one swing in 5 s', fastest <= (2 * Math.PI) / 5, `fastest ${fastest.toFixed(2)} rad/s`)
  // A cut by screen position crawls as the camera moves and reads as a hard edge.
  const screenCut = ['app/engine/materials/nodes/foliage.ts', 'app/engine/materials/nodes/foliage-blades.ts', 'app/engine/materials/nodes/lib/instances.ts', 'app/engine/materials/nodes/waterfalls.ts']
    .filter((file) => /screenCoordinate|screenUV/.test(readFileSync(file, 'utf8')))
    .concat(['app/engine-webgl/materials/rock.ts'].filter((file) => readFileSync(file, 'utf8').includes('gl_FragCoord')))
  check('cozy: no leaf, grass, rock or mist edge cut by screen position', screenCut.length === 0, screenCut.join(', '))
}

{
  // Tufts grow round the foot of rocks and trunks and along shores, so no seam shows.
  const start = flightStart(flightPreset('lagobianco'), (x, z) => field.sampleHeight(x, z))
  const layers = new FoliageLayers(site)
  layers.quality = FOLIAGE_QUALITY.high
  layers.plan(start.x, start.z)
  layers.work(Infinity)
  const map = new GrassMap(site)
  map.findBases = (x0, z0, x1, z1, out) => layers.findBases(x0, z0, x1, z1, out)
  const reach = 45
  map.plan(start.x, start.z, reach)
  map.work(Infinity)
  const bases: number[] = []
  layers.findBases(start.x - reach + 5, start.z - reach + 5, start.x + reach - 5, start.z + reach - 5, bases)
  let rocks = 0
  let fringed = 0
  let shore = 0
  let shoreFringed = 0
  const texelAt = (x: number, z: number) => map.texel(Math.floor(x / GRASS_TEXEL_METRES), Math.floor(z / GRASS_TEXEL_METRES))
  for (let k = 0; k < bases.length; k += 3) {
    const r = bases[k + 2]!
    let open = 0
    let skirt = 0
    for (let a = 0; a < 8; a++) {
      const x = bases[k]! + Math.cos(a * 0.785) * (r + 0.3)
      const z = bases[k + 1]! + Math.sin(a * 0.785) * (r + 0.3)
      const texel = texelAt(x, z)
      if (!texel.valid || inPolygons(data.lakes, x, z)) continue
      open++
      if (texel.skirt > 0.4) skirt++
    }
    if (open < 4) continue
    rocks++
    if (skirt >= open * 0.6) fringed++
  }
  // On the shore of Lago Bianco, at the first point of its outline.
  const lakeCoords = data.lakes.metres('coords')
  const lake = data.lakes.header.names.indexOf('Lago Bianco')
  const first = (data.lakes.raw.offsets as Int32Array)[lake]!
  const shoreAt = { x: lakeCoords[first * 2]!, z: lakeCoords[first * 2 + 1]! }
  map.plan(shoreAt.x, shoreAt.z, reach)
  map.work(Infinity)
  const span = Math.ceil((2 * reach) / GRASS_TEXEL_METRES)
  const i0 = Math.floor((shoreAt.x - reach) / GRASS_TEXEL_METRES)
  const j0 = Math.floor((shoreAt.z - reach) / GRASS_TEXEL_METRES)
  for (let j = j0; j < j0 + span; j++) {
    for (let i = i0; i < i0 + span; i++) {
      const x = (i + 0.5) * GRASS_TEXEL_METRES
      const z = (j + 0.5) * GRASS_TEXEL_METRES
      if (inPolygons(data.lakes, x, z) || !site.lakes.contains(x, z, SKIRT_REACH.water * 0.5)) continue
      const texel = map.texel(i, j)
      if (!texel.valid || field.sampleHeight(x, z) + WORLD.elevationOffset > 2800) continue
      shore++
      if (texel.skirt > 0.5) shoreFringed++
    }
  }
  check('cozy: tufts ring the foot of rocks, trunks and shrubs', rocks > 5 && fringed >= rocks * 0.9, `${fringed} of ${rocks} near Lago Bianco`)
  check('cozy: tufts line the lake shore', shore > 20 && shoreFringed >= shore * 0.9, `${shoreFringed} of ${shore} shore texels`)
}

{
  // Slim streams: the meadow grows up to the water at its own height, with none of the tall fringe of a river bank.
  for (const ribbon of data.ribbons) resnap(ribbon, field)
  const streamSite = createSite(field, data.forest, data.glacier, data.lakes, data.line, (x, z) => footprints.covers(x, z), data.rivers, data.atlas, undefined, data.ribbons)
  const sample: GrassSample = { height: 0, density: 0, forest: 0, skirt: 0, open: false }
  // A lake shore, a river bank or a wall nearby grows its own fringe.
  const elsewhere = (x: number, z: number) =>
    streamSite.lakes.contains(x, z, 4) || streamSite.rivers!.near(x, z, 4, true) || [1.2, 2].some((r) => streamSite.building(x + r, z) || streamSite.building(x - r, z) || streamSite.building(x, z + r) || streamSite.building(x, z - r))
  let probes = 0
  let fringed = 0
  let meadow = 0
  let reached = 0
  let level = 0
  let centres = 0
  let wetGrass = 0
  for (const ribbon of data.ribbons) {
    if (ribbon.kind !== WATERWAY.stream) continue
    const position = ribbon.geometry.getAttribute('position')
    for (let s = 3; s + 3 < ribbon.widths.length; s += 20) {
      const half = ribbon.widths[s]! / 2
      if (!isSlim(half) || ribbon.mouth[s]! > 0 || ribbon.joinRibbon[s] || !ribbon.next[s] || !ribbon.next[s - 1]) continue
      const cx = ribbon.centres[s * 2]!
      const cz = ribbon.centres[s * 2 + 1]!
      if (elsewhere(cx, cz)) continue
      const water = position.getY(s * 2)
      const ux = (ribbon.ground[s * 4]! - cx) / half
      const uz = (ribbon.ground[s * 4 + 1]! - cz) / half
      grassAt(streamSite, cx, cz, sample)
      centres++
      if (sample.density > 0) wetGrass++
      for (const side of [-1, 1]) {
        const at = (past: number) => grassAt(streamSite, cx + ux * side * (half + past), cz + uz * side * (half + past), sample)
        for (const past of [0.3, 0.8, 1.5]) {
          if (!at(past).open || elsewhere(cx + ux * side * (half + past), cz + uz * side * (half + past))) continue
          probes++
          if (sample.skirt > 0) fringed++
        }
        const open = at(3).density
        if (open < 0.6 || sample.forest) continue
        meadow++
        at(0.35)
        if (sample.density >= open * 0.8) reached++
        if (sample.height - water >= -0.02 && sample.height - water <= 0.12) level++
      }
    }
  }
  check('slim streams: no tall fringe along the banks', probes > 2000 && fringed === 0, `${fringed} of ${probes} bank points fringed`)
  check('slim streams: the meadow grows to the water at the water\'s height', meadow > 300 && reached >= meadow * 0.9 && level >= meadow * 0.9,
    `${reached} of ${meadow} meadow banks dense at 35 cm from the water, ${level} within 12 cm over it`)
  check('slim streams: no grass stands in the water', centres > 500 && wetGrass === 0, `${wetGrass} of ${centres} stream centres`)
}

{
  // Boulder fields below Piz Albris, Piz Lagalb and Munt Pers: varied, never a copy beside a copy.
  const places = [[46.4705, 9.9525], [46.4235, 10.0265], [46.4250, 9.9700]] as const
  const rocks: { x: number; z: number; model: number; stretch: number; scale: number }[] = []
  const pose: RockPose = { model: 0, yaw: 0, tilt: 0, stretch: 0 }
  for (const [lat, lon] of places) {
    const p = toWorld(lat, lon)
    const cx0 = Math.floor((p.x + field.half) / BOULDERS.cellSize)
    const cz0 = Math.floor((p.z + field.half) / BOULDERS.cellSize)
    for (let cz = cz0 - 1; cz <= cz0 + 1; cz++) {
      for (let cx = cx0 - 1; cx <= cx0 + 1; cx++) {
        const cell = generateCell(BOULDERS, site, cx, cz, 1)
        for (let k = 0; k < cell.count; k++) {
          decodeRockKind(cell.kinds[k]!, pose)
          rocks.push({ x: cell.instances[k * 4]!, z: cell.instances[k * 4 + 2]!, model: pose.model, stretch: pose.stretch, scale: cell.instances[k * 4 + 3]! % 4 })
        }
      }
    }
  }
  let twins = 0
  let shapes = 0
  let groups = 0
  for (const rock of rocks) {
    let best = Infinity
    let twin = false
    const near: typeof rocks = []
    for (const other of rocks) {
      if (other === rock) continue
      const d = Math.hypot(other.x - rock.x, other.z - rock.z)
      if (d < 40) near.push(other)
      if (d < best) {
        best = d
        twin = other.model === rock.model && other.stretch === rock.stretch && Math.abs(other.scale - rock.scale) < 0.15 * rock.scale
      }
    }
    if (twin) twins++
    if (near.length >= 3) {
      groups++
      shapes += new Set([rock, ...near].map((r) => r.model * 100 + r.stretch)).size / (near.length + 1)
    }
  }
  const scales = rocks.map((r) => r.scale)
  const mean = scales.reduce((a, b) => a + b, 0) / scales.length
  const spread = Math.sqrt(scales.reduce((a, b) => a + (b - mean) ** 2, 0) / scales.length) / mean
  check('boulders: enough to judge', rocks.length > 60, `${rocks.length}`)
  check('boulders: no nearest neighbour is a copy (same shape, stretch and size)', twins <= rocks.length * 0.01, `${twins} of ${rocks.length}`)
  check('boulders: sizes spread widely', spread > 0.35, `spread ${(spread * 100).toFixed(0)} % of the mean scale ${mean.toFixed(2)}`)
  check('boulders: most rocks in a group have a shape and stretch of their own', groups === 0 || shapes / groups > 0.6,
    `${groups ? ((shapes / groups) * 100).toFixed(0) : '-'} % distinct in groups of 4 or more within 40 m`)
  let sameShape = Infinity
  let sameCopy = Infinity
  for (let a = 0; a < rocks.length; a++) {
    for (let b = a + 1; b < rocks.length; b++) {
      if (rocks[a]!.model !== rocks[b]!.model) continue
      const d = Math.hypot(rocks[a]!.x - rocks[b]!.x, rocks[a]!.z - rocks[b]!.z)
      sameShape = Math.min(sameShape, d)
      if (rocks[a]!.stretch === rocks[b]!.stretch) sameCopy = Math.min(sameCopy, d)
    }
  }
  // Grid points of one shape lie `spacing` steps apart; the jitter inside the cells takes off at most 0.8 of a step each way.
  const leastSpacing = (BOULDER_SHAPES.spacing - 0.8 * Math.SQRT2) * BOULDERS_STEP
  check('boulders: two of one shape never within 15 m', sameShape >= Math.max(15, leastSpacing - 0.01),
    `nearest pair of one shape ${sameShape.toFixed(1)} m, of one shape and stretch ${sameCopy.toFixed(1)} m (grid ${BOULDER_SHAPES.spacing.toFixed(2)} steps of ${BOULDERS_STEP} m)`)
  const perShape = new Array<number>(BOULDER_MODELS).fill(0)
  for (const rock of rocks) perShape[rock.model]!++
  check('boulders: every shape used', perShape.every((n) => n > 0), perShape.join(', '))
  let onSlope = 0
  let onRock = 0
  for (const rock of rocks) {
    const y = field.sampleHeight(rock.x, rock.z)
    const t = terrainShape(field, rock.x, rock.z, y, 24)
    if (t.slope > Math.tan((30 * Math.PI) / 180) + 1e-6 || t.convex > 2 + 1e-6) onSlope++
    if (slopeClass(field, rock.x, rock.z, 0) === GROUND_ROCK) onRock++
  }
  check('boulders: none on steep slopes or crests, hardly any on bare rock', onSlope === 0 && onRock <= rocks.length * 0.02,
    `${onSlope} on slopes over 30 degrees or crests, ${onRock} of ${rocks.length} on ground drawn as rock`)
}

const shapes = rockShapes()
{
  const most = Math.max(...shapes.map((shape) => shape.triangles))
  check('rock shapes: twenty-three models, each under 70 triangles', shapes.length === ROCK_MODELS && ROCK_MODELS === 23 && most < 70, shapes.map((shape) => `${shape.name} ${shape.triangles}`).join(', '))
  const stoneShapes = shapes.slice(FIRST_STONE)
  check('rock shapes: scree stones low slabs under 20 triangles, about a metre across at scale 1', stoneShapes.every((s) => s.triangles <= 20 && s.height < Math.max(s.halfX, s.halfZ) && Math.max(s.halfX, s.halfZ) > 0.3 && Math.max(s.halfX, s.halfZ) < 0.55),
    stoneShapes.map((s) => `${s.name} ${s.triangles}`).join(', '))
  const whalebacks = shapes.slice(FIRST_WHALEBACK, FIRST_STONE)
  check('rock shapes: whalebacks long, low and smooth', whalebacks.every((s) => s.height < s.halfX * 0.5 && s.halfX > s.halfZ * 1.3),
    whalebacks.map((s) => `${s.name} ${(2 * s.halfX).toFixed(1)} by ${(2 * s.halfZ).toFixed(1)} by ${s.height.toFixed(1)} m`).join(', '))
  // A face whose winding disagrees with its normal is culled from the front
  // and would show as a hole.
  let flipped = 0
  for (const shape of shapes) {
    const p = shape.position
    const n = shape.normal
    for (let t = 0; t < shape.triangles; t++) {
      const o = t * 9
      const ax = p[o + 3]! - p[o]!
      const ay = p[o + 4]! - p[o + 1]!
      const az = p[o + 5]! - p[o + 2]!
      const bx = p[o + 6]! - p[o]!
      const by = p[o + 7]! - p[o + 1]!
      const bz = p[o + 8]! - p[o + 2]!
      const dot = (ay * bz - az * by) * n[o]! + (az * bx - ax * bz) * n[o + 1]! + (ax * by - ay * bx) * n[o + 2]!
      if (dot <= 0) flipped++
    }
  }
  check('rock shapes: every face wound to its normal', flipped === 0, `${flipped}`)
}

function riverDistance(x: number, z: number): number {
  if (!data.rivers) return Infinity
  const c = data.rivers.metres('coords')
  const offsets = data.rivers.raw.offsets as Int32Array
  let best = Infinity
  for (let p = 0; p + 1 < offsets.length; p++) {
    for (let v = offsets[p]!; v + 1 < offsets[p + 1]!; v++) {
      const ax = c[v * 2]!
      const az = c[v * 2 + 1]!
      const bx = c[v * 2 + 2]!
      const bz = c[v * 2 + 3]!
      if (Math.min(ax, bx) > x + 80 || Math.max(ax, bx) < x - 80 || Math.min(az, bz) > z + 80 || Math.max(az, bz) < z - 80) continue
      const dx = bx - ax
      const dz = bz - az
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)))
      best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz))
    }
  }
  return best
}
const pose: RockPose = { model: 0, yaw: 0, tilt: 0, stretch: 0 }
const LEVEL = Math.tan((12 * Math.PI) / 180)
const coverSample = { rock: 0, loose: 0, moraine: 0, dry: 0 }
for (const place of ['lagobianco', 'alpgrum']) {
  const start = flightStart(flightPreset(place), (x, z) => field.sampleHeight(x, z))
  // The Alp Grum preset starts low over Cavaglia, under the open boulder
  // band, so the sweep centres on the alp it looks at.
  const at = place === 'alpgrum' ? { x: start.lookX, z: start.lookZ } : start
  const layers = [
    [BOULDERS, 8, BOULDER_TRACK_CLEARANCE, BOULDER_MAX_BURIAL],
  ] as const
  for (const [layer, span, trackClear, maxBurial] of layers) {
    const bad = { track: 0, lake: 0, river: 0, glacier: 0, building: 0, floating: 0, buried: 0 }
    const perModel = new Array<number>(shapes.length).fill(0)
    let worstFloat = 0
    let flat = 0
    let sizeLow = Infinity
    let sizeHigh = 0
    const r = sweep(layer, Math.floor((at.x + field.half) / layer.cellSize), Math.floor((at.z + field.half) / layer.cellSize), span, 0, (cell, i) => {
      const x = cell.instances[i * 4]!
      const y = cell.instances[i * 4 + 1]!
      const z = cell.instances[i * 4 + 2]!
      const packed = cell.instances[i * 4 + 3]!
      const scale = packed - Math.floor(packed / 4) * 4
      decodeRockKind(cell.kinds[i]!, pose)
      perModel[pose.model]!++
      const shape = shapes[pose.model]!
      const stretch = ROCK_STRETCHES[pose.stretch]!
      const across = 2 * Math.max(shape.halfX * stretch[0], shape.halfZ * stretch[2]) * scale
      sizeLow = Math.min(sizeLow, across)
      sizeHigh = Math.max(sizeHigh, across)
      const radius = rockRadius(pose.model, scale, pose.stretch)
      if (trackDistance(x, z) < trackClear + radius - 0.01) bad.track++
      if (riverDistance(x, z) < Math.min(ROCK_RIVER_CLEARANCE + radius, 60) - 0.01) bad.river++
      const sx = (field.sampleHeight(x + 20, z) - field.sampleHeight(x - 20, z)) / 40
      const sz = (field.sampleHeight(x, z + 20) - field.sampleHeight(x, z - 20)) / 40
      const ground = data.landCover?.sample(x, z, coverSample)
      const turf = !ground || (ground.loose < 0.3 && ground.rock < 0.3)
      if (Math.hypot(sx, sz) < LEVEL && turf && slopeClass(field, x, z, 0) === GROUND_MEADOW && riverDistance(x, z) > STREAM_BED_REACH + 1) flat++
      const hx = shape.halfX * stretch[0] * scale
      const hz = shape.halfZ * stretch[2] * scale
      const c = Math.cos(pose.yaw)
      const s = Math.sin(pose.yaw)
      for (let b = -4; b <= 4; b++) {
        for (let a = -4; a <= 4; a++) {
          const u = (a / 4) * hx
          const v = (b / 4) * hz
          const w = v * Math.cos(pose.tilt)
          const px = x + c * u + s * w
          const pz = z - s * u + c * w
          const base = y - v * Math.sin(pose.tilt)
          const ground = field.sampleHeight(px, pz)
          worstFloat = Math.max(worstFloat, base - ground)
          if (ground < base - 0.05) bad.floating++
          if (inPolygons(data.lakes, px, pz)) bad.lake++
          if (inPolygons(glaciers, px, pz)) bad.glacier++
          if (inBuilding(px, pz)) bad.building++
        }
      }
      const range = { low: 0, high: 0 }
      rockSeat(field, x, z, scale, pose, 8, range)
      if (range.high - y > maxBurial * rockHeight(pose.model, scale, pose.stretch) + 0.05) bad.buried++
    })
    const name = `${place} ${layer.name}`
    const models = perModel.slice(0, BOULDER_MODELS)
    const least = place === 'alpgrum' ? 100 : layer === BOULDERS ? 300 : 100
    check(`${name}: placed${place === 'alpgrum' ? '' : ', every model used'}`, r.count > least && (place === 'alpgrum' || models.every((m) => m > 0)),
      `${r.count} (${models.join(', ')}), ${sizeLow.toFixed(1)} to ${sizeHigh.toFixed(1)} m across`)
    check(`${name}: clear of track and rivers`, bad.track + bad.river === 0, `${bad.track}/${bad.river}`)
    check(`${name}: no footprint in a lake, glacier or building`, bad.lake + bad.glacier + bad.building === 0, `${bad.lake}/${bad.glacier}/${bad.building}`)
    check(`${name}: grounded, none floating`, bad.floating === 0, `${bad.floating} footprint points above ground, worst ${worstFloat.toFixed(2)} m`)
    check(`${name}: not buried past the limit`, bad.buried === 0, `${bad.buried}`)
    // Rockfall under cliffs and a few erratics lie in open meadow, but most boulders lie on scree, stones and stream banks.
    check(`${name}: level turf away from streams holds a minority`, flat <= Math.max(10, r.count * 0.25), `${flat} of ${r.count} on level turf away from streams`)
    check(`${name}: cell under 8 ms`, r.worstCellMs < 8, `worst ${r.worstCellMs.toFixed(1)} ms, mean ${(r.totalMs / r.cells).toFixed(2)} ms`)
  }
}



{
  const village = villageMask(data.buildings.metres('centres'), data.buildings.metres('size'), field.size, field.metresPerPixel)
  const south = createSite(field, data.forest, data.glacier, data.lakes, data.line, (x, z) => footprints.covers(x, z), data.rivers, data.atlas, village)
  const shares: string[] = []
  const conifer: number[] = []
  let tooHigh = 0
  let broadleaves = 0
  let onVines = 0
  const perKind = new Array<number>(BROADLEAF_KINDS.length).fill(0)
  let highest = ''
  for (const [name, lat, lon] of [['Poschiavo', 46.3244, 10.0583], ['Brusio', 46.2596, 10.1236], ['Tirano', 46.2157, 10.1686]] as const) {
    const p = toWorld(lat, lon)
    const cx0 = Math.floor((p.x + field.half) / TREES.cellSize)
    const cz0 = Math.floor((p.z + field.half) / TREES.cellSize)
    let broad = 0
    let all = 0
    for (let cz = cz0 - 3; cz <= cz0 + 3; cz++) {
      for (let cx = cx0 - 3; cx <= cx0 + 3; cx++) {
        const cell = generateCell(TREES, south, cx, cz, 1)
        for (let i = 0; i < cell.count; i++) {
          const x = cell.instances[i * 4]!
          const z = cell.instances[i * 4 + 2]!
          const e = field.sampleHeight(x, z) + WORLD.elevationOffset
          all++
          if (vineyardSite(south, x, z) > 0.2) onVines++
          if (Math.floor(cell.kinds[i]! / VARIANTS) !== BROADLEAF_GROUP) continue
          broad++
          broadleaves++
          const kind = broadleafKind(cell.kinds[i]! % VARIANTS)
          perKind[BROADLEAF_KINDS.indexOf(kind)]!++
          if (e >= BROADLEAF_TOP[kind] + BROADLEAF_JITTER + 1) {
            tooHigh++
            highest = `${kind} at ${e.toFixed(0)} m`
          }
        }
      }
    }
    conifer.push(1 - broad / all)
    shares.push(`${name} ${((1 - broad / all) * 100).toFixed(0)} % of ${all}`)
  }
  check('south: broadleaves only below their elevation limits', broadleaves > 1000 && tooHigh === 0,
    `${broadleaves} broadleaves (${BROADLEAF_KINDS.map((k, n) => `${k} ${perKind[n]}`).join(', ')}), ${tooHigh} too high ${highest}`)
  check('south: every broadleaf kind grows', perKind.every((n) => n > 10), perKind.join(', '))
  check('south: conifer share falls toward Tirano', conifer[0]! > conifer[1]! + 0.1 && conifer[1]! > conifer[2]! + 0.1 && conifer[2]! < 0.3, `conifers ${shares.join(', ')}`)
  check('south: no tree on the vineyard terraces', onVines === 0, `${onVines}`)

  let vines = 0
  let wrong = 0
  let detail = ''
  for (let z = VINEYARD_CENTRE.z - VINEYARD_REACH[1]; z < VINEYARD_CENTRE.z + VINEYARD_REACH[1]; z += 20) {
    for (let x = VINEYARD_CENTRE.x - VINEYARD_REACH[1]; x < VINEYARD_CENTRE.x + VINEYARD_REACH[1]; x += 20) {
      if (Math.abs(x) >= field.half - 30 || Math.abs(z) >= field.half - 30) continue
      if (vineyardSite(south, x, z) <= 0) continue
      vines++
      const e = field.sampleHeight(x, z) + WORLD.elevationOffset
      const gx = (field.sampleHeight(x + 20, z) - field.sampleHeight(x - 20, z)) / 40
      const gz = (field.sampleHeight(x, z + 20) - field.sampleHeight(x, z - 20)) / 40
      const slope = (Math.atan(Math.hypot(gx, gz)) * 180) / Math.PI
      // Downhill toward +z, south, is a negative uphill gradient.
      const sun = -gz / (Math.hypot(gx, gz) || 1)
      if (e > VINEYARD_TOP[1] || sun < VINEYARD_SUN[0] || slope < 7 || slope > 40) {
        wrong++
        detail = `${e.toFixed(0)} m, ${slope.toFixed(0)} degrees, sun ${sun.toFixed(2)}`
      }
    }
  }
  check('south: vineyards only on sunny slopes below 700 m', vines > 200 && wrong === 0, `${vines} points of 20 m, ${wrong} outside the rule ${detail}`)
}

{
  const lakeCoords = data.lakes.metres('coords')
  const lakeOffsets = data.lakes.raw.offsets as Int32Array
  const names = data.lakes.header.names
  const surfaces = lakeSurfaces(data.lakes)
  const rocky = names.flatMap((name, p) => (SHORE_LAKES.includes(name) ? [p] : []))
  check('shore: every rocky lake found', SHORE_LAKES.every((name) => names.includes(name)), `${rocky.length} polygons`)
  /** Signed distance to the nearest rocky lake's shore, positive on the water, and that lake's surface. */
  function shoreOf(x: number, z: number): { d: number; surface: number } {
    let best = { d: -Infinity, surface: 0 }
    for (const p of rocky) {
      let edge = Infinity
      for (let v = lakeOffsets[p]!, w = lakeOffsets[p + 1]! - 1; v < lakeOffsets[p + 1]!; w = v++) {
        const ax = lakeCoords[w * 2]!
        const az = lakeCoords[w * 2 + 1]!
        const dx = lakeCoords[v * 2]! - ax
        const dz = lakeCoords[v * 2 + 1]! - az
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)))
        edge = Math.min(edge, Math.hypot(x - ax - t * dx, z - az - t * dz))
      }
      const d = pointInRing(lakeCoords, lakeOffsets[p]!, lakeOffsets[p + 1]!, x, z) ? edge : -edge
      if (d > best.d) best = { d, surface: surfaces[p]! }
    }
    return best
  }
  function otherLake(x: number, z: number): boolean {
    for (let p = 0; p + 1 < lakeOffsets.length; p++) {
      if (!rocky.includes(p) && pointInRing(lakeCoords, lakeOffsets[p]!, lakeOffsets[p + 1]!, x, z)) return true
    }
    return false
  }
  function trackNear(x: number, z: number): { d: number; y: number } {
    const p = data.line.points
    let best = { d: Infinity, y: 0 }
    for (let i = 0; i + 1 < data.line.kinds.length; i++) {
      const ax = p[i * 3]!
      const az = p[i * 3 + 2]!
      if (Math.abs(ax - x) > 60 || Math.abs(az - z) > 60) continue
      const dx = p[(i + 1) * 3]! - ax
      const dz = p[(i + 1) * 3 + 2]! - az
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)))
      const d = Math.hypot(x - ax - t * dx, z - az - t * dz)
      if (d < best.d) best = { d, y: p[i * 3 + 1]! + (p[(i + 1) * 3 + 1]! - p[i * 3 + 1]!) * t }
    }
    return best
  }
  const box = shoreLakeBox(data.atlas, names)
  // The placement reads the shore distance from the 8 m depth atlas texels, filtered.
  const tolerance = 3
  for (const layer of [SHORE_STONES, WHALEBACKS]) {
    const stones = layer === SHORE_STONES
    const bad = { band: 0, track: 0, other: 0, floating: 0, buried: 0, glacier: 0, building: 0, riprapFar: 0, riprapHigh: 0, reef: 0 }
    let count = 0
    let riprap = 0
    let halfSubmerged = 0
    let islands = 0
    let worstCell = 0
    let cells = 0
    let sizeLow = Infinity
    let sizeHigh = 0
    const perModel = new Array<number>(shapes.length).fill(0)
    const copies = new Map<number, [number, number][]>()
    let nearestCopy = Infinity
    const c0 = Math.floor((box[0] + field.half) / layer.cellSize)
    const c1 = Math.floor((box[2] + field.half) / layer.cellSize)
    const r0 = Math.floor((box[1] + field.half) / layer.cellSize)
    const r1 = Math.floor((box[3] + field.half) / layer.cellSize)
    for (let cz = r0; cz <= r1; cz++) {
      for (let cx = c0; cx <= c1; cx++) {
        const t0 = performance.now()
        const cell = generateCell(layer, site, cx, cz, 1)
        if (cells++ > 0) worstCell = Math.max(worstCell, performance.now() - t0)
        for (let i = 0; i < cell.count; i++) {
          const x = cell.instances[i * 4]!
          const y = cell.instances[i * 4 + 1]!
          const z = cell.instances[i * 4 + 2]!
          const packed = cell.instances[i * 4 + 3]!
          const scale = packed - Math.floor(packed / 4) * 4
          decodeRockKind(cell.kinds[i]!, pose)
          perModel[pose.model]!++
          count++
          const radius = rockRadius(pose.model, scale, pose.stretch)
          const height = rockHeight(pose.model, scale, pose.stretch)
          const stretch = ROCK_STRETCHES[pose.stretch]!
          const across = 2 * Math.max(shapes[pose.model]!.halfX * stretch[0], shapes[pose.model]!.halfZ * stretch[2]) * scale
          sizeLow = Math.min(sizeLow, across)
          sizeHigh = Math.max(sizeHigh, across)
          const { d, surface } = shoreOf(x, z)
          const track = trackNear(x, z)
          const isRiprap = stones && track.d < RIPRAP_OUTER + 0.01
          if (stones && !isRiprap) {
            const key = pose.model * 16 + pose.stretch
            const list = copies.get(key) ?? []
            for (const [ox, oz] of list) nearestCopy = Math.min(nearestCopy, Math.hypot(ox - x, oz - z))
            list.push([x, z])
            copies.set(key, list)
          }
          if (isRiprap) {
            riprap++
            if (d < -RIPRAP_LAKE_REACH - tolerance) bad.riprapFar++
            // Right at the outer edge a shore stone can read as riprap here, and the
            // page may measure the rail on another segment of a curve.
            if (y + height > track.y + 0.1 && track.d < RIPRAP_OUTER - 0.05) bad.riprapHigh++
            if (track.d < RIPRAP_TRACK_CLEARANCE + radius - 0.01) bad.track++
          } else {
            const [low, high] = stones ? [SHORE_STONE_LAND, SHORE_STONE_WATER] : [WHALEBACK_LAND, WHALEBACK_WATER]
            if (d < low - tolerance || d > high + tolerance) {
              if (bad.band++ < 5) console.log(`     outside the band: ${d.toFixed(1)} m from the shore, ${track.d.toFixed(1)} m from the track`)
            }
            if (track.d < BOULDER_TRACK_CLEARANCE + radius - 0.01) bad.track++
          }
          if (y < surface && y + height > surface) halfSubmerged++
          if (!stones && d > 0) {
            if (y + height > surface) islands++
            else bad.reef++
          }
          if (inPolygons(glaciers, x, z)) bad.glacier++
          if (inBuilding(x, z)) bad.building++
          const shape = shapes[pose.model]!
          const hx = shape.halfX * stretch[0] * scale
          const hz = shape.halfZ * stretch[2] * scale
          const c = Math.cos(pose.yaw)
          const s = Math.sin(pose.yaw)
          for (let b = -4; b <= 4; b++) {
            for (let a = -4; a <= 4; a++) {
              const u = (a / 4) * hx
              const v = (b / 4) * hz
              const px = x + c * u + s * v * Math.cos(pose.tilt)
              const pz = z - s * u + c * v * Math.cos(pose.tilt)
              if (field.sampleHeight(px, pz) < y - v * Math.sin(pose.tilt) - 0.05) bad.floating++
              if (otherLake(px, pz)) bad.other++
            }
          }
          const range = { low: 0, high: 0 }
          rockSeat(field, x, z, scale, pose, 8, range)
          if (range.high - y > (stones ? BOULDER_MAX_BURIAL : WHALEBACK_MAX_BURIAL) * height + 0.05) bad.buried++
        }
      }
    }
    const name = `shore ${layer.name}`
    const models = stones ? perModel.slice(0, BOULDER_MODELS) : perModel.slice(FIRST_WHALEBACK, FIRST_STONE)
    check(`${name}: placed`, count > (stones ? 2000 : 150) && (stones || models.every((m) => m > 0)),
      `${count} (${models.join(', ')}), ${sizeLow.toFixed(1)} to ${sizeHigh.toFixed(1)} m across`)
    if (stones) {
      check(`${name}: shore stones in their band round the waterline`, bad.band === 0, `${bad.band} outside ${SHORE_STONE_LAND} to ${SHORE_STONE_WATER} m`)
      check(`${name}: riprap under the track beside the lake`, riprap > 300 && bad.riprapFar === 0 && bad.riprapHigh === 0,
        `${riprap} riprap stones, ${bad.riprapFar} far from a lake, ${bad.riprapHigh} above the rails`)
      check(`${name}: some half submerged`, halfSubmerged > count * 0.05, `${halfSubmerged} of ${count}`)
      check(`${name}: no two stones of one shape and stretch within 10 m`, nearestCopy >= 10, `nearest ${nearestCopy.toFixed(1)} m`)
    } else {
      check(`${name}: whalebacks in their band round the water`, bad.band === 0, `${bad.band}`)
      check(`${name}: some partly submerged, islands above the water`, halfSubmerged > 20 && islands > 5 && bad.reef === 0,
        `${halfSubmerged} partly under water, ${islands} on the water side above it, ${bad.reef} hidden reefs`)
    }
    check(`${name}: none on the track`, bad.track === 0, `${bad.track}`)
    check(`${name}: not in another lake, a glacier or a building`, bad.other + bad.glacier + bad.building === 0, `${bad.other}/${bad.glacier}/${bad.building}`)
    check(`${name}: grounded, none floating`, bad.floating === 0, `${bad.floating} footprint points above ground`)
    check(`${name}: not buried past the limit`, bad.buried === 0, `${bad.buried}`)
    check(`${name}: cell under 8 ms`, worstCell < 8, `worst ${worstCell.toFixed(1)} ms over ${cells} cells`)
  }
  const poschiavo = presetCamera('poschiavo', 'aerial').target
  let elsewhere = 0
  for (const layer of [SHORE_STONES, WHALEBACKS]) {
    const cx = Math.floor((poschiavo.x + field.half) / layer.cellSize)
    const cz = Math.floor((poschiavo.z + field.half) / layer.cellSize)
    for (let b = -6; b <= 6; b++) for (let a = -6; a <= 6; a++) elsewhere += generateCell(layer, site, cx + a, cz + b, 1).count
  }
  check('shore: nothing by the other lakes', elsewhere === 0, `${elsewhere} around Poschiavo`)
}

const camera = new PerspectiveCamera(60, 16 / 9, 2, 60000)
const cameras: [string, () => void][] = []
for (const name of ['alpgrum', 'poschiavo']) {
  for (const view of ['ground', 'high'] as const) {
    cameras.push([`${name} ${view}`, () => {
      const c = presetCamera(name, view)
      camera.position.copy(c.position)
      camera.lookAt(c.target)
    }])
  }
}
for (const preset of FLIGHT_PRESETS) {
  cameras.push([`${preset.key} fly`, () => {
    const s = flightStart(preset, (x, z) => field.sampleHeight(x, z))
    camera.position.set(s.x, s.y, s.z)
    camera.lookAt(s.lookX, s.lookY, s.lookZ)
  }])
}

const frustum = new Frustum()
const box = new Box3()
const inView = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => frustum.intersectsBox(box.set(new Vector3(x0, y0, z0), new Vector3(x1, y1, z1)))
const TREE_DRAW = new Map<string, number>([...TREE_GROUPS.map((g, k) => [`tree-${g}`, TREE_TRIANGLES[k]!] as [string, number]), ['shrubs', TREE_TRIANGLES[SHRUB_GROUP]!], ['shrubs-near', TREE_TRIANGLES[SHRUB_NEAR_GROUP]!]])
function drawTriangles(name: string): number {
  if (TREE_DRAW.has(name)) return TREE_DRAW.get(name)!
  if (name.startsWith('tree-card-')) return 2
  const scatter = ['grass-tuft', 'flowers'].indexOf(name)
  if (scatter >= 0) return SCATTER_TRIANGLES[scatter]!
  const [kind, n] = name.split('-') as [string, string]
  return ROCK_TRIANGLES[(kind === 'boulder' ? 0 : kind === 'stone' ? FIRST_STONE : FIRST_WHALEBACK) + Number(n)]!
}
/** The shader's rank fade and band for one slot, as `lib/instances.ts` has them, without the per-instance picks. */
function slotDrawn(settings: DrawSettings, band: Band, d: number, packed: number): boolean {
  const rank = rankOf(packed)
  // The 3D trees keep fewer than the layer holds; the impostors draw the rest (`handover` in lib/instances.ts).
  const modelled = rank < keepAt(d, settings.modelKeep ?? settings.keepDistance)
  if (band === 'near' || band === 'detail') return packed >= 0 && modelled && inBand(band, settings, d, d)
  if (packed < 0 || rank >= keepAt(d, settings.keepDistance) * (settings.density ?? 1)) return false
  if (band === 'card') return inBand(band, settings, d, d) && (d >= settings.split!.start || !modelled)
  return inBand(band, settings, d, d)
}

for (const [level, quality] of [['high', FOLIAGE_QUALITY.high], ['low', FOLIAGE_QUALITY.low]] as const) {
  for (const [name, place] of cameras) {
    if (level !== 'high' && !name.startsWith('alpgrum high')) continue
    const layers = new FoliageLayers(site)
    layers.quality = quality
    place()
    camera.updateMatrixWorld()
    frustum.setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const t = performance.now()
    layers.plan(camera.position.x, camera.position.z)
    layers.work(Infinity)
    const generate = performance.now() - t
    // The first build pays for the JIT, and a garbage collection can land in
    // any one of them; the lists are built five times a second, so the
    // typical time over five is what matters.
    const p = camera.position
    layers.collect(p.x, p.y, p.z, inView)
    const times: number[] = []
    for (let k = 0; k < 5; k++) {
      const r = performance.now()
      layers.collect(p.x, p.y, p.z, inView)
      times.push(performance.now() - r)
    }
    const collect = times.sort((a, b) => a - b)[2]!
    let triangles = 0
    let slots = 0
    let drawn = 0
    let trees = 0
    let drawnTriangles = 0
    for (const draw of layers.draws) {
      const settings = quality[draw.sources[0]!.settings]
      const size = draw.pool.pageSize
      // The trees are culled on the GPU (`systems/foliage/culling.ts`): only the instances they show are sent.
      const culled = draw.name.startsWith('tree-')
      if (!culled) triangles += draw.count * size * drawTriangles(draw.name)
      slots += draw.count * size
      for (let k = 0; k < draw.count; k++) {
        for (let s = 0; s < size; s++) {
          const o = (draw.list[k]! * size + s) * 4
          const d = Math.hypot(draw.pool.instances[o]! - p.x, draw.pool.instances[o + 1]! - p.y, draw.pool.instances[o + 2]! - p.z)
          if (!slotDrawn(settings, draw.band, d, draw.pool.instances[o + 3]!)) continue
          drawn++
          drawnTriangles += drawTriangles(draw.name)
          if (culled) triangles += drawTriangles(draw.name)
          if (draw.name.startsWith('tree-')) trees++
        }
      }
    }
    const blades = level === 'high' ? BLADE_GRIDS.high! : null
    if (blades) triangles += tuftCount(blades) * TUFT_TRIANGLES
    console.log(`     ${level.padEnd(5)} ${name.padEnd(18)} slots ${slots} drawn ${drawn} trees ${trees} held ${layers.trees.held()}  tris sent ${(triangles / 1000).toFixed(0)}k  generate ${generate.toFixed(0)} ms, lists ${collect.toFixed(1)} ms`)
    check(`${level} ${name}: no page refused`, layers.pools().every((pool) => pool.refused === 0))
    // Hidden slots still run their vertices, so the waste is weighed in triangles.
    const sent = triangles - (blades ? tuftCount(blades) * TUFT_TRIANGLES : 0)
    // Whole pages are drawn and the shader drops instances outside their distance band or rank.
    check(`${level} ${name}: at least a seventh of the triangles sent are drawn`, sent === 0 || drawnTriangles / sent > 0.14,
      `${(drawnTriangles / 1000).toFixed(0)}k of ${(sent / 1000).toFixed(0)}k, ${drawn} of ${slots} slots`)
    check(`${level} ${name}: foliage sends under 1.5 million triangles`, triangles < 1_500_000, `${(triangles / 1000).toFixed(0)}k`)
    check(`${level} ${name}: page lists built in under 4 ms`, collect < 4, `${collect.toFixed(1)} ms`)
  }
}

{
  // The densest meadow and shrubland on the map, off the line, flown into on Ultra from 1 km away:
  // the cells kept past the radius hold their pages too.
  const quality = { ...FOLIAGE_QUALITY.ultra }
  for (const layer of ['trees', 'boulders', 'shore', 'whalebacks'] as const) quality[layer] = { ...quality[layer], radius: 0 }
  for (const [name, x, z] of [['grass on High', -18673, -12273], ['grass on Ultra', 16327, -15273], ['shrubs', -13773, -17273]] as const) {
    const layers = new FoliageLayers(site)
    layers.quality = quality
    for (let step = 0; step <= 10; step++) {
      layers.plan(x - 1000 + step * 100, z)
      layers.work(Infinity)
    }
    const pools = layers.pools().filter((pool) => pool.used > 0)
    check(`ultra, densest ${name}: no page refused`, pools.every((pool) => pool.refused === 0), pools.map((pool) => `${pool.name} ${pool.used}/${pool.capacity} refused ${pool.refused}`).join(', '))
  }
}

{
  // Pages: written once, handed to the GPU once, and reused when a cell goes.
  const pool = new PagePool('test', 4)
  const taken: number[] = []
  check('pages: a pool gives out its pages and refuses past them', pool.take(3, taken) && taken.join() === '0,1,2' && !pool.take(2, []) && pool.refused === 2)
  for (let s = 0; s < 5; s++) pool.set(taken[0]!, s, s, 1, 2, 4 * s + 1, 7)
  pool.clearFrom(taken[0]!, 5)
  const sent: number[] = []
  pool.flush((page) => sent.push(page))
  check('pages: a written page is sent once, and slots past the cell are empty', sent.join() === '0' && pool.flush(() => {}) === 0 &&
    pool.instances[5 * 4 + 3] === EMPTY_SLOT && pool.instances[31 * 4 + 3] === EMPTY_SLOT && pool.instances[3] === 1)
  check('pages: a page keeps the box of its instances', pool.bounds[0] === 0 && pool.bounds[3] === 4 && pool.bounds[1] === 1 && pool.bounds[5] === 2)
  pool.release(taken)
  check('pages: released pages are given out again', pool.used === 0 && pool.take(4, taken))
}

{
  // A full pool turns a cell away whole: the cell lists no page, so nothing of it can draw, and it is written once pages are freed.
  const pools = [new PagePool('trees', 3, 4), new PagePool('shrubs', 1, 4)]
  const layer = new LayerPages(pools, (kind) => kind)
  const cellOf = (key: number, kinds: number[]): Cell => ({
    key, cx: key, cz: 0, level: 1, wanted: 1, stale: false,
    data: { instances: new Float32Array(kinds.flatMap((_, i) => [key * 100 + i, 0, 0, 5])), kinds: new Uint16Array(kinds), count: kinds.length, minY: 0, maxY: 0 },
  })
  const a = cellOf(1, [0, 0, 0, 0, 0, 1])
  const b = cellOf(2, [0, 0, 0, 0, 0, 1])
  const c = cellOf(3, [0, 0, 0, 0, 0, 0, 0, 0, 0])
  for (const cell of [a, b, c]) layer.write(cell)
  const listed = (cell: Cell) => pools.flatMap((_, p) => layer.pagesOf(cell, p).map((page) => `${p}:${page}`))
  const all = [a, b, c].flatMap(listed)
  const used = pools.reduce((sum, pool) => sum + pool.used, 0)
  check('pages: a cell short of pages in any pool takes none and lists none', listed(b).length === 0 && listed(c).length === 0 && layer.waiting === 2, `b ${listed(b).join()}, c ${listed(c).join()}, waiting ${layer.waiting}`)
  check('pages: every page taken belongs to exactly one listed cell', all.length === used && new Set(all).size === all.length, `${all.length} listed, ${used} used`)
  layer.drop(a)
  const retried = layer.retry(4)
  check('pages: a refused cell is written once pages are freed', retried >= 1 && listed(b).length === 3 && layer.waiting === 1, `retried ${retried}, b ${listed(b).join()}, waiting ${layer.waiting}`)
  layer.drop(c)
  check('pages: a dropped cell no longer waits', layer.waiting === 0)
}

{
  // The gust field as `lib/wind.ts` draws it, through its CPU twin `gustAt`.
  const noise = { data: noiseTexels(), size: NOISE_SIZE }
  const gust = (x: number, z: number, d: GustDrift, strength: number) => gustAt(noise, d, strength, x, z)
  const field = (strength: number) => {
    const drift = { x: 0, y: 0, z: 0, w: 0 }
    advanceGust(drift, 0, strength, 0.8, 0.6)
    let sum = 0
    let peak = 0
    for (let i = 0; i < 100; i++) for (let j = 0; j < 100; j++) {
      const g = gust(1000 + i * 20, -5000 + j * 20, drift, strength)
      sum += g
      peak = Math.max(peak, g)
    }
    return { mean: sum / 1e4, peak }
  }
  const morning = windStrength(WEATHER.clear, 8, 0)
  const afternoon = windStrength(WEATHER.clear, 15, 0)
  const storm = windStrength(WEATHER.storm, 15, 1)
  const [calm, clearMorning, clearAfternoon, stormy] = [0, morning, afternoon, storm].map(field)
  console.log(`     gust strength: clear 08:00 ${morning.toFixed(2)}, clear 15:00 ${afternoon.toFixed(2)}, storm ${storm.toFixed(2)}; mean gust ${[clearMorning, clearAfternoon, stormy].map((f) => f!.mean.toFixed(3)).join(', ')}`)
  check('wind: no gusts in a calm', calm!.peak === 0)
  check('wind: gusts grow with the weather\'s wind', clearMorning!.mean < clearAfternoon!.mean && clearAfternoon!.mean < stormy!.mean)
  check('wind: the field scales with the strength', Math.abs(stormy!.mean / clearAfternoon!.mean - storm / afternoon) < 1e-6)
  check('wind: gusts reach full strength in a storm', stormy!.peak > 0.9 * storm, `${stormy!.peak.toFixed(2)} of ${storm.toFixed(2)}`)

  // At 300 m a 1080p pixel is about 0.3 m.
  {
    const bendHeight = Math.max(...treeShapes('spruce').map((s) => s.height))
    const bend = Math.min(30 / bendHeight, 1.5) ** 2
    const lean = (strength: number) => TREE_SWAY * bend * (windShow(strength) + windShow(strength) * TREE_GUST_LEAN)
    const start = windStrength(WEATHER.clear, 9, 0)
    const leans = [start, morning, afternoon, storm].map(lean)
    console.log(`     30 m tree top, flutter plus gust lean: clear 09:00 ${leans[0]!.toFixed(2)} m, 08:00 ${leans[1]!.toFixed(2)} m, 15:00 ${leans[2]!.toFixed(2)} m, storm ${leans[3]!.toFixed(2)} m`)
    check('wind: trees sway visibly at 300 m on a clear morning, more in the afternoon, most in a storm',
      leans[0]! > 0.9 && leans[1]! > 0.9 && leans[1]! < leans[2]! && leans[2]! < leans[3]! && leans[3]! < 5)
  }

  // Downwind drift: after dt seconds the field at p is what it was at p - wind * speed * dt.
  const dirX = Math.cos(0.9)
  const dirZ = Math.sin(0.9)
  const strength = 0.6
  const dt = 2
  const before = { x: 0.1, y: 0.7, z: 0.4, w: 0.95 }
  const after = { ...before }
  advanceGust(after, dt, strength, dirX, dirZ)
  const speed = GUST_SPEED_CALM + (GUST_SPEED_STORM - GUST_SPEED_CALM) * strength
  let drift = 0
  for (let k = 0; k < 200; k++) {
    const x = hash01(k, 5, 900) * 4000
    const z = hash01(k, 6, 900) * 4000
    drift = Math.max(drift, Math.abs(gust(x, z, after, strength) - gust(x - dirX * speed * dt, z - dirZ * speed * dt, before, strength)))
  }
  check('wind: gusts drift downwind at the wind speed', drift < 1e-6 && speed >= 2 && speed <= 9, `${speed.toFixed(1)} m/s, error ${drift.toExponential(1)}`)

  const frame = createFrameUniforms()
  const shared = frame.noise.value.image as { data: Uint8Array; width: number }
  check('wind: the frame uniforms carry the same noise the CPU twin reads', shared.width === NOISE_SIZE && shared.data.every((v, k) => v === noise.data[k]))
  frame.dispose()
}

{
  // Every factory builds, reads the page table and hides instances by a mask; leaf cards also mask their shadow.
  const frame = createFrameUniforms()
  const eye = uniform(new Vector3())
  const pages = { instances: new StorageBufferAttribute(new Float32Array(PAGE_INSTANCES * 4), 4), kinds: new StorageBufferAttribute(new Float32Array(PAGE_INSTANCES), 1), pages: new StorageBufferAttribute(new Uint32Array(1), 1), pageSize: PAGE_INSTANCES }
  const fade = { keep: uniform(300), fade: uniform(new Vector4(0, 0, 560, 640)) }
  const eyeRight = uniform(new Vector3(1, 0, 0))
  const eyeUp = uniform(new Vector3(0, 1, 0))
  const common = { frame, eye, eyeRight, eyeUp, pages, fade, pixel: uniform(1 / 935), height: 20, sway: 0.6 }
  const plants = { data: new DataTexture(new Float32Array(4), 1, 1), first: 0, vertices: 3, variants: 1, kindVariants: 1 }
  const made = [
    createPlantMaterial({ ...common, name: 'spruce', plants, kind: 'spruce', fill: [25, 150] }),
    createPlantMaterial({ ...common, name: 'larch', plants, kind: 'larch', fill: [25, 150] }),
    createImpostorMaterial({ ...common, name: 'impostor', species: 'larch', albedo: new DataTexture(new Uint8Array(4), 1, 1), normal: new DataTexture(new Uint8Array(4), 1, 1), cells: 8, frames: [new Vector4(10, 12, 0.4, 0.9)], growFrom: 640 }),
    createPlantMaterial({ ...common, name: 'grass', plants, kind: 'tuft', fill: [15, 80], height: 0.3, sway: 0.08, meadow: { color: 0x7fa24c, fade: [20, 90] } }),
    createRockMaterial({ frame, eye, eyeRight, eyeUp, pages, fade, name: 'rocks' }),
    ...(['blades', 'heads'] as const).map((part) => {
      const bladeInputs = { frame, eye, map: new StorageBufferAttribute(new Float32Array(4), 4), grid: uniform(new Vector4()), blade: uniform(new Vector4()), keep: uniform(new Vector4()), pixel: common.pixel, meadow: 0x7fa24c, forest: 0x44692f }
      return createBladeMaterial({ ...bladeInputs, part, field: createTuftField(bladeInputs, 4, new StorageBufferAttribute(new Uint32Array(4), 1)) })
    }),
  ]
  // Only the grass heads are cut to a shape: blades drawn without a mask keep the early depth test.
  check('materials: grass blades draw with no mask, their seed and flower heads with one', made[5]!.material.maskNode === null && made[6]!.material.maskNode !== null)
  check('materials: every foliage factory builds a gouache node material', made.every((m) => m.material instanceof GouacheMaterial && m.material.positionNode !== null && m.material.colorNode !== null))
  check('materials: instances are hidden by a mask, not blended', made.slice(0, 5).every((m) => m.material.maskNode !== null && !m.material.transparent))
  check('materials: trees and impostors are opaque, with no alpha blend, alpha hash or alpha to coverage', made.slice(0, 3).every((m) => !m.material.transparent && !m.material.alphaHash && !m.material.alphaToCoverage && m.material.opacity === 1))
  check('shadow: needle and leaf sprays cast their cut shape, not their ribbon', made[0]!.material.maskShadowNode !== null && made[1]!.material.maskShadowNode !== null)
  // Wind moves the sun's dapples under a crown by whole shadow texels, so shadows flickered in still air.
  check('shadow: trees cast from their still shape, without the wind', [0, 1, 3].every((k) => made[k]!.material.castShadowPositionNode !== null && made[k]!.material.castShadowPositionNode !== made[k]!.material.positionNode))
  for (const m of made) m.dispose()
  frame.dispose()
}

{
  // The seed is the shader's hash of the base, here in double precision.
  const fract = (v: number) => v - Math.floor(v)
  // `larchTone` and `larchLate` in materials/nodes/foliage.ts.
  const tone = (seed: number) => fract(seed * 91.7 + 0.13)
  const late = (seed: number, elevation: number) =>
    (1 - smoothstepJs(1500, 1850, elevation)) * (fract(seed * 7.13 + 0.29) >= 0.6 ? 1 : 0) * (0.4 + 0.5 * fract(seed * 3.91))
  const seedOf = (x: number, z: number) => {
    let a = fract(x * 0.1031)
    let b = fract(z * 0.1031)
    let c = fract(x * 0.1031)
    const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33)
    a += d
    b += d
    c += d
    const seed = fract((a + b) * c)
    return fract(seed * 53.17 + 0.41)
  }
  const larches: { x: number; z: number; tone: number; late: number; elevation: number }[] = []
  for (const view of Object.values(places)) {
    const cx = Math.floor((view.target.x + field.half) / TREES.cellSize)
    const cz = Math.floor((view.target.z + field.half) / TREES.cellSize)
    sweep(TREES, cx, cz, 3, 0, (cell, i) => {
      if (Math.floor(cell.kinds[i]! / VARIANTS) !== 1) return
      const x = cell.instances[i * 4]!
      const z = cell.instances[i * 4 + 2]!
      const elevation = cell.instances[i * 4 + 1]! + WORLD.elevationOffset
      const seed = seedOf(x, z)
      larches.push({ x, z, tone: tone(seed), late: late(seed, elevation), elevation })
    })
  }
  const tones = larches.map((l) => l.tone)
  const thirds = [0, 1, 2].map((t) => tones.filter((v) => v >= t / 3 && v < (t + 1) / 3).length / tones.length)
  check('autumn: larch tones spread from lemon to deep orange', larches.length > 500 && Math.min(...tones) < 0.05 && Math.max(...tones) > 0.95 && thirds.every((share) => share > 0.25),
    `${larches.length} larches, lemon ${(thirds[0]! * 100).toFixed(0)} %, gold ${(thirds[1]! * 100).toFixed(0)} %, orange ${(thirds[2]! * 100).toFixed(0)} %`)
  const bucket = (x: number, z: number) => `${Math.floor(x / 20)},${Math.floor(z / 20)}`
  const buckets = new Map<string, number[]>()
  larches.forEach((l, k) => {
    const list = buckets.get(bucket(l.x, l.z)) ?? []
    list.push(k)
    buckets.set(bucket(l.x, l.z), list)
  })
  let pairs = 0
  let close = 0
  let gap = 0
  larches.forEach((l, k) => {
    let best = -1
    let bestD = 40
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const o of buckets.get(`${Math.floor(l.x / 20) + dx},${Math.floor(l.z / 20) + dz}`) ?? []) {
        const d = Math.hypot(larches[o]!.x - l.x, larches[o]!.z - l.z)
        if (o !== k && d < bestD) {
          bestD = d
          best = o
        }
      }
    }
    if (best < 0) return
    const diff = Math.abs(larches[best]!.tone - l.tone)
    pairs++
    gap += diff
    if (diff < 0.08) close++
  })
  check('autumn: neighbouring larches differ in colour', pairs > 300 && gap / pairs > 0.25 && close / pairs < 0.2,
    `${pairs} nearest pairs, mean tone gap ${(gap / pairs).toFixed(2)}, ${((close / pairs) * 100).toFixed(0)} % within 0.08`)
  const low = larches.filter((l) => l.elevation < 1500)
  const lateLow = low.filter((l) => l.late > 0).length
  const lateHigh = larches.filter((l) => l.elevation >= 1850 && l.late > 0).length
  check('autumn: a few low larches partly green, none high', low.length > 50 && lateLow > low.length * 0.2 && lateLow < low.length * 0.6 && lateHigh === 0
    && larches.every((l) => l.late <= 0.9),
    `${lateLow} of ${low.length} below 1500 m, ${lateHigh} above 1850 m`)
  const [lemon, gold, orange] = [palette.larchLemon, palette.larchGold, palette.larchOrange].map((hex) => new Color(hex))
  check('autumn: lemon, gold and orange stops go from yellow to red', lemon!.g / lemon!.r > 0.7 && gold!.g / gold!.r > 0.35 && gold!.g / gold!.r < 0.7 && orange!.g / orange!.r < 0.3,
    [lemon, gold, orange].map((c) => (c!.g / c!.r).toFixed(2)).join(', '))

  let hidden = 0
  let tried = 0
  for (const quality of Object.values(FOLIAGE_QUALITY)) {
    for (const layer of [quality.boulders, quality.whalebacks]) {
      const reach = Math.min(layer.keepDistance * 0.8, layer.radius * 0.8)
      for (let k = 0; k < 2000; k++) {
        const d = hash01(k, 1, 77) * reach
        const rank = (Math.floor(hash01(k, 2, 77) * 256) + 0.5) / 256
        const seed = hash01(k, 3, 77)
        // The shader's rank and distance fades (`instanceLife` in materials/nodes/lib/instances.ts).
        const rankFade = Math.min(Math.max((1 - (d * rank) / layer.keepDistance) * 5, 0), 1)
        const out = 1 - smoothstepJs(layer.radius * 0.8, layer.radius, d)
        const pick = fract(seed * 13.71 + 0.37)
        const rankPick = fract(seed * 29.37 + 0.71)
        // An instance whose picks round to 1 is never drawn at any distance; only a fade by distance counts.
        if (!(rankPick < 1 - 1e-4 && pick < 1 - 1e-4)) continue
        tried++
        if (!(rankPick < rankFade - 1e-4 && pick < out - 1e-4)) hidden++
      }
    }
  }
  check('rocks: every rock drawn whole within four fifths of its keep distance', hidden === 0, `${hidden} of ${tried} hidden`)

  const painter = new GroundPainter(field, { forest: data.forest, glacier: data.glacier }, { x: -0.45, y: 0.8, z: 0.35 })
  const painted = new Float32Array(VERTEX_FIELDS)
  const forestFloor = new Color(palette.forestFloor)
  let forested = 0
  let greyInForest = 0
  let steepForest = 0
  for (const [lat, lon] of [[46.3446, 10.0483], [46.3244, 10.0583], [46.3300, 10.0400]] as const) {
    const at = toWorld(lat, lon)
    const i0 = Math.round((at.x + field.half) / field.metresPerPixel)
    const j0 = Math.round((at.z + field.half) / field.metresPerPixel)
    for (let j = j0 - 60; j <= j0 + 60; j++) for (let i = i0 - 60; i <= i0 + 60; i++) {
      const x = field.worldX(i)
      const z = field.worldZ(j)
      if (data.forest.coverage(x, z) < 0.9) continue
      const sx = (field.sampleHeight(x + 40, z) - field.sampleHeight(x - 40, z)) / 80
      const sz = (field.sampleHeight(x, z + 40) - field.sampleHeight(x, z - 40)) / 80
      const angle = Math.atan(Math.hypot(sx, sz))
      // Under 35 degrees over 80 m the trees hold the ground, whatever the
      // noise does to the thresholds; open ground there is scree from 24 to 34.
      if (angle > (35 * Math.PI) / 180) continue
      forested++
      if (angle > (30 * Math.PI) / 180) steepForest++
      painter.paintVertex(i, j, 1, painted, 0)
      if (Math.abs(painted[0]! - forestFloor.r) + Math.abs(painted[1]! - forestFloor.g) + Math.abs(painted[2]! - forestFloor.b) > 0.01) greyInForest++
    }
  }
  check('ground: forest under 35 degrees painted forest floor, not rock or scree', forested > 2000 && steepForest > 100 && greyInForest === 0,
    `${greyInForest} of ${forested} forest vertices (${steepForest} over 30 degrees) painted otherwise`)

  const cadera = toWorld(46.3446, 10.0483)
  const chunkX = Math.floor((cadera.x + field.half) / field.metresPerPixel / CHUNK_PIXELS)
  const chunkY = Math.floor((cadera.z + field.half) / field.metresPerPixel / CHUNK_PIXELS)
  const arrays = buildChunkArrays(field, painter, chunkX, chunkY, 1, { x: 0, z: 0 })
  const byPoint = new Map<string, { n: number[][]; soft: boolean }>()
  const surface = CHUNK_PIXELS * CHUNK_PIXELS * 2 * 3
  for (let v = 0; v < surface; v++) {
    const k = `${arrays.position[v * 3]!.toFixed(2)},${arrays.position[v * 3 + 2]!.toFixed(2)}`
    const r = arrays.color[v * 3]! / 65535
    const g = arrays.color[v * 3 + 1]! / 65535
    const b = arrays.color[v * 3 + 2]! / 65535
    const entry = byPoint.get(k) ?? { n: [], soft: g - Math.max(r, b) > 0.05 }
    entry.n.push([arrays.normal[v * 3]!, arrays.normal[v * 3 + 1]!, arrays.normal[v * 3 + 2]!])
    byPoint.set(k, entry)
  }
  let softPoints = 0
  let creased = 0
  for (const { n, soft } of byPoint.values()) {
    if (!soft) continue
    softPoints++
    if (n.some((m) => Math.abs(m[0]! - n[0]![0]!) + Math.abs(m[1]! - n[0]![1]!) + Math.abs(m[2]! - n[0]![2]!) > 3)) creased++
  }
  check('ground: grass and forest floor have one normal per grid point, no facet edges', softPoints > 10_000 && creased === 0, `${creased} of ${softPoints} green points creased`)

  // Shaded smooth, a rock face reads as a blurred painted patch.
  const grum = toWorld(46.3739, 10.0327)
  const gi = Math.round((grum.x + field.half) / field.metresPerPixel)
  const gj = Math.round((grum.z + field.half) / field.metresPerPixel)
  let bare = 0
  let smoothBare = 0
  for (let j = gj - 60; j <= gj + 60; j++) for (let i = gi - 60; i <= gi + 60; i++) {
    painter.paintVertex(i, j, 1, painted, 0)
    if (painted[1]! - Math.max(painted[0]!, painted[2]!) > 0.01) continue
    bare++
    if (painted[5]! > 0) smoothBare++
  }
  check('ground: rock and scree keep flat facets at Alp Grum', bare > 500 && smoothBare === 0, `${smoothBare} of ${bare} rock and scree vertices shaded smooth`)

  const village = villageMask(data.buildings.metres('centres'), data.buildings.metres('size'), field.size, field.metresPerPixel)
  const cover = (lat: number, lon: number) => {
    const at = toWorld(lat, lon)
    return village.coverage(at.x, at.z)
  }
  const cores = [cover(46.3244, 10.0583), cover(46.4983, 9.8390)]
  const open = [cover(46.3446, 10.0483), cover(46.3743, 10.0435), cover(46.2977, 10.0785)]
  check('village: cores paved, hamlets and meadow left green', cores.every((c) => c > 0.5) && open.every((c) => c < 0.15),
    `cores ${cores.map((c) => c.toFixed(2)).join(', ')}; Cadera, Alp Grum, Le Prese ${open.map((c) => c.toFixed(2)).join(', ')}`)
}

// Nothing grows on a road, street, farm track, footpath or house, nor on the track bed.
{
  const roads = roadCover(data.roads)
  const stretches = planStreets(data.streets)
  const streets = new StreetCover(stretches)
  const covered = (x: number, z: number) => roads.covers(x, z) || streets.covers(x, z) || footprints.covers(x, z)
  const coverSite = { ...site, covered }
  // Every 40th point of every street and footpath and every road, as the centres of the probed cells.
  const probes: [number, number][] = []
  let footpaths = 0
  for (const s of stretches) {
    if (s.surface === SURFACE.footpath) footpaths++
    for (let i = 0; i < s.half.length; i += 40) probes.push([s.centre[i * 2]!, s.centre[i * 2 + 1]!])
  }
  for (const p of data.roads.pieces) for (let i = 0; i < p.n; i += 60) probes.push([p.x[i]!, p.z[i]!])
  const bedHalf = 2.4
  const onCover = (testSite: typeof site, spec: LayerSpec, every: number) => {
    const seen = new Set<number>()
    let on = 0
    let bed = 0
    let placed = 0
    for (let k = 0; k < probes.length; k += every) {
      const [x, z] = probes[k]!
      const cx = Math.floor((x + field.half) / spec.cellSize)
      const cz = Math.floor((z + field.half) / spec.cellSize)
      if (seen.has(cz * 100000 + cx)) continue
      seen.add(cz * 100000 + cx)
      const cell = generateCell(spec, testSite, cx, cz, 1)
      for (let i = 0; i < cell.count; i++) {
        const ix = cell.instances[i * 4]!
        const iz = cell.instances[i * 4 + 2]!
        placed++
        if (covered(ix, iz)) on++
        if (site.track.near(ix, iz, bedHalf)) bed++
      }
    }
    return { on, bed, placed }
  }
  const meadowBefore = onCover(site, MEADOW, 7)
  const meadow = onCover(coverSite, MEADOW, 7)
  const shrubs = onCover(coverSite, SHRUBS, 5)
  const trees = onCover(coverSite, TREES, 3)
  const boulders = onCover(coverSite, BOULDERS, 3)
  const stones = onCover(coverSite, STONES, 3)
  check('ground cover: the probe finds grass on roads and paths without the cover test', meadowBefore.on > 0, `${probes.length} probes, ${footpaths} footpaths, ${meadowBefore.on} of ${meadowBefore.placed} tufts on cover`)
  check('ground cover: no grass or flower on a road, street, path or house', meadow.on === 0 && meadow.placed > 0, `${meadow.on} of ${meadow.placed}`)
  check('ground cover: no shrub, tree, boulder or stone on a road, street, path or house', shrubs.on + trees.on + boulders.on + stones.on === 0,
    `shrubs ${shrubs.on}/${shrubs.placed}, trees ${trees.on}/${trees.placed}, boulders ${boulders.on}/${boulders.placed}, stones ${stones.on}/${stones.placed}`)
  check('ground cover: nothing on the track bed', meadow.bed + shrubs.bed + trees.bed + boulders.bed + stones.bed === 0,
    `meadow ${meadow.bed}, shrubs ${shrubs.bed}, trees ${trees.bed}, boulders ${boulders.bed}, stones ${stones.bed}`)
  const sample: GrassSample = { height: 0, density: 0, forest: 0, skirt: 0, open: false }
  let bladesOn = 0
  let points = 0
  for (const s of stretches) {
    for (let i = 0; i < s.half.length; i += 25) {
      points++
      if (grassAt(coverSite, s.centre[i * 2]!, s.centre[i * 2 + 1]!, sample).density > 0 || sample.open) bladesOn++
    }
  }
  check('ground cover: no grass blades on the middle of a street or path', bladesOn === 0, `${bladesOn} of ${points} points`)
  check('ground cover: margins are metres, ordered by plant size', COVER_MARGIN.trees > COVER_MARGIN.shrubs && COVER_MARGIN.shrubs > COVER_MARGIN.scatter && COVER_MARGIN.grass > 0)
}

// Scree stones: only on loose stone as the terrain weighs it, thicker where it weighs more, few enough on every tier.
{
  const land: LandCoverSample = { rock: 0, loose: 0, moraine: 0, dry: 0 }
  const noise = site.noise!
  const weightAt = (x: number, z: number) => {
    const t = terrainShape(field, x, z, field.sampleHeight(x, z), 10)
    return looseWeight(noise, site.landCover!.sample(x, z, land), 1 / Math.hypot(1, t.slope), x, z)
  }
  // Scree under Piz Lagalb, by the Morteratsch moraines and above Cavaglia.
  const centres = [toWorld(46.4301, 10.0099), toWorld(46.4413, 9.9358), toWorld(46.4113, 10.0261)]
  let placed = 0
  let offLoose = 0
  let wet = 0
  let pebblesTooBig = 0
  let stonesTooSmall = 0
  let notStone = 0
  const bins = [0, 0, 0, 0].map(() => ({ stones: 0, area: 0 }))
  const area = STONE_CELL * STONE_CELL
  for (const c of centres) {
    const cx0 = Math.floor((c.x + field.half) / STONE_CELL)
    const cz0 = Math.floor((c.z + field.half) / STONE_CELL)
    for (let dz = -3; dz <= 3; dz++) {
      for (let dx = -3; dx <= 3; dx++) {
        const cell = generateCell(STONES, site, cx0 + dx, cz0 + dz, 1)
        // The cell's mean weight, on a 4 m grid.
        let w = 0
        let n = 0
        const x0 = (cx0 + dx) * STONE_CELL - field.half
        const z0 = (cz0 + dz) * STONE_CELL - field.half
        for (let v = 2; v < STONE_CELL; v += 4) for (let u = 2; u < STONE_CELL; u += 4, n++) w += weightAt(x0 + u, z0 + v)
        const bin = bins[Math.min(3, Math.floor((w / n) * 4))]!
        bin.stones += cell.count
        bin.area += area
        const pose: RockPose = { model: 0, yaw: 0, tilt: 0, stretch: 0 }
        for (let i = 0; i < cell.count; i++) {
          const x = cell.instances[i * 4]!
          const z = cell.instances[i * 4 + 2]!
          placed++
          if (weightAt(x, z) <= 0) offLoose++
          if (site.lakes.contains(x, z, 0) || site.rivers?.near(x, z, 2)) wet++
          decodeRockKind(cell.kinds[i]!, pose)
          const shape = rockShapes()[pose.model]!
          const s = ROCK_STRETCHES[pose.stretch]!
          const across = 2 * Math.max(shape.halfX * s[0], shape.halfZ * s[2]) * (cell.instances[i * 4 + 3]! % 4)
          if (pose.model < FIRST_CASTING_STONE && across >= PEBBLE_SIZE + 0.01) pebblesTooBig++
          if (pose.model >= FIRST_CASTING_STONE && across < PEBBLE_SIZE - 0.01) stonesTooSmall++
          if (pose.model < FIRST_STONE) notStone++
        }
      }
    }
  }
  check('stones: placed on the scree under Lagalb and the Morteratsch moraines', placed > 2000, `${placed}`)
  check('stones: only where the terrain draws loose stone', offLoose === 0, `${offLoose} of ${placed} off it`)
  check('stones: none in a lake or river', wet === 0, `${wet}`)
  check('stones: pebbles under 0.3 m, the shadow casters from it up, all stone models', pebblesTooBig + stonesTooSmall + notStone === 0,
    `${pebblesTooBig} pebbles too big, ${stonesTooSmall} stones too small, ${notStone} not stone models`)
  const density = bins.map((b) => (b.area > 0 ? b.stones / b.area : -1))
  const filled = density.filter((d) => d >= 0)
  check('stones: density rises with the loose stone weight', filled.length >= 3 && filled.every((d, k) => k === 0 || d > filled[k - 1]!) && density[0]! < 0.02,
    `per m² by weight quarter: ${density.map((d) => (d < 0 ? '-' : d.toFixed(3))).join(', ')}`)
  // None on meadow: open turf at Alp Grüm and the Bernina meadows.
  let onMeadow = 0
  for (const m of [toWorld(46.4372, 9.9905), toWorld(46.3740, 10.0420)]) {
    const cell = generateCell(STONES, site, Math.floor((m.x + field.half) / STONE_CELL), Math.floor((m.z + field.half) / STONE_CELL), 1)
    onMeadow += cell.count
  }
  check('stones: none on the meadow by Bernina Lagalb or at Alp Grüm', onMeadow === 0, `${onMeadow}`)
  check('stones: a rock kind with every stone pose fits in 16 bits', ROCK_MODELS * 32 * 8 * 8 <= 65536, `${ROCK_MODELS * 2048}`)

  // Counts per tier, at eye height on the scree under Piz Lagalb.
  const eye = toWorld(46.4301, 10.0099)
  const ey = field.sampleHeight(eye.x, eye.z) + 1.7
  const counts: string[] = []
  for (const level of ['ultra', 'high', 'medium', 'low'] as const) {
    const quality = FOLIAGE_QUALITY[level]
    const settings = quality.stones
    const layers = new FoliageLayers(site)
    layers.quality = { ...quality, ...Object.fromEntries((['trees', 'meadow', 'shrubs', 'boulders', 'shore', 'whalebacks'] as const).map((k) => [k, { ...quality[k], radius: 0 }])) }
    layers.plan(eye.x, eye.z)
    layers.work(Infinity)
    layers.collect(eye.x, ey, eye.z, () => true)
    let shown = 0
    let triangles = 0
    let casting = 0
    let sent = 0
    for (const draw of layers.draws) {
      if (!draw.name.startsWith('stone-')) continue
      const size = draw.pool.pageSize
      const tris = drawTriangles(draw.name)
      sent += draw.count * size * tris
      for (let k = 0; k < draw.count; k++) {
        for (let s = 0; s < size; s++) {
          const o = (draw.list[k]! * size + s) * 4
          const d = Math.hypot(draw.pool.instances[o]! - eye.x, draw.pool.instances[o + 2]! - eye.z)
          if (!slotDrawn(settings, 'all', d, draw.pool.instances[o + 3]!) || d > settings.radius) continue
          shown++
          triangles += tris
          if (Number(draw.name.split('-')[1]) + FIRST_STONE >= FIRST_CASTING_STONE) casting += tris
        }
      }
    }
    counts.push(`${level} ${shown} stones, ${(triangles / 1000).toFixed(0)}k drawn, ${(sent / 1000).toFixed(0)}k sent, ${(casting / 1000).toFixed(0)}k cast`)
    if (level === 'low') check('stones: none on Low', sent === 0, counts.at(-1))
    else {
      check(`stones: ${level} sends under 250k triangles at the scree pose`, sent < 250_000 && shown > 300, counts.at(-1))
      check(`stones: ${level} refuses no page`, layers.pools().every((pool) => pool.refused === 0))
    }
  }
  check('stones: Ultra draws more than High, High more than Medium', parseInt(counts[0]!.split(' ')[1]!) > parseInt(counts[1]!.split(' ')[1]!) &&
    parseInt(counts[1]!.split(' ')[1]!) > parseInt(counts[2]!.split(' ')[1]!), counts.join('; '))
  check('stones: reach 60 m on High and 80 m on Ultra', FOLIAGE_QUALITY.high.stones.radius === 60 && FOLIAGE_QUALITY.ultra.stones.radius === 80 && STONE_SIZE[0] === 0.1 && STONE_SIZE[1] === 0.8)
}

// Flowers follow the summer flower band the terrain painted as pasture: the meadow scatter flowers more inside it.
{
  const noise = site.noise!
  let inside = { flowers: 0, all: 0 }
  let outside = { flowers: 0, all: 0 }
  for (let k = 0; k < 400; k++) {
    const x = (hash01(k, 1, 91) - 0.5) * field.half * 1.6
    const z = (hash01(k, 2, 91) - 0.5) * field.half * 1.6
    const cell = generateCell(MEADOW, site, Math.floor((x + field.half) / MEADOW.cellSize), Math.floor((z + field.half) / MEADOW.cellSize), 1)
    for (let i = 0; i < cell.count; i++) {
      const ix = cell.instances[i * 4]!
      const iz = cell.instances[i * 4 + 2]!
      const pasture = inFlowerPasture(noise, ix, iz, cell.instances[i * 4 + 1]! + 0.05 + WORLD.elevationOffset)
      const bucket = pasture ? inside : outside
      bucket.all++
      if (cell.kinds[i]! >= 64) bucket.flowers++
    }
  }
  const share = (b: typeof inside) => b.flowers / Math.max(1, b.all)
  check('flowers: the meadow in the flower band flowers at least twice as thickly', inside.all > 500 && share(inside) > 2 * share(outside),
    `in the band ${(share(inside) * 100).toFixed(0)} % of ${inside.all}, outside ${(share(outside) * 100).toFixed(0)} % of ${outside.all}`)
}

function smoothstepJs(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
