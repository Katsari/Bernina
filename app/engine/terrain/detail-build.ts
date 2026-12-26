import { decodePng16 } from '../data/png16'
import { encodeCurvature, TERRAIN_ELEVATION_RANGE, TERRAIN_ITEM_SIZE, TERRAIN_SHADE_RANGE } from './attributes'
import { GroundPainter, hash3, softCorner, VERTEX_FIELDS } from './chunk-build'
import type { Heightfield } from './heightfield'

export const DETAIL_STEPS = [1, 2] as const

/**
 * Relief is 0 within this many heightmap pixels of a pixel the railway
 * corridor, a lake or a river shaped (Chebyshev distance), and eases in over
 * `SHAPE_EASE` more. Every coarse quad that touches a shaped pixel then keeps
 * the bench, bank or channel the shaping made, exactly.
 */
const SHAPE_CLEAR = 1
const SHAPE_EASE = 2
const DETAIL_SOFT = 0.75
const RELIEF_CURVATURE = 0.8
/** Skirt depth per sample of step, in metres: enough to cover a crack against a coarse chunk one level down. */
const SKIRT_PER_STEP = 3

export interface DetailArrays {
  position: Float32Array
  normal: Int8Array
  color: Uint16Array
  terrain: Uint16Array
  /** Per vertex: the relief included in its height, which the shader fades out near undrawn tiles. */
  relief: Float32Array
  grid: Float32Array
}

/** The decode constants from `index.json`: metres = (pixel - offset) / scale. */
export interface DetailEncoding {
  scale: number
  offset: number
}

/** Relief in metres, row 0 north. @throws If the file is not `samples` square. */
export async function decodeDetailTile(buffer: ArrayBuffer, encoding: DetailEncoding, samples: number): Promise<Float32Array> {
  const png = await decodePng16(buffer)
  if (png.width !== samples || png.height !== samples) {
    throw new Error(`detail tile is ${png.width} by ${png.height}, not ${samples}`)
  }
  const out = new Float32Array(samples * samples)
  for (let k = 0; k < out.length; k++) out[k] = (png.data[k]! - encoding.offset) / encoding.scale
  return out
}

export interface DetailTile {
  tr: number
  tc: number
  perPixel: number
  tilePixels: number
}

/**
 * Odd edge samples are set to the mean of their two neighbours, so the edge
 * between a full and a half patch has no T-junction cracks.
 *
 * @param stored Relief in metres, `samples` squared, row 0 north.
 * @param shaped 1 per heightmap pixel the corridor or the shore stamps, row by row.
 */
export function tileRelief(stored: Float32Array, shaped: Uint8Array | null, size: number, tile: DetailTile): Float32Array {
  const { tr, tc, perPixel: n, tilePixels: tp } = tile
  const s = tp * n + 1
  const out = new Float32Array(s * s)
  const w = new Float32Array((tp + 1) * (tp + 1))
  const reach = SHAPE_CLEAR + SHAPE_EASE
  const i0 = tc * tp
  const j0 = tr * tp
  for (let l = 0; l <= tp; l++) {
    for (let k = 0; k <= tp; k++) {
      let d = reach + 1
      if (shaped) {
        for (let dj = -reach; dj <= reach; dj++) {
          const j = j0 + l + dj
          if (j < 0 || j >= size) continue
          for (let di = -reach; di <= reach; di++) {
            const i = i0 + k + di
            if (i < 0 || i >= size || !shaped[j * size + i]) continue
            const c = Math.max(Math.abs(di), Math.abs(dj))
            if (c < d) d = c
          }
        }
      }
      const e = (d - SHAPE_CLEAR) / SHAPE_EASE
      w[l * (tp + 1) + k] = e <= 0 ? 0 : e >= 1 ? 1 : e
    }
  }
  for (let b = 0; b < s; b++) {
    const l = Math.min(Math.floor(b / n), tp - 1)
    const fv = b / n - l
    for (let a = 0; a < s; a++) {
      const k = Math.min(Math.floor(a / n), tp - 1)
      const fu = a / n - k
      const p = l * (tp + 1) + k
      const weight =
        (w[p]! * (1 - fu) + w[p + 1]! * fu) * (1 - fv) + (w[p + tp + 1]! * (1 - fu) + w[p + tp + 2]! * fu) * fv
      out[b * s + a] = stored[b * s + a]! * weight
    }
  }
  const last = s - 1
  for (let q = 1; q < last; q += 2) {
    out[q] = (out[q - 1]! + out[q + 1]!) / 2
    out[last * s + q] = (out[last * s + q - 1]! + out[last * s + q + 1]!) / 2
    out[q * s] = (out[(q - 1) * s]! + out[(q + 1) * s]!) / 2
    out[q * s + last] = (out[(q - 1) * s + last]! + out[(q + 1) * s + last]!) / 2
  }
  return out
}

