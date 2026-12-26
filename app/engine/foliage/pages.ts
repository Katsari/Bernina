/**
 * Instance slots in fixed pages. A cell's instances are written into pages
 * once, when the cell is generated; flying only changes which pages each
 * mesh draws, a list of page numbers a few hundred long. So no instance
 * buffer is rewritten as the camera moves, only the pages of new cells.
 * No three.js; the GPU copy of each pool is in `systems/foliage/`.
 */
import type { Cell } from './cells'
import { RANK_STEPS } from './placement'

/** Slots in a page, unless a pool asks for fewer. */
export const PAGE_INSTANCES = 32
/** The fourth float of an empty slot. A written instance's packed rank and scale is never negative. */
export const EMPTY_SLOT = -1

export class PagePool {
  /** Per slot: base x, y, z in world metres, and the packed rank and scale (`packRankScale`). */
  readonly instances: Float32Array
  /** Per slot: the layer's kind of the instance. */
  readonly kinds: Float32Array
  /** Per page: the box its instance bases span, min x, y, z then max x, y, z, world metres. */
  readonly bounds: Float32Array
  /** Per page: the lowest rank of its instances, 0 to 1; the shader draws an instance while distance times rank is under the keep distance. */
  readonly minRank: Float32Array
  private readonly free: Int32Array
  private freeCount: number
  private readonly written: Int32Array
  private readonly marked: Uint8Array
  private writtenCount = 0
  /** Pages asked for and not given, since the pool was made. */
  refused = 0

  constructor(
    readonly name: string,
    /** Pages. */
    readonly capacity: number,
    /** Slots in a page: fewer for sparse layers, whose cells would leave most of a large page empty. */
    readonly pageSize = PAGE_INSTANCES,
  ) {
    this.instances = new Float32Array(capacity * pageSize * 4)
    this.kinds = new Float32Array(capacity * pageSize)
    this.bounds = new Float32Array(capacity * 6)
    this.minRank = new Float32Array(capacity)
    for (let i = 3; i < this.instances.length; i += 4) this.instances[i] = EMPTY_SLOT
    this.free = new Int32Array(capacity)
    // Popped from the end, so page 0 goes out first.
    for (let p = 0; p < capacity; p++) this.free[p] = capacity - 1 - p
    this.freeCount = capacity
    this.written = new Int32Array(capacity)
    this.marked = new Uint8Array(capacity)
  }

  get used(): number {
    return this.capacity - this.freeCount
  }

  /** Takes `count` pages into `out`, or none when too few are free. @returns False when refused. */
  take(count: number, out: number[]): boolean {
    out.length = 0
    if (count > this.freeCount) {
      this.refused += count
      return false
    }
    for (let k = 0; k < count; k++) out.push(this.free[--this.freeCount]!)
    return true
  }

  release(pages: readonly number[]): void {
    for (const page of pages) this.free[this.freeCount++] = page
  }

  /** Writes one slot. `slot` is 0 to `pageSize - 1`. */
  set(page: number, slot: number, x: number, y: number, z: number, packed: number, kind: number): void {
    const at = page * this.pageSize + slot
    this.instances[at * 4] = x
    this.instances[at * 4 + 1] = y
    this.instances[at * 4 + 2] = z
    this.instances[at * 4 + 3] = packed
    this.kinds[at] = kind
    const b = this.bounds
    const o = page * 6
    const rank = rankOf(packed)
    if (slot === 0 || rank < this.minRank[page]!) this.minRank[page] = rank
    if (slot === 0) {
      b[o] = b[o + 3] = x
      b[o + 1] = b[o + 4] = y
      b[o + 2] = b[o + 5] = z
      this.mark(page)
      return
    }
    if (x < b[o]!) b[o] = x
    if (y < b[o + 1]!) b[o + 1] = y
    if (z < b[o + 2]!) b[o + 2] = z
    if (x > b[o + 3]!) b[o + 3] = x
    if (y > b[o + 4]!) b[o + 4] = y
    if (z > b[o + 5]!) b[o + 5] = z
  }

  /** Empties the slots of `page` from `slot` on. */
  clearFrom(page: number, slot: number): void {
    for (let s = slot; s < this.pageSize; s++) this.instances[(page * this.pageSize + s) * 4 + 3] = EMPTY_SLOT
    this.mark(page)
  }

  private mark(page: number): void {
    if (this.marked[page]) return
    this.marked[page] = 1
    this.written[this.writtenCount++] = page
  }

  /** Calls `visit` with each page written since the last call, once each, then forgets them. */
  flush(visit: (page: number) => void): number {
    const count = this.writtenCount
    for (let k = 0; k < count; k++) {
      const page = this.written[k]!
      this.marked[page] = 0
      visit(page)
    }
    this.writtenCount = 0
    return count
  }
}

/**
 * The pages each cell of one layer holds in each of its pools. Every
 * instance goes to the pool `poolOf(kind)` names, or nowhere for -1.
 */
