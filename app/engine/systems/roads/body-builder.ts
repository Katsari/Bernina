// Faces are wound from an outward hint, and normals are smoothed only within one
// smoothing group and across edges gentler than the crease angle.
import { BufferAttribute, BufferGeometry, Color } from 'three/webgpu'
import { LIGHT_ATTRIBUTE, PAINT_ATTRIBUTE, WHEEL_ATTRIBUTE } from '../../materials/nodes/roads'
import { fitBounds } from '../../bounds'

export type V3 = [number, number, number]

/** Look of one face: colour (sRGB hex), whether the instance paint replaces it, its light kind and smoothing group. */
export interface Finish {
  hex: number
  paint?: number
  light?: number
  /** Faces share smooth normals only within one group; 0 keeps a face flat. */
  group?: number
  /** Hub centre and kind (1 rear, 2 front) for wheel faces. */
  wheel?: [number, number, number, number]
}

const CREASE = Math.cos((42 * Math.PI) / 180)

export class BodyBuilder {
  private readonly position: number[] = []
  private readonly color: number[] = []
  private readonly paint: number[] = []
  private readonly light: number[] = []
  private readonly wheel: number[] = []
  private readonly groups: number[] = []
  private readonly c = new Color()

  get triangles(): number {
    return this.groups.length
  }

  /** One triangle, turned so its normal points along `out` (or away from the point `from` when `out` is null). */
  tri(a: V3, b: V3, c: V3, f: Finish, out: V3 | null, from?: V3): void {
    const ux = b[0] - a[0]
    const uy = b[1] - a[1]
    const uz = b[2] - a[2]
    const vx = c[0] - a[0]
    const vy = c[1] - a[1]
    const vz = c[2] - a[2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    if (nx * nx + ny * ny + nz * nz < 1e-14) return
    let dir = out
    if (!dir) {
      const p = from ?? [0, 0, 0]
      dir = [(a[0] + b[0] + c[0]) / 3 - p[0], (a[1] + b[1] + c[1]) / 3 - p[1], (a[2] + b[2] + c[2]) / 3 - p[2]]
    }
    const flip = nx * dir[0] + ny * dir[1] + nz * dir[2] < 0
    const order = flip ? [a, c, b] : [a, b, c]
    this.c.setHex(f.hex)
    for (const p of order) {
      this.position.push(p[0], p[1], p[2])
      this.color.push(this.c.r, this.c.g, this.c.b)
      this.paint.push(f.paint ?? 0)
      this.light.push(f.light ?? 0)
      const w = f.wheel
      this.wheel.push(w ? w[0] : 0, w ? w[1] : 0, w ? w[2] : 0, w ? w[3] : 0)
    }
    this.groups.push(f.group ?? 0)
  }

  quad(a: V3, b: V3, c: V3, d: V3, f: Finish, out: V3 | null, from?: V3): void {
    this.tri(a, b, c, f, out, from)
    this.tri(a, c, d, f, out, from)
  }

  hexa(k: V3[], f: Finish): void {
    const centre: V3 = [0, 0, 0]
    for (const p of k) for (let i = 0; i < 3; i++) centre[i]! += p[i]! / 8
    const [b0, b1, b2, b3, t0, t1, t2, t3] = k as [V3, V3, V3, V3, V3, V3, V3, V3]
    for (const q of [[b0, b1, b2, b3], [t0, t1, t2, t3], [b0, b1, t1, t0], [b1, b2, t2, t1], [b2, b3, t3, t2], [b3, b0, t0, t3]]) {
      this.quad(q[0]!, q[1]!, q[2]!, q[3]!, f, null, centre)
    }
  }

  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, f: Finish): void {
    this.hexa([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], f)
  }

  bar(a: V3, b: V3, w: number, f: Finish): void {
    const t: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const len = Math.hypot(t[0], t[1], t[2])
    if (len < 1e-6) return
    const ref: V3 = Math.abs(t[1] / len) < 0.9 ? [0, 1, 0] : [1, 0, 0]
    const s1 = norm(cross(t, ref))
    const s2 = norm(cross(t, s1))
    const ring = (p: V3): V3[] =>
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [
        p[0] + (s1[0] * i! + s2[0] * j!) * w / 2,
        p[1] + (s1[1] * i! + s2[1] * j!) * w / 2,
        p[2] + (s1[2] * i! + s2[2] * j!) * w / 2,
      ])
    this.hexa([...ring(a), ...ring(b)], f)
  }

  geometry(): BufferGeometry {
    const count = this.position.length / 3
    const tris = count / 3
    const fn = new Float32Array(tris * 3)
    const p = this.position
    for (let t = 0; t < tris; t++) {
      const o = t * 9
      const ux = p[o + 3]! - p[o]!
      const uy = p[o + 4]! - p[o + 1]!
      const uz = p[o + 5]! - p[o + 2]!
      const vx = p[o + 6]! - p[o]!
      const vy = p[o + 7]! - p[o + 1]!
      const vz = p[o + 8]! - p[o + 2]!
      // Unnormalised: the length weighs a face's share by its area.
      fn[t * 3] = uy * vz - uz * vy
      fn[t * 3 + 1] = uz * vx - ux * vz
      fn[t * 3 + 2] = ux * vy - uy * vx
    }
    const shared = new Map<string, number[]>()
    for (let v = 0; v < count; v++) {
      const g = this.groups[Math.floor(v / 3)]!
      if (g === 0) continue
      const key = `${g}:${Math.round(p[v * 3]! * 2000)}:${Math.round(p[v * 3 + 1]! * 2000)}:${Math.round(p[v * 3 + 2]! * 2000)}`
      let list = shared.get(key)
      if (!list) shared.set(key, (list = []))
      list.push(v)
    }
    const normal = new Float32Array(count * 3)
    for (let v = 0; v < count; v++) {
      const t = Math.floor(v / 3)
      const ox = fn[t * 3]!
      const oy = fn[t * 3 + 1]!
      const oz = fn[t * 3 + 2]!
      const ol = Math.hypot(ox, oy, oz) || 1
      let sx = ox
      let sy = oy
      let sz = oz
      const g = this.groups[t]!
      if (g !== 0) {
        const key = `${g}:${Math.round(p[v * 3]! * 2000)}:${Math.round(p[v * 3 + 1]! * 2000)}:${Math.round(p[v * 3 + 2]! * 2000)}`
        const seen = new Set<number>([t])
        for (const w of shared.get(key)!) {
          const u = Math.floor(w / 3)
          if (seen.has(u)) continue
          seen.add(u)
          const qx = fn[u * 3]!
          const qy = fn[u * 3 + 1]!
          const qz = fn[u * 3 + 2]!
          const ql = Math.hypot(qx, qy, qz) || 1
          if ((ox * qx + oy * qy + oz * qz) / (ol * ql) < CREASE) continue
          sx += qx
          sy += qy
          sz += qz
        }
      }
      const l = Math.hypot(sx, sy, sz) || 1
      normal[v * 3] = sx / l
      normal[v * 3 + 1] = sy / l
      normal[v * 3 + 2] = sz / l
    }
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3))
    g.setAttribute('normal', new BufferAttribute(normal, 3))
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.color), 3))
    g.setAttribute(PAINT_ATTRIBUTE, new BufferAttribute(new Float32Array(this.paint), 1))
    g.setAttribute(LIGHT_ATTRIBUTE, new BufferAttribute(new Float32Array(this.light), 1))
    g.setAttribute(WHEEL_ATTRIBUTE, new BufferAttribute(new Float32Array(this.wheel), 4))
    fitBounds(g)
    return g
  }
}

export function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

export function norm(a: V3): V3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}
