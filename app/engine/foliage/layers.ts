/**
 * Every foliage layer, the page pools its instances are written to, and the
 * draws that read those pools: which pages each mesh draws is decided per
 * cell, from its distance band and whether it is in view. The vertex shader
 * then drops the single instances past their band or thinned by rank.
 * No three.js, so `npm run test:foliage` runs it in Node.
 */
import type { FoliageLevel } from './grass-map'
import { CellLayer, type Cell, type DrawSettings } from './cells'
import { LayerPages, PagePool } from './pages'
import { BOULDERS, COVER_MARGIN, decodeRockKind, nearCover, KIND_FLOWER, MEADOW, ROCK_STRETCHES, rockRadius, SCATTER_KINDS, SHRUBS, SPECIES, TREES, VARIANTS, type FoliageSite, type RockPose } from './placement'
import { BOULDER_MODELS, FIRST_STONE, ROCK_MODELS, rockShapes, STONE_MODELS, WHALEBACK_MODELS } from './rock-shapes'
import { SHORE_STONES, WHALEBACKS } from './shore'
import { STONES } from './stones'

/** Sideways sway of a tree's top at full wind, metres at scale 1, before its branches swing on their own. */
export const TREE_SWAY = 0.65

/** Metres. */
export const IMPOSTOR_START = 560
export const IMPOSTOR_END = 640

export interface FoliageQuality {
  trees: DrawSettings
  meadow: DrawSettings
  /** Alder, mountain pine and juniper, 0.4 to 3 m. */
  shrubs: DrawSettings
  /** Boulders, 0.5 to 4.5 m. */
  boulders: DrawSettings
  /** Stones along the rocky lake shores and riprap under the track beside them, 0.3 to 2 m, drawn by the boulder meshes. */
  shore: DrawSettings
  /** Glacier-polished whalebacks by the rocky lakes, 3 to 25 m. */
  whalebacks: DrawSettings
  /** Scree stones, 0.1 to 0.8 m, shrinking away toward the radius. */
  stones: DrawSettings
  wind: boolean
}

const TREE_SPLIT = { start: IMPOSTOR_START, end: IMPOSTOR_END }
/** Metres, per level. */
export const TREE_DETAIL: Record<FoliageLevel, { start: number; end: number }> = {
  ultra: { start: 260, end: 320 },
  high: { start: 140, end: 175 },
  medium: { start: 105, end: 135 },
  low: { start: 60, end: 80 },
}
/** Metres. Low quality draws only the far version. */
export const SHRUB_SPLIT = { start: 42, end: 58 }
const SHRUBS_FAR_ONLY = { start: 0, end: 0 }

export const FOLIAGE_QUALITY: Record<FoliageLevel, FoliageQuality> = {
  // A dedicated GPU: full-detail trees, detailed shrubs and meadow further out.
  ultra: {
    trees: { radius: 4200, keepDistance: 720, modelKeep: 300, split: TREE_SPLIT, detail: TREE_DETAIL.ultra },
    meadow: { radius: 200, keepDistance: 40 },
    shrubs: { radius: 500, keepDistance: 100, split: { start: 90, end: 110 } },
    boulders: { radius: 1200, keepDistance: 240 },
    shore: { radius: 450, keepDistance: 160 },
    whalebacks: { radius: 1500, keepDistance: 700 },
    stones: { radius: 80, keepDistance: 40 },
    wind: true,
  },
  high: {
    trees: { radius: 4200, keepDistance: 720, modelKeep: 300, split: TREE_SPLIT, detail: TREE_DETAIL.high },
    meadow: { radius: 150, keepDistance: 30 },
    shrubs: { radius: 500, keepDistance: 100, split: SHRUB_SPLIT },
    boulders: { radius: 1000, keepDistance: 200 },
    shore: { radius: 450, keepDistance: 160 },
    whalebacks: { radius: 1500, keepDistance: 700 },
    stones: { radius: 60, keepDistance: 30 },
    wind: true,
  },
  medium: {
    trees: { radius: 3400, keepDistance: 560, modelKeep: 260, split: TREE_SPLIT, detail: TREE_DETAIL.medium },
    meadow: { radius: 150, keepDistance: 25 },
    shrubs: { radius: 400, keepDistance: 80, split: SHRUB_SPLIT },
    boulders: { radius: 850, keepDistance: 170 },
    shore: { radius: 380, keepDistance: 130 },
    whalebacks: { radius: 1200, keepDistance: 550 },
    stones: { radius: 45, keepDistance: 22 },
    wind: true,
  },
  low: {
    trees: { radius: 2600, keepDistance: 400, modelKeep: 220, split: TREE_SPLIT, detail: TREE_DETAIL.low },
    meadow: { radius: 75, keepDistance: 20 },
    shrubs: { radius: 300, keepDistance: 60, split: SHRUBS_FAR_ONLY },
    boulders: { radius: 650, keepDistance: 140 },
    shore: { radius: 280, keepDistance: 100 },
    whalebacks: { radius: 900, keepDistance: 400 },
    stones: { radius: 0, keepDistance: 0 },
    wind: true,
  },
}

