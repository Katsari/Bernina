/**
 * Solid things on the ground as upright boxes, so a flyer can graze them:
 * walls, a road bridge's parapets and piers, and vehicles. A system that
 * builds them adds a `SolidLayer` through `GroundCover.addSolids`; whoever
 * needs them asks for the boxes near a point once a frame. Pure, no
 * three.js, tested in Node.
 *
 * Units: metres, world axes, Y up.
 */

export const SOLID_WALL = 0
export const SOLID_VEHICLE = 1
export type SolidKind = typeof SOLID_WALL | typeof SOLID_VEHICLE

/** Takes upright boxes, written without allocating. */
export interface BoxSink {
  /**
   * One box: `id` names the same thing from frame to frame; (x, z) the
   * middle of its footprint, `y` its bottom; (ux, uz) the unit direction of
   * its length; `halfLength` and `halfWidth` half its footprint; `height`
   * from the bottom up.
   */
  box(kind: SolidKind, id: number, x: number, y: number, z: number, ux: number, uz: number, halfLength: number, halfWidth: number, height: number): void
}

/** Writes into `out` every box that reaches within `reach` metres of (x, z) across the ground; may write a few more. */
export type SolidLayer = (x: number, z: number, reach: number, out: BoxSink) => void

/** Metres a side of a `CellIndex` cell. */
const CELL = 32

/**
 * A grid of items by their footprint on the ground, so a query near a point
 * visits only the items in the cells round it, each once.
 */
export class CellIndex {
  private readonly cells = new Map<number, number[]>()
  private seen = new Uint32Array(64)
  private stamp = 0
  private count = 0

  /** Files item `id` (0 and up) under every cell its footprint, from (x0, z0) to (x1, z1), touches. */
  add(id: number, x0: number, z0: number, x1: number, z1: number): void {
    if (id >= this.seen.length) {
      const seen = new Uint32Array(Math.max(id + 1, this.seen.length * 2))
      seen.set(this.seen)
      this.seen = seen
    }
    this.count = Math.max(this.count, id + 1)
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
      for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
        const key = cellKey(cx, cz)
        const list = this.cells.get(key)
        if (list) list.push(id)
        else this.cells.set(key, [id])
      }
    }
  }

  /** Items filed. */
  get size(): number {
    return this.count
  }

  /** Calls `visit` once for each item filed within `reach` metres of (x, z), by cell. */
  near(x: number, z: number, reach: number, visit: (id: number) => void): void {
    if (++this.stamp === 0xffffffff) {
      this.seen.fill(0)
      this.stamp = 1
    }
    for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx++) {
      for (let cz = Math.floor((z - reach) / CELL); cz <= Math.floor((z + reach) / CELL); cz++) {
        const list = this.cells.get(cellKey(cx, cz))
        if (!list) continue
        for (const id of list) {
          if (this.seen[id] === this.stamp) continue
          this.seen[id] = this.stamp
          visit(id)
        }
      }
    }
  }
}

function cellKey(cx: number, cz: number): number {
  return (cx + 4096) * 8192 + (cz + 4096)
}

/** Floats per box in `FixedBoxes`: x, bottom y, z, ux, uz, half length, half width, height. */
const STRIDE = 8

/** Boxes that never move, kept in a `CellIndex`; `layer` writes those near a point. */
export class FixedBoxes {
  private data = new Float32Array(STRIDE * 64)
  private kinds = new Uint8Array(64)
  private readonly index = new CellIndex()
  private count = 0
  private out: BoxSink | null = null
  private readonly emit = (k: number): void => {
    const d = this.data
    const o = k * STRIDE
    this.out!.box(this.kinds[k]! as SolidKind, k, d[o]!, d[o + 1]!, d[o + 2]!, d[o + 3]!, d[o + 4]!, d[o + 5]!, d[o + 6]!, d[o + 7]!)
  }

  readonly layer: SolidLayer = (x, z, reach, out) => {
    this.out = out
    this.index.near(x, z, reach, this.emit)
    this.out = null
  }

  get size(): number {
    return this.count
  }

  /** Adds a box, as `BoxSink.box` takes it; its id is its order of adding. */
  add(kind: SolidKind, x: number, y: number, z: number, ux: number, uz: number, halfLength: number, halfWidth: number, height: number): void {
    if (this.count === this.kinds.length) {
      const data = new Float32Array(this.data.length * 2)
      data.set(this.data)
      this.data = data
      const kinds = new Uint8Array(this.kinds.length * 2)
      kinds.set(this.kinds)
      this.kinds = kinds
    }
    const k = this.count++
    this.data.set([x, y, z, ux, uz, halfLength, halfWidth, height], k * STRIDE)
    this.kinds[k] = kind
    const rx = Math.abs(ux) * halfLength + Math.abs(uz) * halfWidth
    const rz = Math.abs(uz) * halfLength + Math.abs(ux) * halfWidth
    this.index.add(k, x - rx, z - rz, x + rx, z + rz)
  }
}
