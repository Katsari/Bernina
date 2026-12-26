/**
 * The props of the village plan (`buildings/props.ts`) baked into square
 * cells: each cell is one mesh of every prop model in it, copied, placed and
 * scaled, drawn by the house material, so a town's props cost a few draws and
 * exactly their own triangles. Cells are built through the streamer nearest
 * first and dropped well behind; only cells near the viewer cast shadows.
 *
 * Each prop vertex carries its prop's position as its house centre, so the
 * material draws a prop only within the draw distance of the viewer.
 */
import { Mesh, type Material } from 'three/webgpu'
import { HouseMesh } from '../../buildings/house-mesh'
import { linearColor } from '../../buildings/layout'
import { buildPropModel } from '../../buildings/prop-models'
import { placeProp, type LifeInput, type LifePlan } from '../../buildings/props'
import { staticGroup } from '../static-group'
import { houseGeometry } from './house-geometry'

/** Metres; each cell is one draw in the scene and in each shadow cascade it reaches. */
const CELL = 512
/** Cells are built this far past the draw distance and dropped past `DROP`, metres. */
const AHEAD = 80
const DROP = 200
/** Recipes copied between clock checks. */
const CLOCK_EVERY = 64

interface Template {
  positions: Float32Array
  normals: Float32Array
  colors: Float32Array
  surf: Float32Array
  indices: Uint32Array
}

interface Cell {
  key: number
  x0: number
  z0: number
  members: number[]
  mesh: Mesh | null
  stale: boolean
}

interface Job {
  cell: Cell
  mesh: HouseMesh
  next: number
}

export class PropCells {
  readonly group = staticGroup()
  private readonly templates = new Map<number, Template>()
  private readonly place: Float32Array
  private readonly size: Float32Array
  private readonly tint: Float32Array
  private readonly cells = new Map<number, Cell>()
  private readonly byCell = new Map<number, number[]>()
  private readonly grid: number
  private readonly half: number
  private wanted: Cell[] = []
  private job: Job | null = null
  private triangles = 0

  /** @param material The house material, its cut at the prop draw distance; not owned. */
  constructor(
    private readonly plan: LifePlan,
    private readonly input: LifeInput,
    private readonly material: Material,
    worldSize: number,
    private readonly drawDistance: number,
  ) {
    this.group.name = 'props'
    this.grid = Math.ceil(worldSize / CELL)
    this.half = worldSize / 2
    const count = plan.kinds.length / 2
    this.place = new Float32Array(count * 4)
    this.size = new Float32Array(count * 4)
    this.tint = new Float32Array(count * 3)
    for (let k = 0; k < count; k++) {
      placeProp(plan, k, input, this.place, this.size)
      linearColor(plan.colors[k]!, this.tint, k * 3)
      const key = this.keyOf(this.place[k * 4]!, this.place[k * 4 + 2]!)
      let list = this.byCell.get(key)
      if (!list) this.byCell.set(key, (list = []))
      list.push(k)
    }
  }

  private keyOf(x: number, z: number): number {
    const cx = Math.min(this.grid - 1, Math.max(0, Math.floor((x + this.half) / CELL)))
    const cz = Math.min(this.grid - 1, Math.max(0, Math.floor((z + this.half) / CELL)))
    return cz * this.grid + cx
  }

  private distance(cell: Cell, x: number, z: number): number {
    const dx = Math.max(cell.x0 - x, 0, x - cell.x0 - CELL)
    const dz = Math.max(cell.z0 - z, 0, z - cell.z0 - CELL)
    return Math.hypot(dx, dz)
  }

  private template(model: number): Template {
    let t = this.templates.get(model)
    if (!t) {
      const data = buildPropModel(model).finish()
      t = { positions: data.positions, normals: data.normals, colors: data.colors, surf: data.surf, indices: data.indices }
      this.templates.set(model, t)
    }
    return t
  }

