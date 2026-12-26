import heightmapMeta from '../../../public/data/heightmap.json'
import { decodePng16 } from '../data/png16'
import type { DetailField } from './detail-field'

export type FetchBytes = (path: string) => Promise<ArrayBuffer>

export interface XYZ {
  x: number
  y: number
  z: number
}

/** Minimum clearance a flying point of view keeps above the ground, in metres. */
export const MIN_CLEARANCE = 2

/**
 * World Y on a grid of pixel centres: pixel (i, j) is at x = (i + 0.5) * m - S / 2,
 * z = (j + 0.5) * m - S / 2. Row 0 is the north edge, the most negative z,
 * as in `scripts/sampler.py`.
 */
export class Heightfield {
  readonly size: number
  readonly metresPerPixel: number
  readonly half: number
  readonly pixelsPerMetre: number
  readonly pixelOffset: number
  readonly heights: Float32Array
  /**
   * 1 where quad (i, j), at index j * size + i, splits on the main diagonal.
   * Stored so `sampleHeight` stays small. Whoever writes `heights` calls
   * `refreshDiagonals` for the block it wrote.
   */
  readonly diagonals: Uint8Array
  /** Detail relief added where a patch is drawn; null in the worker and until the coarse tiles are in. */
  detail: DetailField | null = null

  constructor(size: number, metresPerPixel: number, heights: Float32Array) {
    this.size = size
    this.metresPerPixel = metresPerPixel
    this.half = (size * metresPerPixel) / 2
    this.pixelsPerMetre = 1 / metresPerPixel
    this.pixelOffset = this.half / metresPerPixel - 0.5
    this.heights = heights
    this.diagonals = new Uint8Array(size * size)
    this.refreshDiagonals(0, 0, size - 1, size - 1)
  }

  /** Call after writing the heights in columns i0 to i1 and rows j0 to j1, inclusive. */
  refreshDiagonals(i0: number, j0: number, i1: number, j1: number): void {
    const last = this.size - 2
    const ia = Math.max(i0 - 1, 0)
    const ja = Math.max(j0 - 1, 0)
    const ib = Math.min(i1, last)
    const jb = Math.min(j1, last)
    for (let j = ja; j <= jb; j++) {
      for (let i = ia; i <= ib; i++) {
        this.diagonals[j * this.size + i] = splitsOnMainAt(this.heights, this.size, i, j) ? 1 : 0
      }
    }
  }

  worldX(i: number): number {
    return (i + 0.5) * this.metresPerPixel - this.half
  }

  worldZ(j: number): number {
    return (j + 0.5) * this.metresPerPixel - this.half
  }

  pixelX(x: number): number {
    return (x + this.half) / this.metresPerPixel - 0.5
  }

  pixelZ(z: number): number {
    return (z + this.half) / this.metresPerPixel - 0.5
  }

  at(i: number, j: number): number {
    const last = this.size - 1
    const ci = i < 0 ? 0 : i > last ? last : i
    const cj = j < 0 ? 0 : j > last ? last : j
    return this.heights[cj * this.size + ci]!
  }

  /**
   * Interpolates on the same two triangles per quad the finest terrain level
   * draws, plus any drawn detail relief, so a point placed at this height sits
   * on the drawn surface. `scripts/sampler.py` interpolates bilinearly; the
   * two agree at pixel centres.
   */
  sampleHeight(x: number, z: number): number {
    // Kept short on purpose: the flyer reads it about a dozen times a frame,
    // and V8 inlines only so much code per caller. A call it does not inline
    // boxes the returned double, and those boxes add up to garbage
    // collections. So no helper calls, and the diagonal comes from a table.
    const size = this.size
    const hi = size - 1
    let px = x * this.pixelsPerMetre + this.pixelOffset
    let pz = z * this.pixelsPerMetre + this.pixelOffset
    if (px < 0) px = 0
    if (pz < 0) pz = 0
    const i = px < hi ? px | 0 : hi - 1
    const j = pz < hi ? pz | 0 : hi - 1
    if (px > hi) px = hi
    if (pz > hi) pz = hi
    // A quad split on the main diagonal is read mirrored in x, which makes
    // it a quad split on the cross diagonal, so one formula serves both.
    const o = j * size + i
    const m = this.diagonals[o]!
    const left = o + m
    const right = left + 1 - m - m
    let fx = px - i
    if (m === 1) fx = 1 - fx
    const fz = pz - j
    const h = this.heights
    const a = h[left]!
    const b = h[right]!
    const c = h[left + size]!
    const d = h[right + size]!
    const coarse = fx + fz <= 1 ? a + (b - a) * fx + (c - a) * fz : d + (c - d) * (1 - fx) + (b - d) * (1 - fz)
    const detail = this.detail
    if (detail === null || detail.count === 0) return coarse
    detail.sample(px, pz, i, j, m)
    return coarse + detail.out[0]!
  }

