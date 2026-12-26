/**
 * The DEM measures the water surface, not the lake bed, so the depth is read
 * back from the bowl `terrain/shore.ts` stamps into the heights.
 */
import type { Heightfield } from '../terrain/heightfield'
import { lakeBedHeight } from '../terrain/lake-bed'
import { DEFAULT_MEAN_SHARE, fitPower, lakeFacts, lakeMaxDepth, profileDepth, sampleBed, type BedGrid, type WaterKind } from './bathymetry'

export const ATLAS_METRES = 8
/** Metres past the shore the distance reaches: a few for the foam, the rest to find shore houses for the village lights. */
const MARGIN = 120
/** Texels of exact distance around each edge; past it the chamfer pass fills in. */
const EXACT_BAND = 3
const ATLAS_WIDTH = 1024
/** Depth is stored in half floats, so keep it in a range they hold to centimetres. */
const DEPTH_LIMIT = 200
/** Metres past a river's bank where the foam is fully held back, and back to full: about one 8 m texel, so it reads as a fade. */
const CALM_FULL = 3
const CALM_FADE = 12

export interface LakeRect {
  lake: number
  x0: number
  z0: number
  w: number
  h: number
  u: number
  v: number
  surface: number
  /** The name the published facts are kept under; empty for an unnamed ring or the smaller of two rings with one name. */
  name: string
  /** Metres: published, estimated from a dam, or from the lake's size (`lakeMaxDepth`). */
  maxDepth: number
  /** Mean depth the shaped bed was fitted to, in metres. */
  meanDepth: number
  /** Farthest distance from the shore, in metres, where the shaped bed is deepest. */
  reach: number
  /** Power of the shaped bed (`profileDepth`). */
  power: number
  /** The measured bed, where swissBATHY3D has one. */
  grid: BedGrid | null
  water: WaterKind
  /** Metres of sight under water. */
  visibility: number
}

export interface AtlasOptions {
  /** OSM name per ring, for the depths in `bathymetry.ts`. */
  names?: readonly string[]
  beds?: readonly BedGrid[]
}

/** Metres per band of the shore distance histogram the bed is fitted on. */
const FIT_BAND = 4

export class DepthAtlas {
  readonly width = ATLAS_WIDTH
  readonly height: number
  readonly rects: LakeRect[]
  readonly shore: Float32Array
  /** Depth in metres (negative where the ground is above the surface). */
  readonly depth: Float32Array
  /**
   * The surface minus the drawn ground, in metres, with no invented bowl.
   * Where it reaches 0 inside a lake, the terrain rises through the water:
   * that is the waterline the viewer sees, and where the foam goes.
   */
  readonly dem: Float32Array
  readonly calm: Float32Array

  constructor(coords: Float32Array, offsets: Int32Array, surfaces: number[], options: AtlasOptions = {}) {
    this.rects = []
    const order: { lake: number; x0: number; z0: number; w: number; h: number; area: number }[] = []
    for (let p = 0; p + 1 < offsets.length; p++) {
      const start = offsets[p]!
      const end = offsets[p + 1]!
      if (end - start < 3) continue
      let minX = Infinity
      let maxX = -Infinity
      let minZ = Infinity
      let maxZ = -Infinity
      let area = 0
      for (let v = start; v < end; v++) {
        const x = coords[v * 2]!
        const z = coords[v * 2 + 1]!
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (z < minZ) minZ = z
        if (z > maxZ) maxZ = z
        const n = v + 1 < end ? v + 1 : start
        area += x * coords[n * 2 + 1]! - coords[n * 2]! * z
      }
      const w = Math.ceil((maxX - minX + 2 * MARGIN) / ATLAS_METRES) + 1
      const h = Math.ceil((maxZ - minZ + 2 * MARGIN) / ATLAS_METRES) + 1
      order.push({ lake: p, x0: minX - MARGIN, z0: minZ - MARGIN, w, h, area: Math.abs(area) / 2 })
    }
    // Two rings share a name (two Lej Nair): the published facts belong to the larger.
    const largest = new Map<string, { lake: number; area: number }>()
    for (const o of order) {
      const name = options.names?.[o.lake] ?? ''
      const seen = largest.get(name)
      if (!seen || o.area > seen.area) largest.set(name, { lake: o.lake, area: o.area })
    }
    const factsName = (lake: number) => {
      const name = options.names?.[lake] ?? ''
      return largest.get(name)?.lake === lake ? name : ''
    }
    order.sort((a, b) => b.h - a.h)
    let u = 0
    let v = 0
    let shelf = 0
    for (const o of order) {
      if (u + o.w > ATLAS_WIDTH) {
        u = 0
        v += shelf
        shelf = 0
      }
      const size = Math.sqrt(o.area)
      const name = factsName(o.lake)
      const facts = lakeFacts(name)
      this.rects.push({
        lake: o.lake,
        x0: o.x0,
        z0: o.z0,
        w: o.w,
        h: o.h,
        u,
        v,
        surface: surfaces[o.lake]!,
        name,
        maxDepth: lakeMaxDepth(name, size),
        meanDepth: NaN,
        reach: 1,
        power: 1,
        grid: options.beds?.find((b) => b.name === name) ?? null,
        water: facts.water,
        visibility: facts.visibility,
      })
      u += o.w
      if (o.h > shelf) shelf = o.h
    }
    this.height = v + shelf
    this.shore = new Float32Array(ATLAS_WIDTH * this.height).fill(-MARGIN)
    this.depth = new Float32Array(ATLAS_WIDTH * this.height)
    this.dem = new Float32Array(ATLAS_WIDTH * this.height)
    this.calm = new Float32Array(ATLAS_WIDTH * this.height)
    for (const rect of this.rects) {
      this.distanceField(rect, coords, offsets[rect.lake]!, offsets[rect.lake + 1]!)
      this.shapeBed(rect, rect.name)
    }
  }

