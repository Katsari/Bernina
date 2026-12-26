/**
 * The ground for the whole line: the heightmap chunks near the camera first,
 * the other tiles streamed in after, the far ring past the box, and the
 * swissALTI3D detail patches near the camera once the forests are in.
 *
 * Streamed tiles are staged: their heights go to the chunk worker first, and
 * reach the main heightfield (so `SystemContext.heightAt`) only once the chunk drawn from
 * them is on screen, so a query and the picture always agree.
 */
import { Mesh, type Scene, type Vector3 } from 'three'
import { WORLD } from '../../geo'
import { palette } from '../../palette'
import { createTerrainCasterMaterial, createTerrainMaterial } from '../../materials/nodes/terrain'
import type { MaterialHandle } from '../../materials/nodes/handle'
import { Vector4, type MeshBasicNodeMaterial, type MeshStandardNodeMaterial } from 'three/webgpu'
import { uniform } from 'three/tsl'
import { perFrame } from '../../materials/nodes/lib/per-frame'
import { SHELL_BANDS } from '../../foliage/canopy-shell'
import type { FoliageLevel } from '../../foliage/grass-map'
import { DETAIL_INDEX_PATH, type DetailIndex } from '../../terrain/detail-field'
import { TILES, type FetchBytes } from '../../terrain/heightfield'
import { corridorReport } from '../../terrain/corridor'
import { createChunkWorker, WorkerChunkBuilder } from '../../terrain/worker-builder'
import { commitTile, FORESTS_PATH, GLACIERS_PATH, streamRest, type WorldData } from '../../world-data'
import { LEVEL_DENSITY, ROAD_COARSEST, roadRibbonPoints, STREET_COARSEST, STREET_POINT_STEP, streetRibbonPoints, trackRibbonPoints } from '../../terrain/ribbons'
import { passingLoops } from '../../track/loops'
import { planStreets, planStreetsSteps, type Stretch } from '../../buildings/streets'
import type { Packed, StreetsHeader } from '../../data/unpack'
import type { TerrainDetailInputs } from '../../materials/nodes/terrain'
import type { FrameContext, System, SystemContext } from '../system'
import type { EngineEvents } from '../events'
import type { Streamer } from '../streaming'
import { CHUNK_PIXELS, GROUND_DRAW_ORDER, HURRY_IN_FLIGHT, Terrain, toGeometry, type TerrainLayers } from './chunks'
import { createDetailInputs, DetailLayer, disposeDetailInputs, shapedPixels, type DetailCarve } from './detail'
import { ReliefTiles } from '../../terrain/relief-tiles'
import { TerrainSurfaces } from './surfaces'
import { CanopyShell } from './canopy-shell'
import { createCanopyShellMaterial } from '../../materials/nodes/canopy-shell'
import type { GouacheMaterial } from '../../materials/nodes/lib/gouache-light'

/** ms a frame for turning finished chunk and patch jobs into meshes. */
const UPLOAD_BUDGET_MS = 4
/** Metres between the river centre points the coarse levels keep under. */
const RIVER_LINE_STEP = 4
/** Street stretches turned into ribbon points per streaming step, and that job's ms a frame. */
const STREETS_PER_STEP = 300
const STREET_POINTS_BUDGET_MS = 1
/** Metres round the camera whose heightmap tiles are drawn before the game shows; farther ones are haze by then and stream in behind. */
const VIEW_TILES_METRES = 4000
/** The chunk worker bakes a shade from this; the node material lights the ground itself and ignores it. */
const BAKE_SUN = { x: 0, y: 1, z: 0 }

export interface TerrainOptions {
  /** False draws no swissALTI3D patches. */
  detail: boolean
}

/** What `init` made and the rest of the system reads; null until `init` is done. */
interface Live {
  data: WorldData
  events: EngineEvents
  streaming: Streamer
  builder: WorkerChunkBuilder
  terrain: Terrain
  layers: TerrainLayers
  detailInputs: TerrainDetailInputs
  chunkMaterial: MeshStandardNodeMaterial
  patchMaterial: MeshStandardNodeMaterial
}

