/**
 * Drawing in a house's own frame: x along the ridge, z across it, y up from
 * the base, all in metres. Every shape is written to a `HouseMesh` in world
 * positions. Pure code, so the models build and are tested in Node.
 */
import type { HouseMesh } from './house-mesh'

export type V3 = readonly [number, number, number]
export type UV = readonly [number, number]
export type RGB = readonly [number, number, number]

/** Surface kinds, `aSurf.x` in the house material. A roof is `roof` plus its `ROOF` covering. */
export const SURF = {
  plaster: 0,
  sgraffito: 1,
  reveal: 2,
  paintFrame: 3,
  rubble: 4,
  dressed: 5,
  logs: 6,
  boards: 7,
  wood: 8,
  shutter: 9,
  sash: 10,
  glass: 11,
  void: 12,
  iron: 13,
  soffit: 14,
  fascia: 15,
  clock: 16,
  chimney: 17,
  slab: 18,
  /** Plaster with dressed stone blocks painted at the corners, on churches and towers. */
  quoined: 19,
  /** A lamp's glass: lit warm at night. */
  lamp: 20,
  /** The sawn ends of stacked logs, in metres on the face. */
  logEnds: 21,
  /** Geraniums and leaves in a window box. */
  flowers: 22,
  roof: 24,
} as const

/** Glass `aSurf.w`: centimetres of width, plus 1000 times centimetres of height, plus 1e6 when lit at night. */
export function glassCode(width: number, height: number, lit: boolean): number {
  return Math.round(Math.min(width, 9.99) * 100) + Math.round(Math.min(height, 9.99) * 100) * 1000 + (lit ? 1e6 : 0)
}

export class HouseKit {
  private c = 1
  private s = 0
  private x = 0
  private y = 0
  private z = 0

  constructor(readonly mesh: HouseMesh) {}

  /** The frame every later shape is drawn in: origin at world (x, y, z), turned by `angle` radians from +x toward +z. */
  place(x: number, y: number, z: number, angle: number): void {
    this.x = x
    this.y = y
    this.z = z
    this.c = Math.cos(angle)
    this.s = Math.sin(angle)
  }

  /**
   * A flat convex polygon, fanned from its first point. The winding follows
   * `normal`, which may be any vector on the front side. `uv` per point.
   */
  poly(points: readonly V3[], normal: V3, rgb: RGB, kind: number, uv: readonly UV[], w = 0): void {
    if (points.length < 3) return
    let [nx, ny, nz] = normal
    const l = Math.hypot(nx, ny, nz) || 1
    nx /= l
    ny /= l
    nz /= l
    const wx = this.c * nx - this.s * nz
    const wz = this.s * nx + this.c * nz
    const m = this.mesh
    const ids = points.map((p, k) => m.vertex(this.x + this.c * p[0] - this.s * p[2], this.y + p[1], this.z + this.s * p[0] + this.c * p[2], wx, ny, wz, rgb, kind, uv[k]![0], uv[k]![1], w))
    const [ax, ay, az] = points[0]!
    for (let i = 1; i + 1 < points.length; i++) {
      const [bx, by, bz] = points[i]!
      const [cx, cy, cz] = points[i + 1]!
      const ux = bx - ax
      const uy = by - ay
      const uz = bz - az
      const vx = cx - ax
      const vy = cy - ay
      const vz = cz - az
      const fx = uy * vz - uz * vy
      const fy = uz * vx - ux * vz
      const fz = ux * vy - uy * vx
      // Degenerate slivers from coincident corners draw nothing.
      if (fx * fx + fy * fy + fz * fz < 1e-12) continue
      if (fx * nx + fy * ny + fz * nz >= 0) m.triangle(ids[0]!, ids[i]!, ids[i + 1]!)
      else m.triangle(ids[0]!, ids[i + 1]!, ids[i]!)
    }
  }

  /** A quad a, b, c, d round its edge; the normal from its corners, flipped toward `toward` when given. */
  quad(a: V3, b: V3, c: V3, d: V3, rgb: RGB, kind: number, uv: readonly UV[], w = 0, toward?: V3): void {
    const n = normalOf(a, b, c, d)
    if (toward && n[0] * toward[0] + n[1] * toward[1] + n[2] * toward[2] < 0) {
      n[0] = -n[0]
      n[1] = -n[1]
      n[2] = -n[2]
    }
    this.poly([a, b, c, d], n, rgb, kind, uv, w)
  }

  /**
   * An axis box in the current frame. `skip` names faces left out, as
   * letters: `b`ottom, `t`op, `x` and `X` for -x and +x, `z` and `Z`.
   * Surface coordinates are metres in each face's plane.
   */
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, rgb: RGB, kind: number, skip = '', w = 0): void {
    if (!skip.includes('t')) this.poly([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], [0, 1, 0], rgb, kind, [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], w)
    if (!skip.includes('b')) this.poly([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], rgb, kind, [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], w)
    if (!skip.includes('Z')) this.poly([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], rgb, kind, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], w)
    if (!skip.includes('z')) this.poly([[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], [0, 0, -1], rgb, kind, [[-x0, y0], [-x1, y0], [-x1, y1], [-x0, y1]], w)
    if (!skip.includes('X')) this.poly([[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]], [1, 0, 0], rgb, kind, [[-z0, y0], [-z1, y0], [-z1, y1], [-z0, y1]], w)
    if (!skip.includes('x')) this.poly([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], rgb, kind, [[z0, y0], [z1, y0], [z1, y1], [z0, y1]], w)
  }
}

