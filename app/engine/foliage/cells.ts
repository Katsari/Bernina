/**
 * Cells subdivide the terrain chunk grid, so an arriving heightmap tile maps
 * onto whole cells. A cell is generated near the camera at a density that
 * falls with distance, and again at a higher one as the camera nears.
 * Nothing allocates per frame except cell generation. No three.js, so
 * `npm run test:foliage` runs it in Node.
 */
import { generateCell, type CellData, type FoliageSite, type LayerSpec } from './placement'

export interface DrawSettings {
  /** Nothing further than this from the camera, in metres. */
  radius: number
  /** Metres. Full density up to this distance, then `keep(d) = keepDistance / d`. */
  keepDistance: number
  /** Share of the `keep` curve drawn, (0, 1]: a bare ring in front of the camera reads worse than thin grass. */
  density?: number
  /** Trees only: metres where the model hands over to its card. */
  split?: { start: number; end: number }
  /** Trees only: metres where the detailed model hands over to the lighter one. */
  detail?: { start: number; end: number }
  /**
   * Trees only: the keep distance of the 3D versions, under `keepDistance`.
   * The instances they thin out are drawn as impostors, so a slope keeps
   * the density of `keepDistance` while the modelled trees stay few.
   */
  modelKeep?: number
}

/** Lowest density a cell is generated at, so far cells are never empty. */
const MIN_LEVEL = 1 / 64

/** One over distance, not its square: the square thins the forest 2 km out to one tree in 50 m. The shader fade uses the same curve. */
export function keepAt(d: number, keepDistance: number): number {
  return d <= keepDistance ? 1 : keepDistance / d
}

/** The power-of-two level at or above `keep`, so a cell is regenerated only a few times as the camera nears. */
function levelFor(keep: number): number {
  if (keep >= 1) return 1
  let level = 1
  while (level * 0.5 >= keep && level * 0.5 >= MIN_LEVEL) level *= 0.5
  return level
}

export interface Cell {
  readonly key: number
  readonly cx: number
  readonly cz: number
  /** Density the data was generated at. 0 while not generated. */
  level: number
  wanted: number
  data: CellData | null
  stale: boolean
}

const MAX_CELLS = 4096

export class CellLayer {
  private readonly cells = new Map<number, Cell>()
  private readonly columns: number
  /** Half the box side, metres. */
  readonly half: number
  readonly size: number
  private readonly queue = new Int32Array(MAX_CELLS)
  private readonly queueDistance = new Float32Array(MAX_CELLS)
  private queueLength = 0
  private queueNext = 0
  private readonly evictions = new Int32Array(MAX_CELLS)
  private evictionCount = 0
  private evictRadius = 0
  private evictX = 0
  private evictZ = 0
  generated = 0
  /** Called with each cell once its data is new, and with the box of that cell in world metres. */
  onGenerated: ((cell: Cell, x0: number, z0: number, x1: number, z1: number) => void) | null = null
  /** Called with each cell as it is dropped, before it is forgotten. */
  onDropped: ((cell: Cell) => void) | null = null

  /** @param tallest Height of the tallest instance over its base, in metres. */
  constructor(
    readonly spec: LayerSpec,
    private readonly site: FoliageSite,
    readonly tallest: number,
  ) {
    this.half = site.field.half
    this.size = spec.cellSize
    this.columns = Math.ceil((this.half * 2) / this.size)
  }

  /** Metres across the ground from (x, z) to the nearest point of the cell. */
  nearest(cell: Cell, x: number, z: number): number {
    const x0 = cell.cx * this.size - this.half
    const z0 = cell.cz * this.size - this.half
    const dx = x < x0 ? x0 - x : x > x0 + this.size ? x - x0 - this.size : 0
    const dz = z < z0 ? z0 - z : z > z0 + this.size ? z - z0 - this.size : 0
    return Math.sqrt(dx * dx + dz * dz)
  }