/** The layers whose reach follows their size on screen; trees already reach past the haze. */
type SizedLayer = Exclude<keyof FoliageQuality, 'wind' | 'trees'>

/** Metres across a typical instance of each layer, for its reach by screen size. */
export const LAYER_SIZE: Readonly<Record<SizedLayer, number>> = { meadow: 0.4, shrubs: 1.4, boulders: 1.6, shore: 0.8, whalebacks: 10, stones: 0.3 }
/** Output pixels a typical instance covers where its layer stops, and where it starts to thin. */
export const DRAW_PIXELS = 2
export const FULL_PIXELS = 12
/**
 * Most a layer's reach grows past its metres in `FOLIAGE_QUALITY`: far
 * cells still take pages from a pool sized for those metres (`POOL_PAGES`),
 * and the small layers' triangles would pass the scene's 1.5 million
 * foliage limit, so only the whalebacks reach farther.
 */
const MAX_REACH_GROWTH: Readonly<Record<SizedLayer, number>> = { meadow: 1, shrubs: 1, boulders: 1, shore: 1, whalebacks: 1.6, stones: 1 }

/** Output pixels per radian at the middle of the view, for `rows` pixels over a vertical field of view of `fovDegrees`. */
export function pixelsPerRadian(rows: number, fovDegrees: number): number {
  return rows / (2 * Math.tan((fovDegrees * Math.PI) / 360))
}

/**
 * `quality` with each layer drawn at least as far as a typical instance
 * covers `DRAW_PIXELS`, and at full density while it covers `FULL_PIXELS`,
 * so rocks and shrubs show wherever they would show on screen, from high
 * views too. Never less than the metres in `quality`.
 */
export function screenQuality(quality: FoliageQuality, pixelsPerRad: number): FoliageQuality {
  const out: FoliageQuality = { ...quality }
  for (const layer of Object.keys(LAYER_SIZE) as SizedLayer[]) {
    const settings = quality[layer]
    const size = LAYER_SIZE[layer]
    const radius = Math.min(Math.max(settings.radius, (size * pixelsPerRad) / DRAW_PIXELS), settings.radius * MAX_REACH_GROWTH[layer])
    const keepDistance = Math.min(Math.max(settings.keepDistance, (size * pixelsPerRad) / FULL_PIXELS), settings.keepDistance * MAX_REACH_GROWTH[layer], radius)
    out[layer] = { ...settings, radius, keepDistance }
  }
  return out
}

/** Refused cells each layer writes again per call of `work`, when pages are free. */
const REFUSED_RETRIES = 4

