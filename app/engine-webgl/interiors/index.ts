// The ridden car, and while walking its neighbours through open gangways,
// drawn in their own pass after the world with a 5 cm near plane. The scene
// has no fog and no background, so drawing it after the world keeps the
// world's pixels behind the glass.
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  Mesh,
  type MeshToonMaterial,
  Scene,
  Vector3,
} from 'three'
import { createFrostedGlassMaterial, createInteriorGlassMaterial, createInteriorMaterial, MAX_SEGMENTS, SEGMENT_ATTRIBUTE, SURFACE_ATTRIBUTE } from '../materials/interior'
import { glassSky } from '../materials/glass'
import { palette } from '../../engine/palette'
import { buildCar, type BuiltCar } from '../../engine/train/interiors/build'
import { carPlan, DOOR_HEIGHT, GANGWAY_HALF, type CarPlan, type SeatKind, type Variant } from '../../engine/train/interiors/plans'
import { buildSeat } from '../../engine/train/interiors/seats'

/** Cars drawn at once: the one the eye is in and one neighbour each side. */
export const SLOTS = 3
/** Metres a second a sliding door moves. */
const DOOR_SPEED = 1.6
/** Inside, the sun reaches a little less far, so the cabin reads as a room. */
const INSIDE_SUN = 0.7
const NIGHT_FILL = 0.9

const seatGeometries = new Map<string, BufferGeometry>()

function seatGeometry(kind: SeatKind, handle: -1 | 0 | 1): BufferGeometry {
  const key = `${kind}:${handle}`
  let g = seatGeometries.get(key)
  if (!g) {
    g = buildSeat(kind, handle)
    seatGeometries.set(key, g)
  }
  return g
}

/** A bellows tunnel between two car ends, rewritten each frame the pair is drawn. */
export class GangwayTube {
  static readonly RINGS = 7
  static readonly AROUND = 12
  readonly mesh: Mesh
  private readonly positions: Float32Array
  private readonly normals: Float32Array
  private readonly a = new Vector3()
  private readonly b = new Vector3()