/** Rounds of lowering; each can move a corner another point then has to follow. */
const LOWER_PASSES = 6

/**
 * Lowers `relief` until the patch drawn at `step` samples, over the
 * heightmap, lies under every point: x, z and the most the ground may
 * stand there, in world metres (`ChannelPlan.points`). Each point moves the
 * three corners of its triangle by their weights, the least change that
 * brings it down. Points off this tile are left to the tile they lie on.
 */
export function lowerUnder(field: Heightfield, relief: Float32Array, tile: DetailTile, step: number, points: Float32Array): void {
  const { tr, tc, perPixel: n, tilePixels: tp } = tile
  const s = tp * n + 1
  const quads = (s - 1) / step
  const side = quads + 1
  const i0 = tc * tp
  const j0 = tr * tp
  const size = field.size
  const coarse = new Float64Array(side * side)
  for (let l = 0; l < side; l++) {
    const pl = Math.min(Math.floor((l * step) / n), tp - 1)
    const fv = (l * step) / n - pl
    for (let k = 0; k < side; k++) {
      const pk = Math.min(Math.floor((k * step) / n), tp - 1)
      coarse[l * side + k] = coarseAt(field, Math.min(i0 + pk, size - 2), Math.min(j0 + pl, size - 2), (k * step) / n - pk, fv)
    }
  }
  const grid = [0, 0, 0]
  const cell = [0, 0, 0]
  const weight = [0, 0, 0]
  for (let pass = 0; pass < LOWER_PASSES; pass++) {
    let moved = false
    for (let p = 0; p < points.length; p += 3) {
      const px = field.pixelX(points[p]!) - i0
      const pz = field.pixelZ(points[p + 1]!) - j0
      if (px < 0 || pz < 0 || px >= tp || pz >= tp) continue
      const u = (px * n) / step
      const v = (pz * n) / step
      const k = Math.min(Math.floor(u), quads - 1)
      const l = Math.min(Math.floor(v), quads - 1)
      const fu = u - k
      const fv = v - l
      const a = l * side + k
      const m = field.diagonals[(j0 + Math.floor((l * step) / n)) * size + i0 + Math.floor((k * step) / n)]!
      if (m === 1) {
        // Split on A to D, as `buildDetailArrays` draws it.
        if (fu >= fv) {
          grid[0] = a; weight[0] = 1 - fu
          grid[1] = a + 1; weight[1] = fu - fv
          grid[2] = a + side + 1; weight[2] = fv
        } else {
          grid[0] = a; weight[0] = 1 - fv
          grid[1] = a + side; weight[1] = fv - fu
          grid[2] = a + side + 1; weight[2] = fu
        }
      } else if (fu + fv <= 1) {
        grid[0] = a; weight[0] = 1 - fu - fv
        grid[1] = a + 1; weight[1] = fu
        grid[2] = a + side; weight[2] = fv
      } else {
        grid[0] = a + side + 1; weight[0] = fu + fv - 1
        grid[1] = a + side; weight[1] = 1 - fu
        grid[2] = a + 1; weight[2] = 1 - fv
      }
      let height = 0
      let norm = 0
      for (let c = 0; c < 3; c++) {
        const g = grid[c]!
        cell[c] = Math.floor(g / side) * step * s + (g % side) * step
        height += weight[c]! * (coarse[g]! + relief[cell[c]!]!)
        norm += weight[c]! * weight[c]!
      }
      const miss = height - points[p + 2]!
      if (miss <= 1e-3) continue
      for (let c = 0; c < 3; c++) relief[cell[c]!] = relief[cell[c]!]! - (miss * weight[c]!) / norm
      moved = true
    }
    if (!moved) break
  }
}

/** Read from the heights, never through `sampleHeight`, which adds the relief of patches already drawn. */
function coarseAt(field: Heightfield, i: number, j: number, u: number, v: number): number {
  const size = field.size
  const o = j * size + i
  const m = field.diagonals[o]!
  const h = field.heights
  const left = o + m
  const right = left + 1 - m - m
  const fx = m === 1 ? 1 - u : u
  const a = h[left]!
  const b = h[right]!
  const c = h[left + size]!
  if (fx + v <= 1) return a + (b - a) * fx + (c - a) * v
  const d = h[right + size]!
  return d + (c - d) * (1 - fx) + (b - d) * (1 - v)
}