/** Slots in a page of the rock pools, whose cells hold a few rocks each. */
const ROCK_PAGE = 8
/** Slots in a page of the stone pools: a scree cell holds tens of each model. */
const STONE_PAGE = 16

/**
 * Pages each pool holds, 32 slots each and 8 for rocks: at least a third
 * over the most the ultra level held at once anywhere over the map, cells
 * kept past the radius included (grass 968, shrubs 500), since the dense
 * meadows lie off the line. Far cells are thin, so their pages are mostly
 * empty.
 */
export const POOL_PAGES = {
  tree: [9000, 7000, 2400, 7000],
  shrub: 680,
  grass: 1300,
  flower: 640,
  boulder: 400,
  whaleback: 400,
  stone: 600,
}

/** Which of a tree's versions a draw shows, by distance from the camera. */
export type Band = 'near' | 'detail' | 'card' | 'shrub-far' | 'shrub-near' | 'all'

/** One instanced mesh: the pool it reads, the layers that fill that pool, and the pages it draws this tick. */
export interface Draw {
  readonly name: string
  readonly pool: PagePool
  readonly sources: readonly { layer: CellLayer; pages: LayerPages; pool: number; settings: keyof Omit<FoliageQuality, 'wind'> }[]
  readonly band: Band
  /** Page numbers to draw, the first `count` of them. */
  readonly list: Uint32Array
  count: number
}

/** Tells whether a box of world space may be on screen. */
export type InView = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => boolean

export class FoliageLayers {
  readonly trees: CellLayer
  readonly meadow: CellLayer
  readonly shrubs: CellLayer
  readonly boulders: CellLayer
  readonly shore: CellLayer
  readonly whalebacks: CellLayer
  readonly stones: CellLayer
  readonly treePools: PagePool[]
  readonly shrubPool: PagePool
  readonly scatterPools: PagePool[]
  readonly boulderPools: PagePool[]
  readonly whalebackPools: PagePool[]
  readonly stonePools: PagePool[]
  /** Every draw, by name: `tree-<species>`, `tree-<species>near`, `tree-card-<species>`, `shrubs`, `shrubs-near`, the scatter kinds, `boulder-<n>`, `whaleback-<n>`, `stone-<n>`. */
  readonly draws: Draw[] = []
  quality: FoliageQuality = FOLIAGE_QUALITY.high
  private readonly all: CellLayer[]
  /** Each layer's pages in one pool, with every draw that shows them, so a page is tested once a tick. */
  private readonly sources: { source: Draw['sources'][number]; draws: Draw[] }[] = []
  /** Set whenever a cell is written or dropped, so the page lists are built again. */
  changed = false

