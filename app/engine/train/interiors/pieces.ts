// Interiors are built once, when first ridden, as plain vertex-coloured
// triangle soups. Only the inside of a car is ever seen, so walls are one
// sided and turned toward the eye.
import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  ExtrudeGeometry,
  Matrix4,
  Shape,
  ShapeUtils,
  TubeGeometry,
  Vector2,
  Vector3,
} from 'three'
import { SEGMENT_ATTRIBUTE, SURFACE, SURFACE_ATTRIBUTE } from './surfaces'

export type V3 = readonly number[]

export class Pieces {
  private readonly positions: number[] = []
  private readonly normals: number[] = []
  private readonly colours: number[] = []
  private readonly surfaces: number[] = []
  private readonly colour = new Color()
  /** Pattern for everything added next, one of `SURFACE`. */
  surface: number = SURFACE.plain
  /** On glass: the window everything added next belongs to. */
  segment = 0

  get triangles(): number {
    return this.positions.length / 9
  }

  private push(x: number, y: number, z: number, nx: number, ny: number, nz: number): void {
    this.positions.push(x, y, z)
    this.normals.push(nx, ny, nz)
    this.colours.push(this.colour.r, this.colour.g, this.colour.b)
    this.surfaces.push(this.surface === SURFACE.plain ? this.segment : this.surface)
  }

  /** Flat shaded: the normals are recomputed per face. */
  add(geometry: BufferGeometry, hex: number, matrix?: Matrix4): void {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry
    if (matrix) flat.applyMatrix4(matrix)
    flat.computeVertexNormals()
    this.copy(flat, hex)
    if (flat !== geometry) flat.dispose()
    geometry.dispose()
  }

  /** Keeps the geometry's own normals, so tubes, cushions and rings shade round. */
  addRound(geometry: BufferGeometry, hex: number, matrix?: Matrix4): void {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry
    if (matrix) flat.applyMatrix4(matrix)
    this.copy(flat, hex)
    if (flat !== geometry) flat.dispose()
    geometry.dispose()
  }

