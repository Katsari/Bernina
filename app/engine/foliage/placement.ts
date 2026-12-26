/**
 * Every layer samples a jittered grid, one candidate per cell from a hash of
 * its index, so there is no repeating tile. Each candidate has a rank; a cell
 * at density `level` keeps ranks under `level`, so a coarse cell is an exact
 * subset of the fine one and nothing jumps when a cell refines.
 */
import type { LandCover, LandCoverSample } from '../terrain/land-cover'
import type { Packed, PolygonHeader } from '../data/unpack'
import { WORLD } from '../geo'
import { GROUND_MEADOW, GROUND_ROCK, GROUND_SCREE, hash3, slopeClass } from '../terrain/chunk-build'
import type { Heightfield } from '../terrain/heightfield'
import { Mask, rasterisePolygons } from '../terrain/masks'
import type { TrackLine } from '../track/line'
import { ATLAS_METRES, type DepthAtlas, type LakeRect } from '../water/depth-atlas'
import { DRAWN_RIVER_NAMES, profileMax, riverHalfWidth, riverProfiles } from '../water/river-width'
import type { RiverRibbon } from '../water/rivers'
import { SlimStreams } from '../water/slim'
import { RibbonWater } from '../water/ribbon-water'
import { BOULDER_MODELS, ROCK_MODELS, rockShapes } from './rock-shapes'
import { BROADLEAF_GROUP, BROADLEAF_KINDS, BROADLEAF_VARIANTS, FLOWER_SPECIES, SHRUB_KINDS, SHRUB_VARIANTS, TREE_VARIANTS, TUFT_VARIANTS } from './plants'
import { flowerAt } from './meadow-mix'
import { inFlowerPasture, type LookNoise } from './ground-rules'
import { BROADLEAF_JITTER, broadleafKindAt, broadleafShare, VINEYARD_CENTRE, VINEYARD_REACH, VINEYARD_TOP, vineyardAt, type BroadleafSpot } from './south'


export function hash01(i: number, j: number, channel: number): number {
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(j | 0, 0x165667b1) ^ Math.imul(channel + 1, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

export function smoothNoise(x: number, z: number, channel: number): number {
  const i = Math.floor(x)
  const j = Math.floor(z)
  const fx = x - i
  const fz = z - j
  const u = fx * fx * (3 - 2 * fx)
  const v = fz * fz * (3 - 2 * fz)
  const a = hash01(i, j, channel)
  const b = hash01(i + 1, j, channel)
  const c = hash01(i, j + 1, channel)
  const d = hash01(i + 1, j + 1, channel)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}


/** Ranks are stored in 256 steps, so the CPU draw test and the shader fade see the same number. */
export const RANK_STEPS = 256

export function quantiseRank(rank: number): number {
  return (Math.floor(rank * RANK_STEPS) + 0.5) / RANK_STEPS
}

/** `4 * rankStep + scale`, scale under 4; a float32 still resolves 1e-4 at 1024. */
export function packRankScale(rank: number, scale: number): number {
  return Math.floor(rank * RANK_STEPS) * 4 + scale
}


export interface FoliageSite {
  field: Heightfield
  forest: Mask
  glacier: Mask
  lakes: LakeIndex
  track: TrackIndex
  rivers?: RiverIndex
  /** The drawn slim streams, which the meadow grows up to. */
  streams?: SlimStreams
  /** Every river and stream as drawn. */
  ribbonWater?: RibbonWater
  shore?: ShoreIndex
  /** True when (x, z) is under a building footprint, widened by a few metres. */
  building(x: number, z: number): boolean
  village?: Mask
  /**
   * True where a road, street, farm track, footpath, platform or house
   * stands at (x, z), as the systems that draw them publish it. Absent
   * when nothing publishes ground cover.
   */
  covered?(x: number, z: number): boolean
  /** What the ground is made of, once `landcover.png` is in. */
  landCover?: LandCover
  /** The materials' look noise, for the rules shared with the terrain (`ground-rules.ts`). */
  noise?: LookNoise
}

/** Metres of bare ground each kind of plant keeps round every road, street, path and house. */
export const COVER_MARGIN = { trees: 3, shrubs: 1.5, scatter: 0.7, grass: 0.5, rocks: 0.8 } as const

/** True when (x, z), or a point `margin` metres from it along either axis, is under ground cover. */
export function nearCover(site: FoliageSite, x: number, z: number, margin: number): boolean {
  const covered = site.covered
  if (!covered) return false
  return covered(x, z) || covered(x + margin, z) || covered(x - margin, z) || covered(x, z + margin) || covered(x, z - margin)
}

export class LakeIndex {
  private readonly near: Mask
  private readonly coords: Float32Array
  private readonly offsets: Int32Array
  private readonly boxes: Float32Array
  private readonly rocky: Uint8Array

  constructor(packed: Packed<PolygonHeader>, field: Heightfield) {
    const hard = rasterisePolygons(packed, field)
    this.rocky = new Uint8Array(packed.header.names.map((name) => (SHORE_LAKES.includes(name) ? 1 : 0)))
    // Every pixel next to a lake pixel counts as near, so a point in the part
    // of a lake no pixel centre falls in is still tested exactly.
    const size = field.size
    const near = new Uint8Array(size * size)
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        if (!hard[j * size + i]) continue
        for (let b = -1; b <= 1; b++) {
          for (let a = -1; a <= 1; a++) {
            const ii = i + a
            const jj = j + b
            if (ii >= 0 && jj >= 0 && ii < size && jj < size) near[jj * size + ii] = 255
          }
        }
      }
    }
    this.near = new Mask(size, field.metresPerPixel, near)
    this.coords = packed.metres('coords')
    this.offsets = packed.raw.offsets as Int32Array
    const count = this.offsets.length - 1
    this.boxes = new Float32Array(Math.max(count, 0) * 4)
    for (let p = 0; p < count; p++) {
      let x0 = Infinity
      let z0 = Infinity
      let x1 = -Infinity
      let z1 = -Infinity
      for (let v = this.offsets[p]!; v < this.offsets[p + 1]!; v++) {
        const x = this.coords[v * 2]!
        const z = this.coords[v * 2 + 1]!
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (z < z0) z0 = z
        if (z > z1) z1 = z
      }
      this.boxes.set([x0, z0, x1, z1], p * 4)
    }
  }

  /** @param exceptRocky Leaves out the `SHORE_LAKES`, for the rocks that stand in them. */
  contains(x: number, z: number, margin: number, exceptRocky = false): boolean {
    if (this.near.coverage(x, z) === 0) return false
    const boxes = this.boxes
    for (let p = 0; p * 4 < boxes.length; p++) {
      if (exceptRocky && this.rocky[p]) continue
      const o = p * 4
      if (x < boxes[o]! - margin || x > boxes[o + 2]! + margin || z < boxes[o + 1]! - margin || z > boxes[o + 3]! + margin) {
        continue
      }
      if (pointInRing(this.coords, this.offsets[p]!, this.offsets[p + 1]!, x, z)) return true
      if (margin > 0 && ringDistance(this.coords, this.offsets[p]!, this.offsets[p + 1]!, x, z) < margin) return true
    }
    return false
  }
}