export function buildDetailArrays(
  field: Heightfield,
  painter: GroundPainter,
  relief: Float32Array,
  tile: DetailTile,
  step: number,
  centre: { x: number; z: number },
): DetailArrays {
  const { tr, tc, perPixel: n, tilePixels: tp } = tile
  const s = tp * n + 1
  const quads = (s - 1) / step
  const side = quads + 1
  const faces = quads * quads * 2 + 4 * quads * 2
  const vertices = faces * 3
  const position = new Float32Array(vertices * 3)
  const normal = new Int8Array(vertices * 3)
  const color = new Uint16Array(vertices * 3)
  const terrain = new Uint16Array(vertices * TERRAIN_ITEM_SIZE)
  const vertexRelief = new Float32Array(vertices)
  const i0 = tc * tp
  const j0 = tr * tp
  const mpp = field.metresPerPixel

  const pw = tp + 1
  const painted = new Float32Array(pw * pw * VERTEX_FIELDS)
  const pixelNormals = new Float32Array(pw * pw * 3)
  for (let l = 0; l < pw; l++) {
    for (let k = 0; k < pw; k++) {
      painter.paintVertex(i0 + k, j0 + l, 1, painted, (l * pw + k) * VERTEX_FIELDS)
      painter.smoothNormal(i0 + k, j0 + l, 1, pixelNormals, (l * pw + k) * 3)
    }
  }

  const gx = new Float64Array(side * side)
  const gz = new Float64Array(side * side)
  const gy = new Float64Array(side * side)
  const gr = new Float32Array(side * side)
  const gp = new Float32Array(side * side * VERTEX_FIELDS)
  // The coarse chunks' smooth normals, blended like the paint, so a patch
  // and the chunk next to it shade soft ground alike.
  const gn = new Float32Array(side * side * 3)
  for (let l = 0; l < side; l++) {
    const b = l * step
    const pz = j0 + b / n
    const pl = Math.min(Math.floor(b / n), tp - 1)
    const fv = b / n - pl
    for (let k = 0; k < side; k++) {
      const a = k * step
      const px = i0 + a / n
      const pk = Math.min(Math.floor(a / n), tp - 1)
      const fu = a / n - pk
      const g = l * side + k
      const x = (px + 0.5) * mpp - field.half
      const z = (pz + 0.5) * mpp - field.half
      const r = relief[b * s + a]!
      gx[g] = x
      gz[g] = z
      gy[g] = coarseAt(field, Math.min(i0 + pk, field.size - 2), Math.min(j0 + pl, field.size - 2), fu, fv) + r
      gr[g] = r
      const p = (pl * pw + pk) * VERTEX_FIELDS
      for (let f = 0; f < VERTEX_FIELDS; f++) {
        const top = painted[p + f]! * (1 - fu) + painted[p + VERTEX_FIELDS + f]! * fu
        const bottom = painted[p + pw * VERTEX_FIELDS + f]! * (1 - fu) + painted[p + (pw + 1) * VERTEX_FIELDS + f]! * fu
        gp[g * VERTEX_FIELDS + f] = top * (1 - fv) + bottom * fv
      }
      const q = (pl * pw + pk) * 3
      for (let f = 0; f < 3; f++) {
        const top = pixelNormals[q + f]! * (1 - fu) + pixelNormals[q + 3 + f]! * fu
        const bottom = pixelNormals[q + pw * 3 + f]! * (1 - fu) + pixelNormals[q + (pw + 1) * 3 + f]! * fu
        gn[g * 3 + f] = top * (1 - fv) + bottom * fv
      }
      gp[g * VERTEX_FIELDS + 4] = gp[g * VERTEX_FIELDS + 4]! + r
      gp[g * VERTEX_FIELDS + 6] = gp[g * VERTEX_FIELDS + 6]! + r * RELIEF_CURVATURE
    }
  }

  let v = 0
  const corner = new Int32Array(3)
  const drop = new Float64Array(3)

  const lit = { nx: 0, ny: 0, nz: 0, shade: 0 }

  function writeFace(nx: number, ny: number, nz: number, shade: number): void {
    for (let c = 0; c < 3; c++) {
      const g = corner[c]!
      const p = g * VERTEX_FIELDS
      const o = v * 3
      const t = v * TERRAIN_ITEM_SIZE
      softCorner(painter, nx, ny, nz, shade, gn, g * 3, gp[p + 5]! * DETAIL_SOFT, lit)
      const sh = Math.round((lit.shade / TERRAIN_SHADE_RANGE) * 65535)
      position[o] = gx[g]! - centre.x
      position[o + 1] = gy[g]! - drop[c]!
      position[o + 2] = gz[g]! - centre.z
      normal[o] = Math.round(lit.nx * 127)
      normal[o + 1] = Math.round(lit.ny * 127)
      normal[o + 2] = Math.round(lit.nz * 127)
      color[o] = Math.round(Math.min(Math.max(gp[p]!, 0), 1) * 65535)
      color[o + 1] = Math.round(Math.min(Math.max(gp[p + 1]!, 0), 1) * 65535)
      color[o + 2] = Math.round(Math.min(Math.max(gp[p + 2]!, 0), 1) * 65535)
      terrain[t] = sh
      terrain[t + 1] = gp[p + 3]! > 0.5 ? 65535 : 0
      terrain[t + 2] = Math.round(Math.min(Math.max(gp[p + 4]! / TERRAIN_ELEVATION_RANGE, 0), 1) * 65535)
      terrain[t + 3] = encodeCurvature(gp[p + 6]!)
      vertexRelief[v] = gr[g]!
      v++
    }
  }

  function surfaceFace(variation: number): void {
    const a = corner[0]!
    const b = corner[1]!
    const c = corner[2]!
    const ax = gx[b]! - gx[a]!
    const ay = gy[b]! - gy[a]!
    const az = gz[b]! - gz[a]!
    const bx = gx[c]! - gx[a]!
    const by = gy[c]! - gy[a]!
    const bz = gz[c]! - gz[a]!
    let nx = ay * bz - az * by
    let ny = az * bx - ax * bz
    let nz = ax * by - ay * bx
    const len = Math.hypot(nx, ny, nz)
    if (len > 1e-9) {
      nx /= len
      ny /= len
      nz /= len
    } else {
      nx = 0
      ny = 1
      nz = 0
    }
    drop[0] = drop[1] = drop[2] = 0
    writeFace(nx, ny, nz, painter.shade(nx, ny, nz, variation))
  }

  const size = field.size
  for (let l = 0; l < quads; l++) {
    for (let k = 0; k < quads; k++) {
      const ga = l * side + k
      const qi = i0 + Math.floor((k * step) / n)
      const qj = j0 + Math.floor((l * step) / n)
      const sa = tc * tp * n + k * step
      const sb = tr * tp * n + l * step
      if (field.diagonals[qj * size + qi] === 1) {
        corner[0] = ga; corner[1] = ga + side + 1; corner[2] = ga + 1
        surfaceFace(hash3(sa, sb, 21) - 0.5)
        corner[0] = ga; corner[1] = ga + side; corner[2] = ga + side + 1
        surfaceFace(hash3(sa, sb, 22) - 0.5)
      } else {
        corner[0] = ga; corner[1] = ga + side; corner[2] = ga + 1
        surfaceFace(hash3(sa, sb, 21) - 0.5)
        corner[0] = ga + 1; corner[1] = ga + side; corner[2] = ga + side + 1
        surfaceFace(hash3(sa, sb, 22) - 0.5)
      }
    }
  }

  const depth = SKIRT_PER_STEP * step
  const shade = painter.shade(0, 1, 0, 0)
  const edges: [number, number, number, number, number, number][] = [
    [0, 0, 1, 0, 0, -1],
    [quads, 0, 0, 1, 1, 0],
    [0, quads, 1, 0, 0, 1],
    [0, 0, 0, 1, -1, 0],
  ]
  for (const [k0, l0, dk, dl, ox, oz] of edges) {
    for (let t = 0; t < quads; t++) {
      const ga = (l0 + dl * t) * side + k0 + dk * t
      const gb = (l0 + dl * (t + 1)) * side + k0 + dk * (t + 1)
      const ex = gx[gb]! - gx[ga]!
      const ez = gz[gb]! - gz[ga]!
      const flip = -ez * ox + ex * oz < 0
      if (!flip) {
        corner[0] = ga; corner[1] = ga; corner[2] = gb
        drop[0] = 0; drop[1] = depth; drop[2] = 0
        writeFace(0, 1, 0, shade)
        corner[0] = gb; corner[1] = ga; corner[2] = gb
        drop[0] = 0; drop[1] = depth; drop[2] = depth
        writeFace(0, 1, 0, shade)
      } else {
        corner[0] = ga; corner[1] = gb; corner[2] = ga
        drop[0] = 0; drop[1] = 0; drop[2] = depth
        writeFace(0, 1, 0, shade)
        corner[0] = gb; corner[1] = gb; corner[2] = ga
        drop[0] = 0; drop[1] = depth; drop[2] = depth
        writeFace(0, 1, 0, shade)
      }
    }
  }

  return { position, normal, color, terrain, relief: vertexRelief, grid: relief }
}
