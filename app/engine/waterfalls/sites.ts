// The cached OSM data has no waterway=waterfall node in the box, so every
// fall is found on the heights.
import type { WorldData } from '../world-data'
import sitesJson from './sites.json'

export interface FallSite {
  name: string
  drop: number
  width: number
  points: number[]
}

export const STEP = 5
export const RUN = 60
export const MIN_DROP = 25
const MAX_LENGTH = 180
/** Grade under which a fall's end is trimmed away, over 10 m of stream. */
const TRIM_GRADE = 0.2
const MERGE_GAP = 40
const SPACING = 400
export const MAX_FALLS = 24
/** Nearer the railway than this is a culvert, not a cascade. */
const TRACK_CLEAR = 25
/** The Cavagliasch leaving Lago Palü below Alp Grüm. */
export const PALU_STREAM = 'Cavagliasch'
const PALU_WIDTH = 9

/** A fall on these would lie on top of their river ribbons. */
const DRAWN_RIVERS = new Set(['Poschiavino', 'Torrente Poschiavino', 'Ova da Bernina'])

export interface FindOptions {
  inLake?: (x: number, z: number) => boolean
  track?: ArrayLike<number>
}

/** Drop stands in for the catchment: bigger falls carry more water. */
export function fallWidth(name: string, drop: number): number {
  if (name === PALU_STREAM) return PALU_WIDTH
  return Math.round(Math.min(6, Math.max(3, 2 + drop / 40)) * 10) / 10
}

interface Candidate extends FallSite {
  cx: number
  cz: number
  peak: number
}

function resample(coords: Float32Array, a: number, b: number, height: (x: number, z: number) => number) {
  const xs: number[] = []
  const zs: number[] = []
  for (let i = a; i < b - 1; i++) {
    const x0 = coords[i * 2]!
    const z0 = coords[i * 2 + 1]!
    const x1 = coords[i * 2 + 2]!
    const z1 = coords[i * 2 + 3]!
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / STEP))
    for (let j = 0; j < n; j++) {
      xs.push(x0 + ((x1 - x0) * j) / n)
      zs.push(z0 + ((z1 - z0) * j) / n)
    }
  }
  xs.push(coords[(b - 1) * 2]!)
  zs.push(coords[(b - 1) * 2 + 1]!)
  const hs = xs.map((x, k) => height(x, zs[k]!))
  return { xs, zs, hs }
}

function trackGrid(track: ArrayLike<number> | undefined) {
  const cells = new Map<string, number[]>()
  if (!track) return (_x: number, _z: number) => false
  const cell = TRACK_CLEAR * 2
  for (let k = 0; k + 2 < track.length; k += 3) {
    const key = `${Math.floor(track[k]! / cell)},${Math.floor(track[k + 1]! / cell)}`
    let list = cells.get(key)
    if (!list) cells.set(key, (list = []))
    list.push(track[k]!, track[k + 1]!)
  }
  return (x: number, z: number) => {
    const i = Math.floor(x / cell)
    const j = Math.floor(z / cell)
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        const list = cells.get(`${i + di},${j + dj}`)
        if (!list) continue
        for (let p = 0; p < list.length; p += 2) {
          if (Math.hypot(list[p]! - x, list[p + 1]! - z) < TRACK_CLEAR) return true
        }
      }
    }
    return false
  }
}