  /** Fits the shaped bed's power so its mean over the water is the lake's mean depth. */
  private shapeBed(r: LakeRect, name: string): void {
    let reach = ATLAS_METRES
    for (let j = 0; j < r.h; j++) {
      const row = (r.v + j) * ATLAS_WIDTH + r.u
      for (let i = 0; i < r.w; i++) reach = Math.max(reach, this.shore[row + i]!)
    }
    const histogram = new Float64Array(Math.ceil(reach / FIT_BAND) + 1)
    for (let j = 0; j < r.h; j++) {
      const row = (r.v + j) * ATLAS_WIDTH + r.u
      for (let i = 0; i < r.w; i++) {
        const d = this.shore[row + i]!
        if (d > 0) histogram[Math.floor(d / FIT_BAND)]! += 1
      }
    }
    r.reach = reach
    r.meanDepth = lakeFacts(name).mean ?? r.maxDepth * DEFAULT_MEAN_SHARE
    r.power = fitPower(histogram, FIT_BAND, r.meanDepth, (d, power) => -lakeBedHeight(d, profileDepth(d, reach, r.maxDepth, power)))
  }

  /**
   * The lake's own depth at a point on its water, in metres, before the shore
   * ramp is blended in: measured where there is a grid, else shaped.
   * @param k Index into `rects`. @param d Metres from the shore.
   */
  bedDepth(k: number, x: number, z: number, d: number): number {
    const r = this.rects[k]!
    if (r.grid) {
      const measured = sampleBed(r.grid, x, z)
      if (!Number.isNaN(measured)) return measured
    }
    return profileDepth(d, r.reach, r.maxDepth, r.power)
  }

  rectOf(lake: number): number {
    return this.rects.findIndex((r) => r.lake === lake)
  }

  /** Nearest texel. @returns Metres, positive on the water; `-Infinity` away from every lake. */
  shoreAt(x: number, z: number): number {
    let best = -Infinity
    for (const r of this.rects) {
      const i = Math.round((x - r.x0) / ATLAS_METRES)
      const j = Math.round((z - r.z0) / ATLAS_METRES)
      if (i < 0 || j < 0 || i >= r.w || j >= r.h) continue
      const d = this.shore[(r.v + j) * ATLAS_WIDTH + r.u + i]!
      if (d > best) best = d
    }
    return best
  }

  /** False when no lake's rectangle comes within `reach` metres of (x, z), so `shoreSmooth` is `-Infinity` all round it. */
  mayReach(x: number, z: number, reach: number): boolean {
    for (const r of this.rects) {
      if (x + reach >= r.x0 && x - reach <= r.x0 + (r.w - 1) * ATLAS_METRES && z + reach >= r.z0 && z - reach <= r.z0 + (r.h - 1) * ATLAS_METRES) return true
    }
    return false
  }