export class TerrainSystem implements System {
  readonly name = 'terrain'
  private live: Live | null = null
  private readonly claimUpload = (bytes: number): boolean => this.live?.streaming.claimUpload(bytes) ?? true
  private builder: WorkerChunkBuilder | null = null
  private terrain: Terrain | null = null
  private detail: DetailLayer | null = null
  private detailInputs: TerrainDetailInputs | null = null
  private chunkMaterial: MaterialHandle<MeshStandardNodeMaterial> | null = null
  private patchMaterial: MaterialHandle<MeshStandardNodeMaterial> | null = null
  private casterMaterial: MaterialHandle<MeshBasicNodeMaterial> | null = null
  private surfaces: TerrainSurfaces | null = null
  private shell: CanopyShell | null = null
  private shellMaterial: MaterialHandle<GouacheMaterial> | null = null
  /** Metres: the shell rises from x to y and sinks from z to w (`ShellBand`), for the foliage level in use. */
  private readonly shellBand = perFrame(uniform(new Vector4()))
  private shellLevel: FoliageLevel = 'high'
  private far: Mesh | null = null
  private stopUploads: (() => void) | null = null
  private stopStreetPoints: (() => void) | null = null
  /** True once the streets are sent to the worker for the coarse levels. */
  private streetsLaid = false
  private streetsArrived: (() => void) | null = null
  private committed = new Uint8Array(TILES.grid * TILES.grid)
  private readonly arrived: { r: number; c: number }[] = []
  private readonly staged: { r: number; c: number; version: number }[] = []
  private farArrived = false
  private forestsArrived = false
  private forestReady = false
  private detailStarted = false
  private streamDone = false
  private streamError = ''
  private detailError = ''
  private disposed = false
  chunksInView = 0
  private readonly eye = { x: 0, z: 0 }

  constructor(
    private readonly fetchBytes: FetchBytes,
    private readonly options: TerrainOptions,
  ) {}

  async init(context: SystemContext): Promise<void> {
    const { data, scene, uniforms, events, streaming } = context
    this.committed = data.tilesLoaded.slice()
    const layers: TerrainLayers = { forest: data.forest, glacier: data.glacier }
    const builder = new WorkerChunkBuilder(data.field, layers, BAKE_SUN, createChunkWorker(), true)
    this.builder = builder
    const detailInputs = createDetailInputs(data.field)
    this.detailInputs = detailInputs
    const surfaces = new TerrainSurfaces(data.field.size * data.field.metresPerPixel, data.field.size)
    this.surfaces = surfaces
    if (data.landCover) surfaces.setLandCover(data.landCover)
    void surfaces.load(this.fetchBytes)
    const chunkMaterial = createTerrainMaterial(uniforms, detailInputs, surfaces.inputs, 'chunk')
    this.chunkMaterial = chunkMaterial
    const patchMaterial = createTerrainMaterial(uniforms, detailInputs, surfaces.inputs, 'patch')
    this.patchMaterial = patchMaterial
    const casterMaterial = createTerrainCasterMaterial(detailInputs)
    this.casterMaterial = casterMaterial
    builder.ribbons(roadRibbonPoints(data.roads, LEVEL_DENSITY), ROAD_COARSEST)
    builder.ribbons(trackRibbonPoints(data.line, passingLoops(data.line).sideAt, LEVEL_DENSITY), ROAD_COARSEST)
    // The coarse levels keep under the river channels the heightmap holds, so far rivers are not buried.
    builder.ribbons(data.channels.riverLines(RIVER_LINE_STEP), ROAD_COARSEST)
    const terrain = new Terrain(data.field, builder, chunkMaterial.material, casterMaterial.material)
    this.terrain = terrain
    const shellMaterial = createCanopyShellMaterial(uniforms, surfaces.inputs.ground, this.shellBand)
    this.shellMaterial = shellMaterial
    this.shell = new CanopyShell(data.field.half, builder, shellMaterial.material)
    this.setShellLevel(this.shellLevel)
    // The worker paints the forests and builds every chunk while the later systems start on this thread.
    const live: Live = {
      data, events, streaming, builder, terrain, layers, detailInputs,
      chunkMaterial: chunkMaterial.material,
      patchMaterial: patchMaterial.material,
    }
    const focus = context.camera.position.clone()
    this.prepare(live, focus, scene).catch((error: unknown) => {
      this.streamError = error instanceof Error ? error.message : String(error)
      console.error(`terrain start failed: ${this.streamError}`)
    })
  }

