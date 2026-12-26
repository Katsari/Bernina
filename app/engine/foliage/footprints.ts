/**
 * Building footprints from `buildings.bin` as a point test, so foliage keeps
 * off houses before the buildings are drawn. No three.js.
 */
import type { BuildingsHeader, Packed } from '../data/unpack'

/** Metres of grid cell the footprints are bucketed by. */
const CELL = 50
/** Metres past each wall that count as the building: the roof overhang and a little yard. */
const MARGIN = 4

export class FootprintIndex {
  private readonly cells: number
  private readonly cellStart: Int32Array
  private readonly cellList: Int32Array
  private readonly centres: Float32Array
  private readonly halfSize: Float32Array
  private readonly cos: Float32Array
  private readonly sin: Float32Array

  /**
   * @param worldSize Side of the box, metres.
   * @param margin Metres past each wall that count as the building.
   */
  constructor(packed: Packed<BuildingsHeader> | null, private readonly worldSize: number, margin = MARGIN) {
    const count = packed?.header.count ?? 0
    this.cells = Math.ceil(worldSize / CELL)
    this.centres = packed ? packed.metres('centres') : new Float32Array(0)
    const size = packed ? packed.metres('size') : new Float32Array(0)
    const angle = packed ? packed.metres('angle') : new Float32Array(0)
    this.halfSize = new Float32Array(count * 2)
    this.cos = new Float32Array(count)
    this.sin = new Float32Array(count)
    const range = new Int32Array(count * 4)
    const counts = new Int32Array(this.cells * this.cells + 1)
    for (let i = 0; i < count; i++) {
      this.halfSize[i * 2] = size[i * 2]! / 2 + margin
      this.halfSize[i * 2 + 1] = size[i * 2 + 1]! / 2 + margin
      this.cos[i] = Math.cos(angle[i]!)
      this.sin[i] = Math.sin(angle[i]!)
      const r = Math.hypot(this.halfSize[i * 2]!, this.halfSize[i * 2 + 1]!)
      const x = this.centres[i * 2]!
      const z = this.centres[i * 2 + 1]!
      range[i * 4] = this.cellOf(x - r)
      range[i * 4 + 1] = this.cellOf(x + r)
      range[i * 4 + 2] = this.cellOf(z - r)
      range[i * 4 + 3] = this.cellOf(z + r)
      for (let cz = range[i * 4 + 2]!; cz <= range[i * 4 + 3]!; cz++) {
        for (let cx = range[i * 4]!; cx <= range[i * 4 + 1]!; cx++) counts[cz * this.cells + cx + 1]!++
      }
    }
    for (let k = 1; k < counts.length; k++) counts[k]! += counts[k - 1]!
    this.cellStart = counts
    this.cellList = new Int32Array(counts[this.cells * this.cells]!)
    const fill = counts.slice()
    for (let i = 0; i < count; i++) {
      for (let cz = range[i * 4 + 2]!; cz <= range[i * 4 + 3]!; cz++) {
        for (let cx = range[i * 4]!; cx <= range[i * 4 + 1]!; cx++) this.cellList[fill[cz * this.cells + cx]!++] = i
      }
    }
  }

  private cellOf(v: number): number {
    return Math.min(this.cells - 1, Math.max(0, Math.floor((v + this.worldSize / 2) / CELL)))
  }

  /** True when world (x, z) is on a building's footprint or within a few metres of its walls. */
  covers(x: number, z: number): boolean {
    const half = this.worldSize / 2
    if (x < -half || z < -half || x >= half || z >= half) return false
    const cell = this.cellOf(z) * this.cells + this.cellOf(x)
    for (let k = this.cellStart[cell]!; k < this.cellStart[cell + 1]!; k++) {
      const i = this.cellList[k]!
      const dx = x - this.centres[i * 2]!
      const dz = z - this.centres[i * 2 + 1]!
      // Into the footprint's own axes; the angle runs from +x toward +z.
      const u = dx * this.cos[i]! + dz * this.sin[i]!
      const v = -dx * this.sin[i]! + dz * this.cos[i]!
      if (Math.abs(u) <= this.halfSize[i * 2]! && Math.abs(v) <= this.halfSize[i * 2 + 1]!) return true
    }
    return false
  }
}