export function pointInRing(coords: Float32Array, start: number, end: number, x: number, z: number): boolean {
  let inside = false
  for (let v = start, w = end - 1; v < end; w = v++) {
    const xa = coords[v * 2]!
    const za = coords[v * 2 + 1]!
    const xb = coords[w * 2]!
    const zb = coords[w * 2 + 1]!
    if (za > z !== zb > z && x < ((xb - xa) * (z - za)) / (zb - za) + xa) inside = !inside
  }
  return inside
}

function ringDistance(coords: Float32Array, start: number, end: number, x: number, z: number): number {
  let best = Infinity
  for (let v = start, w = end - 1; v < end; w = v++) {
    const d = segmentDistance(x, z, coords[w * 2]!, coords[w * 2 + 1]!, coords[v * 2]!, coords[v * 2 + 1]!)
    if (d < best) best = d
  }
  return best
}

function segmentDistance(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax
  const dz = bz - az
  const length2 = dx * dx + dz * dz
  let t = length2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / length2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return Math.hypot(px - ax - t * dx, pz - az - t * dz)
}

/** Lakes whose shores get whalebacks, boulders and dry rocky ground (`shore.ts`), by OSM name. */
export const SHORE_LAKES: readonly string[] = ['Lago Bianco', 'Lej Nair', 'Lej Pitschen']

/** World box around the atlas rects of the `SHORE_LAKES`, margin included: x0, z0, x1, z1. */
export function shoreLakeBox(atlas: DepthAtlas, names: readonly string[]): [number, number, number, number] {
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const r of atlas.rects) {
    if (!SHORE_LAKES.includes(names[r.lake] ?? '')) continue
    box[0] = Math.min(box[0], r.x0)
    box[1] = Math.min(box[1], r.z0)
    box[2] = Math.max(box[2], r.x0 + (r.w - 1) * ATLAS_METRES)
    box[3] = Math.max(box[3], r.z0 + (r.h - 1) * ATLAS_METRES)
  }
  return box
}

export class ShoreIndex {
  /** Written by `at`: metres to the shore, positive on the water. */
  distance = 0
  /** Written by `at`: that lake's surface in world Y. */
  surface = 0
  readonly box: [number, number, number, number]
  private readonly rects: LakeRect[]
  private readonly shore: Float32Array
  private readonly width: number

  constructor(atlas: DepthAtlas, names: readonly string[]) {
    this.rects = atlas.rects.filter((r) => SHORE_LAKES.includes(names[r.lake] ?? ''))
    this.shore = atlas.shore
    this.width = atlas.width
    this.box = shoreLakeBox(atlas, names)
  }

  /** False when (x, z) is outside every shore lake's atlas rect, which reaches about 120 m past the shore. */
  at(x: number, z: number): boolean {
    const box = this.box
    if (x < box[0] || z < box[1] || x > box[2] || z > box[3]) return false
    let best = -Infinity
    for (let k = 0; k < this.rects.length; k++) {
      const r = this.rects[k]!
      const fi = (x - r.x0) / ATLAS_METRES
      const fj = (z - r.z0) / ATLAS_METRES
      const i = Math.floor(fi)
      const j = Math.floor(fj)
      if (i < 0 || j < 0 || i + 1 >= r.w || j + 1 >= r.h) continue
      const tx = fi - i
      const row = (r.v + j) * this.width + r.u + i
      const s = this.shore
      const top = s[row]! + (s[row + 1]! - s[row]!) * tx
      const bottom = s[row + this.width]! + (s[row + this.width + 1]! - s[row + this.width]!) * tx
      const d = top + (bottom - top) * (fj - j)
      if (d > best) {
        best = d
        this.surface = r.surface
      }
    }
    this.distance = best
    return best > -Infinity
  }
}

const TRACK_CELL = 40
/**
 * Tunnel points this close to a portal count as open, in track points (5 m
 * each), because the cut in front of a portal is open ground.
 */
const PORTAL_REACH = 6

/** Tunnels are left out except near their portals, because trees above a tunnel are fine. */
export class TrackIndex {
  private readonly cells = new Map<number, number[]>()
  private readonly points: Float32Array
  private readonly columns: number
  private readonly half: number

  constructor(line: TrackLine, half: number) {
    this.points = line.points
    this.half = half
    this.columns = Math.ceil((half * 2) / TRACK_CELL)
    const kinds = line.kinds
    const n = kinds.length
    const exposed = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      if (kinds[i] !== 1) {
        for (let k = Math.max(0, i - PORTAL_REACH); k <= Math.min(n - 1, i + PORTAL_REACH); k++) exposed[k] = 1
      }
    }
    for (let i = 0; i + 1 < n; i++) {
      if (!exposed[i] || !exposed[i + 1]) continue
      const ax = this.points[i * 3]!
      const az = this.points[i * 3 + 2]!
      const bx = this.points[(i + 1) * 3]!
      const bz = this.points[(i + 1) * 3 + 2]!
      const key = this.key((ax + bx) / 2, (az + bz) / 2)
      let list = this.cells.get(key)
      if (!list) this.cells.set(key, (list = []))
      list.push(i)
    }
  }

  private key(x: number, z: number): number {
    return Math.floor((z + this.half) / TRACK_CELL) * this.columns + Math.floor((x + this.half) / TRACK_CELL)
  }

  /** `clearance` must be under `TRACK_CELL`. */
  near(x: number, z: number, clearance: number): boolean {
    const cx = Math.floor((x + this.half) / TRACK_CELL)
    const cz = Math.floor((z + this.half) / TRACK_CELL)
    const p = this.points
    for (let b = -1; b <= 1; b++) {
      for (let a = -1; a <= 1; a++) {
        const list = this.cells.get((cz + b) * this.columns + cx + a)
        if (!list) continue
        for (let k = 0; k < list.length; k++) {
          const i = list[k]!
          const d = segmentDistance(x, z, p[i * 3]!, p[i * 3 + 2]!, p[(i + 1) * 3]!, p[(i + 1) * 3 + 2]!)
          if (d < clearance) return true
        }
      }
    }
    return false
  }

  nearestY = 0

  /** Infinity past `reach`, which must be under `TRACK_CELL`. */
  nearest(x: number, z: number, reach: number): number {
    const cx = Math.floor((x + this.half) / TRACK_CELL)
    const cz = Math.floor((z + this.half) / TRACK_CELL)
    const p = this.points
    let best = reach
    let found = false
    for (let b = -1; b <= 1; b++) {
      for (let a = -1; a <= 1; a++) {
        const list = this.cells.get((cz + b) * this.columns + cx + a)
        if (!list) continue
        for (let k = 0; k < list.length; k++) {
          const i = list[k]!
          const ax = p[i * 3]!
          const az = p[i * 3 + 2]!
          const dx = p[(i + 1) * 3]! - ax
          const dz = p[(i + 1) * 3 + 2]! - az
          const length2 = dx * dx + dz * dz
          const t = length2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / length2)) : 0
          const d = Math.hypot(x - ax - t * dx, z - az - t * dz)
          if (d < best) {
            best = d
            found = true
            this.nearestY = p[i * 3 + 1]! + (p[(i + 1) * 3 + 1]! - p[i * 3 + 1]!) * t
          }
        }
      }
    }
    return found ? best : Infinity
  }
}

