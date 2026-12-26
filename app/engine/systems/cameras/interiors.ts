/**
 * The car a rider is in and, while walking toward an open gangway, the next
 * car with the bellows between them. Drawn in the world's scene in front of
 * everything (`materials/nodes/lib/near-layer.ts`), lit by the sun and sky
 * like the world, so the sun falls through the windows past the car's own
 * shell, which still casts its shadow from the caster layer.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  Vector3,
  type MeshPhysicalNodeMaterial,
  type Scene,
} from 'three/webgpu'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from '../../materials/nodes/handle'
import { createInteriorMaterial, createInteriorUniforms, type InteriorUniforms } from '../../materials/nodes/interior'
import { palette } from '../../palette'
import type { BuiltCar } from '../../train/interiors/build'
import { carPlan, DOOR_HEIGHT, GANGWAY_HALF, type CarPlan, type Variant } from '../../train/interiors/plans'
import { SEGMENT_ATTRIBUTE, SURFACE, SURFACE_ATTRIBUTE } from '../../train/interiors/surfaces'
import type { InteriorModelSet } from '../../train/models'

/** Cars drawn at once: the one the eye is in and the neighbour through a gangway. */
export const SLOTS = 2
/** Metres a second a sliding door moves. */
const DOOR_SPEED = 1.6

/** A bellows tunnel between two car ends, rewritten each frame the pair is drawn. */
export class GangwayTube {
  static readonly RINGS = 7
  static readonly AROUND = 12
  readonly mesh: Mesh
  private readonly positions: Float32Array
  private readonly normals: Float32Array
  private readonly a = new Vector3()
  private readonly b = new Vector3()

