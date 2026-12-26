/**
 * Collects the eagle's vertices and triangles as plain arrays: bind-pose
 * position and normal, up to four skin joints and weights, the surface code
 * and the feather coordinates (`surfaces.ts`). Parts are written as grids;
 * each grid's normals are smoothed over its own triangles only, so seams
 * between parts stay crisp.
 */
import { add, cross, normalize, sub, type Vec3 } from './vec'

/** Up to four joints and their weights; weights are normalised when written. */
export type Skin = readonly [number, number][]

export interface BirdMeshData {
  positions: Float32Array
  normals: Float32Array
  skinIndices: Uint16Array
  skinWeights: Float32Array
  surfaces: Float32Array
  featherUvs: Float32Array
  indices: Uint32Array
  /** Per vertex, how much of it rides on the wing's covert shell (1 the shell itself, 0 nothing): what the fold morph corrects. */
  foldShare: Float32Array
  /** Per wing (left, then right), the bind-space offset of every vertex at a full fold, then the full neck's offset (`neckFullness`), three numbers a vertex; empty until `addFoldMorph`. */
  foldMorphs: Float32Array[]
  /** The same for normals. */
  foldNormalMorphs: Float32Array[]
  /** Per vertex, the point it collapses to while its wing is open, three numbers; NaN for vertices drawn at every fold. */
  openAt: Float32Array
}

export interface GridVertex {
  position: Vec3
  skin: Skin
  /** Surface code, seed, length, share: see `SURFACE_ATTRIBUTE`. */
  surface: readonly [number, number, number, number]
  /** See `FEATHER_UV_ATTRIBUTE`: along, across, and across in metres. */
  uv: readonly [number, number, number]
  /** Share riding on the wing's covert shell; see `BirdMeshData.foldShare`. */
  fold?: number
  /** See `BirdMeshData.openAt`. */
  openAt?: Vec3
}

export class MeshWriter {
  private positions: number[] = []
  private normals: number[] = []
  private skinIndices: number[] = []
  private skinWeights: number[] = []
  private surfaces: number[] = []
  private uvs: number[] = []
  private indices: number[] = []
  private folds: number[] = []
  private openAts: number[] = []

  get vertexCount(): number {
    return this.positions.length / 3
  }

  get triangleCount(): number {
    return this.indices.length / 3
  }

  /**
   * Writes a grid of `rows` by `cols` vertices from `vertex(row, col)` and its
   * quads. `wrap` joins the last column to the first, as round a body.
   * `flip` turns the triangles over. Returns the first vertex's index.
   */
  grid(rows: number, cols: number, vertex: (row: number, col: number) => GridVertex, options: { wrap?: boolean; flip?: boolean } = {}): number {
    const base = this.vertexCount
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) this.push(vertex(r, c))
    }
    const quadCols = options.wrap ? cols : cols - 1
    const start = this.indices.length
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < quadCols; c++) {
        const c1 = (c + 1) % cols
        const a = base + r * cols + c
        const b = base + r * cols + c1
        const d = base + (r + 1) * cols + c
        const e = base + (r + 1) * cols + c1
        if (options.flip) this.indices.push(a, b, d, b, e, d)
        else this.indices.push(a, d, b, b, d, e)
      }
    }
    this.smoothNormals(base, this.vertexCount, start)
    return base
  }

  /** Turns the normals of vertices `from` to `to` (exclusive) toward the unit vector `normal` by `share` (1 replaces them). */
  blendNormals(from: number, to: number, normal: Vec3, share: number): void {
    const n = this.normals
    for (let v = from; v < to; v++) {
      const blended = normalize([
        n[v * 3]! * (1 - share) + normal[0] * share,
        n[v * 3 + 1]! * (1 - share) + normal[1] * share,
        n[v * 3 + 2]! * (1 - share) + normal[2] * share,
      ])
      n[v * 3] = blended[0]
      n[v * 3 + 1] = blended[1]
      n[v * 3 + 2] = blended[2]
    }
  }

  /** A fan closing a ring of `count` vertices starting at `ring` onto one new vertex. */
  cap(ring: number, count: number, centre: GridVertex, flip = false): void {
    const at = this.vertexCount
    this.push(centre)
    const start = this.indices.length
    for (let i = 0; i < count; i++) {
      const a = ring + i
      const b = ring + ((i + 1) % count)
      if (flip) this.indices.push(at, b, a)
      else this.indices.push(at, a, b)
    }
    this.smoothNormals(at, at + 1, start)
  }

  finish(): BirdMeshData {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      skinIndices: new Uint16Array(this.skinIndices),
      skinWeights: new Float32Array(this.skinWeights),
      surfaces: new Float32Array(this.surfaces),
      featherUvs: new Float32Array(this.uvs),
      indices: new Uint32Array(this.indices),
      foldShare: new Float32Array(this.folds),
      foldMorphs: [],
      foldNormalMorphs: [],
      openAt: new Float32Array(this.openAts),
    }
  }

  private push(v: GridVertex): void {
    this.positions.push(v.position[0], v.position[1], v.position[2])
    this.normals.push(0, 0, 0)
    const skin = [...v.skin].sort((a, b) => b[1] - a[1]).slice(0, 4)
    const total = skin.reduce((sum, [, w]) => sum + w, 0) || 1
    for (let i = 0; i < 4; i++) {
      this.skinIndices.push(skin[i]?.[0] ?? 0)
      this.skinWeights.push((skin[i]?.[1] ?? 0) / total)
    }
    this.surfaces.push(...v.surface)
    this.uvs.push(v.uv[0], v.uv[1], v.uv[2])
    this.folds.push(v.fold ?? 0)
    this.openAts.push(...(v.openAt ?? [NaN, NaN, NaN]))
  }

  /** Normals of vertices `from` to `to` from the triangles written since index `start`. */
  private smoothNormals(from: number, to: number, start: number): void {
    const p = this.positions
    const n = this.normals
    const at = (i: number): Vec3 => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!]
    for (let t = start; t < this.indices.length; t += 3) {
      const a = this.indices[t]!
      const b = this.indices[t + 1]!
      const c = this.indices[t + 2]!
      const face = cross(sub(at(b), at(a)), sub(at(c), at(a)))
      for (const v of [a, b, c]) {
        if (v < from || v >= to) continue
        const sum = add([n[v * 3]!, n[v * 3 + 1]!, n[v * 3 + 2]!], face)
        n[v * 3] = sum[0]
        n[v * 3 + 1] = sum[1]
        n[v * 3 + 2] = sum[2]
      }
    }
    for (let v = from; v < to; v++) {
      const unit = normalize([n[v * 3]!, n[v * 3 + 1]!, n[v * 3 + 2]!])
      n[v * 3] = unit[0]
      n[v * 3 + 1] = unit[1]
      n[v * 3 + 2] = unit[2]
    }
  }
}

/** A deterministic random number in 0 to 1 for integer `n` and `salt`. */
export function hash01(n: number, salt = 0): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(salt + 0x632be5ab, 0xc2b2ae35)
  h ^= h >>> 15
  h = Math.imul(h, 0x2c1b3c6d)
  h ^= h >>> 12
  return (h >>> 0) / 4294967296
}
