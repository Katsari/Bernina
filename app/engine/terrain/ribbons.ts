/**
 * Keeps the drawn ground under the roads, streets and track ballast, which
 * are ribbons laid over it. Points on each ribbon carry the height the ground
 * there must stay under; the heightfield is lowered to them after the railway
 * and road corridors, and each coarser chunk level is lowered to them again,
 * because a coarse facet cuts across the benches the full level carves.
 * No three.js.
 */
import type { RoadNetwork } from '../roads/network'
import { ROAD_FLAG } from '../roads/network'
import type { Stretch } from '../buildings/streets'
import { BALLAST_FOOT_V, BALLAST_SLOPE_RUN, BALLAST_TOP_V, BED_HALF } from '../track/ballast'
import type { TrackLine } from '../track/line'
import { splitsOnMain, TILES, triangleAt, type Heightfield } from './heightfield'

/** Ground stays this far under a ribbon at its points, in metres. */
export const RIBBON_CLEAR = 0.05
/** More on the coarse levels, drawn from 1.2 km out where 0.2 m is a fifth of a pixel, so a facet crease between points stays under too. */
const LEVEL_CLEAR = 0.2
/** A road's verge falls this far from the asphalt edge to the shoulder edge (`systems/roads/meshes.ts`). */
const VERGE_DROP = 0.03
/** Points on the ballast's sloped sides reach this far past its top: the lower slope is buried in the bed on purpose. */
export const SLOPE_REACH = 0.4
const LOWER_PASSES = 6

/** Point spacing along each ribbon, and whether to sample across it finely, for the full level; coarsely for the others. */
export interface RibbonDensity {
  along: number
  fine: boolean
}

export const FULL_DENSITY: RibbonDensity = { along: 1, fine: true }
export const LEVEL_DENSITY: RibbonDensity = { along: 2, fine: false }

/** x, z and ribbon height per point, in world metres. A NaN height means a ribbon draped on the ground: the ground there may not rise. */
export type RibbonPoints = Float32Array

class PointList {
  private data = new Float32Array(3 * 1024)
  count = 0
  push(x: number, z: number, y: number): void {
    if (this.count * 3 + 3 > this.data.length) {
      const grown = new Float32Array(this.data.length * 2)
      grown.set(this.data)
      this.data = grown
    }
    this.data[this.count * 3] = x
    this.data[this.count * 3 + 1] = z
    this.data[this.count * 3 + 2] = y
    this.count++
  }
  done(): RibbonPoints {
    return this.data.slice(0, this.count * 3)
  }
}

/** Road decks on the ground, bridges and tunnels left out; `y` is the deck's own surface. */
export function roadRibbonPoints(network: RoadNetwork, density: RibbonDensity): RibbonPoints {
  const out = new PointList()
  for (const piece of network.pieces) {
    for (let i = 0; i + 1 < piece.n; i++) {
      if (piece.flags[i]! & (ROAD_FLAG.bridge | ROAD_FLAG.tunnel | ROAD_FLAG.passage)) continue
      const j = i + 1
      const length = Math.hypot(piece.x[j]! - piece.x[i]!, piece.z[j]! - piece.z[i]!)
      const steps = Math.max(1, Math.ceil(length / density.along))
      // The segment's far end too: the last metre before a tunnel mouth or a bridge is often the steepest.
      for (let s = 0; s <= steps; s++) {
        const t = s / steps
        const at = (a: Float32Array) => a[i]! + (a[j]! - a[i]!) * t
        const h = at(piece.half)
        const e = h + at(piece.shoulder)
        const x = at(piece.x)
        const z = at(piece.z)
        const y = at(piece.y)
        const nx = at(piece.tz)
        const nz = -at(piece.tx)
        const offsets = density.fine ? [-e, -h, -h / 2, 0, h / 2, h, e] : [-e, 0, e]
        for (const o of offsets) {
          const drop = Math.abs(o) <= h ? 0 : (VERGE_DROP * (Math.abs(o) - h)) / Math.max(e - h, 1e-3)
          out.push(x + nx * o, z + nz * o, y - drop)
        }
      }
    }
  }
  return out.done()
}

/**
 * The ballast of the open track, widened under the passing loops.
 *
 * @param sideAt Metres to the right of the loop track at a chainage, 0 where there is none (`track/loops.ts`).
 */
