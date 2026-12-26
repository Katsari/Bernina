/**
 * The shader places every tuft from its instance number and the camera alone,
 * in nested square rings like a clipmap, so the blades cost no CPU per frame.
 * A lattice point keeps its tuft whichever ring draws it, so tufts never jump.
 * The ground map wraps like a torus and each texel carries a tag with its
 * world index, so the shader can tell a texel not yet written for this place.
 * It is stored cell by cell (`texelIndex`), so a written cell is one run of
 * the buffer and uploads alone.
 */
import type { LandCoverSample } from '../terrain/land-cover'
import { WORLD } from '../geo'
import { GROUND_MEADOW, GROUND_ROCK, slopeClass } from '../terrain/chunk-build'
import { slimBankReach, slimBankRise, slimUnder, WATERWAY } from '../water/river-width'
import { bankRun } from '../water/channel'
import { COVER_MARGIN, forestEdge, nearCover, type FoliageSite } from './placement'

export interface BladeGrid {
  /** Lattice spacing of ring 0, in metres. Ring k spaces its tufts `2^k` times wider. */
  spacing: number
  cells: number
  rings: number
  /** Where the last tuft has shrunk away, in metres. At most `(cells / 2 - 1)` spacings of the outer ring. */
  radius: number
  height: number
  width: number
  /** Blades each tuft keeps, per ring, at most `BLADES_PER_TUFT`: the outer rings thin out. */
  blades: number[]
}

/** Metres out from a drawn river's edge that its bank face reaches, bare of grass: about the run of a gravel bank to its top (`bankRun`). */
const RIVER_BANK_FACE = 1.6
/** The ground at a slim stream's bank top this far over its water, in metres, means the stream is cut into it. */
const CUT_BANK = 0.08

export const BLADES_PER_TUFT = 8
/** A blade is three segments: two strips and a pointed tip. */
export const BLADE_TRIANGLES = 5
/** Flowering stalks per tuft, each a stem and a two-triangle seed head. */
export const SEED_STALKS = 2
export const STALK_TRIANGLES = 3
/** A flower stem and its two-triangle head, drawn by every tuft of the inner rings. */
export const FLOWER_TRIANGLES = 3
export const TUFT_TRIANGLES = BLADES_PER_TUFT * BLADE_TRIANGLES + SEED_STALKS * STALK_TRIANGLES + FLOWER_TRIANGLES

/**
 * Alpine turf: 15 to 40 cm in a meadow, clumps of 50 to 70 cm, shorter where
 * grazed or high, and knee high in the hay meadows of the valleys, where
 * the grass is cut only once a summer. `materials/nodes/foliage-blades.ts`
 * builds its shader from these numbers, and `bladeHeight` is the same
 * formula for the tests.
 */
export const GRASS_HEIGHT = {
  /** Metres. */
  base: 0.27,
  tuft: [0.8, 1.25] as const,
  blade: [0.7, 1.2] as const,
  /** Height factor at the heart of a clump. */
  clump: 2.1,
  /** Height factor on grazed pasture and high turf. */
  grazed: 0.6,
  /** Height factor in the hay meadows. */
  hay: 1.75,
  /** Metres above sea level over which the hay meadows give way to pasture. */
  hayTop: [1750, 2000] as const,
}

/** Each argument 0 to 1; `hay` 1 in a hay meadow. @returns Metres, before the far-distance stretch. */
export function bladeHeight(tuft: number, blade: number, clump: number, grazed: number, hay = 0): number {
  const h = GRASS_HEIGHT
  return h.base * (h.tuft[0] + (h.tuft[1] - h.tuft[0]) * tuft) * (h.blade[0] + (h.blade[1] - h.blade[0]) * blade)
    * (1 + (h.clump - 1) * clump) * (1 + (h.grazed - 1) * grazed) * (1 + (h.hay - 1) * hay)
}

/**
 * Blade colours from the grass colour under the tuft (linear RGB): deep at
 * the root, a brighter, still green blade at the tip, never a yellow wash.
 * Mirrored in `materials/nodes/foliage-blades.ts`.
 */
/**
 * How the wind moves the near grass. It only ever pushes downwind, by a
 * rest lean in any wind, long waves that roll downwind with the gusts and
 * the gusts' own swells; each eases in and out, and the tip lags the base.
 */
