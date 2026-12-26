/**
 * One kind of body drawn many times: a mesh over an instanced copy of the
 * body, refilled each frame with what is near and in view, and hidden while
 * empty so a kind far away costs no draw call. The instance attributes are
 * the ones `materials/nodes/life.ts` reads.
 */
import { Color, DynamicDrawUsage, Euler, InstancedBufferGeometry, InstancedInterleavedBuffer, InterleavedBuffer, InterleavedBufferAttribute, Mesh, Quaternion, Sphere, Vector3, type BufferGeometry, type Frustum, type Material } from 'three/webgpu'
import { LIFE_ATTRIBUTES, TONE_STRIDE } from '../../materials/nodes/life'

const WHITE = new Color(1, 1, 1)

/** What the life classes fill each frame: one draw, or a pair split by distance for shadows. */
export interface Draw {
  readonly count: number
  readonly full: boolean
  limit: number
  /** `eye`: the viewer, world metres; a split draw measures from it. */
  begin(eye: Vector3): void
  inView(frustum: Frustum, x: number, y: number, z: number, radius: number): boolean
  add(x: number, y: number, z: number, yaw: number, pitch: number, roll: number, scale: number, color?: Color): boolean
  addTurned(x: number, y: number, z: number, turn: Quaternion, scale: number, color?: Color): boolean
  setPose(phase: number, walk: number, pitch?: number, yaw?: number, gait?: number, swish?: number, idle?: number, clock?: number): void
  setTones(skin: number, hair: number): void
  end(): void
  drawnFeet(feet: Float32Array, keep?: (slot: number) => boolean): number[][]
}

export class Drawn implements Draw {
  readonly mesh: Mesh
  /** Triangles of one instance. */
  readonly triangles: number
  private readonly geometry: InstancedBufferGeometry
  private readonly instances: InstancedInterleavedBuffer
  private readonly place: InterleavedBufferAttribute
  private readonly turn: InterleavedBufferAttribute
  private readonly pose: InterleavedBufferAttribute
  private readonly pose2: InterleavedBufferAttribute
  private readonly colour: InterleavedBufferAttribute
  /** Instances the buffers hold. */
  readonly capacity: number
  /** Instances drawn at most, up to `capacity`; the tier sets it. */
  limit: number
  private readonly quaternion = new Quaternion()
  private readonly euler = new Euler(0, 0, 0, 'YXZ')
  private readonly sphere = new Sphere()
  private readonly readTurn = new Quaternion()
  private readonly readFoot = new Vector3()
  count = 0

  /** `casts`: the body draws into the sun's shadow maps. */
  constructor(body: BufferGeometry, material: Material, capacity: number, name: string, casts: boolean) {
    this.capacity = capacity
    this.limit = capacity
    const geometry = (this.geometry = new InstancedBufferGeometry())
    // WebGPU allows 8 vertex buffers a pipeline: every per-vertex attribute shares one, every per-instance one another.
    const source = Object.entries(body.attributes)
    const stride = source.reduce((n, [, a]) => n + a.itemSize, 0)
    const count = body.getAttribute('position').count
    const vertices = new Float32Array(count * stride)
    const shared = new InterleavedBuffer(vertices, stride)
    let offset = 0
    for (const [key, attribute] of source) {
      for (let i = 0; i < count; i++) for (let c = 0; c < attribute.itemSize; c++) vertices[i * stride + offset + c] = attribute.getComponent(i, c)
      geometry.setAttribute(key, new InterleavedBufferAttribute(shared, attribute.itemSize, offset))
      offset += attribute.itemSize
    }
    geometry.setIndex(body.index)
    geometry.boundingSphere = body.boundingSphere
    this.instances = new InstancedInterleavedBuffer(new Float32Array(capacity * 20), 20)
    this.instances.setUsage(DynamicDrawUsage)
    let slot = 0
    const make = (key: string) => {
      const attribute = new InterleavedBufferAttribute(this.instances, 4, slot)
      slot += 4
      geometry.setAttribute(key, attribute)
      return attribute
    }
    this.place = make(LIFE_ATTRIBUTES.place)
    this.turn = make(LIFE_ATTRIBUTES.turn)
    this.pose = make(LIFE_ATTRIBUTES.pose)
    this.pose2 = make(LIFE_ATTRIBUTES.pose2)
    this.colour = make(LIFE_ATTRIBUTES.colour)
    geometry.instanceCount = 0
    this.triangles = (body.index ? body.index.count : count) / 3
    this.mesh = new Mesh(geometry, material)
    this.mesh.name = name
    this.mesh.frustumCulled = false
    this.mesh.matrixAutoUpdate = false
    this.mesh.castShadow = casts
    this.mesh.receiveShadow = true
    this.mesh.visible = false
  }

  get full(): boolean {
    return this.count >= Math.min(this.limit, this.capacity)
  }

  begin(): void {
    this.count = 0
  }

  get meshes(): Mesh[] {
    return [this.mesh]
  }

  inView(frustum: Frustum, x: number, y: number, z: number, radius: number): boolean {
    this.sphere.center.set(x, y, z)
    this.sphere.radius = radius
    return frustum.intersectsSphere(this.sphere)
  }

  /** Yaw about +y from +z, then pitch (nose down positive) and roll (right wing down positive), radians. */
  add(x: number, y: number, z: number, yaw: number, pitch: number, roll: number, scale: number, color: Color = WHITE): boolean {
    this.euler.set(pitch, yaw, -roll)
    this.quaternion.setFromEuler(this.euler)
    return this.addTurned(x, y, z, this.quaternion, scale, color)
  }