  constructor(material: MeshToonMaterial) {
    const quads = (GangwayTube.RINGS - 1) * (GangwayTube.AROUND + 1)
    const vertices = quads * 6
    this.positions = new Float32Array(vertices * 3)
    this.normals = new Float32Array(vertices * 3)
    const colours = new Float32Array(vertices * 3)
    const surfaces = new Float32Array(vertices)
    const bellows = new Color(palette.interiorGasket)
    const plate = new Color(palette.interiorTrim)
    for (let q = 0; q < quads; q++) {
      const floor = q % (GangwayTube.AROUND + 1) === GangwayTube.AROUND
      const c = floor ? plate : bellows
      for (let v = 0; v < 6; v++) colours.set([c.r, c.g, c.b], (q * 6 + v) * 3)
      if (floor) surfaces.fill(7, q * 6, q * 6 + 6)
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
    this.mesh.name = 'coach-gangway'
  }

  /** A point of the passage's section: `k` round from the floor's right edge, `inset` in from the bellows. */
  private section(k: number, inset: number, floor: number, out: Vector3): Vector3 {
    const n = GangwayTube.AROUND
    const w = GANGWAY_HALF + 0.12 - inset
    const top = floor + DOOR_HEIGHT + 0.12 - inset
    if (k === n) return out.set(-w, floor, 0)
    // Up the right side, over a rounded top, down the left side.
    const t = k / (n - 1)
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
      const fold = ring > 0 && ring < rings - 1 ? (ring % 2 === 0 ? 0.06 : 0) : 0
      this.section(k % (n + 1), fold, floorA, out)
      const ax = out.x
      const ay = out.y
      this.section(k % (n + 1), fold, floorB, out)
      out.z = zB
      out.applyMatrix4(bToA)
      out.set(ax + (out.x - ax) * t, ay + (out.y - ay) * t, zA + (out.z - zA) * t)
      return out
    }
    for (let r = 0; r + 1 < rings; r++) {
      for (let k = 0; k <= n; k++) {
        const k1 = k === n ? 0 : k + 1
        const a0 = point(r, k, this.a)
        const ax0 = a0.x, ay0 = a0.y, az0 = a0.z
        const b0 = point(r + 1, k, this.b)
        const bx0 = b0.x, by0 = b0.y, bz0 = b0.z
        const a1 = point(r, k1, this.a)
        const ax1 = a1.x, ay1 = a1.y, az1 = a1.z
        const b1 = point(r + 1, k1, this.b)
        // Normals point into the passage: toward its middle line.
        const mid = (x: number, y: number) => {
          const dx = -x
          const dy = floorA + 1.1 - y
          const l = Math.hypot(dx, dy) || 1
          return [dx / l, dy / l] as const
        }
        const [n0x, n0y] = mid((ax0 + ax1) / 2, (ay0 + ay1) / 2)
        const floor = k === n
        const nx = floor ? 0 : n0x
        const ny = floor ? 1 : n0y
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
    g.getAttribute('position').needsUpdate = true
    g.getAttribute('normal').needsUpdate = true
    g.computeBoundingSphere()
  }
}

interface Slot {
  group: Group
  variant: Variant | null
  plan: CarPlan | null
  solid: Mesh
  glass: Mesh
  glassMaterial: MeshToonMaterial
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

export class TrainInteriors {
  readonly scene = new Scene()
  readonly sun = new DirectionalLight()
  readonly sky = new HemisphereLight()
  readonly gangways: GangwayTube[]
  private readonly material = createInteriorMaterial('coach-interior')
  private readonly gangwayMaterial = createInteriorMaterial('coach-gangway')
  private readonly frostMaterial = createFrostedGlassMaterial('coach-door-frost')
  private readonly slots: Slot[] = []
  private readonly built = new Map<Variant, BuiltCar>()
  private readonly matrix = new Matrix4()
  private readonly warm = new Color(palette.lightWarm)

  constructor() {
    this.scene.name = 'coach-interior'
    for (let k = 0; k < SLOTS; k++) {
      const group = new Group()
      group.matrixAutoUpdate = false
      group.visible = false
      const glassMaterial = createInteriorGlassMaterial(`coach-glass-${k}`)
      const solid = new Mesh(EMPTY, this.material)
      const glass = new Mesh(EMPTY, glassMaterial)
      glass.renderOrder = 1
      for (const mesh of [solid, glass]) {
        // The meshes surround the camera; their bounds always meet the frustum.
        mesh.frustumCulled = false
        group.add(mesh)
      }
      solid.name = 'coach-interior'
      glass.name = 'coach-glass'
      this.slots.push({ group, variant: null, plan: null, solid, glass, glassMaterial, seats: [], doorSolid: null, doorGlass: null, doorFrost: null, open: [], locked: [] })
      this.scene.add(group)
    }
    // The bellows are seen from inside and, in a curve, folded; both faces are drawn.
    this.gangwayMaterial.side = DoubleSide
    this.gangways = [0, 1].map(() => new GangwayTube(this.gangwayMaterial))
    for (const g of this.gangways) this.slots[0]!.group.add(g.mesh)
    this.scene.add(this.sun, this.sky)
  }

  private builtCar(variant: Variant): BuiltCar {
    let car = this.built.get(variant)
    if (!car) {
      car = buildCar(carPlan(variant))
      this.built.set(variant, car)
    }
    return car
  }

  /** Puts `variant` in slot `slot`, building it the first time. */
  show(slot: number, variant: Variant | null): void {
    const s = this.slots[slot]!
    s.group.visible = variant !== null
    if (variant === null || variant === s.variant) return
    const car = this.builtCar(variant)
    s.variant = variant
    s.plan = carPlan(variant)
    s.solid.geometry = car.solid
    s.glass.geometry = car.glass
    for (const mesh of s.seats) {
      s.group.remove(mesh)
      mesh.dispose()
    }
    s.seats = car.seats.map((g) => {
      const mesh = new InstancedMesh(seatGeometry(g.kind, g.handle), this.material, g.matrices.length)
      g.matrices.forEach((m, i) => mesh.setMatrixAt(i, m))
      mesh.instanceMatrix.needsUpdate = true
      mesh.frustumCulled = false
      mesh.name = `coach-seats-${g.kind}`
      s.group.add(mesh)
      return mesh
    })
    for (const mesh of [s.doorSolid, s.doorGlass, s.doorFrost]) {
      if (!mesh) continue
      s.group.remove(mesh)
      mesh.dispose()
    }
    s.doorSolid = new InstancedMesh(car.doorSolid, this.material, Math.max(1, car.doors.length))
    s.doorGlass = new InstancedMesh(car.doorGlass, s.glassMaterial, Math.max(1, car.doors.length))
    s.doorFrost = new InstancedMesh(car.doorGlass, this.frostMaterial, Math.max(1, car.doors.length))
    s.doorGlass.renderOrder = 1
    s.doorSolid.name = 'coach-doors'
    s.doorGlass.name = 'coach-door-glass'
    s.doorFrost.name = 'coach-door-frost'
    for (const mesh of [s.doorSolid, s.doorGlass, s.doorFrost]) {
      mesh.count = car.doors.length
      mesh.frustumCulled = false
      mesh.instanceMatrix.setUsage(DynamicDrawUsage)
      s.group.add(mesh)
    }
    s.open = car.doors.map(() => 0)
    s.locked = car.doors.map(() => false)
    this.placeDoors(s, car)
    const dark = s.glassMaterial.userData.dark as { value: Float32Array }
    dark.value.fill(0)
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
    const car = s.variant ? this.built.get(s.variant) : undefined
    if (!car) return
    let changed = false
    car.doors.forEach((d, i) => {
      const now = locked(d)
      if (now !== s.locked[i]) changed = true
      s.locked[i] = now
    })
    if (changed) this.placeDoors(s, car)
  }

  /** Whether door `i` of slot `slot` is shut for good, its pane frosted. */
  doorLocked(slot: number, i: number): boolean {
    return this.slots[slot]!.locked[i] ?? false
  }

  /** Slides each door toward open when the eye (car frame) is within its reach and it is not locked. */
  updateDoors(slot: number, eyeX: number, eyeZ: number, walking: boolean, dt: number): void {
    const s = this.slots[slot]!
    const car = s.variant ? this.built.get(s.variant) : undefined
    if (!car || !s.group.visible) return
    let moved = false
    car.doors.forEach((d, i) => {
      const near = walking && !s.locked[i] && Math.abs(eyeZ - d.z) < d.reach && Math.abs(eyeX - d.x) < 1.2
      const want = near ? 1 : 0
      const now = s.open[i]!
      const next = want > now ? Math.min(want, now + (DOOR_SPEED * dt) / d.width) : Math.max(want, now - (DOOR_SPEED * dt) / d.width)
      if (next !== now) {
        s.open[i] = next
        moved = true
      }
    })
    if (moved) this.placeDoors(s, car)
  }

  private placeDoors(s: Slot, car: BuiltCar): void {
    car.doors.forEach((d, i) => {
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

  /** How open door `i` of slot `slot` is, 0 to 1. */
  doorOpen(slot: number, i: number): number {
    return this.slots[slot]!.open[i] ?? 0
  }

  setDark(slot: number, segment: number, dark: boolean): void {
    if (segment >= MAX_SEGMENTS) return
    const u = this.slots[slot]!.glassMaterial.userData.dark as { value: Float32Array }
    u.value[segment] = dark ? 1 : 0
  }

  copyLights(sun: DirectionalLight, sky: HemisphereLight): void {
    const night = glassSky.night.value
    this.sun.color.copy(sun.color)
    this.sun.intensity = sun.intensity * INSIDE_SUN
    this.sun.position.copy(sun.position)
    // At night the coach's own lamps light it warm.
    this.sky.color.copy(sky.color).lerp(this.warm, night * 0.85)
    this.sky.groundColor.copy(sky.groundColor).lerp(this.warm, night * 0.6)
    this.sky.intensity = sky.intensity + (NIGHT_FILL - sky.intensity) * night
  }

  /** Triangles drawn for slot `slot`, seats counted per instance. */
  triangles(slot: number): number {
    const s = this.slots[slot]!
    if (!s.variant) return 0
    let n = (s.solid.geometry.getAttribute('position').count + s.glass.geometry.getAttribute('position').count) / 3
    for (const mesh of s.seats) n += (mesh.geometry.getAttribute('position').count / 3) * mesh.count
    for (const mesh of [s.doorSolid, s.doorGlass]) if (mesh) n += (mesh.geometry.getAttribute('position').count / 3) * mesh.count
    return n
  }

  /** The built geometry of a variant, for the tests. */
  builtFor(variant: Variant): BuiltCar {
    return this.builtCar(variant)
  }

  dispose(): void {
    for (const car of this.built.values()) {
      for (const g of [car.solid, car.glass, car.doorSolid, car.doorGlass]) g.dispose()
    }
    for (const g of seatGeometries.values()) g.dispose()
    seatGeometries.clear()
    for (const s of this.slots) {
      for (const mesh of s.seats) mesh.dispose()
      s.doorSolid?.dispose()
      s.doorGlass?.dispose()
      s.doorFrost?.dispose()
      s.glassMaterial.dispose()
    }
    for (const g of this.gangways) g.mesh.geometry.dispose()
    this.material.dispose()
    this.gangwayMaterial.dispose()
    this.frostMaterial.dispose()
  }
}