export function findFalls(
  coords: Float32Array,
  offsets: ArrayLike<number>,
  names: string[],
  height: (x: number, z: number) => number,
  options: FindOptions = {},
): FallSite[] {
  const nearTrack = trackGrid(options.track)
  const window = RUN / STEP
  const maxSamples = MAX_LENGTH / STEP
  const candidates: Candidate[] = []
  for (let w = 0; w < names.length; w++) {
    const name = names[w]!
    if (DRAWN_RIVERS.has(name)) continue
    const a = offsets[w]!
    const b = offsets[w + 1]!
    if (b - a < 2) continue
    const { xs, zs, hs } = resample(coords, a, b, height)
    const n = xs.length
    const marked = new Uint8Array(n)
    for (let i = 0; i + window < n; i++) {
      if (Math.abs(hs[i]! - hs[i + window]!) > MIN_DROP) marked.fill(1, i, i + window + 1)
    }
    const stretches: [number, number][] = []
    for (let i = 0; i < n; i++) {
      if (!marked[i]) continue
      let j = i
      while (j + 1 < n && marked[j + 1]) j++
      const last = stretches[stretches.length - 1]
      if (last && (i - last[1]) * STEP <= MERGE_GAP) last[1] = j
      else stretches.push([i, j])
      i = j
    }
    for (let [s, e] of stretches) {
      if (e - s > maxSamples) {
        let best = s
        for (let k = s; k + maxSamples <= e; k++) {
          if (Math.abs(hs[k]! - hs[k + maxSamples]!) > Math.abs(hs[best]! - hs[best + maxSamples]!)) best = k
        }
        s = best
        e = best + maxSamples
      }
      // A window reaches past the drop on both sides; the flat run-in and
      // run-out are stream, not fall.
      while (e - s > 2 && Math.abs(hs[s]! - hs[s + 2]!) < TRIM_GRADE * 2 * STEP) s++
      while (e - s > 2 && Math.abs(hs[e]! - hs[e - 2]!) < TRIM_GRADE * 2 * STEP) e--
      const down = hs[s]! >= hs[e]!
      const order: number[] = []
      for (let k = s; k <= e; k++) order.push(k)
      if (!down) order.reverse()
      const drop = Math.abs(hs[s]! - hs[e]!)
      if (drop < MIN_DROP) continue
      let blocked = false
      for (const k of order) {
        if (nearTrack(xs[k]!, zs[k]!) || options.inLake?.(xs[k]!, zs[k]!)) {
          blocked = true
          break
        }
      }
      if (blocked) continue
      let peak = 0
      for (let k = s; k + window <= e; k++) peak = Math.max(peak, Math.abs(hs[k]! - hs[k + window]!))
      const points: number[] = []
      for (const k of order) points.push(Math.round(xs[k]! * 10) / 10, Math.round(zs[k]! * 10) / 10)
      const mid = order[order.length >> 1]!
      const rounded = Math.round(drop * 10) / 10
      candidates.push({ name, drop: rounded, width: fallWidth(name, rounded), points, cx: xs[mid]!, cz: zs[mid]!, peak })
    }
  }
  const palu = candidates.filter((c) => c.name === PALU_STREAM).sort((p, q) => q.peak - p.peak)[0]
  const rest = candidates.filter((c) => c !== palu).sort((p, q) => q.peak - p.peak)
  const kept: Candidate[] = []
  for (const c of palu ? [palu, ...rest] : rest) {
    if (kept.length >= MAX_FALLS) break
    if (kept.some((k) => Math.hypot(k.cx - c.cx, k.cz - c.cz) < SPACING)) continue
    kept.push(c)
  }
  return kept.map(({ name, drop, width, points }) => ({ name, drop, width, points }))
}

export function findFallsIn(data: WorldData): FallSite[] {
  const rivers = data.rivers
  if (!rivers) throw new Error('rivers.bin is not loaded')
  const atlas = data.atlas
  const inLake = (x: number, z: number) => {
    for (let k = 0; k < atlas.rects.length; k++) if (atlas.shoreIn(k, x, z) > 0) return true
    return false
  }
  return findFalls(
    rivers.metres('coords'),
    rivers.raw.offsets as Int32Array,
    rivers.header.names,
    (x, z) => data.field.sampleHeight(x, z),
    { inLake, track: data.line.points },
  )
}

export const FALL_SITES: FallSite[] = sitesJson as FallSite[]

/** Points of a fall's line per `STEP`, as its mesh and its cut in the ground use them. */
const FALL_SUBDIVIDE = 4
/** Metres from a fall's foot to its pool's centre, downstream. */
const POOL_AHEAD = 2

/** A fall's centre line every `STEP / FALL_SUBDIVIDE` metres, x and z in turn, from the lip to the foot. */
export function fallLine(site: FallSite): number[] {
  const points = site.points
  const out: number[] = []
  for (let i = 0; i + 3 < points.length; i += 2) {
    for (let k = 0; k < FALL_SUBDIVIDE; k++) {
      const t = k / FALL_SUBDIVIDE
      out.push(points[i]! + (points[i + 2]! - points[i]!) * t, points[i + 1]! + (points[i + 3]! - points[i + 1]!) * t)
    }
  }
  out.push(points[points.length - 2]!, points[points.length - 1]!)
  return out
}

/** Metres between two points of `fallLine`. */
export const FALL_SPACING = STEP / FALL_SUBDIVIDE

/** Half the width of a fall's sheet `t` of the way down (0 at the lip, 1 at the foot), in metres: narrow at the lip, spreading as it lands. */
export function fallHalfWidth(site: FallSite, t: number): number {
  const lip = 0.65 + 0.35 * Math.min(1, t / 0.3)
  const landing = 1 + 0.3 * Math.max(0, (t - 0.7) / 0.3)
  return (site.width * lip * landing) / 2
}

export interface FallPool {
  x: number
  z: number
  radius: number
  /** Downstream unit direction at the foot. */
  dx: number
  dz: number
}

/** The plunge pool at a fall's foot. */
export function fallPool(site: FallSite): FallPool {
  const n = site.points.length
  const fx = site.points[n - 2]!
  const fz = site.points[n - 1]!
  let dx = fx - site.points[n - 4]!
  let dz = fz - site.points[n - 3]!
  const length = Math.hypot(dx, dz) || 1
  dx /= length
  dz /= length
  return { x: fx + dx * POOL_AHEAD, z: fz + dz * POOL_AHEAD, radius: site.width * 0.8 + 2, dx, dz }
}