  /** 0 to 1: how much of the detail relief is drawn at world (x, z), easing in from the edge of the drawn patches. */
  detailWeight(x: number, z: number): number {
    const detail = this.detail
    if (detail === null || detail.count === 0) return 0
    return detail.weightAt(this.pixelX(x), this.pixelZ(z))
  }

  /** Only `position.y` ever changes. @returns True when the point had to be raised. */
  clampAboveTerrain(position: XYZ, clearance = MIN_CLEARANCE): boolean {
    const floor = this.sampleHeight(position.x, position.z) + clearance
    if (position.y >= floor) return false
    position.y = floor
    return true
  }
}

/**
 * The heightmap triangle under world (x, z), split as `sampleHeight` splits
 * it, without detail relief. Writes its three height indices to `corners`
 * and their weights to `weights`; returns the height there.
 */
export function triangleAt(field: Heightfield, x: number, z: number, corners: Int32Array | number[], weights: Float64Array | number[]): number {
  const size = field.size
  const hi = size - 1
  const px = Math.min(Math.max(field.pixelX(x), 0), hi)
  const pz = Math.min(Math.max(field.pixelZ(z), 0), hi)
  const i = Math.min(Math.floor(px), hi - 1)
  const j = Math.min(Math.floor(pz), hi - 1)
  const o = j * size + i
  const m = field.diagonals[o]!
  const left = o + m
  const right = left + 1 - m - m
  const fx = m === 1 ? 1 - (px - i) : px - i
  const fz = pz - j
  if (fx + fz <= 1) {
    corners[0] = left
    weights[0] = 1 - fx - fz
    corners[1] = right
    weights[1] = fx
    corners[2] = left + size
    weights[2] = fz
  } else {
    corners[0] = right + size
    weights[0] = fx + fz - 1
    corners[1] = left + size
    weights[1] = 1 - fx
    corners[2] = right
    weights[2] = 1 - fz
  }
  const h = field.heights
  return h[corners[0]!]! * weights[0]! + h[corners[1]!]! * weights[1]! + h[corners[2]!]! * weights[2]!
}

const DIAGONAL_TIE = 0.5

/**
 * True for the a to d diagonal. The diagonal joining the corners closer in
 * height wins, so a ridge along a diagonal stays one crease; near ties a
 * hash decides, since one fixed diagonal turns every ridge into a zigzag.
 */
