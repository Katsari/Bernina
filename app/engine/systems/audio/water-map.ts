// A grid lookup costs nothing where a search of every polygon would not.
import type { Packed, PolygonHeader } from '../../data/unpack'

/** Grid cell size, in metres. The murmur fades over 250 m, so 50 m cells are fine. */
const CELL = 50
/** Distances are stored in steps of this many metres, in a byte, so 2.5 km at most. */
const STEP = 10
/** River vertices are joined at this spacing, so a long straight reach leaves no gap in the grid. */
const DENSIFY = CELL / 2

export class WaterMap {
  private readonly size: number
  private readonly half: number
  private readonly river: Uint8Array
  private readonly shore: Uint8Array
  private readonly lake: Uint8Array
  private riversIn = false

  constructor(half: number, lakes: Packed<PolygonHeader>) {
    this.half = half
    this.size = Math.ceil((2 * half) / CELL)
    const cells = this.size * this.size
    this.river = new Uint8Array(cells).fill(255)
    this.shore = new Uint8Array(cells).fill(255)
    this.lake = new Uint8Array(cells)
    const coords = lakes.metres('coords')
    const offsets = lakes.raw.offsets as Int32Array
    this.trace(coords, offsets, this.shore, true)
    this.fill(coords, offsets)
    chamfer(this.shore, this.size)
  }

  addRivers(rivers: Packed<PolygonHeader>): void {
    if (this.riversIn) return
    this.riversIn = true
    this.trace(rivers.metres('coords'), rivers.raw.offsets as Int32Array, this.river, false)
    chamfer(this.river, this.size)
  }

  get hasRivers(): boolean {
    return this.riversIn
  }

  /** 2550 or more when no river is near. */
  riverDistance(x: number, z: number): number {
    return this.river[this.index(x, z)]! * STEP
  }

  shoreDistance(x: number, z: number): number {
    return this.shore[this.index(x, z)]! * STEP
  }

  overLake(x: number, z: number): boolean {
    return this.lake[this.index(x, z)] === 1
  }

  /** Writes the horizontal unit x, z toward the nearest river into `out`; zero on the water or with none near. */
  riverToward(x: number, z: number, out: { x: number; z: number }): void {
    this.toward(this.river, x, z, out)
  }

  shoreToward(x: number, z: number, out: { x: number; z: number }): void {
    this.toward(this.shore, x, z, out)
  }

  /** Down the distance field's slope, a cell either side. */
  private toward(grid: Uint8Array, x: number, z: number, out: { x: number; z: number }): void {
    const gx = grid[this.index(x + CELL, z)]! - grid[this.index(x - CELL, z)]!
    const gz = grid[this.index(x, z + CELL)]! - grid[this.index(x, z - CELL)]!
    const length = Math.hypot(gx, gz)
    out.x = length > 0 ? -gx / length : 0
    out.z = length > 0 ? -gz / length : 0
  }

  private index(x: number, z: number): number {
    const last = this.size - 1
    const i = Math.min(last, Math.max(0, Math.floor((x + this.half) / CELL)))
    const j = Math.min(last, Math.max(0, Math.floor((z + this.half) / CELL)))
    return j * this.size + i
  }

  private trace(coords: Float32Array, offsets: Int32Array, grid: Uint8Array, closed: boolean): void {
    for (let p = 0; p + 1 < offsets.length; p++) {
      const start = offsets[p]!
      const end = offsets[p + 1]!
      const last = closed ? end : end - 1
      for (let v = start; v < last; v++) {
        const w = v + 1 < end ? v + 1 : start
        const ax = coords[v * 2]!
        const az = coords[v * 2 + 1]!
        const bx = coords[w * 2]!
        const bz = coords[w * 2 + 1]!
        const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / DENSIFY))
        for (let s = 0; s <= steps; s++) {
          const k = s / steps
          grid[this.index(ax + (bx - ax) * k, az + (bz - az) * k)] = 0
        }
      }
    }
  }

  private fill(coords: Float32Array, offsets: Int32Array): void {
    const crossings: number[] = []
    // Each polygon's z range, so a row skips the lakes it cannot cross.
    const count = offsets.length - 1
    const minZ = new Float32Array(count).fill(Infinity)
    const maxZ = new Float32Array(count).fill(-Infinity)
    for (let p = 0; p < count; p++) {
      for (let v = offsets[p]!; v < offsets[p + 1]!; v++) {
        const z = coords[v * 2 + 1]!
        if (z < minZ[p]!) minZ[p] = z
        if (z > maxZ[p]!) maxZ[p] = z
      }
    }
    for (let j = 0; j < this.size; j++) {
      const z = (j + 0.5) * CELL - this.half
      crossings.length = 0
      for (let p = 0; p < count; p++) {
        if (z < minZ[p]! || z > maxZ[p]!) continue
        const start = offsets[p]!
        const end = offsets[p + 1]!
        for (let v = start; v < end; v++) {
          const w = v + 1 < end ? v + 1 : start
          const az = coords[v * 2 + 1]!
          const bz = coords[w * 2 + 1]!
          if (az <= z === bz <= z) continue
          const ax = coords[v * 2]!
          const bx = coords[w * 2]!
          crossings.push(ax + ((z - az) / (bz - az)) * (bx - ax))
        }
      }
      if (crossings.length < 2) continue
      crossings.sort((a, b) => a - b)
      for (let k = 0; k + 1 < crossings.length; k += 2) {
        const from = Math.max(0, Math.ceil((crossings[k]! + this.half) / CELL - 0.5))
        const to = Math.min(this.size - 1, Math.floor((crossings[k + 1]! + this.half) / CELL - 0.5))
        for (let i = from; i <= to; i++) this.lake[j * this.size + i] = 1
      }
    }
  }
}

/** Two-pass chamfer distance transform, in `STEP` units, capped at 255. */
function chamfer(grid: Uint8Array, size: number): void {
  const straight = CELL / STEP
  const diagonal = (CELL * Math.SQRT2) / STEP
  const relax = (k: number, n: number, cost: number) => {
    const d = grid[n]! + cost
    if (d < grid[k]!) grid[k] = Math.min(255, Math.round(d))
  }
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = j * size + i
      if (i > 0) relax(k, k - 1, straight)
      if (j > 0) {
        relax(k, k - size, straight)
        if (i > 0) relax(k, k - size - 1, diagonal)
        if (i < size - 1) relax(k, k - size + 1, diagonal)
      }
    }
  }
  for (let j = size - 1; j >= 0; j--) {
    for (let i = size - 1; i >= 0; i--) {
      const k = j * size + i
      if (i < size - 1) relax(k, k + 1, straight)
      if (j < size - 1) {
        relax(k, k + size, straight)
        if (i < size - 1) relax(k, k + size + 1, diagonal)
        if (i > 0) relax(k, k + size - 1, diagonal)
      }
    }
  }
}