  /** Metres from (x, y, z) to the farthest instance base the cell can hold. */
  farthest(cell: Cell, x: number, y: number, z: number): number {
    const x0 = cell.cx * this.size - this.half
    const z0 = cell.cz * this.size - this.half
    const dx = Math.max(Math.abs(x - x0), Math.abs(x - x0 - this.size))
    const dz = Math.max(Math.abs(z - z0), Math.abs(z - z0 - this.size))
    const data = cell.data
    const dy = data ? Math.max(Math.abs(y - data.minY), Math.abs(y - data.maxY)) : 0
    return Math.sqrt(dx * dx + dy * dy + dz * dz)
  }

  private distanceTo(cx: number, cz: number, x: number, z: number): number {
    const x0 = cx * this.size - this.half
    const z0 = cz * this.size - this.half
    const dx = x < x0 ? x0 - x : x > x0 + this.size ? x - x0 - this.size : 0
    const dz = z < z0 ? z0 - z : z > z0 + this.size ? z - z0 - this.size : 0
    return Math.sqrt(dx * dx + dz * dz)
  }

  /** Call on the 5 Hz timer. */
  plan(x: number, z: number, settings: DrawSettings): void {
    const radius = settings.radius
    this.queueLength = 0
    this.queueNext = 0
    if (radius > 0) {
      const c0 = Math.max(0, Math.floor((x - radius + this.half) / this.size))
      const c1 = Math.min(this.columns - 1, Math.floor((x + radius + this.half) / this.size))
      const r0 = Math.max(0, Math.floor((z - radius + this.half) / this.size))
      const r1 = Math.min(this.columns - 1, Math.floor((z + radius + this.half) / this.size))
      for (let cz = r0; cz <= r1; cz++) {
        for (let cx = c0; cx <= c1; cx++) {
          const d = this.distanceTo(cx, cz, x, z)
          if (d > radius) continue
          const key = cz * this.columns + cx
          let cell = this.cells.get(key)
          const wanted = levelFor(keepAt(d, settings.keepDistance) * (settings.density ?? 1))
          if (!cell) {
            cell = { key, cx, cz, level: 0, wanted, data: null, stale: false }
            this.cells.set(key, cell)
          }
          cell.wanted = wanted
          if ((cell.level < wanted || cell.stale) && this.queueLength < MAX_CELLS) {
            this.insertSorted(this.queueLength++, key, d)
          }
        }
      }
    }
    // Cells a quarter past the radius are dropped; the margin stops a cell
    // on the edge being generated, dropped and generated again.
    this.evictRadius = radius * 1.25
    this.evictX = x
    this.evictZ = z
    this.evictionCount = 0
    this.cells.forEach(this.collectEviction)
    for (let k = 0; k < this.evictionCount; k++) {
      const key = this.evictions[k]!
      const cell = this.cells.get(key)
      if (cell) this.onDropped?.(cell)
      this.cells.delete(key)
    }
  }

  private readonly collectEviction = (cell: Cell): void => {
    if (this.evictionCount >= MAX_CELLS) return
    if (this.distanceTo(cell.cx, cell.cz, this.evictX, this.evictZ) > this.evictRadius) {
      this.evictions[this.evictionCount++] = cell.key
    }
  }

  private insertSorted(length: number, key: number, d: number): void {
    let k = length
    while (k > 0 && this.queueDistance[k - 1]! > d) {
      this.queue[k] = this.queue[k - 1]!
      this.queueDistance[k] = this.queueDistance[k - 1]!
      k--
    }
    this.queue[k] = key
    this.queueDistance[k] = d
  }