  constructor(private readonly site: FoliageSite) {
    // Tallest spruce is 22.2 m, times the 1.3 top scale.
    this.trees = new CellLayer(TREES, site, 30)
    this.shrubs = new CellLayer(SHRUBS, site, 4)
    this.meadow = new CellLayer(MEADOW, site, 2)
    // Tallest boulder: the 1.08 m erratic at scale 2.8, stretched up by at most 1.3.
    this.boulders = new CellLayer(BOULDERS, site, 5)
    // Tallest shore stone: a 2.35 m stack is about 1.6 m high, 1.8 m stretched up.
    this.shore = new CellLayer(SHORE_STONES, site, 2)
    // Tallest whaleback: a 25 m dome is about 5.4 m high, and 7 m stretched up.
    this.whalebacks = new CellLayer(WHALEBACKS, site, 7)
    this.stones = new CellLayer(STONES, site, 1)
    this.all = [this.trees, this.meadow, this.shrubs, this.boulders, this.shore, this.whalebacks, this.stones]

    this.treePools = SPECIES.map((species, s) => new PagePool(`tree-${species}`, POOL_PAGES.tree[s]!))
    this.shrubPool = new PagePool('shrubs', POOL_PAGES.shrub)
    this.scatterPools = SCATTER_KINDS.map((kind, k) => new PagePool(kind, k === 0 ? POOL_PAGES.grass : POOL_PAGES.flower))
    this.boulderPools = Array.from({ length: BOULDER_MODELS }, (_, k) => new PagePool(`boulder-${k}`, POOL_PAGES.boulder, ROCK_PAGE))
    this.whalebackPools = Array.from({ length: WHALEBACK_MODELS }, (_, k) => new PagePool(`whaleback-${k}`, POOL_PAGES.whaleback, ROCK_PAGE))
    this.stonePools = Array.from({ length: STONE_MODELS }, (_, k) => new PagePool(`stone-${k}`, POOL_PAGES.stone, STONE_PAGE))

    const treePages = this.attach(this.trees, this.treePools, (kind) => Math.floor(kind / VARIANTS))
    const shrubPages = this.attach(this.shrubs, [this.shrubPool], () => 0)
    const meadowPages = this.attach(this.meadow, this.scatterPools, (kind) => (kind >= KIND_FLOWER ? 1 : 0))
    const boulderPages = this.attach(this.boulders, this.boulderPools, (kind) => kind % ROCK_MODELS)
    const shorePages = this.attach(this.shore, this.boulderPools, (kind) => kind % ROCK_MODELS)
    const whalebackPages = this.attach(this.whalebacks, this.whalebackPools, (kind) => (kind % ROCK_MODELS) - BOULDER_MODELS)
    const stonePages = this.attach(this.stones, this.stonePools, (kind) => (kind % ROCK_MODELS) - FIRST_STONE)

    const draw = (name: string, pool: PagePool, band: Band, sources: Draw['sources']) =>
      this.draws.push({ name, pool, band, sources, list: new Uint32Array(pool.capacity), count: 0 })
    SPECIES.forEach((species, s) => {
      const source = [{ layer: this.trees, pages: treePages, pool: s, settings: 'trees' as const }]
      draw(`tree-${species}`, this.treePools[s]!, 'near', source)
      draw(`tree-${species}near`, this.treePools[s]!, 'detail', source)
      draw(`tree-card-${species}`, this.treePools[s]!, 'card', source)
    })
    const shrubSource = [{ layer: this.shrubs, pages: shrubPages, pool: 0, settings: 'shrubs' as const }]
    draw('shrubs', this.shrubPool, 'shrub-far', shrubSource)
    draw('shrubs-near', this.shrubPool, 'shrub-near', shrubSource)
    SCATTER_KINDS.forEach((kind, k) => draw(kind, this.scatterPools[k]!, 'all', [{ layer: this.meadow, pages: meadowPages, pool: k, settings: 'meadow' }]))
    this.boulderPools.forEach((pool, k) => draw(pool.name, pool, 'all', [
      { layer: this.boulders, pages: boulderPages, pool: k, settings: 'boulders' },
      { layer: this.shore, pages: shorePages, pool: k, settings: 'shore' },
    ]))
    this.whalebackPools.forEach((pool, k) => draw(pool.name, pool, 'all', [{ layer: this.whalebacks, pages: whalebackPages, pool: k, settings: 'whalebacks' }]))
    this.stonePools.forEach((pool, k) => draw(pool.name, pool, 'all', [{ layer: this.stones, pages: stonePages, pool: k, settings: 'stones' }]))
    for (const drawn of this.draws) {
      for (const source of drawn.sources) {
        const same = this.sources.find((s) => s.source.pages === source.pages && s.source.pool === source.pool)
        if (same) same.draws.push(drawn)
        else this.sources.push({ source, draws: [drawn] })
      }
    }
  }

  private readonly layerPages: LayerPages[] = []

  private attach(layer: CellLayer, pools: PagePool[], poolOf: (kind: number) => number): LayerPages {
    const pages = new LayerPages(pools, poolOf)
    this.layerPages.push(pages)
    const previous = layer.onGenerated
    layer.onGenerated = (cell, x0, z0, x1, z1) => {
      pages.write(cell)
      this.changed = true
      previous?.(cell, x0, z0, x1, z1)
    }
    layer.onDropped = (cell) => {
      pages.drop(cell)
      this.changed = true
    }
    return pages
  }

