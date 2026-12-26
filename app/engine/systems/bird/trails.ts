/**
 * Two thin ribbons of wind streaming back from the eagle's wingtips while
 * it glides, soars or dives: each wingtip leaves a point a frame, the points
 * age out over `LIFE` seconds or past `LENGTH` metres behind the tip, and a
 * ribbon facing the eye is written through them from the tip, narrowing to
 * nothing at its end. The meshes leave the
 * scene once both ribbons have faded, as in a burst of wingbeats.
 */
import { BufferAttribute, BufferGeometry, Mesh, type Scene } from 'three/webgpu'
import { EYE_DISTANCE_ATTRIBUTE, createWingTrailMaterial, type WingTrailHandle } from '../../materials/nodes/wing-trail'

/** Points a ribbon keeps, the most seconds a point lives, and the ribbon's length behind the tip, metres: about three and a half wingspans. */
const POINTS = 140
const LIFE = 2.2
const LENGTH = 7
/** Ribbon width at the wingtip, metres, kept between these screen widths in pixels so it stays a thin stroke near and far; both narrow to nothing along the ribbon. */
const WIDTH = 0.035
const LEAST_PIXELS = 2.5
const MOST_PIXELS = 6

interface Trail {
  mesh: Mesh
  positions: Float32Array
  uvs: Float32Array
  /** Each vertex's distance from the eye, metres, so the ribbon fades before it reaches the camera. */
  near: Float32Array
  /** Ring of points: x, y, z, birth time. */
  points: Float32Array
  head: number
  count: number
}

export class WingTrails {
  private handle: WingTrailHandle | null = null
  private trails: Trail[] = []
  private time = 0
  private strength = 0
  /** Radians one screen pixel spans. */
  private pixel = 0.001

  constructor(private readonly scene: Scene) {}

  /** Makes the meshes, outside the frame loop. */
  build(): void {
    if (this.handle) return
    this.handle = createWingTrailMaterial()
    for (let k = 0; k < 2; k++) {
      const geometry = new BufferGeometry()
      const positions = new Float32Array(POINTS * 2 * 3)
      const uvs = new Float32Array(POINTS * 2 * 2)
      const index: number[] = []
      for (let i = 0; i + 1 < POINTS; i++) {
        const a = i * 2
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
      }
      geometry.setIndex(index)
      geometry.setAttribute('position', new BufferAttribute(positions, 3))
      geometry.setAttribute('uv', new BufferAttribute(uvs, 2))
      const near = new Float32Array(POINTS * 2)
      geometry.setAttribute(EYE_DISTANCE_ATTRIBUTE, new BufferAttribute(near, 1))
      const mesh = new Mesh(geometry, this.handle.material)
      mesh.name = `wing-trail-${k}`
      mesh.frustumCulled = false
      mesh.renderOrder = 9
      this.trails.push({ mesh, positions, uvs, near, points: new Float32Array(POINTS * 4), head: 0, count: 0 })
    }
  }

  /**
   * Adds this frame's wingtip points (world metres, left then right) when
   * `strength` is above zero, ages the old ones, and rewrites the ribbons as
   * seen from `eye`.
   */
  update(dt: number, strength: number, tips: ArrayLike<number>, eye: { x: number; y: number; z: number }, pixel: number, light: { r: number; g: number; b: number }): void {
    if (!this.handle) return
    this.pixel = pixel
    this.handle.color.value.setRGB(light.r, light.g, light.b)
    this.time += dt
    this.strength += (strength - this.strength) * (1 - Math.exp(-dt / 0.15))
    this.handle.strength.value = this.strength
    for (let k = 0; k < 2; k++) {
      const t = this.trails[k]!
      if (strength > 0.02) {
        t.head = (t.head + 1) % POINTS
        const o = t.head * 4
        t.points[o] = tips[k * 3]!
        t.points[o + 1] = tips[k * 3 + 1]!
        t.points[o + 2] = tips[k * 3 + 2]!
        t.points[o + 3] = this.time
        t.count = Math.min(POINTS, t.count + 1)
      }
      // Drop the points that have aged out, oldest first.
      while (t.count > 0 && this.time - t.points[((t.head - t.count + 1 + POINTS) % POINTS) * 4 + 3]! > LIFE) t.count--
      if (t.count < 2) {
        if (t.mesh.parent) t.mesh.removeFromParent()
        continue
      }
      this.write(t, eye)
      if (!t.mesh.parent) this.scene.add(t.mesh)
    }
  }

  private write(t: Trail, eye: { x: number; y: number; z: number }): void {
    const p = t.points
    let behind = 0
    let lastX = p[t.head * 4]!
    let lastY = p[t.head * 4 + 1]!
    let lastZ = p[t.head * 4 + 2]!
    for (let i = 0; i < POINTS; i++) {
      // Newest first; past the live points the ribbon folds onto the last one.
      const n = Math.min(i, t.count - 1)
      const at = ((t.head - n + POINTS) % POINTS) * 4
      const next = ((t.head - Math.min(n + 1, t.count - 1) + POINTS) % POINTS) * 4
      const prev = ((t.head - Math.max(n - 1, 0) + POINTS) % POINTS) * 4
      const x = p[at]!
      const y = p[at + 1]!
      const z = p[at + 2]!
      // Across the trail: perpendicular to its run and to the line to the eye.
      const rx = p[next]! - p[prev]!
      const ry = p[next + 1]! - p[prev + 1]!
      const rz = p[next + 2]! - p[prev + 2]!
      const ex = eye.x - x
      const ey = eye.y - y
      const ez = eye.z - z
      let sx = ry * ez - rz * ey
      let sy = rz * ex - rx * ez
      let sz = rx * ey - ry * ex
      const len = Math.hypot(sx, sy, sz) || 1
      behind += Math.hypot(x - lastX, y - lastY, z - lastZ)
      lastX = x
      lastY = y
      lastZ = z
      // Share of the ribbon's length from the tip, or of its life when it is slow, whichever is further along.
      const age = Math.min(1, Math.max(behind / LENGTH, (this.time - p[at + 3]!) / LIFE))
      const far = Math.hypot(ex, ey, ez)
      // Thins from the tip toward its end, so it vanishes rather than stopping.
      const taper = (1 - age) ** 1.5
      const w = (Math.min(Math.max(WIDTH, far * this.pixel * LEAST_PIXELS * 0.5), far * this.pixel * MOST_PIXELS * 0.5) * taper) / len
      sx *= w
      sy *= w
      sz *= w
      const o = i * 6
      t.positions[o] = x - sx
      t.positions[o + 1] = y - sy
      t.positions[o + 2] = z - sz
      t.positions[o + 3] = x + sx
      t.positions[o + 4] = y + sy
      t.positions[o + 5] = z + sz
      const u = i * 4
      t.uvs[u] = age
      t.uvs[u + 1] = 0
      t.uvs[u + 2] = age
      t.uvs[u + 3] = 1
      t.near[i * 2] = far
      t.near[i * 2 + 1] = far
    }
    const geometry = t.mesh.geometry
    geometry.getAttribute('position').needsUpdate = true
    geometry.getAttribute('uv').needsUpdate = true
    geometry.getAttribute(EYE_DISTANCE_ATTRIBUTE).needsUpdate = true
  }

  dispose(): void {
    for (const t of this.trails) {
      t.mesh.removeFromParent()
      t.mesh.geometry.dispose()
    }
    this.trails = []
    this.handle?.dispose()
    this.handle = null
  }
}
