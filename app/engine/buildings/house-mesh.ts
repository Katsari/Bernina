/**
 * A growing triangle mesh for the near house models, kept in typed arrays so
 * it builds in Node and a worker. Each vertex carries a surface kind and its
 * surface coordinates (`aSurf`) and its house's numbers (`aHouse`), read by
 * the house material in `materials/nodes/houses.ts`.
 *
 * Positions are relative to an origin, so a cell 20 km from the world centre
 * keeps float precision.
 */

export interface HouseNumbers {
  /** World x and z of the house's centre: the near and far models switch on its distance. */
  x: number
  z: number
  /** Eaves height above the base, metres. */
  eaves: number
  /** Floor height above the base, metres. */
  plinth: number
  /** In [0, 1). */
  seed: number
}

/** Floats per vertex in each array. */
const STRIDE = { position: 3, normal: 3, color: 3, surf: 4, house: 4 } as const

export class HouseMesh {
  positions = new Float32Array(0)
  normals = new Float32Array(0)
  colors = new Float32Array(0)
  surf = new Float32Array(0)
  house = new Float32Array(0)
  indices = new Uint32Array(0)
  private vertices = 0
  private triangles = 0
  private h0 = 0
  private h1 = 0
  private h2 = 0
  private h3 = 0

  constructor(
    readonly ox: number,
    readonly oy: number,
    readonly oz: number,
    vertexCapacity = 4096,
  ) {
    this.grow(vertexCapacity, vertexCapacity * 2)
  }

  get vertexCount(): number {
    return this.vertices
  }

  get triangleCount(): number {
    return this.triangles
  }

  /** Every vertex from here on belongs to this house. */
  setHouse(n: HouseNumbers): void {
    this.h0 = n.x
    this.h1 = n.z
    this.h2 = n.eaves
    this.h3 = Math.floor(Math.max(n.plinth, 0) * 100) + Math.min(n.seed, 0.999)
  }

  /** World position; `rgb` linear; `kind`, `u`, `v`, `w` as `aSurf`. */
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, rgb: readonly number[], kind: number, u: number, v: number, w: number): number {
    const k = this.vertices
    if ((k + 1) * 3 > this.positions.length) this.grow(k * 2, this.indices.length / 3)
    let o = k * 3
    this.positions[o] = x - this.ox
    this.positions[o + 1] = y - this.oy
    this.positions[o + 2] = z - this.oz
    this.normals[o] = nx
    this.normals[o + 1] = ny
    this.normals[o + 2] = nz
    this.colors[o] = rgb[0]!
    this.colors[o + 1] = rgb[1]!
    this.colors[o + 2] = rgb[2]!
    o = k * 4
    this.surf[o] = kind
    this.surf[o + 1] = u
    this.surf[o + 2] = v
    this.surf[o + 3] = w
    this.house[o] = this.h0
    this.house[o + 1] = this.h1
    this.house[o + 2] = this.h2
    this.house[o + 3] = this.h3
    this.vertices = k + 1
    return k
  }

  triangle(a: number, b: number, c: number): void {
    const t = this.triangles
    if ((t + 1) * 3 > this.indices.length) this.grow(this.positions.length / 3, t * 2)
    this.indices[t * 3] = a
    this.indices[t * 3 + 1] = b
    this.indices[t * 3 + 2] = c
    this.triangles = t + 1
  }

  /** The filled part of each array, copied, for a geometry. */
  finish(): { positions: Float32Array; normals: Float32Array; colors: Float32Array; surf: Float32Array; house: Float32Array; indices: Uint32Array } {
    const n = this.vertices
    return {
      positions: this.positions.slice(0, n * STRIDE.position),
      normals: this.normals.slice(0, n * STRIDE.normal),
      colors: this.colors.slice(0, n * STRIDE.color),
      surf: this.surf.slice(0, n * STRIDE.surf),
      house: this.house.slice(0, n * STRIDE.house),
      indices: this.indices.slice(0, this.triangles * 3),
    }
  }

  private grow(vertices: number, triangles: number): void {
    const v = Math.max(vertices, 16)
    const t = Math.max(triangles, 16)
    const copy = <T extends Float32Array | Uint32Array>(old: T, size: number, make: (n: number) => T): T => {
      if (old.length >= size) return old
      const next = make(size)
      next.set(old)
      return next
    }
    this.positions = copy(this.positions, v * STRIDE.position, (n) => new Float32Array(n))
    this.normals = copy(this.normals, v * STRIDE.normal, (n) => new Float32Array(n))
    this.colors = copy(this.colors, v * STRIDE.color, (n) => new Float32Array(n))
    this.surf = copy(this.surf, v * STRIDE.surf, (n) => new Float32Array(n))
    this.house = copy(this.house, v * STRIDE.house, (n) => new Float32Array(n))
    this.indices = copy(this.indices, t * 3, (n) => new Uint32Array(n))
  }
}