export const GRASS_SWAY = {
  /** Metres from one wave crest to the next; a whole number of them spans a gust tile, so the drift wraps unseen. */
  waveMetres: 24,
  /** Lean of a blade's tip, per unit of height, at `windShow` 1: at rest, at a wave crest, and in a full gust. */
  rest: 0.1,
  wave: 0.2,
  gust: 0.42,
  /** Radians the wave at the tip trails the wave at the foot, so the blade follows through. */
  tipLag: 0.5,
  /** Slow sideways drift, per unit of height, so the meadow does not move as one sheet. */
  across: 0.035,
  /** Radians a second of the sideways drift and of a flowering stalk's nod. */
  drift: 0.35,
  nod: 1.1,
}

export const BLADE_COLOUR = {
  root: 0.5,
  tip: [0.94, 1.08, 0.84] as const,
  tipAdd: [0, 0.012, 0.002] as const,
}

export function bladeColours(ground: readonly [number, number, number]): { root: number[]; tip: number[] } {
  const c = BLADE_COLOUR
  return {
    root: ground.map((v) => v * c.root),
    tip: ground.map((v, k) => v * c.tip[k]! + c.tipAdd[k]!),
  }
}

/** How much foliage is drawn: the three quality levels, and Ultra, which adds detail near the camera. */
export type FoliageLevel = 'low' | 'medium' | 'high' | 'ultra'

export const BLADE_GRIDS: Record<FoliageLevel, BladeGrid | null> = {
  ultra: { spacing: 0.3, cells: 96, rings: 3, radius: 55, height: GRASS_HEIGHT.base, width: 0.044, blades: [8, 8, 8] },
  high: { spacing: 0.36, cells: 72, rings: 3, radius: 45, height: GRASS_HEIGHT.base, width: 0.05, blades: [8, 8, 6] },
  medium: { spacing: 0.4, cells: 48, rings: 2, radius: 18, height: GRASS_HEIGHT.base, width: 0.056, blades: [6, 4] },
  low: null,
}

export function bladeGrid(level: FoliageLevel, mobile: boolean): BladeGrid | null {
  return mobile ? null : BLADE_GRIDS[level]
}

export function bladeCount(grid: BladeGrid): number {
  const n = grid.cells * grid.cells
  return grid.blades.reduce((sum, blades, ring) => sum + (ring === 0 ? n : n * 0.75) * blades, 0)
}

export function tuftCount(grid: BladeGrid): number {
  return grid.cells * grid.cells * grid.rings
}

/** Where a lattice point of order `order` has shrunk away, in metres: just inside the edge of the ring that draws it last. */
export function orderRadius(grid: BladeGrid, order: number): number {
  return order >= grid.rings - 1 ? grid.radius : (grid.cells / 2 - 1) * grid.spacing * 2 ** order
}

export interface TuftPlace {
  i: number
  j: number
  order: number
  drawn: boolean
}

/** Must match `BLADE_PLACE` in `materials/foliage.ts`. */
export function bladeTuft(id: number, camX: number, camZ: number, grid: BladeGrid, out: TuftPlace): TuftPlace {
  const n = grid.cells
  const ring = Math.floor(id / (n * n))
  const k = id - ring * n * n
  const s = grid.spacing * 2 ** ring
  const ci = Math.floor(camX / s) - n / 2 + (k % n)
  const cj = Math.floor(camZ / s) - n / 2 + Math.floor(k / n)
  out.drawn = true
  if (ring > 0) {
    const inner = s * 0.5
    const ii = Math.floor(camX / inner) - n / 2
    const ij = Math.floor(camZ / inner) - n / 2
    if (ci * 2 >= ii && ci * 2 < ii + n && cj * 2 >= ij && cj * 2 < ij + n) out.drawn = false
  }
  out.i = ci * 2 ** ring
  out.j = cj * 2 ** ring
  const bits = out.i | out.j
  let order = 0
  while (order < grid.rings - 1 && ((bits >> order) & 1) === 0) order++
  out.order = order
  return out
}

/** Texels per side of the ground map. A power of two, so the shader wraps with a bit mask. */
export const GRASS_TEXELS = 128
export const GRASS_TEXEL_METRES = 1
/** Texels per side of a cell, the unit the map is written and uploaded in. A power of two. */
export const GRASS_CELL = 8
/** Cells per side of the map. */
export const GRASS_SLOTS = GRASS_TEXELS / GRASS_CELL
const SLOTS = GRASS_SLOTS
const CELL_METRES = GRASS_CELL * GRASS_TEXEL_METRES
const NONE = -0x40000000

/**
 * Where world texel (i, j) lives in the map, in texels: its cell's slot
 * times the texels in a cell, plus its place in the cell, row by row.
 */
