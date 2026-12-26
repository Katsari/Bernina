// `aKind` says what a surface is, so one material draws every part of a car; `aDecal`
// is the lettering's place in the atlas; `aFinish` is how the surface takes light.
import { BufferAttribute, BufferGeometry, Color, ShapeUtils, Vector2 } from 'three'
import { palette } from '../palette'

export const KIND = {
  paint: 0,
  /** Side glass with the 2nd class saloon behind it. */
  glass: 1,
  /** Side glass with 1st class behind it. */
  glassFirst: 2,
  /** Panorama glass: sky through the far side and the roof. */
  panorama: 3,
  panoramaFirst: 4,
  cab: 5,
  headlamp: 6,
  taillamp: 7,
  decal: 8,
  /** Glass seen from far away: reflection only. */
  farGlass: 9,
  wheel: 10,
} as const

export type Kind = (typeof KIND)[keyof typeof KIND]

/** How a painted surface takes light, in `aFinish`. */
export const FINISH = {
  /** Glossy livery paint under a clear coat. */
  paint: 0,
  /** Satin grey roof paint, weathered. */
  roof: 1,
  /** Painted steel of the underframe, bogies and roof gear. */
  metal: 2,
  /** Bare wheel steel. */
  steel: 3,
  /** Black rubber seals and window frames. */
  rubber: 4,
  /** Glazed ceramic of the roof insulators. */
  ceramic: 5,
  /** Louvred grille: slats across the body frame's y, dark gaps between. */
  grille: 6,
} as const

const FINISH_OF_COLOUR = new Map<number, number>([
  [palette.coachRoof, FINISH.roof],
  [palette.bogie, FINISH.metal],
  [palette.wheelSteel, FINISH.steel],
  [palette.trainFrame, FINISH.rubber],
  [palette.insulator, FINISH.ceramic],
  [palette.trainGrille, FINISH.grille],
])

const WELD = 1e-3

/** A glazed opening through both side walls, in the body frame: z along the car, y up, metres. */
export interface WallOpening {
  z0: number
  z1: number
  y0: number
  y1: number
}

export class TrainMeshBuilder {
  /** The side panes added so far; the body's skin is left open behind them. */
  readonly openings: WallOpening[] = []
  readonly positions: number[] = []
  readonly normals: number[] = []
  readonly colors: number[] = []
  readonly kinds: number[] = []
  readonly decal: number[] = []
  readonly axle: number[] = []
  readonly finish: number[] = []
  readonly indices: number[] = []
  private readonly colour = new Color()

  get count(): number {
    return this.positions.length / 3
  }

