/**
 * Each texel marches toward the sun and keeps the steepest angle to the
 * skyline. Past about 6 km the march reads a grid of the highest ground per
 * cell, so a narrow ridge far off is not stepped over.
 */
import type { Heightfield } from './heightfield'

/** Texels per side of the shadow map, about 81 m each over the 41.5 km box. */
export const SHADOW_MAP_SIZE = 512

/**
 * Angle over which a texel goes from lit to shadowed, in radians. The sun's
 * disc is half a degree; three degrees gives the soft painted edge the look
 * wants and hides the texel steps.
 */
const PENUMBRA = (3 * Math.PI) / 180
/**
 * Metres added to a texel's own height before the march. The texel holds the
 * mean of its ground, which on a crest is below the crest itself; without the
 * lift the next texel up the ridge would shade a lit summit.
 */
const BIAS = 15
/** Farthest a march looks, in metres. A 2,500 m wall at 6 degrees of sun reaches about 24 km. */
const MAX_DISTANCE = 25000
const GROWTH = 0.05
const MIN_STEP = 0.75
const COARSE = 4

export interface SunDirection {
  x: number
  y: number
  z: number
}

/**
 * What a bake reads: the block-averaged heights and the coarse grid of
 * block maxima, copied as they are so a worker can bake from them.
 */
export interface ShadowGrid {
  /** Texels per side of the map. */
  size: number
  /** Metres per texel. */
  cell: number
  /** Mean ground height per texel, world Y, row 0 the north edge. */
  mean: Float32Array
  /** Highest `mean` per block of COARSE by COARSE texels. */
  high: Float32Array
  highSize: number
  /** Highest `mean` anywhere; ends a march early. */
  maxHeight: number
}

export class ShadowBaker {
  readonly size: number
  readonly cell: number
  readonly half: number
  private readonly mean: Float32Array
  private readonly high: Float32Array
  private readonly highSize: number
  private maxHeight = -Infinity
  /** Texel rectangle whose heights changed since the last bake, inclusive; empty when i0 > i1. */
  private dirtyI0 = 0
  private dirtyJ0 = 0
  private dirtyI1: number
  private dirtyJ1: number

  constructor(
    private readonly field: Heightfield,
    size: number,
  ) {
    if (field.size % size !== 0) throw new Error(`shadow map ${size} does not divide the heightfield ${field.size}`)
    this.size = size
    this.half = field.half
    this.cell = (field.half * 2) / size
    this.mean = new Float32Array(size * size)
    this.highSize = Math.ceil(size / COARSE)
    this.high = new Float32Array(this.highSize * this.highSize)
    this.dirtyI1 = size - 1
    this.dirtyJ1 = size - 1
  }

  /** Heightfield pixels i0 to i1 and j0 to j1, end exclusive, changed height. */
  heightsChanged(i0: number, j0: number, i1: number, j1: number): void {
    const k = this.field.size / this.size
    const a = Math.max(Math.floor(i0 / k), 0)
    const b = Math.max(Math.floor(j0 / k), 0)
    const c = Math.min(Math.ceil(i1 / k) - 1, this.size - 1)
    const d = Math.min(Math.ceil(j1 / k) - 1, this.size - 1)
    if (this.dirtyI0 > this.dirtyI1) {
      this.dirtyI0 = a
      this.dirtyJ0 = b
      this.dirtyI1 = c
      this.dirtyJ1 = d
    } else {
      this.dirtyI0 = Math.min(this.dirtyI0, a)
      this.dirtyJ0 = Math.min(this.dirtyJ0, b)
      this.dirtyI1 = Math.max(this.dirtyI1, c)
      this.dirtyJ1 = Math.max(this.dirtyJ1, d)
    }
  }

  prepare(): void {
    if (this.dirtyI0 > this.dirtyI1) return
    const { field, size, mean, high, highSize } = this
    const k = field.size / size
    const area = 1 / (k * k)
    const heights = field.heights
    // Only ever raised: it is the bound that ends a march early, so too
    // high costs a few steps and too low would cut shadows short.
    let top = this.maxHeight
    const i0 = this.dirtyI0
    const i1 = this.dirtyI1
    const j0 = this.dirtyJ0
    const j1 = this.dirtyJ1
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        let sum = 0
        for (let b = 0; b < k; b++) {
          const row = (j * k + b) * field.size + i * k
          for (let a = 0; a < k; a++) sum += heights[row + a]!
        }
        const h = sum * area
        mean[j * size + i] = h
        if (h > top) top = h
      }
    }
    const ci0 = Math.floor(i0 / COARSE)
    const ci1 = Math.floor(i1 / COARSE)
    const cj0 = Math.floor(j0 / COARSE)
    const cj1 = Math.floor(j1 / COARSE)
    for (let cj = cj0; cj <= cj1; cj++) {
      for (let ci = ci0; ci <= ci1; ci++) {
        let h = -Infinity
        for (let j = cj * COARSE; j < Math.min((cj + 1) * COARSE, size); j++) {
          for (let i = ci * COARSE; i < Math.min((ci + 1) * COARSE, size); i++) h = Math.max(h, mean[j * size + i]!)
        }
        high[cj * highSize + ci] = h
      }
    }
    this.maxHeight = top
    this.dirtyI0 = 1
    this.dirtyI1 = 0
  }

  /** The prepared grid. Its arrays are this baker's own; a caller that sends them to a worker copies them. */
  grid(): ShadowGrid {
    this.prepare()
    return { size: this.size, cell: this.cell, mean: this.mean, high: this.high, highSize: this.highSize, maxHeight: this.maxHeight }
  }

  bake(sun: SunDirection, j0: number, j1: number, out: Uint8Array): void {
    bakeShadowRows(this.grid(), sun, j0, j1, out)
  }
}