  /**
   * Filtered between texels, so a river is cut at a smooth line, not on 8 m steps.
   * @returns `{ d: -Infinity, rect: -1 }` away from every lake.
   */
  shoreSmooth(x: number, z: number): { d: number; rect: number } {
    let d = -Infinity
    let rect = -1
    for (let k = 0; k < this.rects.length; k++) {
      const r = this.rects[k]!
      const fi = (x - r.x0) / ATLAS_METRES
      const fj = (z - r.z0) / ATLAS_METRES
      const i = Math.floor(fi)
      const j = Math.floor(fj)
      if (i < 0 || j < 0 || i + 1 >= r.w || j + 1 >= r.h) continue
      const tx = fi - i
      const tz = fj - j
      const row = (r.v + j) * ATLAS_WIDTH + r.u + i
      const s = this.shore
      const top = s[row]! + (s[row + 1]! - s[row]!) * tx
      const bottom = s[row + ATLAS_WIDTH]! + (s[row + ATLAS_WIDTH + 1]! - s[row + ATLAS_WIDTH]!) * tx
      const v = top + (bottom - top) * tz
      if (v > d) {
        d = v
        rect = k
      }
    }
    return { d, rect }
  }

  /**
   * Marks the water at each river mouth calm, so the lake draws no shore foam across the river.
   *
   * @param mouths Per mouth, the index into `rects` and the river centre line
   *   near the shore as (x, z, half width) triples in metres.
   */
  calmMouths(mouths: { rect: number; line: number[] }[]): void {
    const m = ATLAS_METRES
    for (const { rect, line } of mouths) {
      const r = this.rects[rect]
      if (!r || line.length < 6) continue
      let minX = Infinity
      let maxX = -Infinity
      let minZ = Infinity
      let maxZ = -Infinity
      for (let p = 0; p < line.length; p += 3) {
        const pad = line[p + 2]! + CALM_FADE
        minX = Math.min(minX, line[p]! - pad)
        maxX = Math.max(maxX, line[p]! + pad)
        minZ = Math.min(minZ, line[p + 1]! - pad)
        maxZ = Math.max(maxZ, line[p + 1]! + pad)
      }
      const i0 = Math.max(0, Math.floor((minX - r.x0) / m))
      const i1 = Math.min(r.w - 1, Math.ceil((maxX - r.x0) / m))
      const j0 = Math.max(0, Math.floor((minZ - r.z0) / m))
      const j1 = Math.min(r.h - 1, Math.ceil((maxZ - r.z0) / m))
      for (let j = j0; j <= j1; j++) {
        const pz = r.z0 + j * m
        for (let i = i0; i <= i1; i++) {
          const px = r.x0 + i * m
          let past = Infinity
          for (let p = 0; p + 5 < line.length; p += 3) {
            const ax = line[p]!
            const az = line[p + 1]!
            const ex = line[p + 3]! - ax
            const ez = line[p + 4]! - az
            let t = ((px - ax) * ex + (pz - az) * ez) / (ex * ex + ez * ez || 1)
            t = t < 0 ? 0 : t > 1 ? 1 : t
            const half = line[p + 2]! + (line[p + 5]! - line[p + 2]!) * t
            const d = Math.hypot(px - ax - ex * t, pz - az - ez * t) - half
            if (d < past) past = d
          }
          const calm = 1 - Math.min(1, Math.max(0, (past - CALM_FULL) / (CALM_FADE - CALM_FULL)))
          const k = (r.v + j) * ATLAS_WIDTH + r.u + i
          if (calm > this.calm[k]!) this.calm[k] = calm
        }
      }
    }
  }