  /** Generates queued cells, nearest first, until `clock()` passes `deadline` (ms). @returns True when the queue is empty. */
  work(deadline: number, clock: () => number = () => performance.now()): boolean {
    while (this.queueNext < this.queueLength) {
      if (clock() >= deadline) return false
      const key = this.queue[this.queueNext++]!
      const cell = this.cells.get(key)
      if (!cell) continue
      if (cell.level >= cell.wanted && !cell.stale) continue
      const level = Math.max(cell.wanted, cell.level)
      cell.data = generateCell(this.spec, this.site, cell.cx, cell.cz, level)
      cell.level = level
      cell.stale = false
      this.generated++
      const x0 = cell.cx * this.size - this.half
      const z0 = cell.cz * this.size - this.half
      this.onGenerated?.(cell, x0, z0, x0 + this.size, z0 + this.size)
    }
    return true
  }

  /** Every generated instance whose base is in the box. `scale` is the instance's own, unpacked. */
  visit(x0: number, z0: number, x1: number, z1: number, visit: (x: number, z: number, kind: number, scale: number) => void): void {
    const c0 = Math.max(0, Math.floor((x0 + this.half) / this.size))
    const c1 = Math.min(this.columns - 1, Math.floor((x1 + this.half) / this.size))
    const r0 = Math.max(0, Math.floor((z0 + this.half) / this.size))
    const r1 = Math.min(this.columns - 1, Math.floor((z1 + this.half) / this.size))
    for (let cz = r0; cz <= r1; cz++) {
      for (let cx = c0; cx <= c1; cx++) {
        const data = this.cells.get(cz * this.columns + cx)?.data
        if (!data) continue
        const inst = data.instances
        for (let i = 0; i < data.count; i++) {
          const x = inst[i * 4]!
          const z = inst[i * 4 + 2]!
          if (x < x0 || x > x1 || z < z0 || z > z1) continue
          visit(x, z, data.kinds[i]!, inst[i * 4 + 3]! % 4)
        }
      }
    }
  }

  /** Calls `visit` for every cell with data. */
  forEach(visit: (cell: Cell) => void): void {
    this.cells.forEach((cell) => {
      if (cell.data) visit(cell)
    })
  }

  pending(): number {
    return this.queueLength - this.queueNext
  }

  heightsChanged(x0: number, z0: number, x1: number, z1: number): void {
    // One cell of margin: tree slopes are sampled a few metres around each tree.
    const c0 = Math.max(0, Math.floor((x0 + this.half) / this.size) - 1)
    const c1 = Math.min(this.columns - 1, Math.floor((x1 + this.half) / this.size) + 1)
    const r0 = Math.max(0, Math.floor((z0 + this.half) / this.size) - 1)
    const r1 = Math.min(this.columns - 1, Math.floor((z1 + this.half) / this.size) + 1)
    for (let cz = r0; cz <= r1; cz++) {
      for (let cx = c0; cx <= c1; cx++) {
        const cell = this.cells.get(cz * this.columns + cx)
        if (cell && cell.level > 0) cell.stale = true
      }
    }
  }

  /** Marks for regeneration the generated cells in the box that hold an instance `test` rejects now. */
  staleWhere(x0: number, z0: number, x1: number, z1: number, test: (x: number, z: number) => boolean): void {
    const c0 = Math.max(0, Math.floor((x0 + this.half) / this.size))
    const c1 = Math.min(this.columns - 1, Math.floor((x1 + this.half) / this.size))
    const r0 = Math.max(0, Math.floor((z0 + this.half) / this.size))
    const r1 = Math.min(this.columns - 1, Math.floor((z1 + this.half) / this.size))
    this.cells.forEach((cell) => {
      const data = cell.data
      if (!data || cell.stale || cell.cx < c0 || cell.cx > c1 || cell.cz < r0 || cell.cz > r1) return
      const inst = data.instances
      for (let i = 0; i < data.count; i++) {
        if (!test(inst[i * 4]!, inst[i * 4 + 2]!)) continue
        cell.stale = true
        return
      }
    })
  }

  held(): number {
    let total = 0
    this.cells.forEach((cell) => {
      total += cell.data ? cell.data.count : 0
    })
    return total
  }
}