  constructor(material: MeshPhysicalNodeMaterial) {
    const quads = (GangwayTube.RINGS - 1) * (GangwayTube.AROUND + 1)
    const vertices = quads * 6
    this.positions = new Float32Array(vertices * 3)
    this.normals = new Float32Array(vertices * 3)
    const colours = new Float32Array(vertices * 3)
    const surfaces = new Float32Array(vertices)
    const bellows = new Color(palette.gangwayLining)
    const plate = new Color(palette.interiorFloor)
    for (let q = 0; q < quads; q++) {
      const floor = q % (GangwayTube.AROUND + 1) === GangwayTube.AROUND
      const c = floor ? plate : bellows
      for (let v = 0; v < 6; v++) colours.set([c.r, c.g, c.b], (q * 6 + v) * 3)
      if (floor) surfaces.fill(SURFACE.ribbed, q * 6, q * 6 + 6)
    }
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(this.positions, 3).setUsage(DynamicDrawUsage))
    geometry.setAttribute('normal', new BufferAttribute(this.normals, 3).setUsage(DynamicDrawUsage))
    geometry.setAttribute('color', new BufferAttribute(colours, 3))
    const surface = new BufferAttribute(surfaces, 1)
    geometry.setAttribute(SURFACE_ATTRIBUTE, surface)
    geometry.setAttribute(SEGMENT_ATTRIBUTE, surface)
    this.mesh = new Mesh(geometry, material)
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.mesh.receiveShadow = true
    this.mesh.name = 'coach-gangway'
  }

  /** A point of the passage's section: `k` in 0..AROUND-1 round the walls and arch from floor right to floor left. */
  private section(k: number, inset: number, floor: number, out: Vector3): Vector3 {
    const n = GangwayTube.AROUND
    const t = k / (n - 1)
    // Keep the floor corners at full width so the bridge floor stays flat and gap-free; ease bellows folds up the walls.
    const wallFold = inset * Math.sin(t * Math.PI)
    const w = GANGWAY_HALF + 0.12 - wallFold
    const top = floor + DOOR_HEIGHT + 0.12 - wallFold
    const r = 0.25
    if (t < 0.3) return out.set(w, floor + ((top - r - floor) * t) / 0.3, 0)
    if (t > 0.7) return out.set(-w, floor + ((top - r - floor) * (1 - t)) / 0.3, 0)
    const u = (t - 0.3) / 0.4
    return out.set(Math.cos(u * Math.PI) * w, top - r + Math.sin(u * Math.PI) * r, 0)
  }

  /**
   * Draws the passage from car A's end at `zA` (A's frame, where the mesh
   * sits) to car B's end at `zB` in B's frame; `bToA` takes B's frame to A's.
   */
  update(zA: number, floorA: number, zB: number, floorB: number, bToA: Matrix4): void {
    const n = GangwayTube.AROUND
    const rings = GangwayTube.RINGS
    let o = 0
    const p = this.positions
    const nm = this.normals
    const put = (v: Vector3, nx: number, ny: number, nz: number) => {
      p[o] = v.x
      p[o + 1] = v.y
      p[o + 2] = v.z
      nm[o] = nx
      nm[o + 1] = ny
      nm[o + 2] = nz
      o += 3
    }
    const point = (ring: number, k: number, out: Vector3) => {
      const t = ring / (rings - 1)
      const fold = ring > 0 && ring < rings - 1 ? (ring % 2 === 0 ? 0.045 : 0) : 0
      const idx = k % n
      this.section(idx, fold, floorA, out)
      const ax = out.x
      const ay = out.y
      this.section(idx, fold, floorB, out)
      // Tuck each end 3 cm into its car's end reveal so curves never open a hairline crack at the door jamb.
      const zAIn = zA - Math.sign(zA) * 0.03
      const zBIn = zB - Math.sign(zB) * 0.03
      out.z = zBIn
      out.applyMatrix4(bToA)
      out.set(ax + (out.x - ax) * t, ay + (out.y - ay) * t, zAIn + (out.z - zAIn) * t)
      return out
    }
    for (let r = 0; r + 1 < rings; r++) {
      for (let k = 0; k < n; k++) {
        const k1 = (k + 1) % n
        const a0 = point(r, k, this.a)
        const ax0 = a0.x, ay0 = a0.y, az0 = a0.z
        const b0 = point(r + 1, k, this.b)
        const bx0 = b0.x, by0 = b0.y, bz0 = b0.z
        const a1 = point(r, k1, this.a)
        const ax1 = a1.x, ay1 = a1.y, az1 = a1.z
        const b1 = point(r + 1, k1, this.b)
        // Normals point into the passage: toward its middle line.
        const dx = -(ax0 + ax1) / 2
        const dy = floorA + 1.1 - (ay0 + ay1) / 2
        const l = Math.hypot(dx, dy) || 1
        const floor = k === n - 1
        const nx = floor ? 0 : dx / l
        const ny = floor ? 1 : dy / l
        // Wound so the face is seen from inside.
        const v = this.a
        v.set(ax0, ay0, az0); put(v, nx, ny, 0)
        v.set(ax1, ay1, az1); put(v, nx, ny, 0)
        v.set(b1.x, b1.y, b1.z); put(v, nx, ny, 0)
        v.set(ax0, ay0, az0); put(v, nx, ny, 0)
        v.set(b1.x, b1.y, b1.z); put(v, nx, ny, 0)
        v.set(bx0, by0, bz0); put(v, nx, ny, 0)
      }
    }
    const g = this.mesh.geometry
    g.setDrawRange(0, o / 3)
    g.getAttribute('position').needsUpdate = true
    g.getAttribute('normal').needsUpdate = true
    g.computeBoundingSphere()
  }
}

interface SlotMaterials {
  solid: MaterialHandle<MeshPhysicalNodeMaterial>
  glass: MaterialHandle<MeshPhysicalNodeMaterial>
  frost: MaterialHandle<MeshPhysicalNodeMaterial>
}

interface Slot {
  group: Group
  materials: SlotMaterials
  variant: Variant | null
  plan: CarPlan | null
  car: BuiltCar | null
  solid: Mesh
  glass: Mesh
  seats: InstancedMesh[]
  doorSolid: InstancedMesh | null
  doorGlass: InstancedMesh | null
  /** The same panes, frosted, in the doors that stay shut. */
  doorFrost: InstancedMesh | null
  /** How far open each door is, 0 to 1. */
  open: number[]
  /** Doors that stay shut: a gangway door at a closed end. */
  locked: boolean[]
}

const EMPTY = new BufferGeometry()
const HIDDEN = new Matrix4().makeScale(0, 0, 0)