  /** `hex` is an sRGB palette colour. */
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, hex: number, kind: Kind = KIND.paint, u = 0, v = 0): number {
    this.colour.setHex(hex)
    this.positions.push(x, y, z)
    const l = Math.hypot(nx, ny, nz) || 1
    this.normals.push(nx / l, ny / l, nz / l)
    this.colors.push(this.colour.r, this.colour.g, this.colour.b)
    this.kinds.push(kind)
    this.decal.push(u, v)
    this.axle.push(0, 0)
    this.finish.push(FINISH_OF_COLOUR.get(hex) ?? FINISH.paint)
    return this.count - 1
  }

  triangle(a: number, b: number, c: number): void {
    const p = this.positions
    const n = this.normals
    const ux = p[b * 3]! - p[a * 3]!
    const uy = p[b * 3 + 1]! - p[a * 3 + 1]!
    const uz = p[b * 3 + 2]! - p[a * 3 + 2]!
    const vx = p[c * 3]! - p[a * 3]!
    const vy = p[c * 3 + 1]! - p[a * 3 + 1]!
    const vz = p[c * 3 + 2]! - p[a * 3 + 2]!
    const cx = uy * vz - uz * vy
    const cy = uz * vx - ux * vz
    const cz = ux * vy - uy * vx
    const nx = n[a * 3]! + n[b * 3]! + n[c * 3]!
    const ny = n[a * 3 + 1]! + n[b * 3 + 1]! + n[c * 3 + 1]!
    const nz = n[a * 3 + 2]! + n[b * 3 + 2]! + n[c * 3 + 2]!
    if (cx * nx + cy * ny + cz * nz >= 0) this.indices.push(a, b, c)
    else this.indices.push(a, c, b)
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.triangle(a, b, c)
    this.triangle(a, c, d)
  }

  flat(corners: readonly (readonly number[])[], normal: readonly number[], hex: number, kind: Kind = KIND.paint, uv?: readonly (readonly number[])[]): number {
    const first = this.count
    corners.forEach((c, k) => this.vertex(c[0]!, c[1]!, c[2]!, normal[0]!, normal[1]!, normal[2]!, hex, kind, uv?.[k]?.[0] ?? 0, uv?.[k]?.[1] ?? 0))
    if (corners.length === 3) this.triangle(first, first + 1, first + 2)
    else for (let k = 1; k + 1 < corners.length; k++) this.triangle(first, first + k, first + k + 1)
    return first
  }

  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, hex: number, kind: Kind = KIND.paint, bevel = 0): void {
    const b = Math.min(bevel, (x1 - x0) / 3, (y1 - y0) / 3, (z1 - z0) / 3)
    if (b <= 0) {
      this.flat([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], hex, kind)
      this.flat([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], hex, kind)
      this.flat([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], hex, kind)
      this.flat([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], hex, kind)
      this.flat([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], hex, kind)
      this.flat([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], hex, kind)
      return
    }
    // A bevelled box as a loft of its x-y section, chamfered corners, along z with chamfered ends.
    const section: [number, number][] = [
      [x1, y0 + b], [x1, y1 - b], [x1 - b, y1], [x0 + b, y1], [x0, y1 - b], [x0, y0 + b], [x0 + b, y0], [x1 - b, y0],
    ]
    const cx = (x0 + x1) / 2
    const cy = (y0 + y1) / 2
    const ring = (z: number, inset: number) =>
      section.map(([x, y]) => [cx + (x - cx) * (1 - inset / Math.max((x1 - x0) / 2, 1e-3)), cy + (y - cy) * (1 - inset / Math.max((y1 - y0) / 2, 1e-3)), z] as const)
    const rings = [ring(z0, b), ring(z0 + b, 0), ring(z1 - b, 0), ring(z1, b)]
    for (let r = 0; r + 1 < rings.length; r++) {
      for (let k = 0; k < section.length; k++) {
        const a = rings[r]![k]!
        const c = rings[r + 1]![k]!
        const d = rings[r + 1]![(k + 1) % section.length]!
        const e = rings[r]![(k + 1) % section.length]!
        // Outward normal of the facet: its middle away from the box's axis, plus the end slope.
        const mx = (a[0] + d[0]) / 2 - cx
        const my = (a[1] + d[1]) / 2 - cy
        const ez = r === 0 ? -1 : r === 2 ? 1 : 0
        const l = Math.hypot(mx, my) || 1
        this.flat([a, c, d, e], [mx / l, my / l, ez], hex, kind)
      }
    }
    for (const [r, s] of [[0, -1], [3, 1]] as const) {
      const points = rings[r]!
      this.flat(points.map((p) => [p[0], p[1], p[2]]), [0, 0, s], hex, kind)
    }
  }

  cylinderX(xa: number, xb: number, y: number, z: number, radius: number, sides: number, hex: number, kind: Kind = KIND.paint, capHex = hex): void {
    const x0 = Math.min(xa, xb)
    const x1 = Math.max(xa, xb)
    const ring0: number[] = []
    const ring1: number[] = []
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2
      const cy = Math.cos(a)
      const sz = Math.sin(a)
      ring0.push(this.vertex(x0, y + cy * radius, z + sz * radius, 0, cy, sz, hex, kind))
      ring1.push(this.vertex(x1, y + cy * radius, z + sz * radius, 0, cy, sz, hex, kind))
    }
    for (let k = 0; k < sides; k++) this.quad(ring0[k]!, ring1[k]!, ring1[(k + 1) % sides]!, ring0[(k + 1) % sides]!)
    for (const [x, s] of [[x0, -1], [x1, 1]] as const) {
      const centre = this.vertex(x, y, z, s, 0, 0, capHex, kind)
      const cap: number[] = []
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * Math.PI * 2
        cap.push(this.vertex(x, y + Math.cos(a) * radius, z + Math.sin(a) * radius, s, 0, 0, capHex, kind))
      }
      for (let k = 0; k < sides; k++) this.triangle(centre, cap[k]!, cap[(k + 1) % sides]!)
    }
  }

  rod(ax: number, ay: number, az: number, bx: number, by: number, bz: number, radius: number, sides: number, hex: number): void {
    const dx = bx - ax
    const dy = by - ay
    const dz = bz - az
    const l = Math.hypot(dx, dy, dz) || 1
    const tx = dx / l
    const ty = dy / l
    const tz = dz / l
    let ux = -tz
    let uy = 0
    let uz = tx
    if (Math.hypot(ux, uz) < 1e-3) {
      ux = 1
      uy = 0
      uz = 0
    }
    const ul = Math.hypot(ux, uy, uz)
    ux /= ul
    uy /= ul
    uz /= ul
    const vx = ty * uz - tz * uy
    const vy = tz * ux - tx * uz
    const vz = tx * uy - ty * ux
    const a: number[] = []
    const b: number[] = []
    for (let k = 0; k < sides; k++) {
      const t = (k / sides) * Math.PI * 2
      const nx = Math.cos(t) * ux + Math.sin(t) * vx
      const ny = Math.cos(t) * uy + Math.sin(t) * vy
      const nz = Math.cos(t) * uz + Math.sin(t) * vz
      a.push(this.vertex(ax + nx * radius, ay + ny * radius, az + nz * radius, nx, ny, nz, hex))
      b.push(this.vertex(bx + nx * radius, by + ny * radius, bz + nz * radius, nx, ny, nz, hex))
    }
    for (let k = 0; k < sides; k++) this.quad(a[k]!, b[k]!, b[(k + 1) % sides]!, a[(k + 1) % sides]!)
  }

  /**
   * A solid of revolution round an axis through (cx, cy, cz). `profile` is a
   * closed loop of (along, radius) points, along the axis from the centre,
   * in either winding. Each profile edge keeps its own normal, so rims stay
   * sharp while the surface is smooth round the axis.
   */
  lathe(profile: readonly (readonly [number, number])[], axis: 'x' | 'y' | 'z', cx: number, cy: number, cz: number, segments: number, hex: number, kind: Kind = KIND.paint): void {
    let area = 0
    for (let k = 0; k < profile.length; k++) {
      const [a0, r0] = profile[k]!
      const [a1, r1] = profile[(k + 1) % profile.length]!
      area += a0 * r1 - a1 * r0
    }
    // Outward is right of the direction of travel on a counter-clockwise loop.
    const turn = area >= 0 ? 1 : -1
    const ring = (along: number, radius: number, angle: number): [number, number, number] => {
      const c = Math.cos(angle) * radius
      const s = Math.sin(angle) * radius
      if (axis === 'x') return [cx + along, cy + c, cz + s]
      if (axis === 'y') return [cx + s, cy + along, cz + c]
      return [cx + c, cy + s, cz + along]
    }
    const normal = (na: number, nr: number, angle: number): [number, number, number] => {
      const c = Math.cos(angle) * nr
      const s = Math.sin(angle) * nr
      if (axis === 'x') return [na, c, s]
      if (axis === 'y') return [s, na, c]
      return [c, s, na]
    }
    for (let k = 0; k < profile.length; k++) {
      const [a0, r0] = profile[k]!
      const [a1, r1] = profile[(k + 1) % profile.length]!
      if (r0 < 1e-6 && r1 < 1e-6) continue
      const na = (r1 - r0) * turn
      const nr = -(a1 - a0) * turn
      const first = this.count
      for (let i = 0; i < segments; i++) {
        const angle = (i / segments) * Math.PI * 2
        const n = normal(na, nr, angle)
        const p = ring(a0, r0, angle)
        const q = ring(a1, r1, angle)
        this.vertex(p[0], p[1], p[2], n[0], n[1], n[2], hex, kind)
        this.vertex(q[0], q[1], q[2], n[0], n[1], n[2], hex, kind)
      }
      for (let i = 0; i < segments; i++) {
        const j = (i + 1) % segments
        this.quad(first + i * 2, first + i * 2 + 1, first + j * 2 + 1, first + j * 2)
      }
    }
  }

  /**
   * A prism across x from `x0` to `x1` whose section is the closed polygon
   * `profile` of (z, y) points, in either winding, with flat side faces.
   */
  prismX(profile: readonly (readonly [number, number])[], x0: number, x1: number, hex: number, kind: Kind = KIND.paint): void {
    let area = 0
    for (let k = 0; k < profile.length; k++) {
      const [z0, y0] = profile[k]!
      const [z1, y1] = profile[(k + 1) % profile.length]!
      area += z0 * y1 - z1 * y0
    }
    const turn = area >= 0 ? 1 : -1
    for (let k = 0; k < profile.length; k++) {
      const [z0, y0] = profile[k]!
      const [z1, y1] = profile[(k + 1) % profile.length]!
      const nz = (y1 - y0) * turn
      const ny = -(z1 - z0) * turn
      this.flat([[x0, y0, z0], [x1, y0, z0], [x1, y1, z1], [x0, y1, z1]], [0, ny, nz], hex, kind)
    }
    const shape = profile.map(([z, y]) => new Vector2(z, y))
    const faces = ShapeUtils.triangulateShape(shape, [])
    for (const [x, s] of [[x0, -1], [x1, 1]] as const) {
      const first = this.count
      for (const [z, y] of profile) this.vertex(x, y, z, s, 0, 0, hex, kind)
      for (const [i, j, k] of faces) this.triangle(first + i!, first + j!, first + k!)
    }
  }

  /** A coil spring standing on (x, y0, z) up to y1: `turns` turns of wire of radius `wire` on a coil of radius `radius`. */
  spring(x: number, y0: number, y1: number, z: number, radius: number, wire: number, turns: number, hex: number): void {
    const steps = Math.max(6, Math.round(turns * 10))
    let last: [number, number, number] | null = null
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const a = t * turns * Math.PI * 2
      const p: [number, number, number] = [x + Math.cos(a) * radius, y0 + (y1 - y0) * t, z + Math.sin(a) * radius]
      if (last) this.rod(last[0], last[1], last[2], p[0], p[1], p[2], wire, 4, hex)
      last = p
    }
  }

  /** A round bolt or rivet head on a face at (x, y, z) facing (nx, ny, nz): a low four-sided dome. */
  rivet(x: number, y: number, z: number, nx: number, ny: number, nz: number, radius: number, hex: number): void {
    const l = Math.hypot(nx, ny, nz) || 1
    const n = [nx / l, ny / l, nz / l] as const
    const u = Math.abs(n[1]) < 0.9 ? [n[2], 0, -n[0]] : [1, 0, 0]
    const ul = Math.hypot(u[0]!, u[1]!, u[2]!)
    const ux = u[0]! / ul
    const uy = u[1]! / ul
    const uz = u[2]! / ul
    const vx = n[1] * uz - n[2] * uy
    const vy = n[2] * ux - n[0] * uz
    const vz = n[0] * uy - n[1] * ux
    const top = this.vertex(x + n[0] * radius * 0.6, y + n[1] * radius * 0.6, z + n[2] * radius * 0.6, n[0], n[1], n[2], hex)
    const rim: number[] = []
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2
      const c = Math.cos(a)
      const s = Math.sin(a)
      const dx = (ux * c + vx * s) * radius
      const dy = (uy * c + vy * s) * radius
      const dz = (uz * c + vz * s) * radius
      rim.push(this.vertex(x + dx, y + dy, z + dz, dx / radius + n[0], dy / radius + n[1], dz / radius + n[2], hex))
    }
    for (let k = 0; k < 4; k++) this.triangle(top, rim[k]!, rim[(k + 1) % 4]!)
  }

  /** Area-weighted, so a surface built in patches shades as one smooth skin. */
  smooth(first: number, firstIndex: number): void {
    const p = this.positions
    const sums = new Map<string, [number, number, number]>()
    const key = (i: number) => `${Math.round(p[i * 3]! / WELD)},${Math.round(p[i * 3 + 1]! / WELD)},${Math.round(p[i * 3 + 2]! / WELD)}`
    const idx = this.indices
    for (let t = firstIndex; t < idx.length; t += 3) {
      const a = idx[t]!
      const b = idx[t + 1]!
      const c = idx[t + 2]!
      const ux = p[b * 3]! - p[a * 3]!
      const uy = p[b * 3 + 1]! - p[a * 3 + 1]!
      const uz = p[b * 3 + 2]! - p[a * 3 + 2]!
      const vx = p[c * 3]! - p[a * 3]!
      const vy = p[c * 3 + 1]! - p[a * 3 + 1]!
      const vz = p[c * 3 + 2]! - p[a * 3 + 2]!
      const nx = uy * vz - uz * vy
      const ny = uz * vx - ux * vz
      const nz = ux * vy - uy * vx
      for (const i of [a, b, c]) {
        if (i < first) continue
        const k = key(i)
        const s = sums.get(k)
        if (s) {
          s[0] += nx
          s[1] += ny
          s[2] += nz
        } else sums.set(k, [nx, ny, nz])
      }
    }
    for (let i = first; i < this.count; i++) {
      const s = sums.get(key(i))
      if (!s) continue
      const l = Math.hypot(s[0], s[1], s[2]) || 1
      this.normals[i * 3] = s[0] / l
      this.normals[i * 3 + 1] = s[1] / l
      this.normals[i * 3 + 2] = s[2] / l
    }
  }

  markWheel(first: number, y: number, z: number): void {
    for (let i = first; i < this.count; i++) {
      this.kinds[i] = KIND.wheel
      this.axle[i * 2] = y
      this.axle[i * 2 + 1] = z
    }
  }

  append(other: TrainMeshBuilder, dx = 0, dy = 0, dz = 0): void {
    const offset = this.count
    for (let i = 0; i < other.count; i++) {
      this.positions.push(other.positions[i * 3]! + dx, other.positions[i * 3 + 1]! + dy, other.positions[i * 3 + 2]! + dz)
    }
    this.normals.push(...other.normals)
    this.colors.push(...other.colors)
    this.kinds.push(...other.kinds)
    this.decal.push(...other.decal)
    this.finish.push(...other.finish)
    for (let i = 0; i < other.count; i++) this.axle.push(other.axle[i * 2]! + dy, other.axle[i * 2 + 1]! + dz)
    for (const i of other.indices) this.indices.push(i + offset)
  }

  /** Appends `other` turned half a turn about y and moved `dz` along z, so its +z end becomes the -z end. */
  appendTurned(other: TrainMeshBuilder, dz = 0): void {
    const offset = this.count
    for (let i = 0; i < other.count; i++) {
      this.positions.push(-other.positions[i * 3]!, other.positions[i * 3 + 1]!, -other.positions[i * 3 + 2]! + dz)
      this.normals.push(-other.normals[i * 3]!, other.normals[i * 3 + 1]!, -other.normals[i * 3 + 2]!)
      this.axle.push(other.axle[i * 2]!, -other.axle[i * 2 + 1]! + dz)
    }
    this.colors.push(...other.colors)
    this.kinds.push(...other.kinds)
    this.decal.push(...other.decal)
    this.finish.push(...other.finish)
    for (const i of other.indices) this.indices.push(i + offset)
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3))
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(this.normals), 3))
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(this.colors), 3))
    geometry.setAttribute('aKind', new BufferAttribute(new Float32Array(this.kinds), 1))
    geometry.setAttribute('aDecal', new BufferAttribute(new Float32Array(this.decal), 2))
    geometry.setAttribute('aAxle', new BufferAttribute(new Float32Array(this.axle), 2))
    geometry.setAttribute('aFinish', new BufferAttribute(new Float32Array(this.finish), 1))
    const count = this.count
    geometry.setIndex(count > 65535 ? new BufferAttribute(new Uint32Array(this.indices), 1) : new BufferAttribute(new Uint16Array(this.indices), 1))
    geometry.computeBoundingSphere()
    geometry.computeBoundingBox()
    return geometry
  }
}