export function trackRibbonPoints(line: TrackLine, sideAt: (chainage: number) => number, density: RibbonDensity): RibbonPoints {
  const out = new PointList()
  const p = line.points
  for (let k = 0; k + 1 < line.chainages.length; k++) {
    if (line.kinds[k] !== 0 || line.kinds[k + 1] !== 0) continue
    const length = Math.hypot(p[k * 3 + 3]! - p[k * 3]!, p[k * 3 + 5]! - p[k * 3 + 2]!)
    if (length < 1e-6) continue
    const rx = -(p[k * 3 + 5]! - p[k * 3 + 2]!) / length
    const rz = (p[k * 3 + 3]! - p[k * 3]!) / length
    const steps = Math.max(1, Math.ceil(length / density.along))
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      const x = p[k * 3]! + (p[k * 3 + 3]! - p[k * 3]!) * t
      const y = p[k * 3 + 1]! + (p[k * 3 + 4]! - p[k * 3 + 1]!) * t
      const z = p[k * 3 + 2]! + (p[k * 3 + 5]! - p[k * 3 + 2]!) * t
      const side = sideAt(line.chainages[k]! + (line.chainages[k + 1]! - line.chainages[k]!) * t)
      const left = -BED_HALF + Math.min(side, 0)
      const right = BED_HALF + Math.max(side, 0)
      const top = y + BALLAST_TOP_V
      const put = (o: number, v: number) => out.push(x + rx * o, z + rz * o, v)
      if (density.fine) {
        const across = Math.max(2, Math.ceil((right - left) / 0.6))
        for (let a = 0; a <= across; a++) put(left + ((right - left) * a) / across, top)
      } else {
        for (let a = 0; a <= 4; a++) put(left + ((right - left) * a) / 4, top)
      }
      const fall = (BALLAST_TOP_V - BALLAST_FOOT_V) * (SLOPE_REACH / BALLAST_SLOPE_RUN)
      put(left - SLOPE_REACH, top - fall)
      put(right + SLOPE_REACH, top - fall)
    }
  }
  return out.done()
}

/** Metres between a street's vertices along it, at most (`buildings/streets.ts`). */
const STREET_STEP = 2.5
/** Street points for the coarse levels, metres apart. */
export const STREET_POINT_STEP = 2.5

/** Streets draped on the ground: their edges and centre about every `along` metres, heights NaN. */
export function streetRibbonPoints(stretches: readonly Stretch[], along: number): RibbonPoints {
  const out = new PointList()
  for (const s of stretches) {
    if (s.bridge) continue
    const count = s.half.length
    for (let k = 0; k < count; k++) {
      if (k > 0 && k + 1 < count && k % Math.max(1, Math.round(along / STREET_STEP)) !== 0) continue
      const lx = s.left[k * 2]!
      const lz = s.left[k * 2 + 1]!
      const rx = s.right[k * 2]!
      const rz = s.right[k * 2 + 1]!
      out.push(lx, lz, NaN)
      out.push((lx + rx) / 2, (lz + rz) / 2, NaN)
      out.push(rx, rz, NaN)
    }
  }
  return out.done()
}

/** Ribbon points split by heightmap tile, each in every tile that holds a corner of its quad. */
export interface RibbonFit {
  tiles: RibbonPoints[]
}

/** Needs only the grid geometry of `field`, not the heights. */
export function planRibbonFit(field: Heightfield, sets: readonly RibbonPoints[]): RibbonFit {
  const grid = field.size / TILES.size
  const lists = Array.from({ length: grid * grid }, () => new PointList())
  const last = field.size - 1
  for (const points of sets) {
    for (let n = 0; n < points.length; n += 3) {
      const x = points[n]!
      const z = points[n + 1]!
      const y = points[n + 2]!
      const i = Math.min(Math.max(Math.floor(field.pixelX(x)), 0), last - 1)
      const j = Math.min(Math.max(Math.floor(field.pixelZ(z)), 0), last - 1)
      const c0 = Math.floor(i / TILES.size)
      const c1 = Math.floor((i + 1) / TILES.size)
      const r0 = Math.floor(j / TILES.size)
      const r1 = Math.floor((j + 1) / TILES.size)
      lists[r0 * grid + c0]!.push(x, z, y)
      if (c1 !== c0) lists[r0 * grid + c1]!.push(x, z, y)
      if (r1 !== r0) {
        lists[r1 * grid + c0]!.push(x, z, y)
        if (c1 !== c0) lists[r1 * grid + c1]!.push(x, z, y)
      }
    }
  }
  return { tiles: lists.map((list) => list.done()) }
}

const corners = [0, 0, 0]
const weights = [0, 0, 0]