  /**
   * World map of lake surface (world Y, -10000 for none) and shore distance per
   * texel, for the terrain shader. Texels are about 40 m, so each surface
   * reaches `reach` metres past its shore and the shader filters the distance.
   *
   * @returns `size` by `size` pairs, row by row: surface, then distance.
   */
  surfaceMap(size: number, half: number, reach = 60): Float32Array {
    const map = new Float32Array(size * size * 2)
    for (let k = 0; k < size * size; k++) {
      map[k * 2] = -10000
      map[k * 2 + 1] = -reach
    }
    const best = new Float32Array(size * size).fill(-Infinity)
    const cell = (2 * half) / size
    const m = ATLAS_METRES
    for (const r of this.rects) {
      const i0 = Math.max(0, Math.floor((r.x0 + half) / cell))
      const i1 = Math.min(size - 1, Math.ceil((r.x0 + (r.w - 1) * m + half) / cell))
      const j0 = Math.max(0, Math.floor((r.z0 + half) / cell))
      const j1 = Math.min(size - 1, Math.ceil((r.z0 + (r.h - 1) * m + half) / cell))
      for (let j = j0; j <= j1; j++) {
        const z = (j + 0.5) * cell - half
        const fj = Math.min(Math.max((z - r.z0) / m, 0), r.h - 1)
        const tj = Math.round((z - r.z0) / m)
        if (tj < 0 || tj >= r.h) continue
        for (let i = i0; i <= i1; i++) {
          const x = (i + 0.5) * cell - half
          const ti = Math.round((x - r.x0) / m)
          if (ti < 0 || ti >= r.w) continue
          const d = this.shore[(r.v + tj) * ATLAS_WIDTH + r.u + ti]!
          const k = j * size + i
          if (d > -reach && d > best[k]!) {
            best[k] = d
            map[k * 2] = r.surface
          }
          const fi = Math.min(Math.max((x - r.x0) / m, 0), r.w - 1)
          const a = Math.min(Math.floor(fi), r.w - 2)
          const b = Math.min(Math.floor(fj), r.h - 2)
          const tx = fi - a
          const tz = fj - b
          const row = (r.v + b) * ATLAS_WIDTH + r.u + a
          const sh = this.shore
          const top = sh[row]! + (sh[row + 1]! - sh[row]!) * tx
          const bottom = sh[row + ATLAS_WIDTH]! + (sh[row + ATLAS_WIDTH + 1]! - sh[row + ATLAS_WIDTH]!) * tx
          const smooth = Math.max(top + (bottom - top) * tz, -reach)
          if (smooth > map[k * 2 + 1]!) map[k * 2 + 1] = smooth
        }
      }
    }
    return map
  }

  /** Filtered between texels. Allocates nothing. @returns Metres, or -Infinity outside the lake's rect. */
  shoreIn(k: number, x: number, z: number): number {
    const r = this.rects[k]!
    const fi = (x - r.x0) / ATLAS_METRES
    const fj = (z - r.z0) / ATLAS_METRES
    if (fi < 0 || fj < 0 || fi > r.w - 1 || fj > r.h - 1) return -Infinity
    const a = Math.min(Math.floor(fi), r.w - 2)
    const b = Math.min(Math.floor(fj), r.h - 2)
    const tx = fi - a
    const tz = fj - b
    const row = (r.v + b) * ATLAS_WIDTH + r.u + a
    const sh = this.shore
    const top = sh[row]! + (sh[row + 1]! - sh[row]!) * tx
    const bottom = sh[row + ATLAS_WIDTH]! + (sh[row + ATLAS_WIDTH + 1]! - sh[row + ATLAS_WIDTH]!) * tx
    return top + (bottom - top) * tz
  }

  /** Allocates nothing. @returns Index into `rects`, or -1 on dry land. */
  lakeAt(x: number, z: number): number {
    let best = -1
    let bestShore = 0
    for (let k = 0; k < this.rects.length; k++) {
      const r = this.rects[k]!
      const i = Math.round((x - r.x0) / ATLAS_METRES)
      const j = Math.round((z - r.z0) / ATLAS_METRES)
      if (i < 0 || j < 0 || i >= r.w || j >= r.h) continue
      const d = this.shore[(r.v + j) * ATLAS_WIDTH + r.u + i]!
      if (d > bestShore) {
        bestShore = d
        best = k
      }
    }
    return best
  }

  /**
   * Refills the depth of every lake texel inside the box, world metres.
   * @returns Atlas texels touched, as [u0, v0, u1, v1] inclusive, or null when no lake overlaps.
   */
  fillDepth(field: Heightfield, minX = -Infinity, minZ = -Infinity, maxX = Infinity, maxZ = Infinity): [number, number, number, number] | null {
    let u0 = Infinity
    let v0 = Infinity
    let u1 = -Infinity
    let v1 = -Infinity
    for (const r of this.rects) {
      const i0 = Math.max(0, Math.ceil((minX - r.x0) / ATLAS_METRES))
      const i1 = Math.min(r.w - 1, Math.floor((maxX - r.x0) / ATLAS_METRES))
      const j0 = Math.max(0, Math.ceil((minZ - r.z0) / ATLAS_METRES))
      const j1 = Math.min(r.h - 1, Math.floor((maxZ - r.z0) / ATLAS_METRES))
      if (i0 > i1 || j0 > j1) continue
      for (let j = j0; j <= j1; j++) {
        const z = r.z0 + j * ATLAS_METRES
        const row = (r.v + j) * ATLAS_WIDTH + r.u
        for (let i = i0; i <= i1; i++) {
          const k = row + i
          const x = r.x0 + i * ATLAS_METRES
          const demDepth = r.surface - field.sampleHeight(x, z)
          const depth = this.shore[k]! > 0 ? demDepth : Math.min(demDepth, 0)
          this.depth[k] = Math.max(-DEPTH_LIMIT, Math.min(DEPTH_LIMIT, depth))
          this.dem[k] = Math.max(-DEPTH_LIMIT, Math.min(DEPTH_LIMIT, demDepth))
        }
      }
      u0 = Math.min(u0, r.u + i0)
      u1 = Math.max(u1, r.u + i1)
      v0 = Math.min(v0, r.v + j0)
      v1 = Math.max(v1, r.v + j1)
    }
    return u0 <= u1 ? [u0, v0, u1, v1] : null
  }