  /**
   * On the 5 Hz tick: which cells the viewer at (x, z) needs, nearest first;
   * far ones are dropped. Cells within `shadowReach` cast shadows.
   */
  update(x: number, z: number, shadowReach: number): void {
    const want = this.drawDistance + AHEAD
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
      const d = this.distance(cell, x, z)
      if (cell.mesh) {
        cell.mesh.visible = d < this.drawDistance
        cell.mesh.castShadow = d < shadowReach
      }
      if (d <= this.drawDistance + DROP) continue
      if (this.job?.cell === cell) this.job = null
      this.free(cell)
      this.cells.delete(key)
    }
  }

  /** True while cells wait to be built. */
  pending(): boolean {
    return this.job !== null || this.wanted.length > 0
  }

  /** Copies props into cells until `deadline` (a `performance.now()` time); true while more waits. */
  step(deadline: number): boolean {
    let n = 0
    for (;;) {
      if (!this.job) {
        const cell = this.wanted.shift()
        if (!cell) return false
        if (!this.cells.has(cell.key)) continue
        this.job = { cell, mesh: new HouseMesh(cell.x0 + CELL / 2, 0, cell.z0 + CELL / 2, Math.min(64 * cell.members.length, 65536)), next: 0 }
      }
      const job = this.job
      while (job.next < job.cell.members.length) {
        this.copy(job.mesh, job.cell.members[job.next++]!)
        if (++n % CLOCK_EVERY === 0 && performance.now() > deadline) return true
      }
      this.finish(job)
      this.job = null
      if (performance.now() > deadline) return this.wanted.length > 0
    }
  }

  /** Prop `k`'s model into `mesh`, placed and scaled as its recipe stands now. */
  private copy(mesh: HouseMesh, k: number): void {
    const sx = this.size[k * 4]!
    if (sx === 0) return
    const sy = this.size[k * 4 + 1]!
    const sz = this.size[k * 4 + 2]!
    const lean = this.size[k * 4 + 3]!
    const px = this.place[k * 4]!
    const py = this.place[k * 4 + 1]!
    const pz = this.place[k * 4 + 2]!
    const c = Math.cos(this.place[k * 4 + 3]!)
    const s = Math.sin(this.place[k * 4 + 3]!)
    const t = this.template(this.plan.kinds[k * 2]!)
    const tint = [this.tint[k * 3]!, this.tint[k * 3 + 1]!, this.tint[k * 3 + 2]!]
    mesh.setHouse({ x: px, z: pz, eaves: 50, plinth: 0, seed: this.plan.kinds[k * 2 + 1]! % 1 })
    const base = mesh.vertexCount
    const rgb = [0, 0, 0]
    for (let v = 0; v < t.positions.length / 3; v++) {
      const x = t.positions[v * 3]! * sx
      const y = t.positions[v * 3 + 1]! * sy + x * lean
      const z = t.positions[v * 3 + 2]! * sz
      // A scaled model's normals scale by the inverse; a lean tilts them back along x.
      let nx = t.normals[v * 3]! / sx
      let ny = t.normals[v * 3 + 1]! / sy
      let nz = t.normals[v * 3 + 2]! / sz
      nx -= ny * lean
      const l = Math.hypot(nx, ny, nz) || 1
      nx /= l
      ny /= l
      nz /= l
      const r = t.colors[v * 3]!
      const g = t.colors[v * 3 + 1]!
      const b = t.colors[v * 3 + 2]!
      // Parts drawn pure white take the prop's own colour.
      const white = r + g + b > 2.99
      rgb[0] = white ? tint[0]! : r
      rgb[1] = white ? tint[1]! : g
      rgb[2] = white ? tint[2]! : b
      // Surface u grows with the x scale, so a stretched wall keeps its stones at their real size.
      mesh.vertex(px + c * x - s * z, py + y, pz + s * x + c * z, c * nx - s * nz, ny, s * nx + c * nz, rgb, t.surf[v * 4]!, t.surf[v * 4 + 1]! * sx, t.surf[v * 4 + 2]!, t.surf[v * 4 + 3]!)
    }
    for (let i = 0; i < t.indices.length; i += 3) mesh.triangle(base + t.indices[i]!, base + t.indices[i + 1]!, base + t.indices[i + 2]!)
  }

  private finish(job: Job): void {
    const { cell, mesh } = job
    this.free(cell)
    cell.stale = false
    const geometry = houseGeometry(mesh)
    if (!geometry) return
    const m = new Mesh(geometry, this.material)
    m.name = 'props-cell'
    m.position.set(mesh.ox, mesh.oy, mesh.oz)
    m.matrixAutoUpdate = false
    m.updateMatrix()
    m.updateMatrixWorld(true)
    m.castShadow = false
    m.receiveShadow = true
    cell.mesh = m
    this.triangles += (geometry.index?.count ?? 0) / 3
    this.group.add(m)
  }

  private free(cell: Cell): void {
    if (!cell.mesh) return
    this.triangles -= (cell.mesh.geometry.index?.count ?? 0) / 3
    cell.mesh.removeFromParent()
    cell.mesh.geometry.dispose()
    cell.mesh = null
  }

  /**
   * Sets every prop `pick` accepts (by recipe number and where it stands) on
   * the ground again; their cells are rebuilt, the old meshes kept until then.
   */
  replace(pick: (k: number, x: number, z: number) => boolean): void {
    for (const [key, members] of this.byCell) {
      let moved = false
      for (const k of members) {
        if (!pick(k, this.place[k * 4]!, this.place[k * 4 + 2]!)) continue
        placeProp(this.plan, k, this.input, this.place, this.size)
        moved = true
      }
      const cell = this.cells.get(key)
      if (!moved || !cell) continue
      if (this.job?.cell === cell) this.job = null
      if (cell.mesh) {
        cell.stale = true
        if (!this.wanted.includes(cell)) this.wanted.push(cell)
      }
    }
  }

  get total(): number {
    return this.plan.kinds.length / 2
  }

  stats(): { cells: number; drawn: number; triangles: number } {
    let cells = 0
    let drawn = 0
    for (const cell of this.cells.values()) {
      if (!cell.mesh) continue
      cells++
      if (cell.mesh.visible) drawn++
    }
    return { cells, drawn, triangles: this.triangles }
  }

  dispose(): void {
    for (const cell of this.cells.values()) this.free(cell)
    this.cells.clear()
    this.job = null
    this.wanted = []
    this.group.removeFromParent()
  }
}