  /** Every pool, each once. */
  pools(): PagePool[] {
    return [...this.treePools, this.shrubPool, ...this.scatterPools, ...this.boulderPools, ...this.whalebackPools, ...this.stonePools]
  }

  /** Rocks, trunks and shrubs with their foot in the box, as x, z and footprint radius in metres (`BaseFinder`). */
  findBases(x0: number, z0: number, x1: number, z1: number, out: number[]): void {
    this.baseOut = out
    this.boulders.visit(x0, z0, x1, z1, this.pushRock)
    this.shore.visit(x0, z0, x1, z1, this.pushRock)
    this.whalebacks.visit(x0, z0, x1, z1, this.pushRock)
    this.trees.visit(x0, z0, x1, z1, this.pushTrunk)
    this.shrubs.visit(x0, z0, x1, z1, this.pushTrunk)
    this.baseOut = NO_BASES
  }

  /**
   * Rigid solid obstacles for vehicle collisions as [x, z, radius, height, ...]:
   * solid tree trunks (never shrubs or small plants) and sheer tall boulders
   * that are too high and steep for wheels to climb.
   */
  findSolidObstacles(x0: number, z0: number, x1: number, z1: number, out: number[]): void {
    this.baseOut = out
    this.boulders.visit(x0, z0, x1, z1, this.pushSolidBoulder)
    this.shore.visit(x0, z0, x1, z1, this.pushSolidBoulder)
    this.whalebacks.visit(x0, z0, x1, z1, this.pushSolidBoulder)
    this.trees.visit(x0, z0, x1, z1, this.pushSolidTrunk)
    this.baseOut = NO_BASES
  }

  /**
   * Climbable rock domes intersecting [x0, z0]..[x1, z1], appended as 7 floats
   * each: [x, baseY, z, radiusX, radiusY, radiusZ, yaw]. Zero allocations.
   */
  findClimbableRocks(x0: number, z0: number, x1: number, z1: number, out: number[]): void {
    this.rockOut = out
    this.collectClimbable(this.boulders, x0, z0, x1, z1, 5, 0)
    this.collectClimbable(this.shore, x0, z0, x1, z1, 3.5, 0)
    this.collectClimbable(this.whalebacks, x0, z0, x1, z1, 16, 0)
    this.collectClimbable(this.stones, x0, z0, x1, z1, 1, CLIMBABLE_STONE_MIN_HEIGHT)
    this.rockOut = NO_BASES
  }

  /** Called with the box of every rock, tree or shrub cell as it is generated. */
  set onBasesChanged(listener: (x0: number, z0: number, x1: number, z1: number) => void) {
    for (const layer of [this.boulders, this.shore, this.whalebacks, this.trees, this.shrubs]) {
      const write = layer.onGenerated
      layer.onGenerated = (cell, x0, z0, x1, z1) => {
        write?.(cell, x0, z0, x1, z1)
        listener(x0, z0, x1, z1)
      }
    }
  }

  private baseOut: number[] = NO_BASES
  private rockOut: number[] = NO_BASES
  private rockX0 = 0
  private rockZ0 = 0
  private rockX1 = 0
  private rockZ1 = 0
  private rockScanX0 = 0
  private rockScanZ0 = 0
  private rockScanX1 = 0
  private rockScanZ1 = 0
  private rockC0 = 0
  private rockC1 = 0
  private rockR0 = 0
  private rockR1 = 0
  private rockMinHeight = 0
  private readonly pose: RockPose = { model: 0, yaw: 0, tilt: 0, stretch: 0 }
  private readonly pushRock = (x: number, z: number, kind: number, scale: number): void => {
    decodeRockKind(kind, this.pose)
    this.baseOut.push(x, z, rockRadius(this.pose.model, scale, this.pose.stretch))
  }