  private copy(flat: BufferGeometry, hex: number): void {
    const p = flat.getAttribute('position')
    const n = flat.getAttribute('normal')
    // Palette values are sRGB; `setHex` converts to the linear working space.
    this.colour.setHex(hex)
    for (let i = 0; i < p.count; i++) this.push(p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i))
  }

  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, hex: number, matrix?: Matrix4): void {
    this.colour.setHex(hex)
    const lo = [Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)]
    const hi = [Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)]
    const corner = (i: number) => [i & 1 ? hi[0]! : lo[0]!, i & 2 ? hi[1]! : lo[1]!, i & 4 ? hi[2]! : lo[2]!]
    const faces: [number, number, number, number, V3][] = [
      [0, 4, 6, 2, [-1, 0, 0]],
      [1, 3, 7, 5, [1, 0, 0]],
      [0, 1, 5, 4, [0, -1, 0]],
      [2, 6, 7, 3, [0, 1, 0]],
      [0, 2, 3, 1, [0, 0, -1]],
      [4, 5, 7, 6, [0, 0, 1]],
    ]
    const v = new Vector3()
    const n = new Vector3()
    const normalMatrix = matrix ? new Matrix4().copy(matrix).invert().transpose() : null
    for (const [a, b, c, d, normal] of faces) {
      n.set(normal[0]!, normal[1]!, normal[2]!)
      if (normalMatrix) n.transformDirection(normalMatrix)
      for (const i of [a, b, c, a, c, d]) {
        const p = corner(i)
        v.set(p[0]!, p[1]!, p[2]!)
        if (matrix) v.applyMatrix4(matrix)
        this.push(v.x, v.y, v.z, n.x, n.y, n.z)
      }
    }
  }

  /** One sided, turned so its front faces along `n`. */
  tri(a: V3, b: V3, c: V3, n: V3, hex: number): void {
    const ux = b[0]! - a[0]!
    const uy = b[1]! - a[1]!
    const uz = b[2]! - a[2]!
    const vx = c[0]! - a[0]!
    const vy = c[1]! - a[1]!
    const vz = c[2]! - a[2]!
    const facing = (uy * vz - uz * vy) * n[0]! + (uz * vx - ux * vz) * n[1]! + (ux * vy - uy * vx) * n[2]!
    const len = Math.hypot(n[0]!, n[1]!, n[2]!) || 1
    this.colour.setHex(hex)
    for (const p of facing >= 0 ? [a, b, c] : [a, c, b]) this.push(p[0]!, p[1]!, p[2]!, n[0]! / len, n[1]! / len, n[2]! / len)
  }

  quad(a: V3, b: V3, c: V3, d: V3, n: V3, hex: number): void {
    this.tri(a, b, c, n, hex)
    this.tri(a, c, d, n, hex)
  }

  /** A normal per corner, so a curved wall shades round; turned toward the mean normal. */
  smoothQuad(a: V3, b: V3, c: V3, d: V3, na: V3, nb: V3, nc: V3, nd: V3, hex: number): void {
    const ux = b[0]! - a[0]!
    const uy = b[1]! - a[1]!
    const uz = b[2]! - a[2]!
    const vx = d[0]! - a[0]!
    const vy = d[1]! - a[1]!
    const vz = d[2]! - a[2]!
    const facing = (uy * vz - uz * vy) * (na[0]! + nc[0]!) + (uz * vx - ux * vz) * (na[1]! + nc[1]!) + (ux * vy - uy * vx) * (na[2]! + nc[2]!)
    const corners = facing >= 0 ? [[a, na], [b, nb], [c, nc], [a, na], [c, nc], [d, nd]] : [[a, na], [d, nd], [c, nc], [a, na], [c, nc], [b, nb]]
    this.colour.setHex(hex)
    for (const [p, n] of corners) {
      const len = Math.hypot(n![0]!, n![1]!, n![2]!) || 1
      this.push(p![0]!, p![1]!, p![2]!, n![0]! / len, n![1]! / len, n![2]! / len)
    }
  }

  /**
   * A flat polygon with holes in a plane of constant x (`axis` 'x', points
   * are (z, y)) or constant z (`axis` 'z', points are (x, y)).
   */
  polygon(outline: readonly Vector2[], holes: readonly (readonly Vector2[])[], axis: 'x' | 'z', at: number, facing: 1 | -1, hex: number): void {
    const all = [...outline, ...holes.flat()]
    const n = axis === 'x' ? [facing, 0, 0] : [0, 0, facing]
    const p = (v: Vector2) => (axis === 'x' ? [at, v.y, v.x] : [v.x, v.y, at])
    for (const [i, j, k] of ShapeUtils.triangulateShape(outline as Vector2[], holes as Vector2[][])) this.tri(p(all[i!]!), p(all[j!]!), p(all[k!]!), n, hex)
  }

  /** A ring of quads between two matching closed loops. */
  strip(a: readonly V3[], b: readonly V3[], normal: (k: number) => V3, hex: number, closed = true): void {
    const count = closed ? a.length : a.length - 1
    for (let k = 0; k < count; k++) {
      const k1 = (k + 1) % a.length
      const n = normal(k)
      this.quad(a[k]!, a[k1]!, b[k1]!, b[k]!, n, hex)
    }
  }

  /** A round bar through the points, with soft normals. */
  tube(points: readonly V3[], radius: number, hex: number, sides = 8, closed = false): void {
    const curve = new CatmullRomCurve3(points.map((p) => new Vector3(p[0], p[1], p[2])), closed, 'centripetal', 0.3)
    const segments = Math.max(2, Math.round(curve.getLength() / 0.07))
    this.addRound(new TubeGeometry(curve, Math.min(segments, 120), radius, sides, closed), hex)
  }

  /** A short upright cylinder, or one along `axis`. */
  cylinder(x: number, y: number, z: number, radius: number, length: number, hex: number, axis: 'x' | 'y' | 'z' = 'y', sides = 10): void {
    const m = new Matrix4()
    if (axis === 'x') m.makeRotationZ(Math.PI / 2)
    else if (axis === 'z') m.makeRotationX(Math.PI / 2)
    m.setPosition(x, y, z)
    this.addRound(new CylinderGeometry(radius, radius, length, sides, 1), hex, m)
  }

  /** Adds `other` turned half a turn about y, so what it built at the +z end stands at the -z end. */
  mergeTurned(other: Pieces): void {
    for (let i = 0; i < other.positions.length; i += 3) {
      this.positions.push(-other.positions[i]!, other.positions[i + 1]!, -other.positions[i + 2]!)
      this.normals.push(-other.normals[i]!, other.normals[i + 1]!, -other.normals[i + 2]!)
    }
    this.colours.push(...other.colours)
    this.surfaces.push(...other.surfaces)
  }

  merge(other: Pieces): void {
    this.positions.push(...other.positions)
    this.normals.push(...other.normals)
    this.colours.push(...other.colours)
    this.surfaces.push(...other.surfaces)
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3))
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(this.normals), 3))
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(this.colours), 3))
    const surface = new BufferAttribute(new Float32Array(this.surfaces), 1)
    geometry.setAttribute(SURFACE_ATTRIBUTE, surface)
    geometry.setAttribute(SEGMENT_ATTRIBUTE, surface)
    geometry.computeBoundingSphere()
    geometry.computeBoundingBox()
    return geometry
  }
}

