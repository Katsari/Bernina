import {
  Box3,
  Group,
  Mesh,
  Vector3,
  type Vector4,
  type BufferGeometry,
  type Object3D,
  type PerspectiveCamera,
} from 'three'
import { createSite, type FoliageSite } from '../engine/foliage/placement'
import { villageMask } from '../engine/foliage/village'
import type { Mask } from '../engine/terrain/masks'
import { setLookVillage } from './materials/look'
import { setLookRelief } from './materials/relief'
import { shoreLakeBox } from '../engine/foliage/placement'
import { toWorld, WORLD } from '../engine/geo'
import { disposeModel, loadModel } from './models'
import { presetCamera, WORLD_PRESETS, type PresetCamera, type WorldView } from './presets'
import { CHUNK_PIXELS, Terrain, toGeometry, type TerrainLayers } from './terrain/chunks'
import { DetailLayer, shapedPixels } from './terrain/detail'
import { DETAIL_INDEX_PATH, type DetailIndex } from '../engine/terrain/detail-field'
import { TILES } from '../engine/terrain/heightfield'
import type { QualityLevel } from '../engine/api/state'
import { TERRAIN_ATTRIBUTE } from '../engine/terrain/attributes'
import { corridorReport } from '../engine/terrain/corridor'
import { palette } from '../engine/palette'
import { createChunkWorker, WorkerChunkBuilder } from '../engine/terrain/worker-builder'
import { createToonMaterial } from './materials'
import { windUniforms } from './materials/wind'
import { Water } from './water'
import { roadCover } from '../engine/roads/cover'
import { commitTile, FORESTS_PATH, GLACIERS_PATH, openWorld, streamRest, type WorldData } from '../engine/world-data'

export interface World {
  group: Group
  data: WorldData
  view: PresetCamera
  terrain: Terrain
  water: Water
  readonly site: FoliageSite | null
  readonly detail: DetailLayer | null
  /** Call on the 5 Hz timer, never per frame. */
  update(camera: PerspectiveCamera, focus?: Vector3): void
  /** `now` is the water's clock in ms; photo mode holds it still. */
  frame(camera: PerspectiveCamera, budgetMs?: number, now?: number): void
  readonly chunksInView: number
  afterFirstFrame(): void
  settled(): boolean
  unsettled(): string[]
  /** While the loading screen is up: every arrived tile at once and more building, uploading and planting per frame. */
  setHurry(on: boolean): void
  /** What the opening view has not had yet: its town, rivers, forest and near detail. Farther tiles keep streaming after. */
  startWaits(): string[]
  /** Call when the sun has moved more than 2 degrees, not every frame. `fog` is sRGB hex. */
  relight(sun: Vector3, fog: number): void
  setDetailQuality(level: QualityLevel, mobile: boolean): void
  stats(): Record<string, number | string>
  dispose(): void
}

/** The rest of the frame stays free for the flyer and the render. */
const STAGED_BUDGET_MS = 4
/** Per kind of work in a frame while hurrying, when no one watches the frame rate. */
const HURRY_BUDGET_MS = 30

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const response = await fetch(path)
  if (!response.ok) throw new Error(`${path}: ${response.status}`)
  return response.arrayBuffer()
}

function firstGeometry(root: Object3D): BufferGeometry {
  let found: BufferGeometry | null = null
  root.traverse((object) => {
    if (!found && (object as Mesh).isMesh) found = (object as Mesh).geometry
  })
  if (!found) throw new Error(`no mesh in ${root.name}`)
  return found
}

export interface WorldStart {
  focus: { x: number; z: number }
  camera(data: WorldData): PresetCamera
}

/**
 * @param multisampled Whether the screen has MSAA, which alpha to coverage on the leaves needs.
 * @param whole Every heightmap tile, the forests and the glaciers are in before the first frame,
 *   so the terrain is built once on its final heights, for a start the loading screen covers.
 */