  private async prepare(live: Live, focus: Vector3, scene: Scene): Promise<void> {
    const { data, terrain } = live
    // A whole world (`openWorld` with every tile) leaves the forests and glaciers to the worker; painted before the first chunk, each chunk is built once.
    const whole = data.tilesLoaded.every((loaded) => loaded === 1)
    const painted = whole && !data.forestReady ? this.paintForests(live) : null
    const streets = new Promise<void>((resolve) => {
      this.streetsArrived = resolve
    })
    // Started now, so the buildings and streets arrive while the worker paints and builds.
    this.stream(live, focus, painted ?? this.forestReady)
    await painted
    if (this.disposed) return
    // For the same reason the streets go into the coarse levels before the first chunk.
    if (whole) {
      if (!data.streets) await streets
      if (this.disposed) return
      live.builder.ribbons(streetRibbonPoints(planStreets(data.streets!), STREET_POINT_STEP), STREET_COARSEST)
      this.streetsLaid = true
    }
    await terrain.prepare(focus)
    if (this.disposed) return
    scene.add(terrain.group)
    scene.add(this.shell!.group)
    if (this.forestReady) this.shell!.setForest(data.forest)
    this.live = live
    this.stopUploads = live.streaming.schedule(() => this.upload(), UPLOAD_BUDGET_MS, 'terrain')
    if (!this.streetsLaid && data.streets) this.layStreets(live, data.streets)
  }

  private async paintForests(live: Live): Promise<void> {
    const { data, builder, layers } = live
    const [forest, glacier] = await Promise.all(([['forest', FORESTS_PATH], ['glacier', GLACIERS_PATH]] as const).map(async ([layer, path]) =>
      builder.rasterise(layer, await (data.prefetched.get(path) ?? this.fetchBytes(path)))))
    if (this.disposed) return
    // `data.forestReady` waits for the land cover and the houses, which the foliage reads as it starts.
    data.forest = layers.forest = forest!
    data.glacier = layers.glacier = glacier!
    this.forestReady = true
  }

  /** The coarse levels stay under the streets too, so the chunks round them are built again once all are sent. */
  private layStreets(live: Live, packed: Packed<StreetsHeader>): void {
    this.streetsLaid = true
    const field = live.data.field
    const plan = planStreetsSteps(packed)
    let stretches: readonly Stretch[] | null = null
    const tiles = new Set<number>()
    let next = 0
    const stop = live.streaming.schedule(() => {
      if (!stretches) {
        const step = plan.next()
        if (step.done) stretches = step.value
        return true
      }
      const end = Math.min(next + STREETS_PER_STEP, stretches.length)
      const points = streetRibbonPoints(stretches.slice(next, end), STREET_POINT_STEP)
      next = end
      for (let n = 0; n < points.length; n += 3) {
        const c = Math.floor(field.pixelX(points[n]!) / CHUNK_PIXELS)
        const r = Math.floor(field.pixelZ(points[n + 1]!) / CHUNK_PIXELS)
        if (c >= 0 && r >= 0 && c < TILES.grid && r < TILES.grid) tiles.add(r * TILES.grid + c)
      }
      live.builder.ribbons(points, STREET_COARSEST)
      if (next < stretches.length) return true
      stop()
      this.stopStreetPoints = null
      for (const tile of tiles) live.terrain.tileChanged(Math.floor(tile / TILES.grid), tile % TILES.grid)
      return false
    }, STREET_POINTS_BUDGET_MS, 'street ribbons')
    this.stopStreetPoints = stop
  }