/**
 * A slab across x from `-half` to `half` whose side profile is the rounded
 * rectangle y0..y1 by z0..z1, with rounded edges all round, so it reads soft
 * under the toon ramp.
 */
export function roundedSlab(half: number, y0: number, y1: number, z0: number, z1: number, radius: number): BufferGeometry {
  return profileSlab(roundedProfile(z0, z1, y0, y1, radius, 2), half, Math.min(radius, half / 2, (y1 - y0) / 2 - 1e-3, (z1 - z0) / 2 - 1e-3))
}

/** A closed rounded rectangle in (z, y), counter-clockwise. */
export function roundedProfile(z0: number, z1: number, y0: number, y1: number, radius: number, segments = 3): Vector2[] {
  const r = Math.max(1e-3, Math.min(radius, (z1 - z0) / 2 - 1e-3, (y1 - y0) / 2 - 1e-3))
  const corners: [number, number, number][] = [
    [z1 - r, y0 + r, -Math.PI / 2],
    [z1 - r, y1 - r, 0],
    [z0 + r, y1 - r, Math.PI / 2],
    [z0 + r, y0 + r, Math.PI],
  ]
  const out: Vector2[] = []
  for (const [cz, cy, start] of corners) {
    for (let k = 0; k <= segments; k++) {
      const a = start + (k / segments) * (Math.PI / 2)
      out.push(new Vector2(cz + Math.cos(a) * r, cy + Math.sin(a) * r))
    }
  }
  return out
}

/**
 * Extrudes a closed side profile, points (z, y) counter-clockwise, across x
 * from `-half` to `half`, with a rounded bevel of `bevel` on both faces.
 * The profile is inset by the bevel, so the result keeps its outline.
 */
export function profileSlab(profile: readonly Vector2[], half: number, bevel: number): BufferGeometry {
  const b = Math.max(0, Math.min(bevel, half * 0.45))
  const shape = new Shape(insetProfile(profile, b).map((p) => new Vector2(-p.x, p.y)).reverse())
  const geometry = new ExtrudeGeometry(shape, {
    depth: Math.max(2 * (half - b), 1e-3),
    bevelEnabled: b > 1e-4,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: 2,
    curveSegments: 3,
  })
  // Drawn in (-z, y) and turned a quarter about y, so the extrusion runs
  // along x without mirroring the winding.
  geometry.rotateY(Math.PI / 2)
  geometry.translate(-(half - b), 0, 0)
  return smoothNormals(geometry)
}

/**
 * Soft normals for a non-indexed mesh: each corner takes the mean of the face
 * normals meeting at its position within `creaseDeg` of its own face, so
 * cushions shade round while sharp edges stay sharp.
 */
