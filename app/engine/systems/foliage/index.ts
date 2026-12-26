/**
 * Trees, shrubs, meadow scatter, grass blades and rocks along the whole
 * line. Cells are generated near the camera on streaming steps and written
 * once into page pools (`foliage/pages.ts`); each tick only rebuilds the
 * short page list every draw shows, from the cells in range and in view.
 * The vertex shaders thin and fade single instances.
 *
 * Starts once the forest mask has arrived, since the trees stand on it.
 */
import { Box3, DataTexture, FloatType, Vector2, LinearFilter, RedFormat, UnsignedByteType, type DataArrayTexture, Frustum, Matrix4, Mesh, NearestFilter, Quaternion, RGBAFormat, Sphere, StorageBufferAttribute, Vector3, Vector4 } from 'three/webgpu'
import { uniform } from 'three/tsl'
import type { InstancedBufferGeometry, MeshStandardNodeMaterial, WebGPURenderer } from 'three/webgpu'
import type { Season } from '../../api/state'
import { FootprintIndex } from '../../foliage/footprints'
import { BLADE_GRIDS, bladeCount, bladeGrid, TUFT_TRIANGLES, type FoliageLevel, GRASS_TEXEL_METRES, GRASS_TEXELS, GrassMap, tuftCount, type BladeGrid } from '../../foliage/grass-map'
import { FoliageLayers, FOLIAGE_QUALITY, pixelsPerRadian, screenQuality, IMPOSTOR_END, IMPOSTOR_START, SHRUB_SPLIT, TREE_SWAY, type Draw, type FoliageQuality } from '../../foliage/layers'
import { createSite, SCATTER_KINDS, SPECIES, type FoliageSite } from '../../foliage/placement'
import { BOULDER_MODELS, FIRST_CASTING_STONE, FIRST_STONE, FIRST_WHALEBACK, rockShapes } from '../../foliage/rock-shapes'
import type { PlantShape } from '../../foliage/plants/kit'
import { FLOWER_GROUP, kindVariants, packTrees, SHRUB_GROUP, SHRUB_NEAR_GROUP, TREE_GROUPS, TREE_NEAR_GROUP, treeShapes, TUFT_GROUP } from '../../foliage/plants'
import { villageMask } from '../../foliage/village'
import { seasonLook } from '../../weather/season'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { createBladeMaterial, createTuftField, nearFirst, type TuftField } from '../../materials/nodes/foliage-blades'
import { createRockMaterial } from '../../materials/nodes/foliage'
import { createStoneMaterial } from '../../materials/nodes/foliage-stones'
import { NOISE_SIZE, noiseTexels } from '../../materials/nodes/lib/noise'
import { createImpostorMaterial } from '../../materials/nodes/foliage-impostors'
import { impostorVariants } from '../../foliage/impostor-grid'
import { bakeImpostors, type ImpostorAtlas } from './impostors'
import { SpeciesCulling } from './culling'
import { createPlantMaterial, type PlantKind } from '../../materials/nodes/foliage-plants'
import type { MaterialHandle } from '../../materials/nodes/handle'
import type { InstanceFade, InstancePages } from '../../materials/nodes/lib/instances'
import type { WorldData } from '../../world-data'
import { SOLID_WALL } from '../../solid-boxes'
import type { FrameContext, System, SystemContext } from '../system'
import { bladeGeometry, cardGeometry, GpuDraw, GpuPool, rockGeometry, treeGeometry } from './buffers'
import { releaseStorage } from './storage'
import { staticGroup } from '../static-group'
import { perFrame } from '../../materials/nodes/lib/per-frame'
import { fillKitLayers, kitLayers, type FetchBytes } from '../../painterly/kit-textures'
import { MEADOW_CELL, MEADOW_FILE, MEADOW_LAYERS } from '../../foliage/painted-kit'
import { SHELL_BANDS, shellForestRows } from '../../foliage/canopy-shell'

/** ms a frame for generating cells; the rest of the frame stays free. */
const BUDGET_MS = 2.5
/**
 * ms of plant building and impostor baking between two yields to the frame
 * loop. The start runs under the loading screen, where every yield waits
 * behind a whole frame of streaming jobs: yielding after every plant group
 * and impostor view would spread about one second of work over five.
 */
const START_SLICE_MS = 50
/** Every this many steps goes to the grass map while blades show. */
const GRASS_MAP_EVERY = 3
/** Camera travel, metres, or turn, radians, before a tick builds the page lists again. */
const REFILL_MOVE = 4
const REFILL_TURN = 0.03
/** Share by which the pixels per radian must change before the reach by screen size is set again. */
const REACH_CHANGE = 0.05
/**
 * Degrees the page lists reach past each edge of the view, so a turn
 * between two 5 Hz ticks, or a quick look round, never shows an empty edge.
 */
const CULL_MARGIN_DEGREES = 20

/** The meadow as the terrain draws it in full sun. */
const GRASS_COLOUR = 0x7fa24c
/** Tufts turn into that colour between these distances, in metres, so the far meadow is not speckled. */
const GRASS_FADE: [number, number] = [20, 90]
const FOREST_FLOOR_COLOUR = 0x44692f
/** Texels a side of the map of where the canopy shell stands, about 40 m each. */
const SHELL_MAP_SIZE = 1024