  private upload(): boolean {
    if (!this.terrain) return false
    return this.terrain.frame(this.claimUpload) || (this.detail?.frame(this.claimUpload) ?? false)
  }

  /** Nearest tiles to `focus` first. `forestDone`: the forests need no painting, or are painted once it resolves. */
  private stream(live: Live, focus: { x: number; z: number }, forestDone: boolean | Promise<void>): void {
    streamRest(this.fetchBytes, live.data, { x: focus.x, z: focus.z }, {
      tile: (r, c) => this.arrived.push({ r, c }),
      forests: () => {
        this.forestsArrived = true
      },
      far: () => {
        this.farArrived = true
      },
      landCover: (cover) => this.surfaces?.setLandCover(cover),
      buildings: () => {
        this.streetsArrived?.()
        if (this.live && !this.streetsLaid && live.data.streets) this.layStreets(this.live, live.data.streets)
      },
    }, { rasteriseForest: (buffer) => live.builder.rasteriseForest(buffer), staged: true, forestDone })
      .then(() => {
        this.streamDone = true
      })
      .catch((error: unknown) => {
        this.streamError = error instanceof Error ? error.message : String(error)
        console.error(`terrain streaming failed: ${this.streamError}`)
      })
  }

  /** The canopy shell takes over from the far trees where `level`'s trees end (`SHELL_BANDS`). */
  setShellLevel(level: FoliageLevel): void {
    this.shellLevel = level
    const band = SHELL_BANDS[level]
    this.shellBand.value.set(band.rise[0], band.rise[1], band.sink[0], band.sink[1])
    this.shell?.setNearest(band.rise[0])
  }

  update(frame: FrameContext): void {
    const live = this.live
    // The 5 Hz tick sends a few jobs at a time; under the loading screen the worker is kept full every frame.
    if (live?.streaming.hurry) live.terrain.update(frame.camera.position, HURRY_IN_FLIGHT)
  }

  tick(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    const { data, terrain, builder } = live
    const hurry = live.streaming.hurry
    const p = frame.camera.position
    this.eye.x = p.x
    this.eye.z = p.z
    // While hurried every arrived tile is taken at once; otherwise one a tick.
    for (let next = this.arrived.shift(); next; next = hurry ? this.arrived.shift() : undefined) {
      const { r, c } = next
      builder.heightsChanged(c * CHUNK_PIXELS, r * CHUNK_PIXELS, (c + 1) * CHUNK_PIXELS, (r + 1) * CHUNK_PIXELS, data.incoming ?? data.field)
      terrain.tileChanged(r, c)
      this.staged.push({ r, c, version: terrain.versionOf(r, c) })
    }
    if (this.forestsArrived) {
      this.forestsArrived = false
      live.layers.forest = data.forest
      terrain.allChanged()
      this.shell?.setForest(data.forest)
      this.detail?.invalidate()
      this.forestReady = true
    }
    if (this.farArrived && data.far) {
      this.farArrived = false
      this.buildFar(live, data.far)
    }
    if (!this.detailStarted && this.forestReady) this.startDetail(live)
    this.commitDrawn(live)
    terrain.update(p)
    this.shell?.update(p)
    this.detail?.update(p, hurry)
    this.chunksInView = terrain.countInView(frame.camera)
  }