/** True within `clearance` metres of a river's bank, mapped or as drawn. */
function nearRiver(site: FoliageSite, x: number, z: number, clearance: number): boolean {
  return (site.rivers?.near(x, z, clearance) ?? false) || (site.ribbonWater?.near(x, z, clearance) ?? false)
}

/** Distances count from the drawn bank of ribbon rivers, and from the centre line of the others. */
export class RiverIndex {
  private readonly cells = new Map<number, number[]>()
  private readonly coords: Float32Array
  /** Half the drawn width at each vertex, in metres; 0 for a river that is not drawn. */
  private readonly banks: Float32Array
  private readonly columns: number
  private readonly half: number

  /** @param field The ground, for the drawn width, which grows downstream; without it every river counts as a line. */
  constructor(rivers: Packed<PolygonHeader>, half: number, field?: Heightfield) {
    this.coords = rivers.metres('coords')
    this.half = half
    this.columns = Math.ceil((half * 2) / TRACK_CELL)
    const offsets = rivers.raw.offsets as Int32Array
    const names = rivers.header.names
    this.banks = new Float32Array(this.coords.length / 2)
    const profiles = riverProfiles(rivers)
    const kinds = rivers.header.waterways
    for (let p = 0; field && p + 1 < offsets.length; p++) {
      if (!DRAWN_RIVER_NAMES.has(names[p] ?? '') || (kinds && kinds[p] !== 0)) continue
      let along = 0
      for (let v = offsets[p]!; v < offsets[p + 1]!; v++) {
        const c = this.coords
        const next = v + 1 < offsets[p + 1]! ? Math.hypot(c[v * 2 + 2]! - c[v * 2]!, c[v * 2 + 3]! - c[v * 2 + 1]!) : 0
        const measured = profileMax(profiles, p, along, along + next) / 2
        const curve = riverHalfWidth(field.sampleHeight(c[v * 2]!, c[v * 2 + 1]!) + WORLD.elevationOffset)
        const half = measured > 0 ? measured : curve
        this.banks[v] = Math.max(this.banks[v]!, half)
        if (next > 0) this.banks[v + 1] = half
        along += next
      }
    }
    for (let p = 0; p + 1 < offsets.length; p++) {
      for (let v = offsets[p]!; v + 1 < offsets[p + 1]!; v++) {
        const x0 = Math.min(this.coords[v * 2]!, this.coords[v * 2 + 2]!)
        const x1 = Math.max(this.coords[v * 2]!, this.coords[v * 2 + 2]!)
        const z0 = Math.min(this.coords[v * 2 + 1]!, this.coords[v * 2 + 3]!)
        const z1 = Math.max(this.coords[v * 2 + 1]!, this.coords[v * 2 + 3]!)
        // A long segment goes into every cell its box touches, so a query
        // that looks one cell around itself always finds it.
        for (let cz = this.cell(z0); cz <= this.cell(z1); cz++) {
          for (let cx = this.cell(x0); cx <= this.cell(x1); cx++) {
            const key = cz * this.columns + cx
            let list = this.cells.get(key)
            if (!list) this.cells.set(key, (list = []))
            list.push(v)
          }
        }
      }
    }
  }

  private cell(v: number): number {
    return Math.floor((v + this.half) / TRACK_CELL)
  }

  /**
   * `clearance` plus the widest half-width must be under `TRACK_CELL`.
   * @param drawnOnly Counts only the rivers drawn with their width, not the streams or the rivers left out.
   */
  near(x: number, z: number, clearance: number, drawnOnly = false): boolean {
    const cx = this.cell(x)
    const cz = this.cell(z)
    const c = this.coords
    for (let b = -1; b <= 1; b++) {
      for (let a = -1; a <= 1; a++) {
        const list = this.cells.get((cz + b) * this.columns + cx + a)
        if (!list) continue
        for (let k = 0; k < list.length; k++) {
          const v = list[k]!
          const bank = Math.max(this.banks[v]!, this.banks[v + 1]!)
          if (drawnOnly && bank === 0) continue
          if (segmentDistance(x, z, c[v * 2]!, c[v * 2 + 1]!, c[v * 2 + 2]!, c[v * 2 + 3]!) < clearance + bank) return true
        }
      }
    }
    return false
  }
}


export const SPECIES = ['spruce', 'larch', 'stonepine', 'broadleaf'] as const
export type Species = (typeof SPECIES)[number]
/** Variants per species in a tree kind: `kind = species * VARIANTS + variant`. */
export const VARIANTS = TREE_VARIANTS

export const SCATTER_KINDS = ['grass-tuft', 'flowers'] as const
/** Meadow kinds under this are grass tufts, `kind % TUFT_VARIANTS` the variant; from it up, flowers, `kind - KIND_FLOWER` the flower variant. */
export const KIND_FLOWER = 64

export interface Placement {
  kind: number
  y: number
  scale: number
}

export interface LayerSpec {
  name: string
  cellSize: number
  /** Side of a grid cell of the jittered sample, in metres. One candidate each. */
  spacing: number
  /** Hash channel base, so the layers do not share candidates. */
  seed: number
  /** `h` is a fresh random number in [0, 1). Returns false when nothing stands there. */
  evaluate(site: FoliageSite, x: number, z: number, h: number, out: Placement): boolean
}

function elevationOf(y: number): number {
  return y + WORLD.elevationOffset
}

/** Slope as the tangent, from central differences `reach` metres either side. */
function slopeAt(field: Heightfield, x: number, z: number, reach: number): number {
  const sx = (field.sampleHeight(x + reach, z) - field.sampleHeight(x - reach, z)) / (2 * reach)
  const sz = (field.sampleHeight(x, z + reach) - field.sampleHeight(x, z - reach)) / (2 * reach)
  return Math.sqrt(sx * sx + sz * sz)
}

const TAN_30 = Math.tan((30 * Math.PI) / 180)
const TAN_42 = Math.tan((42 * Math.PI) / 180)
const TAN_50 = Math.tan((50 * Math.PI) / 180)
const TAN_55 = Math.tan((55 * Math.PI) / 180)

/** Metres. Nearer, a tall spruce fills the ride camera's window at Alp Grum. */
export const TREE_TRACK_CLEARANCE = 16
/** Grass and flowers may come this close to the track centreline, in metres. */
export const SCATTER_TRACK_CLEARANCE = 3.5
/** Glacier coverage above which nothing grows. The mask is blurred, so this keeps about 20 m off the ice. */
export const GLACIER_LIMIT = 0.2
/** Forest coverage below which the band outside the forest ends; about 50 m out from the polygon edge. */
const BAND_COVERAGE = 0.12
const BAND_DENSITY = 0.22
/** Metres above sea level. */
export const TREELINE = 2300
/** Spread of the species elevation limits per tree, in metres, so the bands do not follow a contour. */
const SPECIES_JITTER = 60