export class LayerPages {
  private readonly byCell = new Map<number, number[][]>()
  /** Cells a full pool turned away, written again once pages are freed. */
  private readonly refused = new Map<number, Cell>()
  private readonly counts: Int32Array
  private readonly fill: Int32Array

  constructor(
    readonly pools: readonly PagePool[],
    private readonly poolOf: (kind: number) => number,
  ) {
    this.counts = new Int32Array(pools.length)
    this.fill = new Int32Array(pools.length)
  }

  /**
   * Writes the cell's instances into fresh pages, releasing any it held.
   * When any of its pools is short of pages the cell takes none at all and
   * draws nothing, and it is written again once pages are freed.
   */
  write(cell: Cell): void {
    this.drop(cell)
    const data = cell.data
    if (!data || data.count === 0) return
    const { instances, kinds } = data
    this.counts.fill(0)
    for (let i = 0; i < data.count; i++) {
      const pool = this.poolOf(kinds[i]!)
      if (pool >= 0) this.counts[pool]!++
    }
    const held = this.pools.map(() => [] as number[])
    for (let p = 0; p < this.pools.length; p++) {
      const pool = this.pools[p]!
      if (this.counts[p]! === 0 || pool.take(Math.ceil(this.counts[p]! / pool.pageSize), held[p]!)) continue
      held.forEach((pages, q) => this.pools[q]!.release(pages))
      this.refused.set(cell.key, cell)
      return
    }
    // Nearby instances share a page, so a page can be culled on its own box.
    const order = pageOrder(instances, data.count)
    this.fill.fill(0)
    for (let k = 0; k < data.count; k++) {
      const i = order[k]!
      const p = this.poolOf(kinds[i]!)
      if (p < 0) continue
      const pages = held[p]!
      if (pages.length === 0) continue
      const n = this.fill[p]!++
      const o = i * 4
      const size = this.pools[p]!.pageSize
      this.pools[p]!.set(pages[Math.floor(n / size)]!, n % size, instances[o]!, instances[o + 1]!, instances[o + 2]!, instances[o + 3]!, kinds[i]!)
    }
    for (let p = 0; p < this.pools.length; p++) {
      const pages = held[p]!
      if (pages.length === 0) continue
      const rest = this.fill[p]! % this.pools[p]!.pageSize
      if (rest > 0) this.pools[p]!.clearFrom(pages[pages.length - 1]!, rest)
    }
    this.byCell.set(cell.key, held)
  }

  drop(cell: Cell): void {
    this.refused.delete(cell.key)
    const held = this.byCell.get(cell.key)
    if (!held) return
    held.forEach((pages, p) => this.pools[p]!.release(pages))
    this.byCell.delete(cell.key)
  }

  /** Cells waiting for pages. */
  get waiting(): number {
    return this.refused.size
  }

  /** Writes up to `most` refused cells again, while their pools have room. @returns Cells written. */
  retry(most: number): number {
    let written = 0
    for (const cell of [...this.refused.values()]) {
      if (written >= most) break
      this.refused.delete(cell.key)
      this.write(cell)
      if (this.refused.has(cell.key)) return written
      written++
    }
    return written
  }

  /** The pages `cell` holds in `pool` (an index into `pools`); empty when none. */
  pagesOf(cell: Cell, pool: number): readonly number[] {
    return this.byCell.get(cell.key)?.[pool] ?? NONE
  }
}

const NONE: readonly number[] = []

/** Morton (Z-order) key of a point on a 1024 by 1024 grid. */
function morton(x: number, z: number): number {
  let key = 0
  for (let bit = 0; bit < 10; bit++) key |= (((x >> bit) & 1) << (2 * bit)) | (((z >> bit) & 1) << (2 * bit + 1))
  return key
}

/** The rank of a packed rank and scale, 0 to 1, as the shader reads it. */
export function rankOf(packed: number): number {
  return (Math.floor(packed / 4) + 0.5) / RANK_STEPS
}

/** Instance numbers along a Z-order curve over their bases' box. */
function pageOrder(instances: Float32Array, count: number): Int32Array {
  let x0 = Infinity
  let z0 = Infinity
  let x1 = -Infinity
  let z1 = -Infinity
  for (let i = 0; i < count; i++) {
    const x = instances[i * 4]!
    const z = instances[i * 4 + 2]!
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (z < z0) z0 = z
    if (z > z1) z1 = z
  }
  const scale = 1023 / Math.max(x1 - x0, z1 - z0, 1e-3)
  const keys = new Float64Array(count)
  const order = new Int32Array(count)
  for (let i = 0; i < count; i++) {
    keys[i] = morton(Math.floor((instances[i * 4]! - x0) * scale), Math.floor((instances[i * 4 + 2]! - z0) * scale))
    order[i] = i
  }
  order.sort((a, b) => keys[a]! - keys[b]!)
  return order
}