  private distanceField(r: LakeRect, coords: Float32Array, start: number, end: number): void {
    const m = ATLAS_METRES
    const unsigned = new Float32Array(r.w * r.h).fill(Infinity)
    const band = EXACT_BAND * m
    for (let a = start; a < end; a++) {
      const b = a + 1 < end ? a + 1 : start
      const ax = coords[a * 2]!
      const az = coords[a * 2 + 1]!
      const bx = coords[b * 2]!
      const bz = coords[b * 2 + 1]!
      const ex = bx - ax
      const ez = bz - az
      const len2 = ex * ex + ez * ez || 1
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - band - r.x0) / m))
      const i1 = Math.min(r.w - 1, Math.ceil((Math.max(ax, bx) + band - r.x0) / m))
      const j0 = Math.max(0, Math.floor((Math.min(az, bz) - band - r.z0) / m))
      const j1 = Math.min(r.h - 1, Math.ceil((Math.max(az, bz) + band - r.z0) / m))
      for (let j = j0; j <= j1; j++) {
        const pz = r.z0 + j * m
        for (let i = i0; i <= i1; i++) {
          const px = r.x0 + i * m
          let t = ((px - ax) * ex + (pz - az) * ez) / len2
          t = t < 0 ? 0 : t > 1 ? 1 : t
          const dx = px - ax - ex * t
          const dz = pz - az - ez * t
          const d = Math.sqrt(dx * dx + dz * dz)
          const k = j * r.w + i
          if (d < unsigned[k]!) unsigned[k] = d
        }
      }
    }
    // Two-pass chamfer beyond the exact band. Diagonal steps cost sqrt(2).
    const diag = m * Math.SQRT2
    for (let j = 0; j < r.h; j++) {
      for (let i = 0; i < r.w; i++) {
        const k = j * r.w + i
        let d = unsigned[k]!
        if (i > 0) d = Math.min(d, unsigned[k - 1]! + m)
        if (j > 0) {
          d = Math.min(d, unsigned[k - r.w]! + m)
          if (i > 0) d = Math.min(d, unsigned[k - r.w - 1]! + diag)
          if (i < r.w - 1) d = Math.min(d, unsigned[k - r.w + 1]! + diag)
        }
        unsigned[k] = d
      }
    }
    for (let j = r.h - 1; j >= 0; j--) {
      for (let i = r.w - 1; i >= 0; i--) {
        const k = j * r.w + i
        let d = unsigned[k]!
        if (i < r.w - 1) d = Math.min(d, unsigned[k + 1]! + m)
        if (j < r.h - 1) {
          d = Math.min(d, unsigned[k + r.w]! + m)
          if (i < r.w - 1) d = Math.min(d, unsigned[k + r.w + 1]! + diag)
          if (i > 0) d = Math.min(d, unsigned[k + r.w - 1]! + diag)
        }
        unsigned[k] = d
      }
    }
    const crossings: number[] = []
    for (let j = 0; j < r.h; j++) {
      const pz = r.z0 + j * m
      crossings.length = 0
      for (let a = start; a < end; a++) {
        const b = a + 1 < end ? a + 1 : start
        const az = coords[a * 2 + 1]!
        const bz = coords[b * 2 + 1]!
        if ((az <= pz) === (bz <= pz)) continue
        const ax = coords[a * 2]!
        const bx = coords[b * 2]!
        crossings.push(ax + ((pz - az) / (bz - az)) * (bx - ax))
      }
      crossings.sort((p, q) => p - q)
      const row = (r.v + j) * ATLAS_WIDTH + r.u
      let c = 0
      let inside = false
      for (let i = 0; i < r.w; i++) {
        const px = r.x0 + i * m
        while (c < crossings.length && crossings[c]! <= px) {
          inside = !inside
          c++
        }
        const d = unsigned[j * r.w + i]!
        this.shore[row + i] = inside ? d : -Math.min(d, MARGIN)
      }
    }
  }
}