  /** A trunk or shrub stem with the ground bulging round it: about half a metre, whatever the crown. */
  private readonly pushTrunk = (x: number, z: number, _kind: number, scale: number): void => {
    this.baseOut.push(x, z, 0.45 * Math.min(scale, 1.4))
  }

  /** Only tall sheer boulders stay vertical walls; climbable domes and whalebacks are driven over. */
  private readonly pushSolidBoulder = (x: number, z: number, kind: number, scale: number): void => {
    decodeRockKind(kind, this.pose)
    const shape = rockShapes()[this.pose.model]!
    const stretch = ROCK_STRETCHES[this.pose.stretch]!
    const radiusX = shape.halfX * stretch[0] * scale
    const radiusY = shape.height * stretch[1] * scale
    const radiusZ = shape.halfZ * stretch[2] * scale
    if (isClimbableRock(radiusX, radiusY, radiusZ)) return
    const horiz = Math.min(radiusX, radiusZ) * 0.82
    this.baseOut.push(x, z, Math.min(horiz, 2.2), Math.min(4.0, radiusY))
  }

  private collectClimbable(layer: CellLayer, x0: number, z0: number, x1: number, z1: number, margin: number, minHeight: number): void {
    this.rockX0 = x0
    this.rockZ0 = z0
    this.rockX1 = x1
    this.rockZ1 = z1
    this.rockScanX0 = x0 - margin
    this.rockScanZ0 = z0 - margin
    this.rockScanX1 = x1 + margin
    this.rockScanZ1 = z1 + margin
    this.rockMinHeight = minHeight
    this.rockC0 = Math.floor((this.rockScanX0 + layer.half) / layer.size)
    this.rockC1 = Math.floor((this.rockScanX1 + layer.half) / layer.size)
    this.rockR0 = Math.floor((this.rockScanZ0 + layer.half) / layer.size)
    this.rockR1 = Math.floor((this.rockScanZ1 + layer.half) / layer.size)
    layer.forEach(this.visitClimbableCell)
  }

  private readonly visitClimbableCell = (cell: Cell): void => {
    if (cell.cx < this.rockC0 || cell.cx > this.rockC1 || cell.cz < this.rockR0 || cell.cz > this.rockR1) return
    const data = cell.data
    if (!data) return
    const shapes = rockShapes()
    const inst = data.instances
    const kinds = data.kinds
    const out = this.rockOut
    const x0 = this.rockX0
    const z0 = this.rockZ0
    const x1 = this.rockX1
    const z1 = this.rockZ1
    const scanX0 = this.rockScanX0
    const scanZ0 = this.rockScanZ0
    const scanX1 = this.rockScanX1
    const scanZ1 = this.rockScanZ1
    const minH = this.rockMinHeight
    for (let i = 0; i < data.count; i++) {
      const o = i * 4
      const rx = inst[o]!
      const rz = inst[o + 2]!
      if (rx < scanX0 || rx > scanX1 || rz < scanZ0 || rz > scanZ1) continue
      decodeRockKind(kinds[i]!, this.pose)
      const scale = inst[o + 3]! % 4
      const shape = shapes[this.pose.model]!
      const stretch = ROCK_STRETCHES[this.pose.stretch]!
      const radiusX = shape.halfX * stretch[0] * scale
      const radiusY = shape.height * stretch[1] * scale
      const radiusZ = shape.halfZ * stretch[2] * scale
      if (radiusY <= minH || !isClimbableRock(radiusX, radiusY, radiusZ)) continue
      const maxR = radiusX > radiusZ ? radiusX : radiusZ
      if (rx + maxR < x0 || rx - maxR > x1 || rz + maxR < z0 || rz - maxR > z1) continue
      out.push(rx, inst[o + 1]!, rz, radiusX, radiusY, radiusZ, this.pose.yaw)
    }
  }