export async function createWorld(preset: string, view: WorldView, sun: Vector3, start?: WorldStart, multisampled = true, whole = false): Promise<World> {
  const place = WORLD_PRESETS[preset] ?? WORLD_PRESETS.alpgrum!
  const focus = start ? start.focus : toWorld(place.lat, place.lon)
  const worker = whole ? createChunkWorker() : undefined
  const data = await openWorld(fetchBytes, focus, whole).catch((error: unknown) => {
    worker?.terminate()
    throw error
  })

  const group = new Group()
  group.name = 'world'
  const layers: TerrainLayers = { forest: data.forest, glacier: data.glacier }
  const [forestBytes, glacierBytes] = whole
    ? await Promise.all([FORESTS_PATH, GLACIERS_PATH].map((path) => data.prefetched.get(path) ?? fetchBytes(path)))
    : [null, null]
  const builder = new WorkerChunkBuilder(data.field, layers, sun, worker)
  // The worker rasterises while this thread builds the roads and the water.
  const glacierEarly = glacierBytes ? builder.rasterise('glacier', glacierBytes) : null
  const forestEarly = forestBytes ? builder.rasteriseForest(forestBytes) : null
  const terrain = new Terrain(data.field, builder)
  const camera = start ? start.camera(data) : presetCamera(preset, view, data.field, data.line)
  // The worker takes messages in order, so these chunks are built after the forest it paints with.
  const prepared = terrain.prepare(camera.position)
  const water = new Water(data.lakes, data.field, data.atlas)
  water.attachTerrain(terrain.material)
  water.setLevels((x, z) => terrain.lodAt(x, z))
  terrain.onLevel = (x0, z0, x1, z1) => water.levelChanged(x0, z0, x1, z1)
  const shoreBox = terrain.material.userData.shoreBox as { value: Vector4 }
  shoreBox.value.fromArray(shoreLakeBox(data.atlas, data.lakes.header.names))
  // The far ring arrives after the first frame; until then the box edge is
  // at least 2 km from the flyer.
  let far: Mesh | null = null
  let farArrived = false
  let farBuilding = false
  // The fog the far ring fades to; `relight` moves it. The sun it is shaded
  // for is the worker's, set by `builder.setSun`.
  let farFog: number = palette.fogNoon
  const bakedSun = sun.clone().normalize()
  // Only the newest far build is applied, if two are in flight.
  let farRequest = 0
  group.add(terrain.group, water.group)
  // The main roads, as the buildings, draw only in the WebGPU engine; foliage keeps off them all the same.
  const roadCells = roadCover(data.roads)

  if (forestEarly && glacierEarly) {
    ;[data.forest, data.glacier] = await Promise.all([forestEarly, glacierEarly])
    layers.forest = data.forest
    layers.glacier = data.glacier
  }
  await prepared

  let village: Mask | null = null
  let chunksInView = 0
  let tilesArrived = 0
  let streamError = ''
  let streamDone = false
  const arrivedTiles: { r: number; c: number }[] = []
  // Tiles whose heights went to the terrain worker, waiting for their chunk
  // to draw them before the main thread's heights (and so the flyer's floor,
  // the labels and the track) take them too.
  const staged: { r: number; c: number; version: number }[] = []
  let arrivedBuildings: WorldData['buildings'] = null
  let forestsArrived = false
  let forestReady = forestEarly !== null
  let site: FoliageSite | null = null
  let foliageStarted = false
  let riversArrived = false
  // The swissALTI3D patches start once the forests are in, and each waits for the
  // heightmap tiles under it to be drawn, because they are built on those heights and colours.
  let detail: DetailLayer | null = null
  // Tiles whose heights `field` holds: the nearest arrive in it, the rest are committed once drawn.
  const committed = data.tilesLoaded.slice()
  let detailStarted = false
  let hurry = false
  let detailError = ''
  let detailQuality: QualityLevel = 'medium'
  let detailMobile = false

  const tileMetres = CHUNK_PIXELS * data.field.metresPerPixel

  function startDetail(): void {
    detailStarted = true
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('detail') === '0') {
      detailError = 'off (?detail=0)'
      return
    }
    fetchBytes(DETAIL_INDEX_PATH)
      .then((bytes) => {
        if (data.cancelled) return
        const index = JSON.parse(new TextDecoder().decode(bytes)) as DetailIndex
        const shore = data.shore
        builder.detailShape(
          shapedPixels(data.field.size, [...data.corridor.tiles, ...shore.lakes, ...shore.rivers, ...data.roadCorridor.shaped], [...shore.fixed, ...shore.channel]),
        )
        detail = new DetailLayer(data.field, builder, index, fetchBytes, terrain.detailUniforms, terrain.detailMaterial, (x0, z0, x1, z1) => {
          water.groundChanged(x0, z0, x1, z1)
        }, heightsCommitted)
        detail.setQuality(detailQuality, detailMobile)
        detail.setHurry(hurry)
        group.add(detail.group)
      })
      .catch((error: unknown) => {
        detailError = error instanceof Error ? error.message : String(error)
        console.error(`detail terrain failed: ${detailError}`)
      })
  }

  function heightsCommitted(px0: number, pz0: number, px1: number, pz1: number): boolean {
    const last = TILES.grid - 1
    const c0 = Math.max(0, Math.floor(px0 / CHUNK_PIXELS))
    const r0 = Math.max(0, Math.floor(pz0 / CHUNK_PIXELS))
    const c1 = Math.min(last, Math.floor(px1 / CHUNK_PIXELS))
    const r1 = Math.min(last, Math.floor(pz1 / CHUNK_PIXELS))
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (!committed[r * TILES.grid + c]) return false
    return true
  }

  /** Only the colour attributes change. */
  function rebuildFar(): void {
    if (!far || !data.far) return
    const request = ++farRequest
    builder.buildFar(data.far, data.field.half, WORLD.elevationOffset, farFog).then((arrays) => {
      if (data.cancelled || !far || request !== farRequest) return
      const geometry = far.geometry
      for (const [name, source] of [['color', arrays.color], [TERRAIN_ATTRIBUTE, arrays.terrain]] as const) {
        const attribute = geometry.getAttribute(name)
        ;(attribute.array as Uint16Array).set(source)
        attribute.needsUpdate = true
      }
    })
  }

  function unsettled(): string[] {
    const waits: [string, boolean][] = [
      ['stream', streamDone],
      ['arrived tiles', arrivedTiles.length === 0],
      ['staged', staged.length === 0],
      ['forests', !forestsArrived],
      ['rivers', !riversArrived && data.rivers !== null],
      ['far ring', far !== null],
      ['detail', detailError !== '' || (detail !== null && detail.settled())],
      ['terrain', terrain.pendingCount() === 0],
    ]
    return waits.filter(([, done]) => !done).map(([name]) => name)
  }

  // Each is counted done once it has been done, as arriving tiles reopen some for a moment.
  const startDone = new Set<string>()
  function startWaits(): string[] {
    const waits: [string, boolean][] = [
      ['rivers', !riversArrived && data.rivers !== null],
      ['forests', forestReady],
      ['detail', detailError !== '' || (detail !== null && detail.settled())],
      ['far ring', far !== null],
    ]
    for (const [name, done] of waits) if (done) startDone.add(name)
    return waits.filter(([name]) => !startDone.has(name)).map(([name]) => name)
  }

  return {
    get chunksInView() {
      return chunksInView
    },
    get site() {
      return site
    },
    get detail() {
      return detail
    },
    group,
    data,
    view: camera,
    terrain,
    water,
    afterFirstFrame() {
      streamRest(fetchBytes, data, focus, {
        tile: (r, c) => arrivedTiles.push({ r, c }),
        buildings: (packed) => {
          arrivedBuildings = packed
        },
        forests: () => {
          forestsArrived = true
        },
        far: () => {
          farArrived = true
        },
        relief: (png) => {
          // The bake covers the heightmap's square exactly.
          setLookRelief(png.data, png.width, data.field.size * data.field.metresPerPixel)
        },
        rivers: () => {
          riversArrived = true
        },
      }, { rasteriseForest: (buffer) => builder.rasteriseForest(buffer), staged: true, forestDone: forestReady })
        .then(() => {
          streamDone = true
        })
        .catch((error: unknown) => {
        streamError = error instanceof Error ? error.message : String(error)
        console.error(`streaming failed: ${streamError}`)
      })
    },
    settled() {
      return unsettled().length === 0
    },
    unsettled,
    startWaits,
    setHurry(on) {
      hurry = on
      detail?.setHurry(on)
    },
    update(cam, focus) {
      const p = focus ?? cam.position
      // One tile per tick goes to the terrain worker, or all while hurrying. Everything
      // else takes the tile later, in `frame`, once its chunk draws it.
      for (let next = arrivedTiles.shift(); next; next = hurry ? arrivedTiles.shift() : undefined) {
        const { r, c } = next
        builder.heightsChanged(
          c * CHUNK_PIXELS, r * CHUNK_PIXELS, (c + 1) * CHUNK_PIXELS, (r + 1) * CHUNK_PIXELS,
          data.incoming ?? data.field,
        )
        terrain.tileChanged(r, c)
        staged.push({ r, c, version: terrain.versionOf(r, c) })
        tilesArrived++
      }
      if (arrivedBuildings && !village) {
        water.setHouses(arrivedBuildings.metres('centres'))
        village = villageMask(arrivedBuildings.metres('centres'), arrivedBuildings.metres('size'), data.field.size, data.field.metresPerPixel)
        setLookVillage(village.data, village.size, village.size * village.metresPerPixel)
      }
      if (riversArrived && data.rivers) {
        riversArrived = false
        water.setRivers(data.ribbons)
      }
      if (forestsArrived) {
        forestsArrived = false
        // The worker made this mask and already paints with it.
        layers.forest = data.forest
        terrain.allChanged()
        detail?.invalidate()
        forestReady = true
      }
      if (!foliageStarted && forestReady && village) {
        foliageStarted = true
        site = createSite(
          data.field,
          data.forest,
          data.glacier,
          data.lakes,
          data.line,
          (x, z) => roadCells.covers(x, z),
          data.rivers,
          data.atlas,
          village,
          data.ribbons,
        )
      }
      if (farArrived && data.far && !farBuilding) {
        farArrived = false
        farBuilding = true
        // About 110,000 faces, built in the terrain worker. The heights stay
        // there, so `relight` can rebuild the ring for a new sun.
        const request = ++farRequest
        builder.buildFar(data.far, data.field.half, WORLD.elevationOffset, farFog).then((arrays) => {
          if (data.cancelled) return
          far = new Mesh(toGeometry(arrays), terrain.material)
          far.name = 'terrain-far'
          far.matrixAutoUpdate = false
          group.add(far)
          if (request !== farRequest) rebuildFar()
        })
      }
      if (!detailStarted && forestReady) {
        startDetail()
      }
      terrain.update(p)
      detail?.update(p)
      water.update(p.x, p.z, cam)
      chunksInView = terrain.countInView(cam)
    },
    frame(cam, budgetMs = STAGED_BUDGET_MS, now = performance.now()) {
      if (hurry && budgetMs > 0) budgetMs = HURRY_BUDGET_MS
      // One upload a frame: a chunk first, else a detail patch. Hurrying, as many as fit.
      if (hurry) {
        const deadline = performance.now() + HURRY_BUDGET_MS
        while ((terrain.frame() || detail?.frame()) && performance.now() < deadline);
      } else if (!terrain.frame()) detail?.frame()
      water.frame(now, cam)
      for (let k = staged.length - 1; k >= 0; k--) {
        const tile = staged[k]!
        if (!terrain.isDrawn(tile.r, tile.c, tile.version)) continue
        commitTile(data, tile.r, tile.c)
        committed[tile.r * TILES.grid + tile.c] = 1
        detail?.heightsArrived(tile.c * CHUNK_PIXELS - 1, tile.r * CHUNK_PIXELS - 1, (tile.c + 1) * CHUNK_PIXELS, (tile.r + 1) * CHUNK_PIXELS)
        terrain.remeasure(tile.r, tile.c)
        const x0 = data.field.worldX(tile.c * CHUNK_PIXELS)
        const z0 = data.field.worldZ(tile.r * CHUNK_PIXELS)
        // One pixel wider, because a height query near the edge interpolates
        // across it into this tile.
        const pad = data.field.metresPerPixel
        water.heightsChanged(x0 - pad, z0 - pad, x0 + tileMetres + pad, z0 + tileMetres + pad)
        staged[k] = staged[staged.length - 1]!
        staged.pop()
      }
    },
    relight(direction, fog) {
      // A fog change alone rebuilds only the far ring; the chunks bake the sun.
      if (bakedSun.dot(direction) < Math.cos((0.1 * Math.PI) / 180)) {
        bakedSun.copy(direction)
        builder.setSun(direction)
        terrain.allChanged()
        detail?.invalidate()
      }
      farFog = fog
      if (far) rebuildFar()
    },
    stats() {
      const levels = terrain.levels()
      const report = corridorReport(data.corridor)
      return {
        chunksInView,
        farTriangles: far ? far.geometry.getAttribute('position').count / 3 : 0,
        terrainLevels: [0, 1, 2, 3].map((l) => levels.filter((x) => x === l).length).join('/'),
        terrainPending: terrain.pendingCount(),
        tilesLoaded: data.tilesLoaded.reduce((sum, v) => sum + v, 0),
        tilesArrived,
        streamError,
        trackMaxGrade: Math.round(data.line.maxGrade * 10000) / 100,
        corridorDeepestCut: Math.round(report.deepestCut * 10) / 10,
        corridorHighestFill: Math.round(-report.highestFill * 10) / 10,
        detailError,
        ...(detail ? detail.stats() : {}),
        ...water.stats(),
      }
    },
    setDetailQuality(level, mobile) {
      detailQuality = level
      detailMobile = mobile
      terrain.setMobile(mobile)
      detail?.setQuality(level, mobile)
      water.setMobile(mobile)
    },
    dispose() {
      data.cancelled = true
      detail?.dispose()
      terrain.dispose()
      // The far ring shares the terrain material, which `terrain.dispose` frees.
      far?.geometry.dispose()
      water.dispose()
      group.removeFromParent()
    },
  }
}