/** `jitter` is in [-1, 1]. @returns An index into `SPECIES`, or -1 for no tree. */
export function speciesAt(elevation: number, u: number, jitter: number): number {
  const e = elevation + jitter * SPECIES_JITTER
  if (elevation >= TREELINE || e >= TREELINE) return -1
  if (e >= 2100) return 2
  if (e >= 1400) {
    // Larch takes over with height, from a third at 1400 m to two thirds at 2100 m.
    const larch = 0.33 + ((e - 1400) / 700) * 0.34
    return u < larch ? 1 : 0
  }
  return u < 0.15 ? 1 : 0
}

/**
 * The terrain paints forest where coverage beats 0.5 moved by a slow noise
 * (`terrain/chunk-build.ts`). Trees use the same edge so they stand on the
 * forest floor colour and not on meadow.
 */
export function forestEdge(x: number, z: number): number {
  return 0.5 + (smoothNoise(x / 260 + 17.3, z / 260 - 5.1, 5) - 0.5) * 0.4
}

export function vineyardSite(site: FoliageSite, x: number, z: number): number {
  if (Math.hypot(x - VINEYARD_CENTRE.x, z - VINEYARD_CENTRE.z) >= VINEYARD_REACH[1]) return 0
  const field = site.field
  const y = field.sampleHeight(x, z)
  if (elevationOf(y) >= VINEYARD_TOP[1]) return 0
  const gx = (field.sampleHeight(x + 20, z) - field.sampleHeight(x - 20, z)) / 40
  const gz = (field.sampleHeight(x, z + 20) - field.sampleHeight(x, z - 20)) / 40
  const len = Math.hypot(gx, 1, gz)
  const vine = vineyardAt(x, z, elevationOf(y), -gx / len, 1 / len, -gz / len)
  if (vine <= 0) return 0
  if (site.forest.coverage(x, z) > forestEdge(x, z)) return 0
  return vine * (1 - smoothstep(0.1, 0.3, site.village?.coverage(x, z) ?? 0))
}

const ORCHARD_DENSITY = 0.05
const ORCHARD_TOP = 1150

const spot: BroadleafSpot = { elevation: 0, village: 0, sun: 0, convex: 0 }

function broadleafAt(site: FoliageSite, x: number, z: number, y: number, jitter: number, u: number): number {
  const t = terrainShape(site.field, x, z, y, 20)
  spot.elevation = elevationOf(y) + jitter * BROADLEAF_JITTER
  spot.village = site.village?.coverage(x, z) ?? 0
  // North is -z: a slope whose uphill gradient points -z faces south.
  spot.sun = t.slope > 0.05 ? -t.sz / t.slope : 0
  spot.convex = t.convex
  return broadleafKindAt(spot, u)
}

function broadleafTreeKind(kind: number, u: number): number {
  const copies = BROADLEAF_VARIANTS / BROADLEAF_KINDS.length
  return BROADLEAF_GROUP * VARIANTS + kind + BROADLEAF_KINDS.length * Math.min(copies - 1, Math.floor(u * copies))
}

function orchardTree(site: FoliageSite, x: number, z: number, h: number, out: Placement): boolean {
  const village = site.village?.coverage(x, z) ?? 0
  if (village < 0.02 || village > 0.4) return false
  if (h >= ORCHARD_DENSITY * smoothstep(0.02, 0.06, village)) return false
  const y = site.field.sampleHeight(x, z)
  if (elevationOf(y) >= ORCHARD_TOP) return false
  if (slopeAt(site.field, x, z, 10) > TAN_30) return false
  if (site.track.near(x, z, TREE_TRACK_CLEARANCE)) return false
  if (site.lakes.contains(x, z, 6)) return false
  if (nearRiver(site, x, z, 8)) return false
  if (site.building(x, z) || site.building(x + 6, z) || site.building(x - 6, z) || site.building(x, z + 6) || site.building(x, z - 6)) return false
  if (nearCover(site, x, z, COVER_MARGIN.trees)) return false
  if (vineyardSite(site, x, z) > 0.2) return false
  const i = Math.round(x * 8)
  const j = Math.round(z * 8)
  const kind = broadleafAt(site, x, z, y, hash01(i, j, 12) * 2 - 1, hash01(i, j, 17))
  if (kind < 0) return false
  out.kind = broadleafTreeKind(kind, hash01(i, j, 13))
  out.scale = 0.75 + hash01(i, j, 14) * 0.5
  out.y = y - Math.min(slopeAt(site.field, x, z, 10), 1.2) * 0.6
  return true
}

export const TREES: LayerSpec = {
  name: 'trees',
  cellSize: 256,
  spacing: 9,
  seed: 100,
  evaluate(site, x, z, h, out) {
    const coverage = site.forest.coverage(x, z)
    if (coverage < BAND_COVERAGE) return orchardTree(site, x, z, h, out)
    const edge = forestEdge(x, z)
    const inside = coverage >= edge
    if (!inside) {
      if (h >= BAND_DENSITY) return false
    } else {
      // Slow thinning inside the forest, so a hillside reads as stands and
      // glades instead of an even carpet.
      const thin = smoothNoise(x / 140, z / 140, 7)
      if (h * 0.999 > 0.55 + thin * 0.6) return false
    }
    const y = site.field.sampleHeight(x, z)
    const elevation = elevationOf(y)
    if (elevation >= TREELINE) return false
    if (site.glacier.coverage(x, z) > GLACIER_LIMIT) return false
    const slope = slopeAt(site.field, x, z, 10)
    // Mapped forest holds on slopes the terrain paints as rock (over 40
    // degrees): the Val Poschiavo sides are forest that steep. Scattered trees
    // outside the polygons keep to gentler ground.
    if (slope > (inside ? TAN_50 : TAN_42)) return false
    if (site.track.near(x, z, TREE_TRACK_CLEARANCE)) return false
    if (site.lakes.contains(x, z, 3)) return false
    if (nearRiver(site, x, z, 1.5)) return false
    if (site.building(x, z)) return false
    if (nearCover(site, x, z, COVER_MARGIN.trees)) return false
    const u = hash01(Math.round(x * 8), Math.round(z * 8), 11)
    const jitter = hash01(Math.round(x * 8), Math.round(z * 8), 12) * 2 - 1
    const species = speciesAt(elevation, u, jitter)
    if (species < 0) return false
    if (hash01(Math.round(x * 8), Math.round(z * 8), 16) < broadleafShare(elevation + jitter * BROADLEAF_JITTER)) {
      const kind = broadleafAt(site, x, z, y, jitter, hash01(Math.round(x * 8), Math.round(z * 8), 17))
      if (kind >= 0) {
        if (vineyardSite(site, x, z) > 0.2) return false
        out.kind = broadleafTreeKind(kind, hash01(Math.round(x * 8), Math.round(z * 8), 13))
        out.scale = 0.7 + hash01(Math.round(x * 8), Math.round(z * 8), 14) * 0.6
        out.y = y - Math.min(slope, 1.2) * 0.6
        return true
      }
    }
    if (vineyardSite(site, x, z) > 0.2) return false
    let variant = Math.min(VARIANTS - 1, Math.floor(hash01(Math.round(x * 8), Math.round(z * 8), 13) * VARIANTS))
    if (species === 2) {
      // Wind-bent pines (`isBentPine`: variant % 4 === 3) grow near the treeline.
      const bent = hash01(Math.round(x * 8), Math.round(z * 8), 15) < 0.1 + 0.7 * smoothstep(2150, 2280, elevation)
      variant = bent ? variant - (variant % 4) + 3 : variant % 4 === 3 ? variant - 1 : variant
    }
    out.kind = species * VARIANTS + variant
    out.scale = 0.7 + hash01(Math.round(x * 8), Math.round(z * 8), 14) * 0.6
    // The model's own sink is 0.3 m. On a slope the downhill side of the
    // trunk would float, so it goes in further.
    out.y = y - Math.min(slope, 1.2) * 0.6
    return true
  },
}