/** Call after the railway and road corridors shape a tile, on the estimate and on real data. */
export function applyRibbonFitTile(field: Heightfield, fit: RibbonFit, tile: number): void {
  const points = fit.tiles[tile]
  if (!points || points.length === 0) return
  const heights = field.heights
  const size = field.size
  for (let pass = 0; pass < LOWER_PASSES; pass++) {
    let moved = false
    for (let n = 0; n < points.length; n += 3) {
      const limit = points[n + 2]! - RIBBON_CLEAR
      if (Number.isNaN(limit)) continue
      const miss = triangleAt(field, points[n]!, points[n + 1]!, corners, weights) - limit
      if (miss <= 1e-3) continue
      const norm = weights[0]! * weights[0]! + weights[1]! * weights[1]! + weights[2]! * weights[2]!
      for (let c = 0; c < 3; c++) heights[corners[c]!]! -= (miss * weights[c]!) / norm
      const q = Math.min(corners[0]!, corners[1]!, corners[2]!)
      const qi = q % size
      const qj = (q - qi) / size
      field.refreshDiagonals(Math.max(qi - 1, 0), Math.max(qj - 1, 0), Math.min(qi + 1, size - 2), Math.min(qj + 1, size - 2))
      moved = true
    }
    if (!moved) break
  }
}

/** Ribbon points bucketed by chunk, for the coarse chunk levels. */
export class RibbonIndex {
  private readonly cells = new Map<number, PointList>()
  private readonly frozen = new Map<number, RibbonPoints>()

  /** @param cellPixels Heightmap pixels per chunk side. */
  constructor(
    private readonly field: Heightfield,
    private readonly cellPixels: number,
  ) {}

  /**
   * @param coarsest The coarsest level, in pixels per quad, the points keep
   *   under them: a ribbon drawn only near the camera never meets the far levels.
   */
  add(points: RibbonPoints, coarsest: number): void {
    const grid = this.field.size / this.cellPixels
    const changed = new Set<number>()
    for (let n = 0; n < points.length; n += 3) {
      const cx = Math.floor(this.field.pixelX(points[n]!) / this.cellPixels)
      const cy = Math.floor(this.field.pixelZ(points[n + 1]!) / this.cellPixels)
      if (cx < 0 || cy < 0 || cx >= grid || cy >= grid) continue
      const key = (cy * grid + cx) * 16 + coarsest
      let list = this.cells.get(key)
      if (!list) this.cells.set(key, (list = new PointList()))
      list.push(points[n]!, points[n + 1]!, points[n + 2]!)
      changed.add(key)
    }
    for (const key of changed) this.frozen.delete(key)
  }

  /** Every point of the chunks that overlap the world rectangle, each once. */
  inRect(x0: number, z0: number, x1: number, z1: number, visit: (points: RibbonPoints) => void): void {
    const grid = this.field.size / this.cellPixels
    const c0 = Math.max(0, Math.floor(this.field.pixelX(x0) / this.cellPixels))
    const r0 = Math.max(0, Math.floor(this.field.pixelZ(z0) / this.cellPixels))
    const c1 = Math.min(grid - 1, Math.floor(this.field.pixelX(x1) / this.cellPixels))
    const r1 = Math.min(grid - 1, Math.floor(this.field.pixelZ(z1) / this.cellPixels))
    for (let y = r0; y <= r1; y++) {
      for (let x = c0; x <= c1; x++) {
        for (const coarsest of FITTED_STEPS) {
          const key = (y * grid + x) * 16 + coarsest
          let points = this.frozen.get(key)
          if (!points) {
            const list = this.cells.get(key)
            if (!list) continue
            points = list.done()
            this.frozen.set(key, points)
          }
          visit(points)
        }
      }
    }
  }

  /** Points in chunk (cx, cy) and the eight round it that keep the level at `step` under them. */
  near(cx: number, cy: number, step: number, visit: (points: RibbonPoints) => void): void {
    const grid = this.field.size / this.cellPixels
    for (let y = cy - 1; y <= cy + 1; y++) {
      for (let x = cx - 1; x <= cx + 1; x++) {
        if (x < 0 || y < 0 || x >= grid || y >= grid) continue
        for (const coarsest of FITTED_STEPS) {
          if (coarsest < step) continue
          const key = (y * grid + x) * 16 + coarsest
          let points = this.frozen.get(key)
          if (!points) {
            const list = this.cells.get(key)
            if (!list) continue
            points = list.done()
            this.frozen.set(key, points)
          }
          visit(points)
        }
      }
    }
  }
}

/** Chunk levels, in pixels per quad, lowered under the ribbons: roads are drawn to 6 km, and the eighth level starts past 11 km. */
export const FITTED_STEPS: readonly number[] = [2, 4]
/** Streets are drawn to 1.4 km and the quarter level starts past 3.5 km, so streets keep only the half level under them. */
export const STREET_COARSEST = 2
export const ROAD_COARSEST = 4