  /** Actual solid tree trunk radius (never the leafy crown). */
  private readonly pushSolidTrunk = (x: number, z: number, _kind: number, scale: number): void => {
    const trunkR = Math.max(0.22, Math.min(0.42, 0.28 * scale))
    this.baseOut.push(x, z, trunkR, 6.0)
  }

  plan(x: number, z: number): void {
    const q = this.quality
    this.trees.plan(x, z, q.trees)
    this.meadow.plan(x, z, q.meadow)
    this.shrubs.plan(x, z, q.shrubs)
    this.boulders.plan(x, z, q.boulders)
    this.shore.plan(x, z, q.shore)
    this.whalebacks.plan(x, z, q.whalebacks)
    this.stones.plan(x, z, q.stones)
  }

  /** Generates cells until `clock()` passes `deadline` (ms). @returns True when every queue is empty. */
  work(deadline: number, clock?: () => number): boolean {
    if (this.coverLeft > 0) {
      this.checkCover()
      return false
    }
    for (const pages of this.layerPages) if (pages.retry(REFUSED_RETRIES) > 0) this.changed = true
    for (const layer of this.all) if (!layer.work(deadline, clock)) return false
    return true
  }

  /** Cells a full pool turned away, drawn once pages are freed. */
  waiting(): number {
    return this.layerPages.reduce((sum, pages) => sum + pages.waiting, 0)
  }

  pending(): number {
    return this.all.reduce((sum, layer) => sum + layer.pending(), this.coverLeft)
  }

  heightsChanged(x0: number, z0: number, x1: number, z1: number): void {
    for (const layer of this.all) layer.heightsChanged(x0, z0, x1, z1)
  }

  /**
   * Regenerates the cells in the box with an instance on or beside new
   * ground cover, since roads, streets and paths arrive after the plants.
   * The cells are checked one layer per call of `work`.
   */
  coverChanged(x0: number, z0: number, x1: number, z1: number): void {
    const box = this.coverBox
    if (this.coverLeft === 0) box.set([x0, z0, x1, z1])
    else box.set([Math.min(box[0]!, x0), Math.min(box[1]!, z0), Math.max(box[2]!, x1), Math.max(box[3]!, z1)])
    this.coverLeft = this.all.length
  }

  private readonly coverBox = new Float64Array(4)
  private coverLeft = 0

  private checkCover(): void {
    const layer = this.all[--this.coverLeft]!
    // Rocks are tested again with their own footprint when regenerated.
    const margin = layer === this.trees ? COVER_MARGIN.trees : layer === this.shrubs ? COVER_MARGIN.shrubs : layer === this.meadow ? COVER_MARGIN.scatter : 6
    const [x0, z0, x1, z1] = this.coverBox
    layer.staleWhere(x0!, z0!, x1!, z1!, (x, z) => nearCover(this.site, x, z, margin))
  }

  /**
   * Builds every draw's page list for a camera at (x, y, z): the pages of
   * the cells within the draw's radius and band that `inView` accepts.
   */
  collect(x: number, y: number, z: number, inView: InView): void {
    this.changed = false
    for (const draw of this.draws) draw.count = 0
    for (const { source, draws } of this.sources) {
      const settings = this.quality[source.settings]
      const layer = source.layer
      const { bounds, minRank } = draws[0]!.pool
      const keep = settings.keepDistance * (settings.density ?? 1)
      layer.forEach((cell) => {
        const pages = source.pages.pagesOf(cell, source.pool)
        if (pages.length === 0) return
        const near = layer.nearest(cell, x, z)
        if (near > settings.radius) return
        const far = layer.farthest(cell, x, y, z)
        if (!draws.some((draw) => inBand(draw.band, settings, near, far)) || !this.cellInView(layer, cell, inView)) return
        for (const page of pages) {
          const o = page * 6
          const pageNear = boxNearest(bounds, o, x, z)
          if (pageNear > settings.radius || pageNear * minRank[page]! >= keep) continue
          // Crowns and rocks reach a few metres past their bases.
          if (!inView(bounds[o]! - 8, bounds[o + 1]! - 2, bounds[o + 2]! - 8, bounds[o + 3]! + 8, bounds[o + 4]! + layer.tallest, bounds[o + 5]! + 8)) continue
          const pageFar = boxFarthest(bounds, o, x, y, z)
          for (const draw of draws) if (inBand(draw.band, settings, pageNear, pageFar)) draw.list[draw.count++] = page
        }
      })
    }
  }