/** Metres above sea level: from the hay meadows by Tirano to the high turf. */
export const MEADOW_LOW = 450
export const MEADOW_HIGH = 2500

/** Ground this close to a shore lake, in metres, is drawn dry (`materials/rock.ts`), so it keeps fewer green tufts. */
const DRY_SHORE = -80

function pathside(site: FoliageSite, x: number, z: number, shore: number): number {
  const track = site.track.nearest(x, z, 16)
  const byTrack = track < 16 ? 1 - smoothstep(8, 16, track) : 0
  const byLake = shore < -3 ? 1 - smoothstep(10, 22, -shore) : 0
  return Math.max(byTrack, byLake)
}

/**
 * In pasture in flower (`inFlowerPasture`) the flower drifts spread over
 * most of the meadow and hold more blooms, as the terrain once painted it.
 */
export const PASTURE_FLOWER_THRESHOLD = 0.34
const PASTURE_FLOWER_RATE = 2.6

/** Built share, over `VILLAGE_FULL_SHARE`, past which the meadow thins out: where the terrain draws paving. */
const VILLAGE_TUFTS = 0.45

export const MEADOW: LayerSpec = {
  name: 'meadow',
  cellSize: 48,
  spacing: 1.7,
  seed: 200,
  evaluate(site, x, z, h, out) {
    const y = site.field.sampleHeight(x, z)
    const elevation = elevationOf(y)
    if (elevation < MEADOW_LOW || elevation > MEADOW_HIGH) return false
    if (site.forest.coverage(x, z) > forestEdge(x, z) - 0.1) return false
    if (site.glacier.coverage(x, z) > 0.05) return false
    // Same 40 m baseline as the terrain's meadow and scree colours.
    if (slopeAt(site.field, x, z, 40) > TAN_30) return false
    if (site.track.near(x, z, SCATTER_TRACK_CLEARANCE)) return false
    if (site.lakes.contains(x, z, 1)) return false
    if (nearRiver(site, x, z, 1.5)) return false
    if (site.building(x, z)) return false
    if (nearCover(site, x, z, COVER_MARGIN.scatter)) return false
    if (site.village && site.village.coverage(x, z) > VILLAGE_TUFTS + h * 0.3) return false
    const patch = smoothNoise(x / 9, z / 9, 21)
    const shore = site.shore?.at(x, z) ? site.shore.distance : -Infinity
    const path = patch > 0.46 ? pathside(site, x, z, shore) : 0
    const pasture = site.noise !== undefined && inFlowerPasture(site.noise, x, z, elevation)
    const threshold = pasture ? PASTURE_FLOWER_THRESHOLD : 0.62 - 0.16 * path
    const flower = patch > threshold && h < (patch - threshold) * (pasture ? PASTURE_FLOWER_RATE : 2.2)
    const i = Math.round(x * 16)
    const j = Math.round(z * 16)
    if (flower) {
      const wet = Math.max(shore > -30 ? smoothstep(-30, -4, shore) : 0, site.rivers?.near(x, z, 10) ? 0.6 : 0)
      // Drifts of one species tens of metres across, a little mixed at their edges.
      const drift = smoothNoise(x / 22 + 3.1, z / 22 - 8.2, 22)
      const u = Math.min(0.999, Math.max(0, (drift - 0.22) / 0.56 + (hash01(i, j, 25) - 0.5) * 0.18))
      const species = flowerAt(elevation, wet, u)
      out.kind = KIND_FLOWER + species + FLOWER_SPECIES.length * (hash01(i, j, 26) < 0.5 ? 0 : 1)
      out.scale = 0.8 + hash01(i, j, 23) * 0.45
    } else {
      if (h > (shore > DRY_SHORE ? 0.35 : 0.75)) return false
      out.kind = Math.floor(hash01(i, j, 27) * TUFT_VARIANTS)
      // Knee high in the hay meadows, shorter on grazed pasture and high turf.
      out.scale = (0.75 + Math.pow(hash01(i, j, 24), 2) * 0.5) * (1 - 0.4 * smoothstep(1900, 2400, elevation))
    }
    out.y = y - 0.05
    return true
  },
}


/**
 * `model + ROCK_MODELS * (yaw + ROCK_YAW_STEPS * (tilt + ROCK_TILT_STEPS * stretch))`,
 * decoded by the foliage shader, so a rock faces down its fall line and the
 * placement seats the exact shape the shader draws.
 */
export const ROCK_YAW_STEPS = 32
export const ROCK_TILT_STEPS = 8
/** One tilt step, in radians: 8 degrees, so the steepest lean is 56 degrees. */
export const ROCK_TILT_STEP = (8 * Math.PI) / 180
export const ROCK_STRETCHES: readonly (readonly [number, number, number])[] = [
  [1, 1, 1],
  [1.2, 0.85, 0.92],
  [0.86, 1.12, 1.1],
  [1.12, 0.95, 1.22],
  // A low slab.
  [1.32, 0.66, 1.08],
  [0.92, 1.3, 0.84],
  [1.24, 1.05, 0.78],
  [0.8, 0.86, 1.32],
]

/** Shore stones and whalebacks use the first, mild stretches: a slab-stretched whaleback would lift off its slope. */
export const MILD_STRETCHES = 4

/**
 * Picks one of `classes` for each point of a square grid, as
 * `(i + step j) mod classes`. Classes fall into `groups` by `class mod
 * groups` (a rock's shape, with its stretch as `class / groups`). The step
 * keeps two points of one group farthest apart, then two of one class.
 */
export class GridClasses {
  readonly step: number
  /** Least distance between two grid points of one group, in grid steps. */
  readonly spacing: number
  /** Least distance between two grid points of one class, in grid steps. */
  readonly copySpacing: number

  constructor(readonly classes: number, readonly groups = classes) {
    const least = (step: number, period: number) => {
      let out = GRID_SEARCH
      for (let dj = -GRID_SEARCH; dj <= GRID_SEARCH; dj++) {
        for (let di = -GRID_SEARCH; di <= GRID_SEARCH; di++) {
          if ((di || dj) && (((di + step * dj) % period) + period) % period === 0) out = Math.min(out, Math.hypot(di, dj))
        }
      }
      return out
    }
    let best = { step: 1, spacing: 0, copySpacing: 0 }
    for (let step = 1; step < Math.max(2, classes); step++) {
      const spacing = least(step, groups)
      if (spacing < best.spacing) continue
      const copySpacing = least(step, classes)
      if (spacing > best.spacing || copySpacing > best.copySpacing) best = { step, spacing, copySpacing }
    }
    this.step = best.step
    this.spacing = best.spacing
    this.copySpacing = best.copySpacing
  }

