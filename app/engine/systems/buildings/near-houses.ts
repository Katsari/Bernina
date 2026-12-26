/**
 * The near house models round the viewer: square cells of houses, each one
 * mesh built in slices through the streamer, nearest first, and dropped
 * again well behind. A house is drawn near while its centre lies within the
 * cut; past it the far boxes draw it. The cut shrinks to stop short of any
 * cell still waiting to be built, so no house is ever drawn by neither.
 */
import { Mesh, type Material } from 'three/webgpu'
import { buildHouse, type HouseExtras } from '../../buildings/house-model'
import { HouseMesh } from '../../buildings/house-mesh'
import type { BuildingLayout } from '../../buildings/layout'
import { KIND, regionAt, windowColumns } from '../../buildings/styles'
import type { LitWindowPlan } from '../../buildings/windows'
import { houseGeometry } from './house-geometry'
import { staticGroup } from '../static-group'
import type { Tier } from '../../render/settings'

/** Metres from the viewer within which houses are drawn by their near models, per tier. */
export const NEAR_REACH: Record<Tier, number> = { high: 150, ultra: 320 }
/** Metres; each cell is one draw in the scene and in every shadow cascade it reaches. */
const CELL = 128
/** Cells are built this far past the cut, and dropped past the cut plus `DROP`, metres. */
const AHEAD = 110
const DROP = 240
/** Houses checked against the clock once per this many. */
const CLOCK_EVERY = 2
/** Keeps a lagging cell's houses out of the cut while the viewer closes in, metres. */
const LAG_MARGIN = 30

interface Cell {
  key: number
  x0: number
  z0: number
  members: number[]
  mesh: Mesh | null
  /** Rebuild waiting: the houses moved since the mesh was built. */
  stale: boolean
}

interface Job {
  cell: Cell
  mesh: HouseMesh
  next: number
}

export interface Station {
  name: string
  building: number
  x: number
  z: number
}

export class NearHouses {
  readonly group = staticGroup()
  private readonly cells = new Map<number, Cell>()
  private readonly byCell = new Map<number, number[]>()
  private readonly grid: number
  private readonly half: number
  private readonly lit = new Map<number, Set<number>>()
  private readonly platform = new Map<number, number>()
  private readonly names = new Map<number, string>()
  private job: Job | null = null
  private wanted: Cell[] = []
  private triangles = 0

  constructor(
    private readonly layout: BuildingLayout,
    private readonly material: Material,
    worldSize: number,
    plan: LitWindowPlan | null,
    stations: readonly Station[],
  ) {
    this.group.name = 'near-houses'
    this.grid = Math.ceil(worldSize / CELL)
    this.half = worldSize / 2
    const { centres, count } = layout.parts
    for (let i = 0; i < count; i++) {
      if (layout.landmarkOf[i]! >= 0) continue
      const key = this.keyOf(centres[i * 2]!, centres[i * 2 + 1]!)
      let list = this.byCell.get(key)
      if (!list) this.byCell.set(key, (list = []))
      list.push(i)
    }
    if (plan) {
      const { size, extra } = layout.walls
      const facade = extra.aFacade!.data
      for (let k = 0; k < plan.owner.length; k++) {
        const i = plan.owner[k]!
        const face = plan.place[k * 3]!
        const cols = windowColumns(face < 2 ? size[i * 4]! : size[i * 4 + 2]!, facade[i * 4]!)
        let set = this.lit.get(i)
        if (!set) this.lit.set(i, (set = new Set()))
        set.add(litKey(face, plan.place[k * 3 + 1]! % cols, plan.place[k * 3 + 2]!))
      }
    }
    for (const station of stations) {
      const i = station.building
      if ((layout.parts.flags[i]! & 7) !== KIND.station) continue
      const a = layout.parts.angle[i]!
      const dx = station.x - centres[i * 2]!
      const dz = station.z - centres[i * 2 + 1]!
      // Into the part's own axes; faces 0 to 3 look along +z, -z, +x, -x.
      const u = dx * Math.cos(a) + dz * Math.sin(a)
      const v = -dx * Math.sin(a) + dz * Math.cos(a)
      this.platform.set(i, Math.abs(v) >= Math.abs(u) ? (v > 0 ? 0 : 1) : u > 0 ? 2 : 3)
      this.names.set(i, station.name)
    }
  }

  private keyOf(x: number, z: number): number {
    const cx = Math.min(this.grid - 1, Math.max(0, Math.floor((x + this.half) / CELL)))
    const cz = Math.min(this.grid - 1, Math.max(0, Math.floor((z + this.half) / CELL)))
    return cz * this.grid + cx
  }

  /** Metres from (x, z) to the nearest point of the cell. */
  private distance(cell: Cell, x: number, z: number): number {
    const dx = Math.max(cell.x0 - x, 0, x - cell.x0 - CELL)
    const dz = Math.max(cell.z0 - z, 0, z - cell.z0 - CELL)
    return Math.hypot(dx, dz)
  }

