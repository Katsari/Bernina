/**
 * The landmarks of the line, each made in code on its OSM footprints
 * (`buildings/landmark-models.ts`): one mesh per landmark, drawn by the house
 * material, its lit windows included. Floors are dug into the slope on a
 * stone footing and rebuilt when real heights move the ground under them.
 */
import { BufferGeometry, Mesh, type Material } from 'three/webgpu'
import { toWorld } from '../../geo'
import type { Heightfield } from '../../terrain/heightfield'
import type { LandmarkLookup } from '../../buildings/layout'
import { HouseMesh } from '../../buildings/house-mesh'
import { LandmarkKit } from '../../buildings/landmark-kit'
import { LANDMARKS, type LandmarkSpec, type Rect } from '../../buildings/landmark-models'
import { houseGeometry } from './house-geometry'
import { staticGroup } from '../static-group'

/** Most a landmark stands above the uphill corner of its ground; the rest is dug in. */
const DIG_IN = 3
const FOOTING_MARGIN = 0.8
const REGROUND_STEP = 0.05

export interface GroundBox {
  x: number
  z: number
  ux: number
  uz: number
  hw: number
  hd: number
}

interface Placed {
  spec: LandmarkSpec
  x: number
  z: number
  ux: number
  uz: number
  floors: number[]
  lows: number[]
  mesh: Mesh | null
  top: number
  radius: number
}

export class Landmarks implements LandmarkLookup {
  readonly group = staticGroup()
  private readonly placed: Placed[]
  private readonly byHash = new Map<number, number>()

  /** @param material The house material; not owned. */
  constructor(
    private readonly field: Heightfield,
    private readonly drawDistance: number,
    private readonly material: Material,
    specs: readonly LandmarkSpec[] = LANDMARKS,
  ) {
    this.group.name = 'landmarks'
    this.placed = specs.map((spec, index) => {
      const c = toWorld(spec.centre[0], spec.centre[1], 0)
      const a = toWorld(spec.axis[0], spec.axis[1], 0)
      const l = Math.hypot(a.x - c.x, a.z - c.z)
      const p: Placed = { spec, x: c.x, z: c.z, ux: (a.x - c.x) / l, uz: (a.z - c.z) / l, floors: [], lows: [], mesh: null, top: -Infinity, radius: 0 }
      for (const piece of spec.pieces) this.byHash.set(piece.hash, index)
      for (const piece of spec.pieces) {
        for (const [x0, x1, z0, z1] of [...piece.boxes, ...(piece.yards ?? [])]) {
          p.radius = Math.max(p.radius, Math.hypot(x0, z0), Math.hypot(x1, z0), Math.hypot(x0, z1), Math.hypot(x1, z1))
        }
      }
      return p
    })
    for (const p of this.placed) this.build(p)
  }

  /** -1 when no landmark replaces it. */
  landmarkOf(hash: number): number {
    return this.byHash.get(hash) ?? -1
  }

  topOf(index: number): number {
    return this.placed[index]!.top
  }

  get count(): number {
    return this.placed.length
  }

  private world(p: Placed, x: number, z: number): [number, number] {
    return [p.x + p.ux * x - p.uz * z, p.z + p.uz * x + p.ux * z]
  }

  groundBoxes(): { landmark: string; osm: number; hash: number; yard: boolean; box: GroundBox }[] {
    const out: { landmark: string; osm: number; hash: number; yard: boolean; box: GroundBox }[] = []
    for (const p of this.placed) {
      for (const piece of p.spec.pieces) {
        const add = (r: Rect, yard: boolean) => {
          const [x, z] = this.world(p, (r[0] + r[1]) / 2, (r[2] + r[3]) / 2)
          out.push({ landmark: p.spec.name, osm: piece.osm, hash: piece.hash, yard, box: { x, z, ux: p.ux, uz: p.uz, hw: (r[1] - r[0]) / 2, hd: (r[3] - r[2]) / 2 } })
        }
        for (const r of piece.boxes) add(r, false)
        for (const r of piece.yards ?? []) add(r, true)
      }
    }
    return out
  }

