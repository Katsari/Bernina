// Positions are relative to an origin so a chunk 20 km from the world centre keeps
// float precision.
import { BufferAttribute, BufferGeometry, type Color } from 'three'
import { MASONRY_ATTRIBUTE, SURFACE_PLAIN } from '../materials/nodes/track-surfaces'
import { fitBounds } from '../bounds'

export class MeshBuilder {
  private readonly positions: number[] = []
  private readonly normals: number[] = []
  private readonly colors: number[] = []
  private readonly masonry: number[] = []
  private readonly indices: number[] = []

  constructor(
    private readonly ox = 0,
    private readonly oy = 0,
    private readonly oz = 0,
  ) {}

  get vertexCount(): number {
    return this.positions.length / 3
  }

  /** Adds every vertex and triangle of `other`, which must share this builder's origin. */
  append(other: MeshBuilder): void {
    const offset = this.vertexCount
    this.positions.push(...other.positions)
    this.normals.push(...other.normals)
    this.colors.push(...other.colors)
    this.masonry.push(...other.masonry)
    for (const i of other.indices) this.indices.push(i + offset)
  }

  /** `u`, `v` are masonry face coordinates in metres; `w` is the arch ring thickness. */
  vertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    color: Color,
    kind = SURFACE_PLAIN,
    u = 0,
    v = 0,
    w = 0,
  ): number {
    this.positions.push(x - this.ox, y - this.oy, z - this.oz)
    this.normals.push(nx, ny, nz)
    this.colors.push(color.r, color.g, color.b)
    this.masonry.push(kind, u, v, w)
    return this.positions.length / 3 - 1
  }

  triangle(a: number, b: number, c: number): void {
    this.indices.push(a, b, c)
  }

  /** a, b, c, d in order round the edge; the winding makes the front face point along the normal. */
  quad(
    a: readonly number[],
    b: readonly number[],
    c: readonly number[],
    d: readonly number[],
    normal: readonly number[],
    color: Color,
    kind = SURFACE_PLAIN,
  ): void {
    const [nx, ny, nz] = normal as [number, number, number]
    const flat = Math.abs(ny) > 0.7
    const hl = Math.hypot(nx, nz) || 1
    const face = (p: readonly number[]): [number, number] =>
      flat ? [p[0]!, p[2]!] : [(p[0]! * -nz + p[2]! * nx) / hl, p[1]!]
    const [ua, va] = face(a)
    const [ub, vb] = face(b)
    const [uc, vc] = face(c)
    const [ud, vd] = face(d)
    const ia = this.vertex(a[0]!, a[1]!, a[2]!, nx, ny, nz, color, kind, ua, va)
    const ib = this.vertex(b[0]!, b[1]!, b[2]!, nx, ny, nz, color, kind, ub, vb)
    const ic = this.vertex(c[0]!, c[1]!, c[2]!, nx, ny, nz, color, kind, uc, vc)
    const id = this.vertex(d[0]!, d[1]!, d[2]!, nx, ny, nz, color, kind, ud, vd)
    const ux = b[0]! - a[0]!
    const uy = b[1]! - a[1]!
    const uz = b[2]! - a[2]!
    const vx = c[0]! - a[0]!
    const vy = c[1]! - a[1]!
    const vz = c[2]! - a[2]!
    const facing = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz
    if (facing >= 0) {
      this.triangle(ia, ib, ic)
      this.triangle(ia, ic, id)
    } else {
      this.triangle(ia, ic, ib)
      this.triangle(ia, id, ic)
    }
  }

  /** `skipBottom` leaves out the face at `minY`, never seen on anything standing on the ground. */
  box(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
    top: Color,
    side: Color,
    skipBottom = true,
    kind = SURFACE_PLAIN,
  ): void {
    const p = (x: number, y: number, z: number) => [x, y, z]
    this.quad(p(minX, maxY, minZ), p(maxX, maxY, minZ), p(maxX, maxY, maxZ), p(minX, maxY, maxZ), [0, 1, 0], top, kind)
    this.quad(p(minX, minY, maxZ), p(maxX, minY, maxZ), p(maxX, maxY, maxZ), p(minX, maxY, maxZ), [0, 0, 1], side, kind)
    this.quad(p(minX, minY, minZ), p(maxX, minY, minZ), p(maxX, maxY, minZ), p(minX, maxY, minZ), [0, 0, -1], side, kind)
    this.quad(p(maxX, minY, minZ), p(maxX, minY, maxZ), p(maxX, maxY, maxZ), p(maxX, maxY, minZ), [1, 0, 0], side, kind)
    this.quad(p(minX, minY, minZ), p(minX, minY, maxZ), p(minX, maxY, maxZ), p(minX, maxY, minZ), [-1, 0, 0], side, kind)
    if (!skipBottom) {
      this.quad(p(minX, minY, minZ), p(maxX, minY, minZ), p(maxX, minY, maxZ), p(minX, minY, maxZ), [0, -1, 0], side, kind)
    }
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3))
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(this.normals), 3))
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(this.colors), 3))
    geometry.setAttribute(MASONRY_ATTRIBUTE, new BufferAttribute(new Float32Array(this.masonry), 4))
    const count = this.positions.length / 3
    geometry.setIndex(
      new BufferAttribute(count > 65535 ? new Uint32Array(this.indices) : new Uint16Array(this.indices), 1),
    )
    fitBounds(geometry)
    return geometry
  }
}