  /** A staged tile's heights go to the main heightfield once the chunk drawn from them shows. */
  private commitDrawn(live: Live): void {
    const { data, terrain, events } = live
    const tileMetres = CHUNK_PIXELS * data.field.metresPerPixel
    const pad = data.field.metresPerPixel
    for (let k = this.staged.length - 1; k >= 0; k--) {
      const tile = this.staged[k]!
      if (!terrain.isDrawn(tile.r, tile.c, tile.version)) continue
      commitTile(data, tile.r, tile.c)
      this.committed[tile.r * TILES.grid + tile.c] = 1
      this.detail?.heightsArrived(tile.c * CHUNK_PIXELS - 1, tile.r * CHUNK_PIXELS - 1, (tile.c + 1) * CHUNK_PIXELS, (tile.r + 1) * CHUNK_PIXELS)
      terrain.remeasure(tile.r, tile.c)
      const x0 = data.field.worldX(tile.c * CHUNK_PIXELS)
      const z0 = data.field.worldZ(tile.r * CHUNK_PIXELS)
      this.shell?.groundChanged(x0 - pad, z0 - pad, x0 + tileMetres + pad, z0 + tileMetres + pad)
      events.emit('tileArrived', { r: tile.r, c: tile.c })
      events.emit('groundChanged', { x0: x0 - pad, z0: z0 - pad, x1: x0 + tileMetres + pad, z1: z0 + tileMetres + pad })
      this.staged[k] = this.staged[this.staged.length - 1]!
      this.staged.pop()
    }
  }

  private buildFar(live: Live, heights: NonNullable<WorldData['far']>): void {
    // Past 14 km outside the box the ring fades to this colour; the haze pass covers it long before.
    live.builder.buildFar(heights, live.data.field.half, WORLD.elevationOffset, palette.fogNoon).then((arrays) => {
      if (this.disposed) return
      const far = new Mesh(toGeometry(arrays), live.chunkMaterial)
      far.name = 'terrain-far'
      far.receiveShadow = true
      far.renderOrder = GROUND_DRAW_ORDER.far
      far.matrixAutoUpdate = false
      live.terrain.group.add(far)
      this.far = far
    }).catch((error: unknown) => console.error(`far terrain failed: ${error instanceof Error ? error.message : String(error)}`))
  }

  private startDetail(live: Live): void {
    this.detailStarted = true
    if (!this.options.detail) {
      this.detailError = 'off (?detail=0)'
      return
    }
    const { data, builder } = live
    this.fetchBytes(DETAIL_INDEX_PATH)
      .then((bytes) => {
        if (this.disposed || data.cancelled) return
        const index = JSON.parse(new TextDecoder().decode(bytes)) as DetailIndex
        const shore = data.shore
        const shaped = shapedPixels(data.field.size, [...data.corridor.tiles, ...shore.lakes, ...shore.rivers, ...data.roadCorridor.shaped], [...shore.fixed, ...shore.channel])
        const relief = new ReliefTiles(data.field, index.grid, index.tilePixels, index.perPixel, index.tiles, shaped)
        data.channels.relief = relief
        builder.detailShape(shaped.slice())
        const field = data.field
        const tp = index.tilePixels
        const carve: DetailCarve = {
          relief: (tr, tc, stored) => relief.add(tr, tc, stored),
          failed: (tr, tc) => relief.failed(tr, tc),
          ready: (tr, tc) =>
            relief.readyAround(tr, tc) ||
            !data.channels.touches(field.worldX(tc * tp), field.worldZ(tr * tp), field.worldX((tc + 1) * tp), field.worldZ((tr + 1) * tp)),
          points: (x0, z0, x1, z1, along) => data.channels.points(x0, z0, x1, z1, along),
        }
        const detail = new DetailLayer(
          data.field,
          builder,
          index,
          this.fetchBytes,
          live.detailInputs,
          live.patchMaterial,
          (x0, z0, x1, z1) => live.events.emit('groundChanged', { x0, z0, x1, z1 }),
          (px0, pz0, px1, pz1) => this.heightsCommitted(px0, pz0, px1, pz1),
          carve,
        )
        detail.setQuality('high')
        live.terrain.group.add(detail.group)
        this.detail = detail
      })
      .catch((error: unknown) => {
        this.detailError = error instanceof Error ? error.message : String(error)
        console.error(`detail terrain failed: ${this.detailError}`)
      })
  }
  private heightsCommitted(px0: number, pz0: number, px1: number, pz1: number): boolean {
    const last = TILES.grid - 1
    const c0 = Math.max(0, Math.floor(px0 / CHUNK_PIXELS))
    const r0 = Math.max(0, Math.floor(pz0 / CHUNK_PIXELS))
    const c1 = Math.min(last, Math.floor(px1 / CHUNK_PIXELS))
    const r1 = Math.min(last, Math.floor(pz1 / CHUNK_PIXELS))
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (!this.committed[r * TILES.grid + c]) return false
    return true
  }