export function texelIndex(i: number, j: number): number {
  const slot = (Math.floor(i / GRASS_CELL) & (SLOTS - 1)) + (Math.floor(j / GRASS_CELL) & (SLOTS - 1)) * SLOTS
  return slot * GRASS_CELL * GRASS_CELL + (j & (GRASS_CELL - 1)) * GRASS_CELL + (i & (GRASS_CELL - 1))
}

/** The tag a texel holds: its world index, 12 bits each way, exact in a float. */
export function texelTag(i: number, j: number): number {
  return (i & 4095) | ((j & 4095) << 12)
}

const TAN_24 = Math.tan((24 * Math.PI) / 180)
const TAN_38 = Math.tan((38 * Math.PI) / 180)
/** Under forest the ground is rock only this far past the rock slope, in radians, as the terrain paints it. */
const FOREST_ROCK_MARGIN = (6 * Math.PI) / 180
/** Grass thins out between these elevations, metres above sea level: the alpine turf gives way to scree. */
const GRASS_TOP = [2550, 2800] as const
const FOREST_GRASS = 0.4

function smooth(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export interface GrassSample {
  height: number
  density: number
  forest: number
  /** 0 to 1: a dense fringe of taller tufts that hides the seam where the ground meets a rock, trunk, wall or shore. */
  skirt: number
  /** False on snow, ice, in water or in a house, where not even the fringe grows. */
  open: boolean
  /** 0 to 1: how much of the turf is dry and golden (`LandCover`); 0 when absent. */
  dry?: number
}

/** Share of a texel under a slim stream's water where its grass starts to thin and where none grows. */
const SLIM_WET_FULL = 0.1
const SLIM_WET_BARE = 0.45

/** Metres past a lake shore, river bank, wall or rock foot over which the fringe fades out. */
export const SKIRT_REACH = { water: 1.8, wall: 1.2, base: 1.1 }
/** Share of a rock's footprint radius inside which the fringe starts: blades further in stand inside the rock. */
const SKIRT_INSIDE = 0.75

/** Steps the dry share is stored in, in the fours of the packed channel. */
export const DRY_STEPS = 15

/** The forest flag, the fringe and the dry share share one channel of the ground map; `decode` in the blade shader undoes it. */
export function packForestSkirt(forest: number, skirt: number, dry = 0): number {
  return Math.round(Math.min(Math.max(dry, 0), 1) * DRY_STEPS) * 4 + forest * 2 + Math.min(skirt, 0.999)
}

/** Fills `out` with x, z and footprint radius, in metres, of every rock, trunk and shrub whose foot is in the box. */
export type BaseFinder = (x0: number, z0: number, x1: number, z1: number, out: number[]) => void

function edgeSkirt(site: FoliageSite, x: number, z: number): number {
  const w = SKIRT_REACH.water
  let skirt = 0
  if (site.lakes.contains(x, z, w)) skirt = site.lakes.contains(x, z, w * 0.5) ? 1 : 0.6
  // Slim streams have none: the meadow grows up to them at its own height.
  if (site.rivers?.near(x, z, w, true)) skirt = Math.max(skirt, site.rivers.near(x, z, w * 0.5, true) ? 1 : 0.6)
  const r = SKIRT_REACH.wall
  if (site.building(x + r, z) || site.building(x - r, z) || site.building(x, z + r) || site.building(x, z - r)) skirt = Math.max(skirt, 0.8)
  return skirt
}

const coverSample: LandCoverSample = { rock: 0, loose: 0, moraine: 0, dry: 0 }

/** Uses the terrain's own classes, so the blades stand on the ground the terrain paints green. */
export function grassAt(site: FoliageSite, x: number, z: number, out: GrassSample): GrassSample {
  const field = site.field
  const y = field.sampleHeight(x, z)
  out.height = y
  out.density = 0
  out.forest = 0
  out.dry = 0
  out.skirt = 0
  out.open = false
  const elevation = y + WORLD.elevationOffset
  if (elevation > GRASS_TOP[1]) return out
  if (site.glacier.coverage(x, z) > 0.05) return out
  if (site.building(x, z)) return out
  if (nearCover(site, x, z, COVER_MARGIN.grass)) return out
  // Tufts stand to 0.3 m into a lake, so they lean over the edge and no line shows at the shore.
  if (site.lakes.contains(x, z, -0.3) || site.rivers?.near(x, z, -0.3)) return out
  // A river's bank face is gravel and soil; the grass starts at its top.
  if (site.rivers?.near(x, z, RIVER_BANK_FACE, true)) return out
  // Beside a slim stream the blades stand on its bank, a little over the water,
  // thinning over the texels the water covers so a few lean in over it.
  let wet = 0
  const streams = site.streams
  if (streams?.find(x, z)) {
    const { half, water } = streams
    const run = bankRun(WATERWAY.stream, half)
    const top = field.sampleHeight(streams.x + streams.dx * (half + run), streams.z + streams.dz * (half + run))
    if (top > water + CUT_BANK) {
      // Cut into the ground: the blades stop at the top of the bank, and its face is bare.
      if (streams.past < run) return out
    } else {
      const probe = half + slimBankReach(half)
      const under = slimUnder(half, water, field.sampleHeight(streams.x + streams.dx * probe, streams.z + streams.dz * probe))
      out.height = Math.max(y, water + slimBankRise(Math.max(streams.past, 0), half, under))
      wet = Math.min(1, Math.max(0, 0.5 - streams.past / GRASS_TEXEL_METRES))
      if (wet > SLIM_WET_BARE) return out
    }
  }
  out.open = true
  out.skirt = edgeSkirt(site, x, z)
  const forest = site.forest.coverage(x, z) > forestEdge(x, z)
  out.forest = forest ? 1 : 0
  const cls = slopeClass(field, x, z, 0, forest ? FOREST_ROCK_MARGIN : 0)
  if (forest ? cls === GROUND_ROCK : cls !== GROUND_MEADOW) return out
  const sx = (field.sampleHeight(x + 1.5, z) - field.sampleHeight(x - 1.5, z)) / 3
  const sz = (field.sampleHeight(x, z + 1.5) - field.sampleHeight(x, z - 1.5)) / 3
  let density = 1 - smooth(TAN_24, TAN_38, Math.sqrt(sx * sx + sz * sz))
  density *= smooth(3.2, 5.5, site.track.nearest(x, z, 8))
  if (site.village) density *= 1 - smooth(0.25, 0.5, site.village.coverage(x, z))
  density *= 1 - smooth(GRASS_TOP[0], GRASS_TOP[1], elevation)
  if (site.shore?.at(x, z)) density *= smooth(-2, -7, site.shore.distance)
  if (forest) density *= FOREST_GRASS
  if (site.landCover) {
    // Turf thins out over bare rock and loose stone, as the terrain draws them.
    const cover = site.landCover.sample(x, z, coverSample)
    density *= 1 - smooth(0.3, 0.75, cover.rock + cover.loose)
    out.dry = cover.dry
  }
  density *= 1 - smooth(SLIM_WET_FULL, SLIM_WET_BARE, wet)
  out.density = density
  return out
}

export class GrassMap {
  readonly data = new Float32Array(GRASS_TEXELS * GRASS_TEXELS * 4)
  generated = 0
  private readonly slotX = new Int32Array(SLOTS * SLOTS).fill(NONE)
  private readonly slotZ = new Int32Array(SLOTS * SLOTS).fill(NONE)
  private readonly ready = new Uint8Array(SLOTS * SLOTS)
  private readonly written = new Int32Array(SLOTS * SLOTS)
  private writtenCount = 0
  private readonly queue = new Int32Array(SLOTS * SLOTS)
  private readonly queueDistance = new Float32Array(SLOTS * SLOTS)
  private queueLength = 0
  private queueNext = 0
  private readonly sample: GrassSample = { height: 0, density: 0, forest: 0, skirt: 0, open: false }
  private readonly bases: number[] = []
  /** Set once the rock and tree layers exist; until then no fringe grows round them. */
  findBases: BaseFinder | null = null

  constructor(private readonly site: FoliageSite) {
    for (let t = 3; t < this.data.length; t += 4) this.data[t] = -1
  }

  /** Until a queued cell is written, its texels keep the old tags and the shader draws nothing there. */
  plan(x: number, z: number, reach: number): void {
    const reachCells = Math.min(Math.ceil(reach / CELL_METRES), SLOTS / 2 - 1)
    const cx0 = Math.floor(x / CELL_METRES)
    const cz0 = Math.floor(z / CELL_METRES)
    this.queueLength = 0
    this.queueNext = 0
    for (let cz = cz0 - reachCells; cz <= cz0 + reachCells; cz++) {
      for (let cx = cx0 - reachCells; cx <= cx0 + reachCells; cx++) {
        const slot = (cx & (SLOTS - 1)) + (cz & (SLOTS - 1)) * SLOTS
        if (this.slotX[slot] !== cx || this.slotZ[slot] !== cz) {
          this.slotX[slot] = cx
          this.slotZ[slot] = cz
          this.ready[slot] = 0
        }
        if (this.ready[slot]) continue
        const dx = (cx + 0.5) * CELL_METRES - x
        const dz = (cz + 0.5) * CELL_METRES - z
        const d = dx * dx + dz * dz
        let at = this.queueLength++
        while (at > 0 && this.queueDistance[at - 1]! > d) {
          this.queue[at] = this.queue[at - 1]!
          this.queueDistance[at] = this.queueDistance[at - 1]!
          at--
        }
        this.queue[at] = slot
        this.queueDistance[at] = d
      }
    }
  }

  /** @param deadline A `performance.now()` time. @returns True when the queue is empty. */
  work(deadline: number): boolean {
    while (this.queueNext < this.queueLength) {
      if (performance.now() > deadline) return false
      const slot = this.queue[this.queueNext++]!
      if (this.ready[slot]) continue
      this.write(this.slotX[slot]!, this.slotZ[slot]!)
      this.ready[slot] = 1
      this.generated++
      this.written[this.writtenCount++] = slot
    }
    return true
  }

  pending(): number {
    return this.queueLength - this.queueNext
  }

  /** True while some written cell has not been handed to `flush`. */
  get dirty(): boolean {
    return this.writtenCount > 0
  }

  /**
   * Calls `visit` with the first texel and the texel count of each cell
   * written since the last call, then forgets them.
   */
  flush(visit: (first: number, count: number) => void): void {
    const texels = GRASS_CELL * GRASS_CELL
    for (let k = 0; k < this.writtenCount; k++) visit(this.written[k]! * texels, texels)
    this.writtenCount = 0
  }

  invalidate(x0: number, z0: number, x1: number, z1: number): void {
    for (let slot = 0; slot < this.ready.length; slot++) {
      const cx = this.slotX[slot]!
      const cz = this.slotZ[slot]!
      if (cx === NONE) continue
      if ((cx + 1) * CELL_METRES < x0 || cx * CELL_METRES > x1 || (cz + 1) * CELL_METRES < z0 || cz * CELL_METRES > z1) continue
      this.ready[slot] = 0
    }
  }

  texel(i: number, j: number): { height: number; density: number; forest: number; skirt: number; valid: boolean } {
    const o = texelIndex(i, j) * 4
    const d = this.data
    const forest = d[o + 2]! >= 1.99 ? 1 : 0
    return { height: d[o]!, density: d[o + 1]!, forest, skirt: d[o + 2]! - forest * 2, valid: d[o + 3] === texelTag(i, j) }
  }

  private write(cx: number, cz: number): void {
    const d = this.data
    const sample = this.sample
    const bases = this.bases
    bases.length = 0
    const x0 = cx * CELL_METRES
    const z0 = cz * CELL_METRES
    // Rocks up to 25 m across reach into the cell from well outside it.
    this.findBases?.(x0 - 14, z0 - 14, x0 + CELL_METRES + 14, z0 + CELL_METRES + 14, bases)
    let near = 0
    for (let k = 0; k + 2 < bases.length; k += 3) {
      const reach = bases[k + 2]! + SKIRT_REACH.base
      if (bases[k]! + reach < x0 || bases[k]! - reach > x0 + CELL_METRES || bases[k + 1]! + reach < z0 || bases[k + 1]! - reach > z0 + CELL_METRES) continue
      bases[near++] = bases[k]!
      bases[near++] = bases[k + 1]!
      bases[near++] = bases[k + 2]!
    }
    bases.length = near
    for (let b = 0; b < GRASS_CELL; b++) {
      const j = cz * GRASS_CELL + b
      const z = (j + 0.5) * GRASS_TEXEL_METRES
      for (let a = 0; a < GRASS_CELL; a++) {
        const i = cx * GRASS_CELL + a
        const x = (i + 0.5) * GRASS_TEXEL_METRES
        grassAt(this.site, x, z, sample)
        let skirt = sample.skirt
        if (sample.open) {
          for (let k = 0; k < bases.length; k += 3) {
            const r = bases[k + 2]!
            const past = Math.hypot(x - bases[k]!, z - bases[k + 1]!) - r * SKIRT_INSIDE
            if (past < SKIRT_REACH.base + r * (1 - SKIRT_INSIDE)) skirt = Math.max(skirt, 1 - smooth(r * (1 - SKIRT_INSIDE), r * (1 - SKIRT_INSIDE) + SKIRT_REACH.base, past))
          }
        }
        const o = texelIndex(i, j) * 4
        d[o] = sample.height
        d[o + 1] = sample.density
        d[o + 2] = packForestSkirt(sample.forest, skirt, sample.dry)
        d[o + 3] = texelTag(i, j)
      }
    }
  }

}