export function smoothNormals(geometry: BufferGeometry, creaseDeg = 55): BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry
  const p = g.getAttribute('position')
  const faces = p.count / 3
  const face = new Float32Array(p.count * 3)
  const a = new Vector3()
  const b = new Vector3()
  const c = new Vector3()
  for (let f = 0; f < faces; f++) {
    a.fromBufferAttribute(p, f * 3)
    b.fromBufferAttribute(p, f * 3 + 1).sub(a)
    c.fromBufferAttribute(p, f * 3 + 2).sub(a)
    b.cross(c).normalize()
    for (let k = 0; k < 3; k++) face.set([b.x, b.y, b.z], (f * 3 + k) * 3)
  }
  const key = (i: number) => `${Math.round(p.getX(i) * 2e4)},${Math.round(p.getY(i) * 2e4)},${Math.round(p.getZ(i) * 2e4)}`
  const shared = new Map<string, number[]>()
  for (let i = 0; i < p.count; i++) {
    const k = key(i)
    let list = shared.get(k)
    if (!list) shared.set(k, (list = []))
    list.push(i)
  }
  const cos = Math.cos((creaseDeg * Math.PI) / 180)
  const normals = new Float32Array(p.count * 3)
  for (const list of shared.values()) {
    for (const i of list) {
      let x = 0
      let y = 0
      let z = 0
      for (const j of list) {
        const d = face[i * 3]! * face[j * 3]! + face[i * 3 + 1]! * face[j * 3 + 1]! + face[i * 3 + 2]! * face[j * 3 + 2]!
        if (d < cos) continue
        x += face[j * 3]!
        y += face[j * 3 + 1]!
        z += face[j * 3 + 2]!
      }
      const l = Math.hypot(x, y, z) || 1
      normals.set([x / l, y / l, z / l], i * 3)
    }
  }
  g.setAttribute('normal', new BufferAttribute(normals, 3))
  if (g !== geometry) geometry.dispose()
  return g
}

function insetProfile(profile: readonly Vector2[], by: number): Vector2[] {
  if (by <= 0) return profile.map((p) => p.clone())
  const n = profile.length
  const out: Vector2[] = []
  for (let k = 0; k < n; k++) {
    const prev = profile[(k + n - 1) % n]!
    const p = profile[k]!
    const next = profile[(k + 1) % n]!
    const e0 = new Vector2(p.x - prev.x, p.y - prev.y).normalize()
    const e1 = new Vector2(next.x - p.x, next.y - p.y).normalize()
    // Counter-clockwise: the inward normal of an edge is its direction turned left.
    const n0 = new Vector2(-e0.y, e0.x)
    const n1 = new Vector2(-e1.y, e1.x)
    const bis = n0.add(n1)
    const len = bis.length()
    if (len < 1e-6) {
      out.push(p.clone())
      continue
    }
    bis.divideScalar(len)
    const cos = Math.max(0.35, bis.dot(new Vector2(-e1.y, e1.x)))
    out.push(new Vector2(p.x + (bis.x * by) / cos, p.y + (bis.y * by) / cos))
  }
  return out
}

/** A flat rounded-rectangle plate lying in y at `y`, x0..x1 by z0..z1, `thick` down. */
export function roundedPlate(x0: number, x1: number, z0: number, z1: number, y: number, thick: number, radius: number): BufferGeometry {
  const r = Math.min(radius, (x1 - x0) / 2 - 1e-3, (z1 - z0) / 2 - 1e-3)
  const bevel = Math.min(thick * 0.4, 0.012)
  const shape = new Shape()
  const a = x0 + bevel
  const b = x1 - bevel
  const c = z0 + bevel
  const d = z1 - bevel
  const k = Math.max(r - bevel, 1e-3)
  shape.moveTo(a + k, c)
  shape.lineTo(b - k, c)
  shape.quadraticCurveTo(b, c, b, c + k)
  shape.lineTo(b, d - k)
  shape.quadraticCurveTo(b, d, b - k, d)
  shape.lineTo(a + k, d)
  shape.quadraticCurveTo(a, d, a, d - k)
  shape.lineTo(a, c + k)
  shape.quadraticCurveTo(a, c, a + k, c)
  const geometry = new ExtrudeGeometry(shape, { depth: Math.max(thick - 2 * bevel, 1e-3), bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 3 })
  // The shape lies in (x, z-as-y); a quarter turn about x lays it flat with +y up.
  geometry.rotateX(Math.PI / 2)
  geometry.translate(0, y - bevel, 0)
  return smoothNormals(geometry)
}