export function normalOf(a: V3, b: V3, c: V3, d: V3): [number, number, number] {
  // Newell's method, so a slightly bent quad still gets its mean normal.
  const pts = [a, b, c, d]
  let nx = 0
  let ny = 0
  let nz = 0
  for (let i = 0; i < 4; i++) {
    const [px, py, pz] = pts[i]!
    const [qx, qy, qz] = pts[(i + 1) % 4]!
    nx += (py - qy) * (pz + qz)
    ny += (pz - qz) * (px + qx)
    nz += (px - qx) * (py + qy)
  }
  const l = Math.hypot(nx, ny, nz) || 1
  return [nx / l, ny / l, nz / l]
}

/**
 * A wall face in the house frame: `a` runs along the face left to right seen
 * from outside, `v` up from the base, `depth` into the wall.
 */
export class FaceFrame {
  constructor(
    /** Left end of the face at the base. */
    readonly ox: number,
    readonly oz: number,
    /** Unit vector along the face. */
    readonly ax: number,
    readonly az: number,
    readonly length: number,
    /** Base height of `v` 0 in the house frame. */
    readonly oy = 0,
  ) {}

  /** Outward normal. */
  get normal(): V3 {
    return [-this.az, 0, this.ax]
  }

  at(a: number, v: number, depth = 0): V3 {
    const [nx, , nz] = this.normal
    return [this.ox + this.ax * a - nx * depth, this.oy + v, this.oz + this.az * a - nz * depth]
  }
}

/** Faces 0 to 3 of a box of width `w` (x) and depth `d` (z) round the origin: +z, -z, +x, -x, as the far wall material numbers them. */
export function boxFaces(w: number, d: number): FaceFrame[] {
  return [new FaceFrame(-w / 2, d / 2, 1, 0, w), new FaceFrame(w / 2, -d / 2, -1, 0, w), new FaceFrame(w / 2, d / 2, 0, -1, d), new FaceFrame(-w / 2, -d / 2, 0, 1, d)]
}

export interface Rect {
  a0: number
  a1: number
  v0: number
  v1: number
}

export function overlaps(p: Rect, q: Rect, gap = 0): boolean {
  return p.a0 < q.a1 + gap && q.a0 < p.a1 + gap && p.v0 < q.v1 + gap && q.v0 < p.v1 + gap
}

/** The left and right `a` of a convex outline at height `v`. */
export function spanAt(outline: readonly UV[], v: number): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i < outline.length; i++) {
    const [pa, pv] = outline[i]!
    const [qa, qv] = outline[(i + 1) % outline.length]!
    if ((pv <= v && qv >= v) || (qv <= v && pv >= v)) {
      if (Math.abs(qv - pv) < 1e-9) {
        lo = Math.min(lo, pa, qa)
        hi = Math.max(hi, pa, qa)
      } else {
        const a = pa + ((v - pv) / (qv - pv)) * (qa - pa)
        lo = Math.min(lo, a)
        hi = Math.max(hi, a)
      }
    }
  }
  return [lo, hi]
}

/** A piece of wall between two heights: left and right `a` at the bottom and at the top. */
export interface Piece {
  v0: number
  v1: number
  l0: number
  l1: number
  r0: number
  r1: number
}

/**
 * Cuts a convex wall outline with rectangular holes into trapezoids, band by
 * band between every height where an outline corner, a hole edge or a break
 * lies. Holes must lie inside the outline. `aBreaks` split pieces where the
 * wall changes material.
 */
export function wallPieces(outline: readonly UV[], holes: readonly Rect[], vBreaks: readonly number[] = [], aBreaks: readonly number[] = []): Piece[] {
  const vMin = Math.min(...outline.map((p) => p[1]))
  const vMax = Math.max(...outline.map((p) => p[1]))
  const ys = [...outline.map((p) => p[1]), ...holes.flatMap((h) => [h.v0, h.v1]), ...vBreaks].filter((y) => y >= vMin && y <= vMax)
  ys.sort((p, q) => p - q)
  const levels = ys.filter((y, k) => k === 0 || y - ys[k - 1]! > 1e-4)
  const out: Piece[] = []
  for (let k = 0; k + 1 < levels.length; k++) {
    const v0 = levels[k]!
    const v1 = levels[k + 1]!
    const [lo0, hi0] = spanAt(outline, v0)
    const [lo1, hi1] = spanAt(outline, v1)
    const cuts = holes.filter((h) => h.v0 <= v0 + 1e-4 && h.v1 >= v1 - 1e-4).sort((p, q) => p.a0 - q.a0)
    // Edges as [a at v0, a at v1]: the outline's sides slant, hole and break edges stand upright.
    const edges: [number, number][] = [[lo0, lo1]]
    for (const h of cuts) edges.push([h.a0, h.a0], [h.a1, h.a1])
    edges.push([hi0, hi1])
    for (let e = 0; e + 1 < edges.length; e += 2) {
      let left = edges[e]!
      const right = edges[e + 1]!
      for (const b of aBreaks) {
        if (b > Math.max(left[0], left[1]) + 1e-4 && b < Math.min(right[0], right[1]) - 1e-4) {
          out.push({ v0, v1, l0: left[0], l1: left[1], r0: b, r1: b })
          left = [b, b]
        }
      }
      if (right[0] - left[0] > 1e-4 || right[1] - left[1] > 1e-4) out.push({ v0, v1, l0: left[0], l1: left[1], r0: right[0], r1: right[1] })
    }
  }
  return out
}