  /** Names of what is still loading or building; empty when the view is final. */
  unsettled(): string[] {
    if (!this.live) return ['init']
    const waits: [string, boolean][] = [
      ['stream', this.streamDone || this.streamError !== ''],
      ['arrived tiles', this.arrived.length === 0],
      ['staged', this.staged.length === 0],
      ['forests', this.forestReady],
      ['land cover', this.surfaces?.coverReady === true],
      ['ground textures', (this.surfaces?.state ?? '') !== ''],
      ['far ring', this.far !== null],
      ['detail', this.detailError !== '' || (this.detail !== null && this.detail.settled())],
      ['chunks', this.live.terrain.pendingCount() === 0],
      ['canopy shell', (this.shell?.pendingCount() ?? 0) === 0],
    ]
    return waits.filter(([, done]) => !done).map(([name]) => (name === 'detail' && this.detail ? `detail: ${this.detail.waits().join(', ')}` : name))
  }

  settled(): boolean {
    return this.unsettled().length === 0
  }

  readyInView(): boolean {
    const live = this.live
    if (!live || !this.forestReady || this.far === null || live.terrain.pendingCount() > 0 || (this.shell?.pendingCount() ?? 0) > 0) return false
    if (!this.surfaces?.coverReady || this.surfaces.state === '') return false
    if (this.detailError === '' && !this.detail?.settled()) return false
    const field = live.data.field
    const tileMetres = CHUNK_PIXELS * field.metresPerPixel
    for (let r = 0; r < TILES.grid; r++) {
      for (let c = 0; c < TILES.grid; c++) {
        if (this.committed[r * TILES.grid + c]) continue
        const x0 = field.worldX(c * CHUNK_PIXELS)
        const z0 = field.worldZ(r * CHUNK_PIXELS)
        const dx = Math.max(x0 - this.eye.x, 0, this.eye.x - x0 - tileMetres)
        const dz = Math.max(z0 - this.eye.z, 0, this.eye.z - z0 - tileMetres)
        if (dx * dx + dz * dz < VIEW_TILES_METRES * VIEW_TILES_METRES) return false
      }
    }
    return true
  }

  stats(): Record<string, number | string> {
    const live = this.live
    if (!live) return {}
    const levels = live.terrain.levels()
    const report = corridorReport(live.data.corridor)
    return {
      chunksInView: this.chunksInView,
      terrainLevels: [0, 1, 2, 3].map((l) => levels.filter((x) => x === l).length).join('/'),
      terrainCasterTriangles: live.terrain.casterTriangles(),
      terrainPending: live.terrain.pendingCount(),
      tilesLoaded: live.data.tilesLoaded.reduce((sum, v) => sum + v, 0),
      tilesCommitted: this.committed.reduce((sum, v) => sum + v, 0),
      farTriangles: this.far ? this.far.geometry.getAttribute('position').count / 3 : 0,
      shellTriangles: this.shell?.triangles() ?? 0,
      corridorDeepestCut: Math.round(report.deepestCut * 10) / 10,
      streamError: this.streamError,
      detailError: this.detailError,
      groundTextures: this.surfaces?.state ?? '',
      ...(this.detail ? this.detail.stats() : {}),
    }
  }

  dispose(): void {
    this.disposed = true
    this.live = null
    this.stopUploads?.()
    this.stopStreetPoints?.()
    this.detail?.dispose()
    this.far?.geometry.dispose()
    this.terrain?.dispose()
    this.shell?.dispose()
    this.shellMaterial?.dispose()
    this.builder?.dispose()
    this.chunkMaterial?.dispose()
    this.patchMaterial?.dispose()
    this.casterMaterial?.dispose()
    this.surfaces?.dispose()
    if (this.detailInputs) disposeDetailInputs(this.detailInputs)
  }
}