  floors(): number[][] {
    return this.placed.map((p) => p.floors.slice())
  }

  private ground(p: Placed): { floors: number[]; lows: number[] } {
    const floors: number[] = []
    const lows: number[] = []
    for (const piece of p.spec.pieces) {
      let high = -Infinity
      let low = Infinity
      const corners = (rects: readonly Rect[], use: (g: number) => void) => {
        for (const [x0, x1, z0, z1] of rects) {
          for (const [x, z] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as const) use(this.field.sampleHeight(...this.world(p, x, z)))
        }
      }
      corners(piece.boxes, (g) => {
        high = Math.max(high, g)
        low = Math.min(low, g)
      })
      corners(piece.yards ?? [], (g) => {
        low = Math.min(low, g)
      })
      const [b0, b1, c0, c1] = piece.boxes[0]!
      const middle = this.field.sampleHeight(...this.world(p, (b0 + b1) / 2, (c0 + c1) / 2))
      floors.push(Math.max(middle, high - DIG_IN))
      lows.push(low)
    }
    return { floors, lows }
  }

  private build(p: Placed): void {
    const { floors, lows } = this.ground(p)
    p.floors = floors
    p.lows = lows
    const base = floors[0]!
    const mesh = new HouseMesh(p.x, base, p.z, 16384)
    const kit = new LandmarkKit(mesh, p.x, base, p.z, Math.atan2(p.uz, p.ux))
    p.spec.pieces.forEach((piece, i) => {
      kit.lift = floors[i]! - base
      kit.frame()
      piece.build(kit, floors[i]! - lows[i]! + FOOTING_MARGIN)
    })
    const geometry = houseGeometry(mesh) ?? new BufferGeometry()
    if (p.mesh) {
      p.mesh.geometry.dispose()
      p.mesh.geometry = geometry
    } else {
      p.mesh = new Mesh(geometry, this.material)
      p.mesh.name = `landmark ${p.spec.name}`
      p.mesh.castShadow = true
      p.mesh.receiveShadow = true
      p.mesh.visible = false
      p.mesh.matrixAutoUpdate = false
      this.group.add(p.mesh)
    }
    p.mesh.position.set(p.x, base, p.z)
    p.mesh.updateMatrix()
    p.mesh.updateMatrixWorld()
    p.top = base + kit.top
  }

  /** Rebuilds the landmarks whose ground moved. Returns true when any did. */
  reground(): boolean {
    let moved = false
    for (const p of this.placed) {
      const { floors, lows } = this.ground(p)
      if (floors.some((f, i) => Math.abs(f - p.floors[i]!) > REGROUND_STEP || Math.abs(lows[i]! - p.lows[i]!) > REGROUND_STEP)) {
        this.build(p)
        moved = true
      }
    }
    return moved
  }

  /**
   * Shows the landmarks within the draw distance of (x, z).
   * @param off Hides every landmark, for before and after timings.
   */
  update(x: number, z: number, off = false): void {
    for (const p of this.placed) p.mesh!.visible = !off && Math.hypot(p.x - x, p.z - z) < this.drawDistance + p.radius
  }

  /** Meshes drawn now. */
  get drawn(): number {
    let n = 0
    for (const p of this.placed) n += p.mesh!.visible ? 1 : 0
    return n
  }

  /** Triangles of the landmark bodies drawn now. */
  triangles(): number {
    let n = 0
    for (const p of this.placed) if (p.mesh!.visible) n += (p.mesh!.geometry.index?.count ?? 0) / 3
    return n
  }

  /** Every mesh, for compiling ahead of use. */
  meshes(): Mesh[] {
    return this.placed.map((p) => p.mesh!)
  }

  dispose(): void {
    for (const p of this.placed) {
      p.mesh?.geometry.dispose()
    }
    this.group.removeFromParent()
  }
}
