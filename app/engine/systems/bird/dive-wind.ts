/**
 * The dive's wind in the world: while the eagle stoops, long straight
 * currents of air start in a sleeve round its line of flight ahead of it,
 * lie along the dive and live under a second, so the eagle rushes past
 * them; more and longer the faster it goes. The mesh leaves the scene when
 * no current is alive, so it costs nothing outside a dive.
 */
import { BufferAttribute, Color, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, Vector3, type Scene } from 'three/webgpu'
import { createDiveWindMaterial, DIVE_WIND_LIFE, DIVE_WIND_RUN, DIVE_WIND_START, type DiveWindHandle } from '../../materials/nodes/dive-wind'

/** Most currents alive at once, and segments along each. */
const MAX = 64
const SEGMENTS = 16
/** Currents started a second at full strength. */
const RATE = 70
/** Metres ahead of the eagle they start, nearest and farthest, and the sleeve's radius round its line, least and most. */
const AHEAD = [8, 50] as const
const SLEEVE = [2.5, 11] as const
/** Seconds a current lives, least and most. */
const LIFE = [0.45, 1] as const

/** xorshift32, so starting a current allocates nothing. */
function nextRandom(seed: number): number {
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  return seed >>> 0
}

export class DiveWind {
  private geometry: InstancedBufferGeometry | null = null
  private start: InstancedBufferAttribute | null = null
  private run: InstancedBufferAttribute | null = null
  private life: InstancedBufferAttribute | null = null
  private handle: DiveWindHandle | null = null
  private mesh: Mesh | null = null
  private readonly ends = new Float32Array(MAX)
  private next = 0
  private clock = 0
  private owed = 0
  private seed = 0x2545f491
  private readonly axis = new Vector3()
  private readonly side = new Vector3()
  private readonly up = new Vector3()

  constructor(private readonly scene: Scene) {}

  /** Makes the mesh, outside the frame loop. */
  build(): void {
    if (this.mesh) return
    const geometry = new InstancedBufferGeometry()
    const positions = new Float32Array((SEGMENTS + 1) * 2 * 3)
    const index: number[] = []
    for (let i = 0; i <= SEGMENTS; i++) {
      for (let side = 0; side < 2; side++) {
        const k = (i * 2 + side) * 3
        positions[k] = i / SEGMENTS
        positions[k + 1] = side === 0 ? -1 : 1
      }
      if (i < SEGMENTS) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
    }
    geometry.setAttribute('position', new BufferAttribute(positions, 3))
    geometry.setIndex(index)
    this.start = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4)
    this.run = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4)
    this.life = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4)
    geometry.setAttribute(DIVE_WIND_START, this.start)
    geometry.setAttribute(DIVE_WIND_RUN, this.run)
    geometry.setAttribute(DIVE_WIND_LIFE, this.life)
    geometry.instanceCount = MAX
    this.geometry = geometry
    this.handle = createDiveWindMaterial()
    this.mesh = new Mesh(geometry, this.handle.material)
    this.mesh.name = 'dive-wind'
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 10
    this.ends.fill(-1)
  }

  private random(): number {
    this.seed = nextRandom(this.seed)
    return this.seed / 4294967296
  }

  /**
   * Starts currents round the eagle at `position` moving at `velocity`
   * (m/s) as `strength` (0 to 1) asks, and ages the rest. `pixel` is the
   * radians a screen pixel spans; `light` the wisps' light.
   */
  update(dt: number, strength: number, position: { x: number; y: number; z: number }, velocity: { x: number; y: number; z: number }, aspect: number, pixel: number, light: Color): void {
    const handle = this.handle
    const mesh = this.mesh
    if (!handle || !mesh) return
    this.clock += dt
    handle.time.value = this.clock
    handle.pixel.value = pixel
    handle.aspect.value = aspect
    handle.color.value.copy(light)
    handle.strength.value = strength
    const speed = Math.hypot(velocity.x, velocity.y, velocity.z)
    if (strength > 0.01 && speed > 1 && dt > 0) {
      this.owed = Math.min(this.owed + RATE * strength * dt, 4)
      this.axis.set(velocity.x / speed, velocity.y / speed, velocity.z / speed)
      this.side.set(0, 1, 0).cross(this.axis)
      if (this.side.lengthSq() < 1e-6) this.side.set(1, 0, 0)
      this.side.normalize()
      this.up.copy(this.axis).cross(this.side)
      while (this.owed >= 1) {
        this.owed -= 1
        this.spawn(position, speed)
      }
    }
    let alive = false
    for (let i = 0; i < MAX; i++) if (this.ends[i]! > this.clock) alive = true
    if (alive && !mesh.parent) this.scene.add(mesh)
    else if (!alive && mesh.parent) mesh.removeFromParent()
  }

  private spawn(position: { x: number; y: number; z: number }, speed: number): void {
    const i = this.next
    this.next = (this.next + 1) % MAX
    const ahead = AHEAD[0] + (AHEAD[1] - AHEAD[0]) * this.random()
    const angle = this.random() * Math.PI * 2
    const radius = SLEEVE[0] + (SLEEVE[1] - SLEEVE[0]) * Math.sqrt(this.random())
    const a = this.axis
    const x = position.x + a.x * ahead + (this.side.x * Math.cos(angle) + this.up.x * Math.sin(angle)) * radius
    const y = position.y + a.y * ahead + (this.side.y * Math.cos(angle) + this.up.y * Math.sin(angle)) * radius
    const z = position.z + a.z * ahead + (this.side.z * Math.cos(angle) + this.up.z * Math.sin(angle)) * radius
    const life = LIFE[0] + (LIFE[1] - LIFE[0]) * this.random()
    // Faster dives draw longer currents, as a streak of the air rushing past.
    const length = (4 + speed * 0.28) * (0.7 + 0.6 * this.random())
    this.start!.setXYZW(i, x, y, z, this.clock)
    this.run!.setXYZW(i, a.x, a.y, a.z, length)
    this.life!.setXYZW(i, life, 0.7 + 0.6 * this.random(), 0, 0)
    this.ends[i] = this.clock + life
    this.start!.needsUpdate = true
    this.run!.needsUpdate = true
    this.life!.needsUpdate = true
  }

  dispose(): void {
    this.mesh?.removeFromParent()
    this.geometry?.dispose()
    this.handle?.dispose()
    this.mesh = null
    this.geometry = null
    this.handle = null
  }
}