function fade(keep: number, x = 0, y = 0, z = 1e5, w = 1e5, handover?: number): InstanceFade {
  return { keep: perFrame(uniform(keep)), fade: perFrame(uniform(new Vector4(x, y, z, w))), handover: handover === undefined ? undefined : perFrame(uniform(handover)) }
}


interface Drawn {
  mesh: Mesh
  gpu: GpuDraw
  material: MaterialHandle<MeshStandardNodeMaterial>
  /** Hidden out of season: `grass` or `flowers`. */
  season?: 'grass' | 'flowers'
  /**
   * Metres from the eye that holds every instance the draw shows, at this
   * quality. The mesh's bounds are that sphere round the eye, so a shadow
   * cascade that misses it skips the draw.
   */
  reach?: (q: FoliageQuality) => number
  /** Set when a GPU pass culls the draw: its instances come from draw `k` of `culling`. */
  culled?: { culling: SpeciesCulling; k: number }
}

/** A draw the GPU culls: its page list and its place in its species' culling pass (none on the WebGL backend). */
interface Culled {
  gpu: GpuDraw
  culling: SpeciesCulling | null
  k: number
}

/** Everything built once the forests are in. */
interface Live {
  site: FoliageSite
  layers: FoliageLayers
  grassMap: GrassMap
  grassBuffer: StorageBufferAttribute
  pools: GpuPool[]
  drawn: Drawn[]
  blades: Mesh
  heads: Mesh
  bladeMaterial: MaterialHandle<MeshStandardNodeMaterial>
  headMaterial: MaterialHandle<MeshStandardNodeMaterial>
  field: TuftField
  tuftOrder: StorageBufferAttribute
  treeData: DataTexture
  /** Where the canopy shell stands, for the far trees' hand-off. */
  shellForest: DataTexture
  /** The kit's painted grass tufts and flower dabs the meadow scatter draws. */
  meadowKit: DataArrayTexture
  atlases: ImpostorAtlas[]
  cullings: SpeciesCulling[]
}

/** Instances a draw sends: for a culled draw what the GPU kept at its last read, else every slot of its pages. */
function instancesOf(d: Drawn): number {
  const shown = d.culled?.culling.shown[d.culled.k] ?? -1
  return shown >= 0 ? shown : (d.mesh.geometry as InstancedBufferGeometry).instanceCount
}

export class FoliageSystem implements System {
  readonly name = 'foliage'
  private readonly group = staticGroup()
  private readonly eye = perFrame(uniform(new Vector3()))
  private readonly eyeRight = perFrame(uniform(new Vector3(1, 0, 0)))
  private readonly eyeUp = perFrame(uniform(new Vector3(0, 1, 0)))
  /** Radians one output pixel spans at the middle of the view. */
  private readonly pixel = perFrame(uniform(1 / pixelsPerRadian(1080, 60)))
  private readonly fades = {
    trees: fade(300, 0, 0, IMPOSTOR_START, IMPOSTOR_END),
    detail: fade(300, 0, 0, 0, 0.01),
    cards: fade(720, IMPOSTOR_START, IMPOSTOR_END, 3600, 4200, 300),
    meadow: fade(30, 0, 0, 110, 150),
    shrubs: fade(100, SHRUB_SPLIT.start, SHRUB_SPLIT.end, 400, 500),
    shrubsNear: fade(100, 0, 0, SHRUB_SPLIT.start, SHRUB_SPLIT.end),
    boulders: fade(200, 0, 0, 800, 1000),
    whalebacks: fade(700, 0, 0, 1200, 1500),
    // Stones shrink away instead of dropping out (`stoneShrink`).
    stones: fade(30),
  }
  /** Metres over which the far trees under the canopy shell drop out (`ShellBand.trees`). */
  private readonly shellTrees = perFrame(uniform(new Vector2(...SHELL_BANDS.high.trees)))
  private readonly stoneShrink = perFrame(uniform(new Vector2(33, 60)))
  private readonly bladeGrid = perFrame(uniform(new Vector4(0.3, 2, 1, 1)))
  private readonly bladeSize = perFrame(uniform(new Vector4(0.4, 0.07, GRASS_TEXEL_METRES, GRASS_TEXELS)))
  private readonly bladeKeep = perFrame(uniform(new Vector4(8, 8, 8, 8)))
  private renderer: WebGPURenderer | null = null
  /** Compute culling needs WebGPU's atomics; the WebGL2 backend draws whole pages as before. */
  private gpuCulling = false
  private frames = 0
  private frame: FrameUniforms | null = null
  private data: WorldData | null = null
  private live: Live | null = null
  private starting = false
  /** performance.now() when the start began and when it finished, ms; -1 before. */
  private startBegan = -1
  private startEnded = -1
  private startError = ''
  private disposed = false
  private stopWork: (() => void) | null = null
  private stopGround: (() => void) | null = null
  private stopCover: (() => void) | null = null
  private stopSolids: (() => void) | null = null
  private stopRocks: (() => void) | null = null
  private readonly solidBases: number[] = []
  private covered: (x: number, z: number) => boolean = () => false
  private level: FoliageLevel = 'high'
  private quality: FoliageQuality = FOLIAGE_QUALITY.high
  /** Output rows and the lens the reach by screen size was set for. */
  private rows = 1080
  private pixelsPerRad = pixelsPerRadian(1080, 60)
  private bladeLayout: BladeGrid | null = null
  private bladesShown = false
  /** The tuft kernel has run once, so its pipeline exists. */
  private tuftsBuilt = false
  private grassOn = true
  private flowersOn = true
  private planned = false
  private replan = true
  private readonly lastPosition = new Vector3(Infinity, 0, 0)
  private readonly lastQuaternion = new Quaternion()
  private readonly frustum = new Frustum()
  private readonly projection = new Matrix4()
  private readonly cull = new Matrix4()
  private readonly box = new Box3()
  private instancesDrawn = 0
  private steps = 0
  private groundChanges = 0
  private heightAt: (x: number, z: number) => number = () => 0
  private pagesDrawn = 0

