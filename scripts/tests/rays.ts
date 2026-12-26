// A triangle grid for casting many rays through an interior in the tests.
// Only faces turned toward the ray count, as on the GPU with one-sided
// materials: a back face is invisible and the ray goes on through it.
import { type BufferGeometry, Matrix4, Vector3 } from 'three'

export interface Hit {
  t: number
  /** The `tag` given when the triangle was added. */
  tag: number
}

export class TriangleSoup {
  readonly positions: number[] = []
  readonly tags: number[] = []

  /** Adds a non-indexed geometry, optionally moved by `matrix`. */
  add(geometry: BufferGeometry, tag: number, matrix?: Matrix4): void {
    const g = geometry.index ? geometry.toNonIndexed() : geometry
    const p = g.getAttribute('position')
    const v = new Vector3()
    for (let i = 0; i + 2 < p.count; i += 3) {
      for (let k = 0; k < 3; k++) {
        v.fromBufferAttribute(p, i + k)
        if (matrix) v.applyMatrix4(matrix)
        this.positions.push(v.x, v.y, v.z)
      }
      this.tags.push(tag)
    }
    if (g !== geometry) g.dispose()
  }

  grid(cell = 0.15): TriangleGrid {
    return new TriangleGrid(new Float32Array(this.positions), Int32Array.from(this.tags), cell)
  }
}

export class TriangleGrid {
  private readonly min = [Infinity, Infinity, Infinity]
  private readonly dims: number[]
  private readonly cells: Int32Array
  private readonly starts: Int32Array
  private readonly stamp: Int32Array
  private ray = 0

  constructor(
    private readonly p: Float32Array,
    private readonly tags: Int32Array,
    private readonly cell: number,
  ) {
    const max = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < p.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        this.min[a] = Math.min(this.min[a]!, p[i + a]!)
        max[a] = Math.max(max[a]!, p[i + a]!)
      }
    }
    for (let a = 0; a < 3; a++) this.min[a]! -= cell
    this.dims = [0, 1, 2].map((a) => Math.ceil((max[a]! + cell - this.min[a]!) / cell))
    const count = tags.length
    const lists: number[][] = []
    const n = this.dims[0]! * this.dims[1]! * this.dims[2]!
    for (let c = 0; c < n; c++) lists.push([])
    for (let t = 0; t < count; t++) {
      const lo = [0, 1, 2].map((a) => Math.min(p[t * 9 + a]!, p[t * 9 + 3 + a]!, p[t * 9 + 6 + a]!))
      const hi = [0, 1, 2].map((a) => Math.max(p[t * 9 + a]!, p[t * 9 + 3 + a]!, p[t * 9 + 6 + a]!))
      const c0 = lo.map((v, a) => Math.floor((v - this.min[a]!) / cell))
      const c1 = hi.map((v, a) => Math.floor((v - this.min[a]!) / cell))
      for (let x = c0[0]!; x <= c1[0]!; x++) for (let y = c0[1]!; y <= c1[1]!; y++) for (let z = c0[2]!; z <= c1[2]!; z++) lists[this.index(x, y, z)]!.push(t)
    }
    this.starts = new Int32Array(n + 1)
    let total = 0
    for (let c = 0; c < n; c++) {
      this.starts[c] = total
      total += lists[c]!.length
    }
    this.starts[n] = total
    this.cells = new Int32Array(total)
    for (let c = 0; c < n; c++) this.cells.set(lists[c]!, this.starts[c]!)
    this.stamp = new Int32Array(count)
  }

  private index(x: number, y: number, z: number): number {
    return (x * this.dims[1]! + y) * this.dims[2]! + z
  }

  /** Distance to a front face along a unit direction, or Infinity. */
  private hit(t: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number {
    const p = this.p
    const o = t * 9
    const e1x = p[o + 3]! - p[o]!, e1y = p[o + 4]! - p[o + 1]!, e1z = p[o + 5]! - p[o + 2]!
    const e2x = p[o + 6]! - p[o]!, e2y = p[o + 7]! - p[o + 1]!, e2z = p[o + 8]! - p[o + 2]!
    // A counter-clockwise front face has its normal against the ray.
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x
    if (nx * dx + ny * dy + nz * dz >= 0) return Infinity
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
    const det = e1x * px + e1y * py + e1z * pz
    if (Math.abs(det) < 1e-14) return Infinity
    const inv = 1 / det
    const sx = ox - p[o]!, sy = oy - p[o + 1]!, sz = oz - p[o + 2]!
    const u = (sx * px + sy * py + sz * pz) * inv
    if (u < 0 || u > 1) return Infinity
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x
    const v = (dx * qx + dy * qy + dz * qz) * inv
    if (v < 0 || u + v > 1) return Infinity
    const d = (e2x * qx + e2y * qy + e2z * qz) * inv
    return d > 1e-5 ? d : Infinity
  }

  /** The nearest front face along the unit direction (dx, dy, dz), or null when the ray leaves the grid. */
  cast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): Hit | null {
    this.ray++
    const cell = this.cell
    const c = [Math.floor((ox - this.min[0]!) / cell), Math.floor((oy - this.min[1]!) / cell), Math.floor((oz - this.min[2]!) / cell)]
    const d = [dx, dy, dz]
    const o = [ox, oy, oz]
    const step = d.map((v) => (v > 0 ? 1 : -1))
    const delta = d.map((v) => (Math.abs(v) < 1e-12 ? Infinity : cell / Math.abs(v)))
    const next = d.map((v, a) => {
      if (Math.abs(v) < 1e-12) return Infinity
      const edge = this.min[a]! + (c[a]! + (v > 0 ? 1 : 0)) * cell
      return (edge - o[a]!) / v
    })
    let best = Infinity
    let tag = -1
    for (;;) {
      if (c.some((v, a) => v < 0 || v >= this.dims[a]!)) break
      const k = this.index(c[0]!, c[1]!, c[2]!)
      for (let i = this.starts[k]!; i < this.starts[k + 1]!; i++) {
        const t = this.cells[i]!
        if (this.stamp[t] === this.ray) continue
        this.stamp[t] = this.ray
        const h = this.hit(t, ox, oy, oz, dx, dy, dz)
        if (h < best) {
          best = h
          tag = this.tags[t]!
        }
      }
      const a = next[0]! < next[1]! ? (next[0]! < next[2]! ? 0 : 2) : next[1]! < next[2]! ? 1 : 2
      if (best <= next[a]!) break
      c[a]! += step[a]!
      next[a]! += delta[a]!
    }
    return tag < 0 ? null : { t: best, tag }
  }
}