export class RideInteriors {
  readonly group = new Group()
  readonly uniforms: InteriorUniforms = createInteriorUniforms()
  readonly gangway: GangwayTube
  /** Slot 0's materials, then those of the next car, drawn only through the end door. */
  private readonly sets: SlotMaterials[]
  private readonly bellows: MaterialHandle<MeshPhysicalNodeMaterial>
  private readonly slots: Slot[] = []
  private readonly matrix = new Matrix4()

  constructor(frame: FrameUniforms, private readonly models: InteriorModelSet) {
    this.group.name = 'coach-interior'
    this.sets = [false, true].map((throughDoor) => ({
      solid: createInteriorMaterial(frame, this.uniforms, 'ride', { throughDoor }),
      glass: createInteriorMaterial(frame, this.uniforms, 'rideGlass', { throughDoor }),
      frost: createInteriorMaterial(frame, this.uniforms, 'frosted', { throughDoor }),
    }))
    this.bellows = createInteriorMaterial(frame, this.uniforms, 'ride', { throughDoor: true })
    // The bellows are seen from inside and, in a curve, folded; both faces are drawn.
    this.bellows.material.side = DoubleSide
    for (let k = 0; k < SLOTS; k++) {
      const set = this.sets[Math.min(k, 1)]!
      const group = new Group()
      group.matrixAutoUpdate = false
      group.visible = false
      const solid = new Mesh(EMPTY, set.solid.material)
      const glass = new Mesh(EMPTY, set.glass.material)
      glass.renderOrder = 1
      for (const mesh of [solid, glass]) {
        // The meshes surround the camera; their bounds always meet the frustum.
        mesh.frustumCulled = false
        mesh.receiveShadow = true
        group.add(mesh)
      }
      solid.name = 'coach-interior'
      glass.name = 'coach-glass'
      this.slots.push({ group, materials: set, variant: null, plan: null, car: null, solid, glass, seats: [], doorSolid: null, doorGlass: null, doorFrost: null, open: [], locked: [] })
      this.group.add(group)
    }
    this.gangway = new GangwayTube(this.bellows.material)
    this.slots[0]!.group.add(this.gangway.mesh)
  }

  addTo(scene: Scene): void {
    scene.add(this.group)
  }

  /** Puts `variant` in slot `slot`, building it the first time; null hides the slot. */
  show(slot: number, variant: Variant | null): void {
    const s = this.slots[slot]!
    s.group.visible = variant !== null
    if (variant === null || variant === s.variant) return
    const car = this.models.car(variant)
    s.variant = variant
    s.plan = carPlan(variant)
    s.car = car
    s.solid.geometry = car.solid
    s.glass.geometry = car.glass
    for (const mesh of s.seats) {
      s.group.remove(mesh)
      mesh.dispose()
    }
    s.seats = car.seats.map((g) => {
      const mesh = new InstancedMesh(this.models.seat(g.kind, g.handle), s.materials.solid.material, g.matrices.length)
      g.matrices.forEach((m, i) => mesh.setMatrixAt(i, m))
      mesh.instanceMatrix.needsUpdate = true
      mesh.frustumCulled = false
      mesh.receiveShadow = true
      mesh.name = `coach-seats-${g.kind}`
      s.group.add(mesh)
      return mesh
    })
    for (const mesh of [s.doorSolid, s.doorGlass, s.doorFrost]) {
      if (!mesh) continue
      s.group.remove(mesh)
      mesh.dispose()
    }
    const doors = Math.max(1, car.doors.length)
    s.doorSolid = new InstancedMesh(car.doorSolid, s.materials.solid.material, doors)
    s.doorGlass = new InstancedMesh(car.doorGlass, s.materials.glass.material, doors)
    s.doorFrost = new InstancedMesh(car.doorGlass, s.materials.frost.material, doors)
    s.doorGlass.renderOrder = 1
    s.doorSolid.name = 'coach-doors'
    s.doorGlass.name = 'coach-door-glass'
    s.doorFrost.name = 'coach-door-frost'
    for (const mesh of [s.doorSolid, s.doorGlass, s.doorFrost]) {
      mesh.count = car.doors.length
      mesh.frustumCulled = false
      mesh.receiveShadow = true
      mesh.instanceMatrix.setUsage(DynamicDrawUsage)
      s.group.add(mesh)
    }
    s.open = car.doors.map(() => 0)
    s.locked = car.doors.map(() => false)
    this.placeDoors(s)
  }