  private cellInView(layer: CellLayer, cell: Cell, inView: InView): boolean {
    const data = cell.data!
    const x0 = cell.cx * layer.size - layer.half
    const z0 = cell.cz * layer.size - layer.half
    // Crowns and rocks reach a few metres past the cell edge.
    return inView(x0 - 8, data.minY - 2, z0 - 8, x0 + layer.size + 8, data.maxY + layer.tallest, z0 + layer.size + 8)
  }

  held(): number {
    return this.all.reduce((sum, layer) => sum + layer.held(), 0)
  }

  generated(): number {
    return this.all.reduce((sum, layer) => sum + layer.generated, 0)
  }
}

/** Metres across the ground from (x, z) to the nearest point of the page box at `o`. */
function boxNearest(b: Float32Array, o: number, x: number, z: number): number {
  const dx = Math.max(b[o]! - x, 0, x - b[o + 3]!)
  const dz = Math.max(b[o + 2]! - z, 0, z - b[o + 5]!)
  return Math.sqrt(dx * dx + dz * dz)
}

/** Metres from (x, y, z) to the farthest corner of the page box at `o`. */
function boxFarthest(b: Float32Array, o: number, x: number, y: number, z: number): number {
  const dx = Math.max(Math.abs(x - b[o]!), Math.abs(x - b[o + 3]!))
  const dy = Math.max(Math.abs(y - b[o + 1]!), Math.abs(y - b[o + 4]!))
  const dz = Math.max(Math.abs(z - b[o + 2]!), Math.abs(z - b[o + 5]!))
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

/** Whether a cell whose instances lie between `near` and `far` metres from the camera may hold any the band shows. */
export function inBand(band: Band, settings: DrawSettings, near: number, far: number): boolean {
  const split = settings.split
  const detail = settings.detail
  switch (band) {
    case 'near':
      return (!split || near < split.end) && (!detail || far > detail.start)
    case 'detail':
      return detail !== undefined && near < detail.end
    case 'card':
      // Past the models' keep distance, the trees they thin out are impostors too.
      return split !== undefined && far > Math.min(split.start, settings.modelKeep ?? split.start)
    case 'shrub-near':
      return !split || near < split.end
    case 'shrub-far':
      return split !== undefined && far > split.start
    case 'all':
      return true
  }
}

const NO_BASES: number[] = []
/** Domes up to this height (metres) or gently sloped whalebacks can be climbed by wheels. */
const CLIMBABLE_ROCK_MAX_HEIGHT = 1.65
/** Whaleback models reach ~0.75 slope stretched; steep boulders start near 0.90. */
const CLIMBABLE_ROCK_MAX_SLOPE = 0.76
/** Ignore tiny scree pebbles under 15 cm tall so rock queries stay fast. */
const CLIMBABLE_STONE_MIN_HEIGHT = 0.15

function isClimbableRock(radiusX: number, radiusY: number, radiusZ: number): boolean {
  if (radiusY <= CLIMBABLE_ROCK_MAX_HEIGHT) return true
  const minHoriz = radiusX < radiusZ ? radiusX : radiusZ
  return minHoriz > 1e-3 && radiusY / minHoriz <= CLIMBABLE_ROCK_MAX_SLOPE
}