/**
 * Rows j0 to j1 (end exclusive) of the map into `out`, one byte per texel:
 * 0 lit to 255 in a mountain's shadow.
 */
export function bakeShadowRows(grid: ShadowGrid, sun: SunDirection, j0: number, j1: number, out: Uint8Array): void {
  const { size, mean, high, highSize, cell, maxHeight } = grid
  const flat = Math.hypot(sun.x, sun.z)
  if (flat < 1e-5 || !(sun.y === sun.y)) {
    out.fill(0, 0, (j1 - j0) * size)
    return
  }
  const dx = sun.x / flat / cell
  const dz = sun.z / flat / cell
  const sunAngle = Math.atan2(sun.y, flat)
  // Past this angle to the skyline the texel is fully shadowed; a ray that
  // clears the highest ground at it can meet nothing further on.
  const topAngle = Math.min(sunAngle + PENUMBRA / 2, (89 * Math.PI) / 180)
  const tanTop = Math.tan(topAngle)
  const last = size - 1
  const minStep = MIN_STEP * cell
  const coarseFrom = (COARSE * cell) / GROWTH
  const hLast = highSize - 1
  for (let j = j0; j < j1; j++) {
    for (let i = 0; i < size; i++) {
      const h0 = mean[j * size + i]! + BIAS
      let maxTan = -Infinity
      let d = cell
      while (d < MAX_DISTANCE) {
        const px = i + dx * d
        const pz = j + dz * d
        if (px < 0 || pz < 0 || px > last || pz > last) break
        let h: number
        if (d < coarseFrom) {
          const x0 = px | 0
          const z0 = pz | 0
          const x1 = x0 < last ? x0 + 1 : x0
          const z1 = z0 < last ? z0 + 1 : z0
          const fx = px - x0
          const fz = pz - z0
          const a = mean[z0 * size + x0]!
          const b = mean[z0 * size + x1]!
          const c = mean[z1 * size + x0]!
          const e = mean[z1 * size + x1]!
          h = a + (b - a) * fx + (c - a) * fz + (a - b - c + e) * fx * fz
        } else {
          const cx = Math.min((px / COARSE) | 0, hLast)
          const cz = Math.min((pz / COARSE) | 0, hLast)
          h = high[cz * highSize + cx]!
        }
        const t = (h - h0) / d
        if (t > maxTan) {
          maxTan = t
          if (maxTan >= tanTop) break
        }
        if (h0 + d * tanTop > maxHeight) break
        d += Math.max(minStep, d * GROWTH)
      }
      let s = 0
      if (maxTan > -Infinity) {
        const x = Math.min(Math.max(0.5 + (Math.atan(maxTan) - sunAngle) / PENUMBRA, 0), 1)
        s = x * x * (3 - 2 * x)
      }
      out[(j - j0) * size + i] = Math.round(s * 255)
    }
  }
}

/** 0 lit to 1 shadowed, bilinear like the shader's linear filter. `map` row 0 is the north edge. */
export function sampleShadowMap(map: Uint8Array, size: number, half: number, x: number, z: number): number {
  const u = ((x + half) / (half * 2)) * size - 0.5
  const v = ((z + half) / (half * 2)) * size - 0.5
  const last = size - 1
  const i0 = Math.min(Math.max(Math.floor(u), 0), last)
  const j0 = Math.min(Math.max(Math.floor(v), 0), last)
  const i1 = Math.min(i0 + 1, last)
  const j1 = Math.min(j0 + 1, last)
  const fx = Math.min(Math.max(u - i0, 0), 1)
  const fz = Math.min(Math.max(v - j0, 0), 1)
  const a = map[j0 * size + i0]!
  const b = map[j0 * size + i1]!
  const c = map[j1 * size + i0]!
  const e = map[j1 * size + i1]!
  return (a + (b - a) * fx + (c - a) * fz + (a - b - c + e) * fx * fz) / 255
}