/** Coarse quads round a chunk whose points also lower it, so neighbours agree on their shared edge. */
const LEVEL_RING = 2

/**
 * The heights of one chunk drawn at `step` pixels per quad, lowered until
 * every ribbon point near it lies over the facets. A draped point (NaN) keeps
 * the facets under the full level's ground there.
 *
 * @returns (256 / step + 1) squared heights, row by row, row 0 north.
 */
export function levelHeights(field: Heightfield, ribbons: RibbonIndex | null, cx: number, cy: number, step: number, chunkPixels: number): Float32Array {
  const quads = chunkPixels / step
  const side = quads + 1
  const wide = side + 2 * LEVEL_RING
  const last = field.size - 1
  const i0 = cx * chunkPixels - LEVEL_RING * step
  const j0 = cy * chunkPixels - LEVEL_RING * step
  const pixel = (k: number, origin: number) => Math.min(Math.max(origin + k * step, 0), last)
  const grid = new Float32Array(wide * wide)
  for (let l = 0; l < wide; l++) for (let k = 0; k < wide; k++) grid[l * wide + k] = field.at(pixel(k, i0), pixel(l, j0))
  if (ribbons) {
    const x0 = i0
    const x1 = i0 + (wide - 1) * step
    const z0 = j0
    const z1 = j0 + (wide - 1) * step
    // The points in reach, with their limits, gathered once: lowering never
    // lifts a facet, so later passes only need these.
    const local = new PointList()
    ribbons.near(cx, cy, step, (points) => {
      for (let n = 0; n < points.length; n += 3) {
        const x = points[n]!
        const z = points[n + 1]!
        const px = Math.min(Math.max(field.pixelX(x), 0), last)
        const pz = Math.min(Math.max(field.pixelZ(z), 0), last)
        if (px < x0 || pz < z0 || px >= x1 || pz >= z1) continue
        const y = points[n + 2]!
        local.push(px, pz, (Number.isNaN(y) ? field.sampleHeight(x, z) : y) - LEVEL_CLEAR)
      }
    })
    const points = local.done()
    for (let pass = 0; pass < LOWER_PASSES; pass++) {
      let moved = false
      for (let n = 0; n < points.length; n += 3) {
        const px = points[n]!
        const pz = points[n + 1]!
        const limit = points[n + 2]!
        const k = Math.floor((px - x0) / step)
        const l = Math.floor((pz - z0) / step)
        const a = l * wide + k
        const ia = pixel(k, i0)
        const ja = pixel(l, j0)
        const ib = pixel(k + 1, i0)
        const jb = pixel(l + 1, j0)
        if (ib === ia || jb === ja) continue
        const fx = (px - ia) / (ib - ia)
        const fz = (pz - ja) / (jb - ja)
        const ha = grid[a]!
        const hb = grid[a + 1]!
        const hc = grid[a + wide]!
        const hd = grid[a + wide + 1]!
        // Corner offsets from `a` and weights of the triangle under the point.
        let o0: number, o1: number, o2: number, w0: number, w1: number, w2: number
        if (splitsOnMain(ia, ja, ha, hb, hc, hd)) {
          o0 = 0
          o2 = wide + 1
          if (fx >= fz) {
            o1 = 1
            w0 = 1 - fx
            w1 = fx - fz
          } else {
            o1 = wide
            w0 = 1 - fz
            w1 = fz - fx
          }
          w2 = fx >= fz ? fz : fx
        } else if (fx + fz <= 1) {
          o0 = 0
          o1 = 1
          o2 = wide
          w0 = 1 - fx - fz
          w1 = fx
          w2 = fz
        } else {
          o0 = wide + 1
          o1 = wide
          o2 = 1
          w0 = fx + fz - 1
          w1 = 1 - fx
          w2 = 1 - fz
        }
        const miss = grid[a + o0]! * w0 + grid[a + o1]! * w1 + grid[a + o2]! * w2 - limit
        if (miss <= 1e-3) continue
        const norm = w0 * w0 + w1 * w1 + w2 * w2
        grid[a + o0]! -= (miss * w0) / norm
        grid[a + o1]! -= (miss * w1) / norm
        grid[a + o2]! -= (miss * w2) / norm
        moved = true
      }
      if (!moved) break
    }
  }
  const out = new Float32Array(side * side)
  for (let l = 0; l < side; l++) out.set(grid.subarray((l + LEVEL_RING) * wide + LEVEL_RING, (l + LEVEL_RING) * wide + LEVEL_RING + side), l * side)
  return out
}