  addTurned(x: number, y: number, z: number, turn: Quaternion, scale: number, color: Color = WHITE): boolean {
    if (this.full) return false
    const i = this.count++
    this.place.setXYZW(i, x, y, z, scale)
    this.turn.setXYZW(i, turn.x, turn.y, turn.z, turn.w)
    this.colour.setXYZW(i, color.r, color.g, color.b, 0)
    this.pose.setXYZW(i, 0, 0, 0, 0)
    this.pose2.setXYZW(i, 0, 0, 0, 0)
    return true
  }

  /** Of the last added: radians for phase, pitch (down positive) and yaw (left positive); `walk` 0 to 1; the rest in seconds. */
  setPose(phase: number, walk: number, pitch = 0, yaw = 0, gait = 0, swish = 0, idle = 0, clock = 0): void {
    const i = this.count - 1
    if (i < 0) return
    this.pose.setXYZW(i, phase, walk, pitch, yaw)
    this.pose2.setXYZW(i, gait, swish, idle, clock)
  }

  /** Of the last added: indices into `SKIN_TONES` and `HAIR_TONES`. */
  setTones(skin: number, hair: number): void {
    const i = this.count - 1
    if (i < 0) return
    this.colour.setW(i, skin * TONE_STRIDE + hair)
  }

  end(): void {
    const n = this.count
    this.geometry.instanceCount = n
    this.mesh.visible = n > 0
    if (n === 0) return
    this.instances.clearUpdateRanges()
    this.instances.addUpdateRange(0, n * 20)
    this.instances.needsUpdate = true
  }

  /**
   * World positions of the feet of every drawn instance, as placed: x, y, z
   * per foot. `feet` are in model metres, x then z per foot.
   */
  drawnFeet(feet: Float32Array, keep: (slot: number) => boolean = () => true): number[][] {
    const out: number[][] = []
    const q = this.readTurn
    const p = this.readFoot
    for (let i = 0; i < this.count; i++) {
      if (!keep(i)) continue
      q.set(this.turn.getX(i), this.turn.getY(i), this.turn.getZ(i), this.turn.getW(i))
      const s = this.place.getW(i)
      const points: number[] = []
      for (let k = 0; k < feet.length / 2; k++) {
        p.set(feet[k * 2]! * s, 0, feet[k * 2 + 1]! * s).applyQuaternion(q)
        points.push(this.place.getX(i) + p.x, this.place.getY(i) + p.y, this.place.getZ(i) + p.z)
      }
      out.push(points)
    }
    return out
  }

  /** The instance's place, x, y, z in world metres. */
  placeOf(i: number, out: Vector3): Vector3 {
    return out.set(this.place.getX(i), this.place.getY(i), this.place.getZ(i))
  }

  dispose(): void {
    this.geometry.dispose()
    this.mesh.removeFromParent()
  }
}

/**
 * One body in two draws: within `shadowReach` metres of the viewer it
 * casts, further out it does not, since its shadow would be under a pixel
 * of the far cascades and would cost every cascade a draw.
 */
export class SplitDrawn implements Draw {
  readonly near: Drawn
  readonly far: Drawn
  /** Metres from the viewer within which bodies cast; the tier sets it. */
  shadowReach = 150
  private last: Drawn
  private readonly eye = new Vector3()

  constructor(body: BufferGeometry, material: Material, capacity: number, name: string) {
    this.near = new Drawn(body, material, capacity, name, true)
    this.far = new Drawn(body, material, capacity, `${name}-far`, false)
    this.last = this.near
  }

  get meshes(): Mesh[] {
    return [this.near.mesh, this.far.mesh]
  }

  get count(): number {
    return this.near.count + this.far.count
  }

  get full(): boolean {
    return this.count >= this.limit
  }

  get limit(): number {
    return this.near.limit
  }

  set limit(value: number) {
    this.near.limit = value
    this.far.limit = value
  }

  begin(eye: Vector3): void {
    this.eye.copy(eye)
    this.near.begin()
    this.far.begin()
  }

  inView(frustum: Frustum, x: number, y: number, z: number, radius: number): boolean {
    return this.near.inView(frustum, x, y, z, radius)
  }

  private pick(x: number, y: number, z: number): Drawn | null {
    if (this.full) return null
    const e = this.eye
    this.last = Math.hypot(x - e.x, y - e.y, z - e.z) < this.shadowReach ? this.near : this.far
    return this.last
  }

  add(x: number, y: number, z: number, yaw: number, pitch: number, roll: number, scale: number, color?: Color): boolean {
    return this.pick(x, y, z)?.add(x, y, z, yaw, pitch, roll, scale, color) ?? false
  }

  addTurned(x: number, y: number, z: number, turn: Quaternion, scale: number, color?: Color): boolean {
    return this.pick(x, y, z)?.addTurned(x, y, z, turn, scale, color) ?? false
  }

  setPose(phase: number, walk: number, pitch = 0, yaw = 0, gait = 0, swish = 0, idle = 0, clock = 0): void {
    this.last.setPose(phase, walk, pitch, yaw, gait, swish, idle, clock)
  }

  setTones(skin: number, hair: number): void {
    this.last.setTones(skin, hair)
  }

  end(): void {
    this.near.end()
    this.far.end()
  }

  drawnFeet(feet: Float32Array, keep: (slot: number) => boolean = () => true): number[][] {
    const n = this.near.count
    return [...this.near.drawnFeet(feet, keep), ...this.far.drawnFeet(feet, (slot) => keep(n + slot))]
  }

  dispose(): void {
    this.near.dispose()
    this.far.dispose()
  }
}