  /** On the 5 Hz tick: which cells the viewer at (x, z) needs, nearest first; far ones are dropped. */
  update(x: number, z: number, reach: number): void {
    const want = reach + AHEAD
    const r = Math.ceil(want / CELL) + 1
    const cx = Math.floor((x + this.half) / CELL)
    const cz = Math.floor((z + this.half) / CELL)
    const wanted: Cell[] = []
    for (let gz = Math.max(0, cz - r); gz <= Math.min(this.grid - 1, cz + r); gz++) {
      for (let gx = Math.max(0, cx - r); gx <= Math.min(this.grid - 1, cx + r); gx++) {
        const key = gz * this.grid + gx
        const members = this.byCell.get(key)
        if (!members) continue
        let cell = this.cells.get(key)
        if (!cell) {
          const probe: Cell = { key, x0: gx * CELL - this.half, z0: gz * CELL - this.half, members, mesh: null, stale: false }
          if (this.distance(probe, x, z) > want) continue
          this.cells.set(key, (cell = probe))
        }
        if (cell.mesh === null || cell.stale) wanted.push(cell)
      }
    }
    wanted.sort((p, q) => this.distance(p, x, z) - this.distance(q, x, z))
    this.wanted = wanted
    for (const [key, cell] of this.cells) {
      if (this.distance(cell, x, z) <= reach + DROP) continue
      if (this.job?.cell === cell) this.job = null
      this.free(cell)
      this.cells.delete(key)
    }
  }

  /** The cut for a viewer at (x, z): `reach`, or less while a needed cell is still unbuilt. */
  cutAt(x: number, z: number, reach: number): number {
    let cut = reach
    for (const cell of this.wanted) {
      if (cell.mesh !== null) continue
      cut = Math.min(cut, Math.max(0, this.distance(cell, x, z) - LAG_MARGIN))
    }
    return cut
  }

  /** Shows only the cells with a house centre that may lie within `cut` of (x, z); a hidden one costs no draw. */
  show(x: number, z: number, cut: number): void {
    for (const cell of this.cells.values()) if (cell.mesh) cell.mesh.visible = this.distance(cell, x, z) < cut
  }

  /** The houses of these parts moved: their cells are rebuilt, the old meshes kept until then. */
  moved(parts: Iterable<number>): void {
    const { centres } = this.layout.parts
    for (const i of parts) {
      const cell = this.cells.get(this.keyOf(centres[i * 2]!, centres[i * 2 + 1]!))
      const job = this.job
      if (job && job.cell === cell) {
        job.mesh = new HouseMesh(job.mesh.ox, job.mesh.oy, job.mesh.oz, 1024 * cell.members.length)
        job.next = 0
      }
      if (cell?.mesh) {
        cell.stale = true
        if (!this.wanted.includes(cell)) this.wanted.push(cell)
      }
    }
  }

  /** True while cells wait to be built. */
  pending(): boolean {
    return this.job !== null || this.wanted.length > 0
  }

  /** Builds houses until `deadline` (a `performance.now()` time); true while more waits. */
  step(deadline: number): boolean {
    let n = 0
    for (;;) {
      if (!this.job) {
        const cell = this.wanted.shift()
        if (!cell) return false
        if (!this.cells.has(cell.key)) continue
        this.job = { cell, mesh: new HouseMesh(cell.x0 + CELL / 2, 0, cell.z0 + CELL / 2, 1024 * cell.members.length), next: 0 }
      }
      const job = this.job
      while (job.next < job.cell.members.length) {
        const i = job.cell.members[job.next++]!
        const { centres } = this.layout.parts
        buildHouse(this.layout, i, this.extras(i), job.mesh, regionAt(centres[i * 2]!, centres[i * 2 + 1]!))
        if (++n % CLOCK_EVERY === 0 && performance.now() > deadline) return true
      }
      this.finish(job)
      this.job = null
      if (performance.now() > deadline) return this.wanted.length > 0
    }
  }

  private extras(i: number): HouseExtras {
    const set = this.lit.get(i)
    return { lit: set ? (face, col, row) => set.has(litKey(face, col, row)) : () => false, platformFace: this.platform.get(i) ?? -1, stationName: this.names.get(i) ?? null }
  }

  private finish(job: Job): void {
    const { cell, mesh } = job
    this.free(cell)
    cell.stale = false
    const geometry = houseGeometry(mesh)
    if (!geometry) return
    const m = new Mesh(geometry, this.material)
    m.name = 'near-houses-cell'
    m.position.set(mesh.ox, mesh.oy, mesh.oz)
    m.matrixAutoUpdate = false
    m.updateMatrix()
    m.updateMatrixWorld(true)
    m.castShadow = true
    m.receiveShadow = true
    cell.mesh = m
    this.triangles += (geometry.index?.count ?? 0) / 3
    this.group.add(m)
  }

  private free(cell: Cell): void {
    if (!cell.mesh) return
    const index = cell.mesh.geometry.getIndex()
    this.triangles -= (index?.count ?? 0) / 3
    cell.mesh.removeFromParent()
    cell.mesh.geometry.dispose()
    cell.mesh = null
  }

  stats(): { cells: number; triangles: number; waiting: number } {
    let cells = 0
    for (const cell of this.cells.values()) if (cell.mesh) cells++
    return { cells, triangles: this.triangles, waiting: this.wanted.length }
  }

  dispose(): void {
    for (const cell of this.cells.values()) this.free(cell)
    this.cells.clear()
    this.job = null
    this.wanted = []
    this.group.removeFromParent()
  }
}

function litKey(face: number, col: number, row: number): number {
  return face * 100000 + col * 100 + row
}