  of(i: number, j: number): number {
    return (((i + this.step * j) % this.classes) + this.classes) % this.classes
  }
}

/** Grid steps searched each way for the nearest point of a class. */
const GRID_SEARCH = 16

export interface RockPose {
  model: number
  yaw: number
  tilt: number
  stretch: number
}

export function rockKind(model: number, yawStep: number, tiltStep: number, stretch: number): number {
  return model + ROCK_MODELS * (yawStep + ROCK_YAW_STEPS * (tiltStep + ROCK_TILT_STEPS * stretch))
}

export function decodeRockKind(kind: number, out: RockPose): RockPose {
  out.model = kind % ROCK_MODELS
  let rest = Math.floor(kind / ROCK_MODELS)
  out.yaw = ((rest % ROCK_YAW_STEPS) / ROCK_YAW_STEPS) * Math.PI * 2
  rest = Math.floor(rest / ROCK_YAW_STEPS)
  out.tilt = (rest % ROCK_TILT_STEPS) * ROCK_TILT_STEP
  out.stretch = Math.floor(rest / ROCK_TILT_STEPS)
  return out
}

/** Yaw step that turns a rock's +z down a slope whose uphill gradient is (sx, sz). */
export function fallStep(sx: number, sz: number): number {
  return Math.round((Math.atan2(-sx, -sz) / (Math.PI * 2)) * ROCK_YAW_STEPS + ROCK_YAW_STEPS) % ROCK_YAW_STEPS
}

export function rockRadius(model: number, scale: number, stretch: number): number {
  const shape = rockShapes()[model]!
  const s = ROCK_STRETCHES[stretch]!
  return Math.hypot(shape.halfX * s[0], shape.halfZ * s[2]) * scale
}

export function rockHeight(model: number, scale: number, stretch: number): number {
  return rockShapes()[model]!.height * ROCK_STRETCHES[stretch]![1] * scale
}

/** Grid steps across a footprint, each way. 6 by 6 is 49 height samples. */
const SEAT_STEPS = 6

/**
 * Where a rock's base plane may sit, in world Y at its origin: `low` is the
 * most the base can rise with no corner in the air, and `high - low` is how
 * deep the uphill side is buried.
 */
export function rockSeat(field: Heightfield, x: number, z: number, scale: number, pose: RockPose, steps: number, out: { low: number; high: number }): void {
  const shape = rockShapes()[pose.model]!
  const s = ROCK_STRETCHES[pose.stretch]!
  const hx = shape.halfX * s[0] * scale
  const hz = shape.halfZ * s[2] * scale
  const c = Math.cos(pose.yaw)
  const sn = Math.sin(pose.yaw)
  const ct = Math.cos(pose.tilt)
  const st = Math.sin(pose.tilt)
  let low = Infinity
  let high = -Infinity
  for (let b = 0; b <= steps; b++) {
    const v = (b / steps * 2 - 1) * hz
    // Tipped by the tilt, a base point v along +z sits v cos t out and v sin t down.
    const w = v * ct
    const drop = v * st
    for (let a = 0; a <= steps; a++) {
      const u = (a / steps * 2 - 1) * hx
      const ground = field.sampleHeight(x + c * u + sn * w, z - sn * u + c * w) + drop
      if (ground < low) low = ground
      if (ground > high) high = ground
    }
  }
  out.low = low
  out.high = high
}

/** Extra sink under the lowest footprint point, as a share of the height, so no edge shows daylight between terrain facets. */
const ROCK_SINK = 0.06
/** Metres every rock sinks past `ROCK_SINK`. */
export const ROCK_EXTRA_SINK = 0.03
/** How deep the uphill side of a boulder may go, as a share of its height; deeper it would read as a bump. */
export const BOULDER_MAX_BURIAL = 0.55

/** Boulders keep this far plus their footprint from the track centreline, in metres. */
export const BOULDER_TRACK_CLEARANCE = 6
/** Rocks keep this far plus their footprint from a lake shore or a river centre line. */
export const ROCK_WATER_CLEARANCE = 3
export const ROCK_RIVER_CLEARANCE = 6

const seat = { low: 0, high: 0 }
const pose: RockPose = { model: 0, yaw: 0, tilt: 0, stretch: 0 }

/**
 * Writes `out` and returns true when the rock stands.
 * @param inRockyLake True for the shore rocks.
 * @param sink Extra depth under the lowest footprint point, as a share of the height.
 * @param seatSteps Height samples across the footprint each way, less one.
 */
export function placeRock(site: FoliageSite, x: number, z: number, model: number, yawStep: number, tiltStep: number, stretch: number,
  scale: number, trackClearance: number, maxBurial: number, out: Placement, inRockyLake = false, sink = 0, seatSteps = SEAT_STEPS): boolean {
  const radius = rockRadius(model, scale, stretch)
  if (site.track.near(x, z, trackClearance + radius)) return false
  if (site.lakes.contains(x, z, ROCK_WATER_CLEARANCE + radius, inRockyLake)) return false
  if (site.rivers?.near(x, z, Math.min(ROCK_RIVER_CLEARANCE + radius, 60))) return false
  if (site.building(x, z) || site.building(x + radius, z) || site.building(x - radius, z) || site.building(x, z + radius) || site.building(x, z - radius)) {
    return false
  }
  if (nearCover(site, x, z, radius + COVER_MARGIN.rocks)) return false
  pose.model = model
  pose.yaw = (yawStep / ROCK_YAW_STEPS) * Math.PI * 2
  pose.tilt = tiltStep * ROCK_TILT_STEP
  pose.stretch = stretch
  rockSeat(site.field, x, z, scale, pose, seatSteps, seat)
  const height = rockHeight(model, scale, stretch)
  const y = seat.low - (ROCK_SINK + sink) * height - ROCK_EXTRA_SINK
  if (seat.high - y > maxBurial * height) return false
  out.kind = rockKind(model, yawStep, tiltStep, stretch)
  out.scale = scale
  out.y = y
  return true
}

const shapeOut = { sx: 0, sz: 0, slope: 0, convex: 0 }
export function terrainShape(field: Heightfield, x: number, z: number, y: number, reach: number): typeof shapeOut {
  const e = field.sampleHeight(x + reach, z)
  const w = field.sampleHeight(x - reach, z)
  const s = field.sampleHeight(x, z + reach)
  const n = field.sampleHeight(x, z - reach)
  shapeOut.sx = (e - w) / (2 * reach)
  shapeOut.sz = (s - n) / (2 * reach)
  shapeOut.slope = Math.hypot(shapeOut.sx, shapeOut.sz)
  // Positive on a ridge or knoll, negative in a gully or hollow, in metres.
  shapeOut.convex = y - (e + w + s + n) / 4
  return shapeOut
}