  plan(slot: number): CarPlan | null {
    const s = this.slots[slot]!
    return s.group.visible ? s.plan : null
  }

  place(slot: number, carMatrix: Matrix4): void {
    const g = this.slots[slot]!.group
    g.matrix.copy(carMatrix)
    g.matrixWorldNeedsUpdate = true
  }

  /** Doors whose side is shut, by index into the car's doors. */
  lockDoors(slot: number, locked: (door: { z: number }) => boolean): void {
    const s = this.slots[slot]!
    if (!s.car) return
    let changed = false
    s.car.doors.forEach((d, i) => {
      const now = locked(d)
      if (now !== s.locked[i]) changed = true
      s.locked[i] = now
    })
    if (changed) this.placeDoors(s)
  }

  /** Whether door `i` of slot `slot` is shut for good, its pane frosted. */
  doorLocked(slot: number, i: number): boolean {
    return this.slots[slot]!.locked[i] ?? false
  }

  /** How open door `i` of slot `slot` is, 0 to 1. */
  doorOpen(slot: number, i: number): number {
    return this.slots[slot]!.open[i] ?? 0
  }

  /** Slides each door toward open when the eye (car frame) is within its reach and it is not locked. */
  updateDoors(slot: number, eyeX: number, eyeZ: number, walking: boolean, dt: number): void {
    const s = this.slots[slot]!
    if (!s.car || !s.group.visible) return
    let moved = false
    s.car.doors.forEach((d, i) => {
      const near = walking && !s.locked[i] && Math.abs(eyeZ - d.z) < d.reach && Math.abs(eyeX - d.x) < 1.2
      const want = near ? 1 : 0
      const now = s.open[i]!
      const next = want > now ? Math.min(want, now + (DOOR_SPEED * dt) / d.width) : Math.max(want, now - (DOOR_SPEED * dt) / d.width)
      if (next !== now) {
        s.open[i] = next
        moved = true
      }
    })
    if (moved) this.placeDoors(s)
  }

  private placeDoors(s: Slot): void {
    s.car!.doors.forEach((d, i) => {
      const t = s.open[i] ?? 0
      const eased = t * t * (3 - 2 * t)
      this.matrix.makeTranslation(d.x + d.slide * eased * (d.width + 0.04), d.y, d.z)
      s.doorSolid!.setMatrixAt(i, this.matrix)
      // A shut end shows no view of whatever stands beyond it: its pane is frosted.
      const locked = s.locked[i] ?? false
      s.doorGlass!.setMatrixAt(i, locked ? HIDDEN : this.matrix)
      s.doorFrost!.setMatrixAt(i, locked ? this.matrix : HIDDEN)
    })
    s.doorSolid!.instanceMatrix.needsUpdate = true
    s.doorGlass!.instanceMatrix.needsUpdate = true
    s.doorFrost!.instanceMatrix.needsUpdate = true
  }

  /** Hides every slot. */
  hide(): void {
    for (const s of this.slots) s.group.visible = false
    this.gangway.mesh.visible = false
  }

  get shown(): boolean {
    return this.slots[0]!.group.visible
  }

  /** Triangles drawn for slot `slot`, seats counted per instance. */
  triangles(slot: number): number {
    const s = this.slots[slot]!
    if (!s.variant) return 0
    const count = (g: BufferGeometry) => (g.index ? g.index.count : g.getAttribute('position').count) / 3
    let n = count(s.solid.geometry) + count(s.glass.geometry)
    for (const mesh of s.seats) n += count(mesh.geometry) * mesh.count
    for (const mesh of [s.doorSolid, s.doorGlass]) if (mesh) n += count(mesh.geometry) * mesh.count
    return n
  }

  dispose(): void {
    for (const s of this.slots) {
      for (const mesh of s.seats) mesh.dispose()
      s.doorSolid?.dispose()
      s.doorGlass?.dispose()
      s.doorFrost?.dispose()
    }
    this.gangway.mesh.geometry.dispose()
    for (const set of this.sets) for (const handle of [set.solid, set.glass, set.frost]) handle.dispose()
    this.bellows.dispose()
    this.group.removeFromParent()
  }
}