export function splitsOnMain(i: number, j: number, a: number, b: number, c: number, d: number): boolean {
  const main = Math.abs(a - d)
  const cross = Math.abs(b - c)
  if (main + DIAGONAL_TIE < cross) return true
  if (cross + DIAGONAL_TIE < main) return false
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(j | 0, 0x165667b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h ^= h >>> 13
  return ((h >>> 9) & 1) === 1
}

/** Height as coarse level `step` draws it; step 1 is the full grid without the detail relief. */
export function levelHeight(field: Heightfield, x: number, z: number, step: number): number {
  const last = field.size - 1
  const px = Math.min(Math.max(field.pixelX(x), 0), last)
  const pz = Math.min(Math.max(field.pixelZ(z), 0), last)
  const ia = Math.min(Math.floor(px / step) * step, last - 1)
  const ja = Math.min(Math.floor(pz / step) * step, last - 1)
  const ib = Math.min(ia + step, last)
  const jb = Math.min(ja + step, last)
  const ha = field.at(ia, ja)
  const hb = field.at(ib, ja)
  const hc = field.at(ia, jb)
  const hd = field.at(ib, jb)
  const fx = (px - ia) / (ib - ia)
  const fz = (pz - ja) / (jb - ja)
  if (splitsOnMain(ia, ja, ha, hb, hc, hd)) {
    if (fx >= fz) return ha + (hb - ha) * fx + (hd - hb) * fz
    return ha + (hc - ha) * fz + (hd - hc) * fx
  }
  if (fx + fz <= 1) return ha + (hb - ha) * fx + (hc - ha) * fz
  return hd + (hc - hd) * (1 - fx) + (hb - hd) * (1 - fz)
}

export function splitsOnMainAt(heights: Float32Array, size: number, i: number, j: number): boolean {
  const o = j * size + i
  const main = Math.abs(heights[o]! - heights[o + size + 1]!)
  const cross = Math.abs(heights[o + 1]! - heights[o + size]!)
  if (main + DIAGONAL_TIE < cross) return true
  if (cross + DIAGONAL_TIE < main) return false
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(j | 0, 0x165667b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h ^= h >>> 13
  return ((h >>> 9) & 1) === 1
}

let active: Heightfield | null = null

export function setActiveHeightfield(field: Heightfield | null): void {
  active = field
}

export function getActiveHeightfield(): Heightfield {
  if (!active) throw new Error('no heightfield loaded yet')
  return active
}

export function sampleHeight(x: number, z: number): number {
  return getActiveHeightfield().sampleHeight(x, z)
}

export function clampAboveTerrain(position: XYZ, clearance = MIN_CLEARANCE): boolean {
  return getActiveHeightfield().clampAboveTerrain(position, clearance)
}

export const TILES = {
  size: heightmapMeta.tileSize,
  grid: heightmapMeta.tileGrid,
} as const

/** Estimated from `low.png`, so `sampleHeight` never reads a hole before the real tiles arrive. */
export async function heightfieldFromLow(buffer: ArrayBuffer): Promise<Heightfield> {
  const meta = heightmapMeta
  const png = await decodePng16(buffer)
  const low = png.width
  const size = meta.size
  const ratio = size / low
  const { scale, offset } = meta.lowResEncoding
  const elevationOffset = meta.world.elevationOffset
  const lowHeights = new Float32Array(low * low)
  for (let k = 0; k < lowHeights.length; k++) lowHeights[k] = png.data[k]! / scale - offset - elevationOffset
  const heights = new Float32Array(size * size)
  const last = low - 1
  for (let j = 0; j < size; j++) {
    // Pixel centres: full pixel j sits at low coordinate (j + 0.5) / ratio - 0.5.
    let v = (j + 0.5) / ratio - 0.5
    v = v < 0 ? 0 : v > last ? last : v
    const j0 = Math.min(Math.floor(v), last - 1)
    const fv = v - j0
    for (let i = 0; i < size; i++) {
      let u = (i + 0.5) / ratio - 0.5
      u = u < 0 ? 0 : u > last ? last : u
      const i0 = Math.min(Math.floor(u), last - 1)
      const fu = u - i0
      const a = lowHeights[j0 * low + i0]!
      const b = lowHeights[j0 * low + i0 + 1]!
      const c = lowHeights[(j0 + 1) * low + i0]!
      const d = lowHeights[(j0 + 1) * low + i0 + 1]!
      heights[j * size + i] = (a * (1 - fu) + b * fu) * (1 - fv) + (c * (1 - fu) + d * fu) * fv
    }
  }
  return new Heightfield(size, meta.metresPerPixel, heights)
}

export function tileOrder(field: Heightfield, focus: { x: number; z: number }): { r: number; c: number }[] {
  const order: { r: number; c: number; d: number }[] = []
  for (let r = 0; r < TILES.grid; r++) {
    for (let c = 0; c < TILES.grid; c++) {
      const cx = field.worldX((c + 0.5) * TILES.size)
      const cz = field.worldZ((r + 0.5) * TILES.size)
      order.push({ r, c, d: Math.hypot(cx - focus.x, cz - focus.z) })
    }
  }
  order.sort((p, q) => p.d - q.d)
  return order.map(({ r, c }) => ({ r, c }))
}

export function tilePath(r: number, c: number): string {
  return `/data/heightmap/tiles/r${r}c${c}.png`
}

/** @throws If the tile is not 256 by 256. */
export async function writeTile(field: Heightfield, r: number, c: number, buffer: ArrayBuffer): Promise<void> {
  const meta = heightmapMeta
  const png = await decodePng16(buffer)
  const tileSize = TILES.size
  if (png.width !== tileSize || png.height !== tileSize) {
    throw new Error(`tile r${r}c${c} is ${png.width} by ${png.height}, not ${tileSize}`)
  }
  const { scale, offset } = meta.encoding
  const elevationOffset = meta.world.elevationOffset
  for (let y = 0; y < tileSize; y++) {
    const dst = (r * tileSize + y) * field.size + c * tileSize
    const src = y * tileSize
    for (let x = 0; x < tileSize; x++) {
      field.heights[dst + x] = png.data[src + x]! / scale - offset - elevationOffset
    }
  }
  field.refreshDiagonals(c * tileSize, r * tileSize, (c + 1) * tileSize - 1, (r + 1) * tileSize - 1)
}