/** 0 to 1: how much cliff stands 20 to 60 m uphill of (x, z), where scree gathers. */
export function cliffAbove(field: Heightfield, x: number, z: number, sx: number, sz: number, slope: number): number {
  if (slope < 0.05) return 0
  const ux = sx / slope
  const uz = sz / slope
  let steep = 0
  for (const d of [22, 42, 62]) {
    const px = x + ux * d
    const pz = z + uz * d
    const rise = (field.sampleHeight(px + ux * 8, pz + uz * 8) - field.sampleHeight(px - ux * 8, pz - uz * 8)) / 16
    steep = Math.max(steep, rise)
  }
  return smoothstep(TAN_42, TAN_55, steep)
}

/** Steepness, as a tangent, 30 to 50 m uphill of (x, z). */
export function uphillSlope(field: Heightfield, x: number, z: number, sx: number, sz: number, slope: number): number {
  if (slope < 0.02) return slope
  const px = x + (sx / slope) * 40
  const pz = z + (sz / slope) * 40
  return terrainShape(field, px, pz, field.sampleHeight(px, pz), 10).slope
}

export function smoothstep(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

const TAN_12 = Math.tan((12 * Math.PI) / 180)
const TAN_25 = Math.tan((25 * Math.PI) / 180)

/** Lowest boulder, metres above sea level, along streams and under scree, and in open meadow. */
export const BOULDER_LOW = 1500
export const BOULDER_OPEN_LOW = 1850
/** Across of a boulder model at scale 1, in metres, so a size in metres becomes a scale. */
const BOULDER_UNIT = 1.6
const BOULDER_SPACING = 8
const BOULDER_CELL = 128
/** The boulder grid step, which `generateCell` rounds the spacing to. */
export const BOULDERS_STEP = BOULDER_CELL / Math.round(BOULDER_CELL / BOULDER_SPACING)
/** Boulders lie this far from a stream's line, in metres, past the rock clearance: its bed and banks. */
export const STREAM_BED_REACH = 22
/** Most extra depth a boulder sinks by, as a share of its height. */
const BOULDER_SINK = 0.35
/**
 * A boulder's model and stretch by grid point, so two of one shape lie
 * `spacing` grid steps apart at the least, and two of one shape and stretch
 * `copySpacing`, less the jitter inside the grid cells.
 */
export const BOULDER_SHAPES = new GridClasses(BOULDER_MODELS * ROCK_STRETCHES.length, BOULDER_MODELS)

const boulderCover: LandCoverSample = { rock: 0, loose: 0, moraine: 0, dry: 0 }

/**
 * Boulders only where loose rock comes to rest: the foot of scree fans under
 * cliffs, stream beds and banks, and a few in open alpine meadow. Slopes,
 * crests and bare rock carry none; the terrain draws that rock itself.
 */
export const BOULDERS: LayerSpec = {
  name: 'boulders',
  cellSize: BOULDER_CELL,
  spacing: BOULDER_SPACING,
  seed: 300,
  evaluate(site, x, z, h, out) {
    const field = site.field
    const y = field.sampleHeight(x, z)
    const elevation = elevationOf(y)
    if (elevation < BOULDER_LOW) return false
    if (site.glacier.coverage(x, z) > GLACIER_LIMIT) return false
    if (site.forest.coverage(x, z) > 0.55) return false
    const t = terrainShape(field, x, z, y, 24)
    if (t.slope > TAN_30 || t.convex > 2) return false
    const jitter = hash3(Math.round(field.pixelX(x)), Math.round(field.pixelZ(z)), 3) - 0.5
    const cls = slopeClass(field, x, z, jitter)
    if (cls === GROUND_ROCK) return false
    const cover = site.landCover?.sample(x, z, boulderCover)
    if (cover && cover.rock > 0.45) return false
    // Only ground the terrain draws as loose stone counts, not a thin share of it.
    const loose = Math.max(smoothstep(0.2, 0.6, cover?.loose ?? 0), cls === GROUND_SCREE ? 0.5 : 0)
    const cliff = cliffAbove(field, x, z, t.sx, t.sz, t.slope)
    // Where a fan eases out under steeper ground its biggest blocks come to rest.
    const easing = smoothstep(0.04, 0.25, uphillSlope(field, x, z, t.sx, t.sz, t.slope) - t.slope)
    const fanFoot = Math.max(0.8 * cliff, loose * (0.5 + 0.5 * easing))
    const stream = t.slope < TAN_25 && nearRiver(site, x, z, STREAM_BED_REACH) ? 1 : 0
    const meadow = cls === GROUND_MEADOW && elevation > BOULDER_OPEN_LOW && t.slope < TAN_25 ? 1 : 0
    const cluster = smoothNoise(x / 70 + 1.7, z / 70 - 3.3, 31)
    const score = (1.2 * fanFoot + 0.45 * stream + 0.05 * meadow) * (0.25 + 1.5 * cluster * cluster)
    if (h > score * 0.6) return false
    const i = Math.round(x * 8)
    const j = Math.round(z * 8)
    const u = hash01(i, j, 33)
    const size = fanFoot > 0.4 ? 0.6 + Math.pow(u, 2) * 3.9 : stream ? 0.5 + Math.pow(u, 1.8) * 2 : 0.8 + Math.pow(u, 1.6) * 2.7
    const gi = Math.floor((x + field.half) / BOULDERS_STEP)
    const gj = Math.floor((z + field.half) / BOULDERS_STEP)
    const shape = BOULDER_SHAPES.of(gi, gj)
    const model = shape % BOULDER_MODELS
    const stretch = Math.floor(shape / BOULDER_MODELS)
    let yawStep = Math.floor(hash01(i, j, 35) * ROCK_YAW_STEPS)
    let tiltStep = hash01(i, j, 36) < 0.35 ? 1 : 0
    if (t.slope > TAN_12) {
      // Tipped down the slope, each turned its own way within a quarter turn.
      yawStep = (fallStep(t.sx, t.sz) + Math.floor(hash01(i, j, 35) * 17) - 8 + ROCK_YAW_STEPS) % ROCK_YAW_STEPS
      tiltStep = Math.min(ROCK_TILT_STEPS - 1, tiltStep + Math.round((Math.atan(t.slope) * (0.4 + 0.5 * hash01(i, j, 36))) / ROCK_TILT_STEP))
    }
    const scale = size / BOULDER_UNIT
    const sink = Math.pow(hash01(i, j, 37), 1.5) * BOULDER_SINK
    if (placeRock(site, x, z, model, yawStep, tiltStep, stretch, scale, BOULDER_TRACK_CLEARANCE, BOULDER_MAX_BURIAL, out, false, sink)) return true
    // A low, wide shape buries its uphill side unless it lies with the slope.
    const withSlope = Math.min(ROCK_TILT_STEPS - 1, Math.round(Math.atan(t.slope) / ROCK_TILT_STEP))
    return withSlope !== tiltStep && t.slope > TAN_12 &&
      placeRock(site, x, z, model, fallStep(t.sx, t.sz), withSlope, stretch, scale, BOULDER_TRACK_CLEARANCE, BOULDER_MAX_BURIAL, out)
  },
}

/** Shrub band, metres above sea level. */
export const SHRUB_LOW = 1750
export const SHRUB_HIGH = 2600
export const SHRUB_TRACK_CLEARANCE = 5

/** `variant % 5` picks the kind in `SHRUB_KINDS`: green alder, mountain pine, juniper, alpine rose or dwarf willow. */
export const SHRUBS: LayerSpec = {
  name: 'shrubs',
  cellSize: 128,
  spacing: 5,
  seed: 500,
  evaluate(site, x, z, h, out) {
    const field = site.field
    const y = field.sampleHeight(x, z)
    const elevation = elevationOf(y)
    if (elevation < SHRUB_LOW || elevation > SHRUB_HIGH) return false
    const band = smoothstep(SHRUB_LOW, 2050, elevation) * (1 - smoothstep(2450, SHRUB_HIGH, elevation))
    const patch = smoothNoise(x / 45 + 7.1, z / 45 - 2.3, 41)
    let score = band * smoothstep(0.4, 0.75, patch)
    let lakeside = 0
    const shore = site.shore
    if (shore?.at(x, z) && shore.distance < -6 && shore.distance > -70) {
      lakeside = smoothstep(0.5, 0.7, smoothNoise(x / 16 + 2.3, z / 16 - 7.7, 64)) * 0.85
      score = Math.max(score, lakeside)
    }
    if (h > score) return false
    if (site.forest.coverage(x, z) > forestEdge(x, z) + 0.15) return false
    if (site.glacier.coverage(x, z) > 0.05) return false
    const t = terrainShape(field, x, z, y, 12)
    if (t.slope > TAN_42) return false
    const cls = slopeClass(field, x, z, 0)
    score *= cls === GROUND_ROCK ? 0.15 : cls === GROUND_SCREE ? 0.4 : 1
    if (h > score) return false
    if (site.track.near(x, z, SHRUB_TRACK_CLEARANCE)) return false
    if (site.lakes.contains(x, z, 2)) return false
    if (nearRiver(site, x, z, 3)) return false
    if (site.building(x, z)) return false
    if (nearCover(site, x, z, COVER_MARGIN.shrubs)) return false
    // North is -z, so a slope whose uphill gradient points +z faces north.
    const north = t.slope > 0.1 ? t.sz / t.slope : 0
    const gully = smoothstep(0.5, 3, -t.convex)
    const knoll = smoothstep(0.5, 3, t.convex)
    const high = smoothstep(2250, 2450, elevation)
    const wet = site.rivers?.near(x, z, 20) ? 1 : 0
    // Green alder in snowy gullies and on north slopes; alpine rose on north
    // slopes by the forest's upper edge; juniper on sunny knolls and high up;
    // dwarf willow on wet ground; mountain pine everywhere between.
    const weights = [
      Math.max(0, 0.35 + 0.9 * gully + 0.5 * north - 0.4 * high),
      0.4,
      Math.max(0, 0.25 + 0.6 * -north + 0.6 * knoll + 0.5 * high),
      Math.max(0, 0.25 + 0.8 * north + 0.3 * gully) * smoothstep(1650, 1850, elevation) * (1 - smoothstep(2350, 2500, elevation)),
      0.06 + 1.1 * wet + 0.3 * gully,
    ]
    const i = Math.round(x * 8)
    const j = Math.round(z * 8)
    let u = hash01(i, j, 42) * weights.reduce((a, b) => a + b, 0)
    let kind = 0
    while (kind < weights.length - 1 && u >= weights[kind]!) u -= weights[kind++]!
    if (lakeside > 0) {
      const l = hash01(i, j, 45)
      if (l < 0.6) kind = 2
      else if (l < 0.85) kind = 4
    }
    out.kind = kind + SHRUB_KINDS.length * Math.floor(hash01(i, j, 43) * (SHRUB_VARIANTS / SHRUB_KINDS.length))
    out.scale = (0.7 + hash01(i, j, 44) * 0.6) * (lakeside > 0 ? 0.7 : 1)
    out.y = y - Math.min(t.slope, 1) * 0.3 - 0.05
    return true
  },
}

export interface CellData {
  /** x, y, z and `packRankScale` per instance. */
  instances: Float32Array
  /** Layer-specific kind per instance. Rocks carry their pose in it, up to 47,104. */
  kinds: Uint16Array
  count: number
  /** Lowest and highest instance base, in world Y, for the cell's bounding box. */
  minY: number
  maxY: number
}

/** Reused between calls, so generating a cell allocates only its result. */
const scratch = { instances: new Float32Array(4 * 8192), kinds: new Uint16Array(8192) }
const placement: Placement = { kind: 0, y: 0, scale: 1 }

/** @param level Share of candidates kept, by rank, in (0, 1]. */
export function generateCell(spec: LayerSpec, site: FoliageSite, cx: number, cz: number, level: number): CellData {
  const half = site.field.half
  const per = Math.round(spec.cellSize / spec.spacing)
  const step = spec.cellSize / per
  const x0 = cx * spec.cellSize - half
  const z0 = cz * spec.cellSize - half
  const gi0 = cx * per
  const gj0 = cz * per
  let count = 0
  let minY = Infinity
  let maxY = -Infinity
  const out = scratch
  for (let b = 0; b < per; b++) {
    for (let a = 0; a < per; a++) {
      const gi = gi0 + a
      const gj = gj0 + b
      const rank = hash01(gi, gj, spec.seed)
      if (rank >= level) continue
      // Jitter over 80 % of the grid cell: neighbours stay at least a fifth
      // of a spacing apart, which is what keeps the pattern even.
      const x = x0 + (a + 0.1 + hash01(gi, gj, spec.seed + 1) * 0.8) * step
      const z = z0 + (b + 0.1 + hash01(gi, gj, spec.seed + 2) * 0.8) * step
      if (x <= -half || z <= -half || x >= half || z >= half) continue
      if (!spec.evaluate(site, x, z, hash01(gi, gj, spec.seed + 3), placement)) continue
      if (count * 4 >= out.instances.length) break
      const o = count * 4
      out.instances[o] = x
      out.instances[o + 1] = placement.y
      out.instances[o + 2] = z
      out.instances[o + 3] = packRankScale(rank, placement.scale)
      out.kinds[count] = placement.kind
      if (placement.y < minY) minY = placement.y
      if (placement.y > maxY) maxY = placement.y
      count++
    }
  }
  return {
    instances: out.instances.slice(0, count * 4),
    kinds: out.kinds.slice(0, count),
    count,
    minY,
    maxY,
  }
}

export function createSite(
  field: Heightfield,
  forest: Mask,
  glacier: Mask,
  lakes: Packed<PolygonHeader>,
  line: TrackLine,
  building: (x: number, z: number) => boolean,
  rivers?: Packed<PolygonHeader> | null,
  atlas?: DepthAtlas,
  village?: Mask,
  ribbons?: RiverRibbon[],
): FoliageSite {
  return {
    field,
    forest,
    glacier,
    lakes: new LakeIndex(lakes, field),
    track: new TrackIndex(line, field.half),
    rivers: rivers ? new RiverIndex(rivers, field.half, field) : undefined,
    streams: ribbons ? new SlimStreams(ribbons) : undefined,
    ribbonWater: ribbons ? new RibbonWater(ribbons) : undefined,
    shore: atlas ? new ShoreIndex(atlas, lakes.header.names) : undefined,
    building,
    village,
  }
}
