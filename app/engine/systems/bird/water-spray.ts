/**
 * Two thin spray ribbons skimmed off the lake surface when the eagle flies
 * low over water (0.5 to 2.5 m). Points lie just above the water surface,
 * spread gently outward as they age, and fade out over `LIFE` seconds or
 * `LENGTH` metres. Zero allocations in the frame loop.
 */
import { BufferAttribute, BufferGeometry, Mesh, type Scene } from 'three/webgpu'
import { createWaterSprayMaterial, type WaterSprayHandle } from '../../materials/nodes/water-spray'
import { EYE_DISTANCE_ATTRIBUTE } from '../../materials/nodes/wing-trail'

const POINTS = 96
const LIFE = 1.4
const LENGTH = 14
const SPREAD_BASE = 0.42
const SPREAD_GROW = 0.85
const WIDTH_START = 0.08
const WIDTH_END = 0.52
const LIFT_OVER_WATER = 0.1

interface Wake {
  mesh: Mesh
  positions: Float32Array
  uvs: Float32Array
  near: Float32Array
  /** Ring of points: x, y, z, birth time. */
  points: Float32Array
  head: number
  count: number
}

export class WaterSpray {
  private handle: WaterSprayHandle | null = null
  private wakes: Wake[] = []
  private time = 0
  private strength = 0

  constructor(private readonly scene: Scene) {}

  /** Builds the two wake ribbon meshes outside the frame loop. */
  build(): void {
    if (this.handle) return
    this.handle = createWaterSprayMaterial()
    for (let k = 0; k < 2; k++) {
      const geometry = new BufferGeometry()
      const positions = new Float32Array(POINTS * 2 * 3)
      const uvs = new Float32Array(POINTS * 2 * 2)
      const near = new Float32Array(POINTS * 2)
      const index: number[] = []
      for (let i = 0; i + 1 < POINTS; i++) {
        const a = i * 2
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
      }
      geometry.setIndex(index)
      geometry.setAttribute('position', new BufferAttribute(positions, 3))
      geometry.setAttribute('uv', new BufferAttribute(uvs, 2))
      geometry.setAttribute(EYE_DISTANCE_ATTRIBUTE, new BufferAttribute(near, 1))
      const mesh = new Mesh(geometry, this.handle.material)
      mesh.name = `water-spray-${k}`
      mesh.frustumCulled = false
      mesh.renderOrder = 9
      this.wakes.push({ mesh, positions, uvs, near, points: new Float32Array(POINTS * 4), head: 0, count: 0 })
    }
  }

  /** Appends water-surface spray points while `strength > 0.02`, ages old ones, and updates the ribbons. */
  update(
    dt: number,
    strength: number,
    x: number,
    waterY: number,
    z: number,
    heading: number,
    eye: { x: number; y: number; z: number },
    light: { r: number; g: number; b: number },
  ): void {
    if (!this.handle) return
    this.handle.color.value.setRGB(light.r, light.g, light.b)
    this.time += dt
    this.strength += (strength - this.strength) * (1 - Math.exp(-dt / 0.14))
    this.handle.strength.value = this.strength
    const rightX = Math.cos(heading)
    const rightZ = -Math.sin(heading)
    for (let k = 0; k < 2; k++) {
      const w = this.wakes[k]!
      const side = k === 0 ? -1 : 1
      if (strength > 0.02 && Number.isFinite(waterY)) {
        w.head = (w.head + 1) % POINTS
        const o = w.head * 4
        w.points[o] = x + rightX * side * SPREAD_BASE
        w.points[o + 1] = waterY + LIFT_OVER_WATER
        w.points[o + 2] = z + rightZ * side * SPREAD_BASE
        w.points[o + 3] = this.time
        w.count = Math.min(POINTS, w.count + 1)
      }
      while (w.count > 0 && this.time - w.points[((w.head - w.count + 1 + POINTS) % POINTS) * 4 + 3]! > LIFE) w.count--
      if (w.count < 2) {
        if (w.mesh.parent) w.mesh.removeFromParent()
        continue
      }
      this.write(w, side, eye)
      if (!w.mesh.parent) this.scene.add(w.mesh)
    }
  }

  private write(w: Wake, side: number, eye: { x: number; y: number; z: number }): void {
    const p = w.points
    let behind = 0
    let lastX = p[w.head * 4]!
    let lastY = p[w.head * 4 + 1]!
    let lastZ = p[w.head * 4 + 2]!
    for (let i = 0; i < POINTS; i++) {
      const n = Math.min(i, w.count - 1)
      const at = ((w.head - n + POINTS) % POINTS) * 4
      const next = ((w.head - Math.min(n + 1, w.count - 1) + POINTS) % POINTS) * 4
      const prev = ((w.head - Math.max(n - 1, 0) + POINTS) % POINTS) * 4
      const px = p[at]!
      const py = p[at + 1]!
      const pz = p[at + 2]!
      const rx = p[next]! - p[prev]!
      const rz = p[next + 2]! - p[prev + 2]!
      const rLen = Math.hypot(rx, rz) || 1
      // Outward horizontal normal across the wake, so the spray lies flat on the water and fans outward.
      const sx = -rz / rLen
      const sz = rx / rLen
      behind += Math.hypot(px - lastX, py - lastY, pz - lastZ)
      lastX = px
      lastY = py
      lastZ = pz
      const age = Math.min(1, Math.max(behind / LENGTH, (this.time - p[at + 3]!) / LIFE))
      const fan = SPREAD_GROW * age * side
      const cx = px + sx * fan
      const cy = py + 0.18 * age * (1 - age)
      const cz = pz + sz * fan
      const half = (WIDTH_START + (WIDTH_END - WIDTH_START) * age) * 0.5
      const o = i * 6
      w.positions[o] = cx - sx * half
      w.positions[o + 1] = cy
      w.positions[o + 2] = cz - sz * half
      w.positions[o + 3] = cx + sx * half
      w.positions[o + 4] = cy + 0.08 * (1 - age)
      w.positions[o + 5] = cz + sz * half
      const u = i * 4
      w.uvs[u] = age
      w.uvs[u + 1] = 0
      w.uvs[u + 2] = age
      w.uvs[u + 3] = 1
      const far = Math.hypot(eye.x - cx, eye.y - cy, eye.z - cz)
      w.near[i * 2] = far
      w.near[i * 2 + 1] = far
    }
    const geometry = w.mesh.geometry
    geometry.getAttribute('position').needsUpdate = true
    geometry.getAttribute('uv').needsUpdate = true
    geometry.getAttribute(EYE_DISTANCE_ATTRIBUTE).needsUpdate = true
  }

  dispose(): void {
    for (const w of this.wakes) {
      w.mesh.removeFromParent()
      w.mesh.geometry.dispose()
    }
    this.wakes = []
    this.handle?.dispose()
    this.handle = null
  }
}