/** Evenly spread unit directions over the sphere. */
export function sphereDirections(count: number): [number, number, number][] {
  const out: [number, number, number][] = []
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + 0.5)) / count
    const r = Math.sqrt(1 - y * y)
    out.push([Math.cos(golden * i) * r, y, Math.sin(golden * i) * r])
  }
  return out
}

/**
 * Pairs of triangles of different colours lying in one plane, facing the same
 * way and overlapping: the depth buffer cannot order them, so they flicker in
 * streaks. Returns the middles of a few, for the report. `seen` says whether
 * a point just in front of a face is somewhere an eye can be; faces turned
 * into a wall or the floor are left out.
 */
export function coplanarOverlaps(geometry: BufferGeometry, seen: (p: Vector3) => boolean = () => true, tolerance = 0.0015): string[] {
  const g = geometry.index ? geometry.toNonIndexed() : geometry
  const p = g.getAttribute('position')
  const colour = g.getAttribute('color')
  const buckets = new Map<string, number[]>()
  const u = new Vector3()
  const v = new Vector3()
  const a = new Vector3()
  const normals: Vector3[] = []
  const offsets: number[] = []
  for (let t = 0; t * 3 < p.count; t++) {
    a.fromBufferAttribute(p, t * 3)
    u.fromBufferAttribute(p, t * 3 + 1).sub(a)
    v.fromBufferAttribute(p, t * 3 + 2).sub(a)
    const n = new Vector3().crossVectors(u, v)
    const area = n.length() / 2
    normals.push(n.normalize())
    offsets.push(n.dot(a))
    if (area < 1e-5) continue
    const probe = a.clone().add(u.clone().add(v).divideScalar(3)).addScaledVector(n, 0.02)
    if (!seen(probe)) continue
    const key = `${Math.round(n.x * 50)},${Math.round(n.y * 50)},${Math.round(n.z * 50)},${Math.round(offsets[t]! / tolerance)}`
    let list = buckets.get(key)
    if (!list) buckets.set(key, (list = []))
    list.push(t)
  }
  const corner = (t: number, k: number) => new Vector3().fromBufferAttribute(p, t * 3 + k)
  const inside = (q: Vector3, t: number) => {
    const [x0, x1, x2] = [corner(t, 0), corner(t, 1), corner(t, 2)]
    const nn = normals[t]!
    const e = (s: Vector3, e1: Vector3) => new Vector3().subVectors(e1, s).cross(new Vector3().subVectors(q, s)).dot(nn)
    return e(x0, x1) > 1e-7 && e(x1, x2) > 1e-7 && e(x2, x0) > 1e-7
  }
  const shrunk = (t: number) => {
    const c = corner(t, 0).add(corner(t, 1)).add(corner(t, 2)).divideScalar(3)
    return [c, ...[0, 1, 2].map((k) => corner(t, k).lerp(c, 0.2))]
  }
  const same = (s: number, t: number) => !colour || (colour.getX(s * 3) === colour.getX(t * 3) && colour.getY(s * 3) === colour.getY(t * 3) && colour.getZ(s * 3) === colour.getZ(t * 3))
  const found: string[] = []
  for (const list of buckets.values()) {
    for (let i = 0; i < list.length && found.length < 8; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const s = list[i]!
        const t = list[j]!
        if (Math.abs(offsets[s]! - offsets[t]!) > tolerance || same(s, t)) continue
        if (shrunk(s).some((q) => inside(q, t)) || shrunk(t).some((q) => inside(q, s))) {
          const c = shrunk(s)[0]!
          const tri = (t: number) => [0, 1, 2].map((k) => corner(t, k).toArray().map((v) => v.toFixed(3)).join(',')).join(' ')
          found.push(process.env.FIGHTS ? `${tri(s)} / ${tri(t)} n ${normals[s]!.toArray().map((v) => v.toFixed(2))}` : `${c.x.toFixed(2)},${c.y.toFixed(2)},${c.z.toFixed(2)}`)
          break
        }
      }
    }
  }
  if (g !== geometry) g.dispose()
  return found
}