  constructor(season: Season, private readonly fetchBytes: FetchBytes, private readonly stonesOn = true) {
    this.group.name = 'foliage'
    this.pendingSeason = season
  }

  private pendingSeason: Season

  async init(context: SystemContext): Promise<void> {
    this.renderer = context.renderer
    this.gpuCulling = (context.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true
    this.heightAt = context.heightAt
    this.frame = context.uniforms
    this.data = context.data
    context.scene.add(this.group)
    this.stopGround = context.events.on('groundChanged', ({ x0, z0, x1, z1 }) => {
      const live = this.live
      if (!live) return
      this.groundChanges++
      live.layers.heightsChanged(x0, z0, x1, z1)
      live.grassMap.invalidate(x0, z0, x1, z1)
      this.replan = true
    })
    this.covered = context.covered
    this.stopCover = context.events.on('coverChanged', ({ x0, z0, x1, z1 }) => {
      const live = this.live
      if (!live) return
      live.layers.coverChanged(x0, z0, x1, z1)
      live.grassMap.invalidate(x0, z0, x1, z1)
      this.replan = true
    })
    this.stopSolids = context.ground.addSolids((x, z, reach, out) => {
      const live = this.live
      if (!live) return
      const buf = this.solidBases
      buf.length = 0
      const solidReach = reach + 2.5
      live.layers.findSolidObstacles(x - solidReach, z - solidReach, x + solidReach, z + solidReach, buf)
      for (let i = 0; i + 3 < buf.length; i += 4) {
        const bx = buf[i]!
        const bz = buf[i + 1]!
        const half = buf[i + 2]!
        const h = buf[i + 3]!
        const by = this.heightAt(bx, bz) - 0.2
        out.box(SOLID_WALL, 300000 + i, bx, by, bz, 0, 1, half, half, h)
      }
    })
    this.stopRocks = context.ground.addRocks((x, z, reach, out) => {
      const live = this.live
      if (!live) return
      live.layers.findClimbableRocks(x - reach, z - reach, x + reach, z + reach, out)
    })
    this.stopWork = context.streaming.schedule(() => this.work(), BUDGET_MS, 'foliage')
    this.setSeason(this.pendingSeason)
  }

  /** Builds the layers, pools, plants, materials and meshes. */
  private async start(data: WorldData): Promise<void> {
    this.starting = true
    this.startBegan = performance.now()
    if (this.disposed || data.cancelled) return
    const field = data.field
    const worldSize = field.size * field.metresPerPixel
    const footprints = new FootprintIndex(data.buildings, worldSize)
    const village = data.buildings ? villageMask(data.buildings.metres('centres'), data.buildings.metres('size'), field.size, field.metresPerPixel) : undefined
    const site = createSite(field, data.forest, data.glacier, data.lakes, data.line, (x, z) => footprints.covers(x, z), data.rivers, data.atlas, village, data.ribbons)
    site.covered = this.covered
    if (data.landCover) site.landCover = data.landCover
    site.noise = { data: noiseTexels(), size: NOISE_SIZE }
    const layers = new FoliageLayers(site)
    layers.quality = this.quality
    const grassMap = new GrassMap(site)
    grassMap.findBases = (x0, z0, x1, z1, out) => layers.findBases(x0, z0, x1, z1, out)
    // A rock or tree cell that arrives after the grass round it was written rewrites that grass, fringe and all.
    layers.onBasesChanged = (x0, z0, x1, z1) => grassMap.invalidate(x0 - 14, z0 - 14, x1 + 14, z1 + 14)
    const grassBuffer = new StorageBufferAttribute(grassMap.data, 4)

    // Building the plants and baking their impostors takes most of a second, so it is spread over frames.
    let sliceStart = performance.now()
    const nextFrame = async () => {
      if (performance.now() - sliceStart < START_SLICE_MS) return
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      sliceStart = performance.now()
    }
    // Transparent until the pictures arrive, so a meadow card is never a plain square.
    const meadowKit = kitLayers(MEADOW_CELL, MEADOW_LAYERS, [0, 0, 0, 0], { colour: true, repeat: false })
    const failed = (what: string) => (error: unknown) => console.error(`painted ${what} failed: ${error instanceof Error ? error.message : String(error)}`)
    void fillKitLayers(meadowKit, MEADOW_FILE, this.fetchBytes).catch(failed('meadow'))
    const groups: PlantShape[][] = []
    for (const group of TREE_GROUPS) {
      await nextFrame()
      if (this.disposed) return
      groups.push(treeShapes(group))
    }
    const packed = packTrees(groups)
    const treeData = new DataTexture(packed.data, packed.width, packed.height, RGBAFormat, FloatType)
    treeData.minFilter = NearestFilter
    treeData.magFilter = NearestFilter
    treeData.generateMipmaps = false
    treeData.needsUpdate = true

    const shellMap = new Uint8Array(SHELL_MAP_SIZE * SHELL_MAP_SIZE)
    for (const _ of shellForestRows(data.forest, SHELL_MAP_SIZE, shellMap)) await nextFrame()
    const shellForest = new DataTexture(shellMap, SHELL_MAP_SIZE, SHELL_MAP_SIZE, RedFormat, UnsignedByteType)
    shellForest.minFilter = LinearFilter
    shellForest.magFilter = LinearFilter
    shellForest.generateMipmaps = false
    shellForest.needsUpdate = true
    this.fades.cards.shell = { forest: shellForest, boxMetres: field.size * field.metresPerPixel, band: this.shellTrees }

    const pools = new Map(layers.pools().map((pool) => [pool, new GpuPool(pool)]))
    const frame = this.frame!
    const eye = this.eye
    const { eyeRight, eyeUp } = this
    const drawn: Drawn[] = []
    const atlases: ImpostorAtlas[] = []
    const cullings: SpeciesCulling[] = []
    const add = (draw: Draw, geometry: InstancedBufferGeometry, make: (pages: InstancePages) => MaterialHandle<MeshStandardNodeMaterial>, casts: boolean, season?: Drawn['season'], reach?: Drawn['reach'], receives = true, culled?: Culled) => {
      const gpu = culled?.gpu ?? new GpuDraw(draw, pools.get(draw.pool)!)
      const region = culled?.culling?.region(culled.k)
      const material = make(region ? { ...gpu.inputs, culled: region } : gpu.inputs)
      if (region) geometry.setIndirect(culled!.culling!.indirect, region.offset)
      const mesh = new Mesh(geometry, material.material)
      mesh.name = draw.name
      mesh.frustumCulled = reach !== undefined
      if (reach) geometry.boundingSphere = new Sphere(new Vector3(), reach(this.quality))
      mesh.matrixAutoUpdate = false
      mesh.castShadow = casts
      mesh.receiveShadow = receives
      mesh.visible = false
      this.group.add(mesh)
      drawn.push({ mesh, gpu, material, season, reach, culled: culled?.culling ? { culling: culled.culling, k: culled.k } : undefined })
    }
    const byName = new Map(layers.draws.map((draw) => [draw.name, draw]))
    const drawOf = (name: string) => {
      const draw = byName.get(name)
      if (!draw) throw new Error(`no foliage draw ${name}`)
      return draw
    }
    // Only the detailed trees and shrubs by the camera cast: every caster is
    // drawn again in each of the three cascades, and the lighter trees out
    // to 640 m would take the shadow pass far past its budget.
    const plantGroup = (g: number, name: string, kind: PlantKind, fadeOf: InstanceFade, casts: boolean, fill: [number, number], season?: Drawn['season'], reach?: Drawn['reach'], culled?: Culled) => {
      const layout = packed.groups[g]!
      const meadow = kind === 'tuft' || kind === 'flowers'
      add(drawOf(name), treeGeometry(layout.vertices), (pages) => createPlantMaterial({
        frame, eye, eyeRight, eyeUp, pages, fade: fadeOf, name: `foliage-${TREE_GROUPS[g]}`,
        cards: meadow ? meadowKit : undefined,
        plants: { data: treeData, first: layout.first, vertices: layout.vertices, variants: layout.variants, kindVariants: kindVariants(TREE_GROUPS[g]!) },
        kind, fill, pixel: this.pixel, height: Math.max(...groups[g]!.map((s) => s.height)), sway: kind === 'shrub' ? 0.15 : meadow ? 0.1 : TREE_SWAY,
        meadow: kind === 'tuft' ? { color: GRASS_COLOUR, fade: GRASS_FADE } : undefined,
      }), casts, season, reach, true, culled)
    }
    for (const [s, species] of SPECIES.entries()) {
      const names = [`tree-${species}near`, `tree-${species}`, `tree-card-${species}`]
      const gpus = names.map((name) => new GpuDraw(drawOf(name), pools.get(drawOf(name).pool)!))
      const culling = this.gpuCulling ? new SpeciesCulling(pools.get(drawOf(names[0]!).pool)!, [
        { gpu: gpus[0]!, fade: this.fades.detail, vertices: packed.groups[TREE_NEAR_GROUP + s]!.vertices, frustum: true, casts: true, growFrom: 0 },
        { gpu: gpus[1]!, fade: this.fades.trees, vertices: packed.groups[s]!.vertices, frustum: true, casts: false, growFrom: 0 },
        { gpu: gpus[2]!, fade: this.fades.cards, vertices: 6, frustum: true, casts: false, growFrom: IMPOSTOR_END },
      ], eye, frame.sunDirection) : null
      if (culling) cullings.push(culling)
      plantGroup(s, `tree-${species}`, species, this.fades.trees, false, [40, 220], undefined, undefined, { gpu: gpus[1]!, culling, k: 1 })
      // The tallest tree reaches about 32 m over its base.
      plantGroup(TREE_NEAR_GROUP + s, `tree-${species}near`, species, this.fades.detail, true, [25, 150], undefined, (q) => (q.trees.detail?.end ?? 0) + 35, { gpu: gpus[0]!, culling, k: 0 })
      // Far trees show views baked from the detailed version, so they keep its branches, gaps and light.
      const cells = impostorVariants(species)
      const atlas = await bakeImpostors(this.renderer!, treeShapes(TREE_GROUPS[TREE_NEAR_GROUP + s]!).slice(0, cells), species, nextFrame)
      atlases.push(atlas)
      add(drawOf(`tree-card-${species}`), cardGeometry(), (pages) => createImpostorMaterial({
        frame, eye, eyeRight, eyeUp, pages, fade: this.fades.cards, name: `foliage-impostor-${species}`,
        species, albedo: atlas.albedo, normal: atlas.normal, cells, frames: atlas.frames, growFrom: IMPOSTOR_END,
      }), false, undefined, undefined, false, { gpu: gpus[2]!, culling, k: 2 })
    }
    if (this.disposed) {
      shellForest.dispose()
      treeData.dispose()
      meadowKit.dispose()
      for (const atlas of atlases) atlas.dispose()
      for (const culling of cullings) culling.dispose(this.renderer!)
      for (const { mesh, material } of drawn) {
        mesh.geometry.dispose()
        material.dispose()
      }
      return
    }
    plantGroup(SHRUB_GROUP, 'shrubs', 'shrub', this.fades.shrubs, false, [30, 160])
    plantGroup(SHRUB_NEAR_GROUP, 'shrubs-near', 'shrub', this.fades.shrubsNear, true, [15, 70], undefined, (q) => (q.shrubs.split?.end ?? q.shrubs.radius) + 6)
    plantGroup(TUFT_GROUP, SCATTER_KINDS[0], 'tuft', this.fades.meadow, false, [15, 80], 'grass')
    plantGroup(FLOWER_GROUP, SCATTER_KINDS[1], 'flowers', this.fades.meadow, false, [15, 80], 'flowers')
    rockShapes().forEach((shape, r) => {
      if (r >= FIRST_STONE) {
        const name = `stone-${r - FIRST_STONE}`
        add(drawOf(name), rockGeometry(shape), (pages) => createStoneMaterial({ frame, eye, eyeRight, eyeUp, pages, fade: this.fades.stones, shrink: this.stoneShrink, name: `foliage-${shape.name}` }),
          r >= FIRST_CASTING_STONE, undefined, (q) => q.stones.radius + 2)
        return
      }
      const boulder = r < BOULDER_MODELS
      const name = boulder ? `boulder-${r}` : `whaleback-${r - FIRST_WHALEBACK}`
      const fadeOf = boulder ? this.fades.boulders : this.fades.whalebacks
      const reach = (q: FoliageQuality) => (boulder ? Math.max(q.boulders.radius, q.shore.radius) : q.whalebacks.radius) + 30
      add(drawOf(name), rockGeometry(shape), (pages) => createRockMaterial({ frame, eye, eyeRight, eyeUp, pages, fade: fadeOf, name: `foliage-${shape.name}` }), true, undefined, reach)
    })
    const bladeInputs = { frame, eye, map: grassBuffer, grid: this.bladeGrid, blade: this.bladeSize, keep: this.bladeKeep, pixel: this.pixel, meadow: GRASS_COLOUR, forest: FOREST_FLOOR_COLOUR }
    // Sized for the densest level, so a change of level needs no new buffer.
    const tuftOrder = new StorageBufferAttribute(new Uint32Array(Math.max(...Object.values(BLADE_GRIDS).map((grid) => (grid ? grid.cells * grid.cells : 0)))), 1)
    const tuftField = createTuftField(bladeInputs, Math.max(...Object.values(BLADE_GRIDS).map((grid) => (grid ? tuftCount(grid) : 0))), tuftOrder)
    const bladeMaterial = createBladeMaterial({ ...bladeInputs, field: tuftField, part: 'blades' })
    const headMaterial = createBladeMaterial({ ...bladeInputs, field: tuftField, part: 'heads' })
    const grass = (name: string, geometry: InstancedBufferGeometry, material: MeshStandardNodeMaterial) => {
      const mesh = new Mesh(geometry, material)
      mesh.name = name
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      mesh.receiveShadow = true
      mesh.visible = false
      this.group.add(mesh)
      return mesh
    }
    const blades = grass('grass-blades', bladeGeometry('blades'), bladeMaterial.material)
    const heads = grass('grass-heads', bladeGeometry('heads'), headMaterial.material)
    this.startEnded = performance.now()
    this.live = { site, layers, grassMap, grassBuffer, pools: [...pools.values()], drawn, blades, heads, bladeMaterial, headMaterial, field: tuftField, tuftOrder, treeData, shellForest, meadowKit, atlases, cullings }
    this.setQuality(this.level)
  }

  /** Every streaming step: about one cell, or one grass map cell while blades show. */
  private work(): boolean {
    const live = this.live
    if (!live) return false
    const now = performance.now()
    this.steps++
    if (this.bladesShown && live.grassMap.pending() > 0 && (this.steps % GRASS_MAP_EVERY === 0 || live.layers.pending() === 0)) {
      live.grassMap.work(now + 0.1)
      return true
    }
    live.layers.work(now + 0.1)
    return live.layers.pending() > 0 || (this.bladesShown && live.grassMap.pending() > 0)
  }

  setQuality(level: FoliageLevel): void {
    this.level = level
    const tier = FOLIAGE_QUALITY[level]
    const q = (this.quality = screenQuality(this.stonesOn ? tier : { ...tier, stones: { radius: 0, keepDistance: 0 } }, this.pixelsPerRad))
    const live = this.live
    if (live) {
      live.layers.quality = q
      for (const { mesh, reach } of live.drawn) if (reach) mesh.geometry.boundingSphere!.radius = reach(q)
    }
    const f = this.fades
    const split = q.trees.split!
    const detail = q.trees.detail!
    f.trees.fade.value.set(detail.start, detail.end, split.start, split.end)
    f.detail.fade.value.set(0, 0, detail.start, detail.end)
    f.cards.fade.value.set(split.start, split.end, q.trees.radius * 0.85, q.trees.radius)
    this.shellTrees.value.set(...SHELL_BANDS[level].trees)
    // The shader draws while distance * rank < keep, so a thinned layer
    // scales it by its density to fade the same instances the CPU keeps.
    const modelKeep = q.trees.modelKeep ?? q.trees.keepDistance
    f.trees.keep.value = modelKeep
    f.detail.keep.value = modelKeep
    f.cards.keep.value = q.trees.keepDistance
    f.cards.handover!.value = modelKeep
    f.meadow.keep.value = q.meadow.keepDistance * (q.meadow.density ?? 1)
    f.meadow.fade.value.set(0, 0, q.meadow.radius * 0.75, Math.max(q.meadow.radius, 1))
    const shrubSplit = q.shrubs.split ?? { start: 0, end: 0 }
    f.shrubs.keep.value = q.shrubs.keepDistance
    f.shrubsNear.keep.value = q.shrubs.keepDistance
    f.shrubs.fade.value.set(shrubSplit.start, shrubSplit.end, q.shrubs.radius * 0.8, q.shrubs.radius)
    f.shrubsNear.fade.value.set(0, 0, shrubSplit.start, Math.max(shrubSplit.end, shrubSplit.start + 0.01))
    // Shore stones share the boulder draws.
    f.boulders.keep.value = Math.max(q.boulders.keepDistance, q.shore.keepDistance)
    f.boulders.fade.value.set(0, 0, q.boulders.radius * 0.8, q.boulders.radius)
    f.whalebacks.keep.value = q.whalebacks.keepDistance
    f.whalebacks.fade.value.set(0, 0, q.whalebacks.radius * 0.8, q.whalebacks.radius)
    f.stones.keep.value = q.stones.keepDistance
    this.stoneShrink.value.set(q.stones.radius * 0.55, Math.max(q.stones.radius, 0.01))
    const blades = bladeGrid(level, false)
    this.bladeLayout = blades
    if (blades) {
      this.bladeGrid.value.set(blades.spacing, blades.cells, blades.rings, blades.radius)
      this.bladeSize.value.x = blades.height
      this.bladeSize.value.y = blades.width
      this.bladeKeep.value.set(blades.blades[0] ?? 0, blades.blades[1] ?? 0, blades.blades[2] ?? 0, blades.blades[3] ?? 0)
      if (live) {
        for (const mesh of [live.blades, live.heads]) (mesh.geometry as InstancedBufferGeometry).instanceCount = tuftCount(blades)
        nearFirst(blades.cells, live.tuftOrder.array as Uint32Array)
        live.tuftOrder.needsUpdate = true
      }
    }
    this.replan = true
  }

  resize(_width: number, height: number): void {
    this.rows = Math.max(height, 1)
  }

  setSeason(season: Season): void {
    this.pendingSeason = season
    const look = seasonLook(season)
    if (look.grass === this.grassOn && look.flowers === this.flowersOn) return
    this.grassOn = look.grass
    this.flowersOn = look.flowers
    this.replan = true
  }

  update(frame: FrameContext): void {
    this.eye.value.copy(frame.camera.position)
    const m = frame.camera.matrixWorld
    this.eyeRight.value.setFromMatrixColumn(m, 0).normalize()
    this.eyeUp.value.setFromMatrixColumn(m, 1).normalize()
    this.pixel.value = 1 / pixelsPerRadian(this.rows, frame.camera.fov)
    const live = this.live
    if (!live) return
    for (const { mesh, reach } of live.drawn) if (reach) mesh.geometry.boundingSphere!.center.copy(this.eye.value)
    for (const pool of live.pools) pool.send()
    live.grassMap.flush((first, count) => live.grassBuffer.addUpdateRange(first * 4, count * 4))
    if (live.grassBuffer.updateRanges.length > 0) live.grassBuffer.needsUpdate = true
    frame.camera.updateMatrixWorld()
    for (const culling of live.cullings) culling.frame(this.renderer!, frame.camera)
    if (this.bladesShown && this.bladeLayout) this.renderer!.compute(live.field.compute, tuftCount(this.bladeLayout))
    // The first frame runs the tuft kernel on one tuft, so its pipeline is built under the loading screen and not when grass first shows.
    else if (!this.tuftsBuilt) this.renderer!.compute(live.field.compute, 1)
    this.tuftsBuilt = true
    if (++this.frames % 30 === 0) for (const culling of live.cullings) culling.readBack(this.renderer!)
  }

  tick(frame: FrameContext): void {
    const data = this.data
    if (!this.live) {
      if (!this.starting && data?.forestReady) {
        this.start(data).catch((error: unknown) => {
          this.startError = error instanceof Error ? error.message : String(error)
          console.error(`foliage failed: ${this.startError}`)
        })
      }
      return
    }
    const { layers } = this.live
    const camera = frame.camera
    const pixelsPerRad = pixelsPerRadian(this.rows, camera.fov)
    // A new size or lens moves every layer's reach; small changes are left, as each costs a replan.
    if (Math.abs(pixelsPerRad / this.pixelsPerRad - 1) > REACH_CHANGE) {
      this.pixelsPerRad = pixelsPerRad
      this.setQuality(this.level)
    }
    const p = camera.position
    layers.plan(p.x, p.z)
    this.planned = true
    this.updateBlades(p.x, p.y, p.z)
    const moved = p.distanceTo(this.lastPosition) > REFILL_MOVE
    // 1 - |dot| of two unit quaternions is about the squared turn angle over 8.
    const turned = 1 - Math.abs(camera.quaternion.dot(this.lastQuaternion)) > (REFILL_TURN * REFILL_TURN) / 8
    if (!moved && !turned && !layers.changed && !this.replan) return
    this.replan = false
    this.lastPosition.copy(p)
    this.lastQuaternion.copy(camera.quaternion)
    this.collect(camera)
  }

  private collect(camera: FrameContext['camera']): void {
    const live = this.live!
    const q = this.quality
    const radius = Math.max(q.trees.radius, q.boulders.radius, q.meadow.radius, q.whalebacks.radius)
    const margin = (CULL_MARGIN_DEGREES * Math.PI) / 180
    const halfUp = (camera.fov * Math.PI) / 360
    const halfAcross = Math.atan(Math.tan(halfUp) * camera.aspect)
    const top = camera.near * Math.tan(Math.min(halfUp + margin, 1.5))
    const right = camera.near * Math.tan(Math.min(halfAcross + margin, 1.5))
    camera.updateMatrixWorld()
    this.projection.makePerspective(-right, right, top, -top, camera.near, radius + 100)
    this.cull.multiplyMatrices(this.projection, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.cull)
    const p = camera.position
    live.layers.collect(p.x, p.y, p.z, this.inView)
    let instances = 0
    let pages = 0
    for (const { mesh, gpu, season, culled } of live.drawn) {
      const count = gpu.send()
      const shown = count > 0 && (season === 'grass' ? this.grassOn : season === 'flowers' ? this.flowersOn : true)
      // A culled draw takes its instance count from the GPU pass; the count here
    // is its last read-back, for the renderer's triangle stats, and above zero so the draw runs.
      ;(mesh.geometry as InstancedBufferGeometry).instanceCount = shown ? (culled ? Math.max(1, culled.culling.shown[culled.k]!) : count) : 0
      mesh.visible = shown
      if (shown) {
        instances += count
        pages += gpu.draw.count
      }
    }
    this.instancesDrawn = instances
    this.pagesDrawn = pages
  }

  private readonly inView = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean => {
    this.box.min.set(x0, y0, z0)
    this.box.max.set(x1, y1, z1)
    return this.frustum.intersectsBox(this.box)
  }

  private updateBlades(x: number, y: number, z: number): void {
    const live = this.live!
    const layout = this.bladeLayout
    const above = layout ? y - this.heightAt(x, z) : Infinity
    this.bladesShown = layout !== null && this.grassOn && above < layout.radius
    live.blades.visible = this.bladesShown
    live.heads.visible = this.bladesShown
    if (!layout || !this.bladesShown) return
    // The outer ring spreads a tuft's blades over its own spacing, and the shader reads one texel past each tuft.
    const spread = layout.spacing * 2 ** (layout.rings - 1)
    live.grassMap.plan(x, z, layout.radius + spread + 2 * GRASS_TEXEL_METRES)
  }

  /** The distances the foliage is drawn to at this level, for the debug overlay. */
  bands(): string {
    const q = this.quality
    const detail = q.trees.detail ? `${q.trees.detail.end} m` : 'none'
    return `trees ${detail} / ${q.trees.split?.end ?? 0} m, grass ${this.bladeLayout?.radius ?? 0} m, meadow ${q.meadow.radius} m`
  }

  /**
   * Triangles the visible draws send, hidden instances included, since the
   * vertex work is the same. With `shadows`, what the casters send over
   * the three cascades.
   */
  private triangles(shadows: boolean): number {
    const live = this.live!
    let total = 0
    for (const d of live.drawn) {
      const mesh = d.mesh
      if (!mesh.visible || (shadows && !mesh.castShadow)) continue
      const geometry = mesh.geometry as InstancedBufferGeometry
      const perInstance = (geometry.index ? geometry.index.count : geometry.getAttribute('position').count) / 3
      total += perInstance * instancesOf(d) * (shadows ? 3 : 1)
    }
    if (!shadows && live.blades.visible && this.bladeLayout) total += tuftCount(this.bladeLayout) * TUFT_TRIANGLES
    return total
  }

  /** Names of what is still loading or building; empty when the view is final. */
  unsettled(): string[] {
    if (this.startError) return []
    const live = this.live
    if (!live) return ['foliage start']
    const waits: [string, boolean][] = [
      ['foliage plan', this.planned && !this.replan && !live.layers.changed && this.eye.value.distanceTo(this.lastPosition) <= REFILL_MOVE],
      ['foliage cells', live.layers.pending() === 0],
      ['grass map', !this.bladesShown || (live.grassMap.pending() === 0 && !live.grassMap.dirty)],
    ]
    return waits.filter(([, done]) => !done).map(([name]) => name)
  }

  settled(): boolean {
    return this.unsettled().length === 0
  }

  stats(): Record<string, number | string> {
    const live = this.live
    if (!live) return { foliageError: this.startError, foliageStarted: 0, foliageStartBeganMs: Math.round(this.startBegan) }
    const { layers } = live
    const visible = (prefix: string) => live.drawn.filter((d) => d.mesh.visible && d.mesh.name.startsWith(prefix))
      .reduce((sum, d) => sum + instancesOf(d), 0)
    return {
      foliageStarted: 1,
      foliageStartBeganMs: Math.round(this.startBegan),
      foliageStartMs: Math.round(this.startEnded - this.startBegan),
      foliageError: this.startError,
      foliageQuality: this.level,
      foliageSlotsDrawn: this.instancesDrawn,
      foliagePagesDrawn: this.pagesDrawn,
      foliagePagesSent: live.pools.reduce((sum, pool) => sum + pool.pagesSent, 0),
      foliageRefused: live.pools.reduce((sum, pool) => sum + pool.pool.refused, 0),
      foliageWaitingCells: live.layers.waiting(),
      foliagePoolUse: live.pools.map(({ pool }) => `${pool.name} ${pool.used}/${pool.capacity}${pool.refused > 0 ? ` refused ${pool.refused}` : ''}`).join(', '),
      treeSlots: visible('tree-') - visible('tree-card-'),
      treeCardSlots: visible('tree-card-'),
      treesHeld: layers.trees.held(),
      shrubSlots: visible('shrubs'),
      grassTuftSlots: visible('grass-tuft'),
      flowerSlots: visible('flowers'),
      rockSlots: visible('boulder-') + visible('whaleback-'),
      grassBlades: this.bladesShown && this.bladeLayout ? bladeCount(this.bladeLayout) : 0,
      grassMapCells: live.grassMap.generated,
      foliageCellsGenerated: layers.generated(),
      foliageGroundChanges: this.groundChanges,
      foliagePending: layers.pending(),
      foliageWaits: this.unsettled().join(', '),
      foliageTriangles: this.triangles(false),
      foliageShadowTriangles: this.triangles(true),
      foliageMeshes: live.drawn.filter((d) => d.mesh.visible).length + (live.blades.visible ? 2 : 0),
      foliageDraws: live.drawn.filter((d) => d.mesh.visible).map((d) => `${d.mesh.name}:${d.gpu.draw.count}`).join(' '),
      foliageCulledOnGpu: live.cullings.length > 0 ? 1 : 0,
    }
  }

  dispose(): void {
    this.disposed = true
    this.stopWork?.()
    this.stopGround?.()
    this.stopCover?.()
    this.stopSolids?.()
    this.stopRocks?.()
    this.stopRocks = null
    this.group.removeFromParent()
    const live = this.live
    this.live = null
    if (!live) return
    const renderer = this.renderer!
    for (const { mesh, gpu, material } of live.drawn) {
      mesh.geometry.dispose()
      material.dispose()
      gpu.dispose(renderer)
    }
    for (const pool of live.pools) pool.dispose(renderer)
    live.blades.geometry.dispose()
    live.bladeMaterial.dispose()
    live.heads.geometry.dispose()
    live.headMaterial.dispose()
    live.field.compute.dispose()
    releaseStorage(renderer, live.field.tufts)
    releaseStorage(renderer, live.tuftOrder)
    releaseStorage(renderer, live.grassBuffer)
    live.treeData.dispose()
    live.shellForest.dispose()
    live.meadowKit.dispose()
    for (const atlas of live.atlases) atlas.dispose()
    for (const culling of live.cullings) culling.dispose(renderer)
  }
}
