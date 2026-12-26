// Chainage is the horizontal distance along the OSM line that `track.bin` uses; arc
// length is the 3D length, about 0.2 % longer, which a train at a set speed needs.
import { CatmullRomCurve3, Vector3 } from 'three'
import type { Packed, Span, Station, TrackHeader } from '../data/unpack'

/**
 * Steepest grade the profile is allowed, as rise over run. The line is built
 * to 7 %, but the 2 m rail bench measured along the OSM chainage holds 7.0 to
 * 7.3 % for hundreds of metres below Alp Grüm and above Poschiavo.
 */
export const MAX_GRADE = 0.075
/**
 * Grade the envelope is built to. Under the limit, because the rounding pass
 * over unevenly spaced points can add a little.
 */
const ENVELOPE_GRADE = 0.072
export const TUNNEL_DEPTH = 6
/** Inside this the line is the straight ramp between the portal elevations, so the track does not dive at the mouth. */
const PORTAL_RAMP = 40
/**
 * How far the profile may leave the ground it follows, in metres: the
 * swissALTI3D rail bench, the coarser Copernicus model where there is no
 * bench, and the guessed straight ramp through a tunnel.
 */
const BENCH_TOLERANCE = 0.4
const COARSE_TOLERANCE = 2
const TUNNEL_TOLERANCE = 3
const ROUND_HALF_WINDOW = 6

export type SpanKind = 'open' | 'tunnel' | 'bridge'

export interface TrackStation extends Station {
  chainage: number
}

export interface TrackLine {
  curve: CatmullRomCurve3
  length: number
  chainageLength: number
  /** Horizontal x, z and the final profile y of every point, 5 m apart. */
  points: Float32Array
  chainages: Float32Array
  /** What each point is: 0 open, 1 tunnel, 2 bridge. */
  kinds: Uint8Array
  /** Ground under each point from `track.bin`, in world Y: the rail bench inside `benchSpans`, Copernicus outside. */
  rawGround: Float32Array
  benchSpans: [number, number][]
  tunnels: Span[]
  bridges: Span[]
  /** Open track through a building, a shed over the line; `kindAt` reads them as open. */
  passages: Span[]
  stations: TrackStation[]
  pointAtChainage(chainage: number, out: Vector3): Vector3
  /** Unit tangent at a chainage, pointing toward Tirano. */
  tangentAtChainage(chainage: number, out: Vector3): Vector3
  /** Point at an arc length from St. Moritz, the lookup a moving train uses. */
  pointAt(distance: number, out: Vector3): Vector3
  tangentAt(distance: number, out: Vector3): Vector3
  kindAt(chainage: number): SpanKind
  maxGrade: number
}

const KIND_NAMES: SpanKind[] = ['open', 'tunnel', 'bridge']

function movingAverage(values: Float64Array, half: number): Float64Array {
  const n = values.length
  const out = new Float64Array(n)
  // A shrinking window at the ends keeps the two terminus elevations in place.
  for (let i = 0; i < n; i++) {
    const h = Math.min(half, i, n - 1 - i)
    let sum = 0
    for (let k = i - h; k <= i + h; k++) sum += values[k]!
    out[i] = sum / (2 * h + 1)
  }
  return out
}

/** Where no profile fits the band, the mean of the upper and lower envelopes splits the miss evenly. */
function gradeBand(below: Float64Array, above: Float64Array, run: Float64Array, grade: number): Float64Array {
  const n = below.length
  const upper = Float64Array.from(above)
  const lower = Float64Array.from(below)
  for (let i = 1; i < n; i++) {
    const step = grade * run[i]!
    upper[i] = Math.min(upper[i]!, upper[i - 1]! + step)
    lower[i] = Math.max(lower[i]!, lower[i - 1]! - step)
  }
  for (let i = n - 2; i >= 0; i--) {
    const step = grade * run[i + 1]!
    upper[i] = Math.min(upper[i]!, upper[i + 1]! + step)
    lower[i] = Math.max(lower[i]!, lower[i + 1]! - step)
  }
  const out = new Float64Array(n)
  for (let i = 0; i < n; i++) out[i] = (upper[i]! + lower[i]!) / 2
  return out
}

/** Uses the DEM heights stored in `track.bin`, not the loaded heightfield, so the profile never moves under a train. */
export function buildTrackLine(packed: Packed<TrackHeader>): TrackLine {
  const source = packed.metres('points')
  const chainages = packed.metres('distances')
  const n = chainages.length
  const { tunnels, bridges } = packed.header

  const kinds = new Uint8Array(n)
  const markSpans = (spans: Span[], kind: number) => {
    for (const span of spans) {
      for (let i = 0; i < n; i++) {
        const s = chainages[i]!
        if (s >= span.start && s <= span.end) kinds[i] = kind
      }
    }
  }
  markSpans(tunnels, 1)
  markSpans(bridges, 2)

  // The band the profile must stay in: the ground, give or take a tolerance
  // that depends on how good that ground is.
  const rawGround = new Float32Array(n)
  const below = new Float64Array(n)
  const above = new Float64Array(n)
  const tolerance = new Float64Array(n).fill(COARSE_TOLERANCE)
  const benchSpans = packed.header.benchSpans ?? []
  for (const [start, end] of benchSpans) {
    for (let i = 0; i < n; i++) {
      const s = chainages[i]!
      if (s >= start && s <= end) tolerance[i] = BENCH_TOLERANCE
    }
  }
  for (let i = 0; i < n; i++) {
    rawGround[i] = source[i * 3 + 1]!
    below[i] = rawGround[i]! - tolerance[i]!
    above[i] = rawGround[i]! + tolerance[i]!
  }

  // Tunnels and bridges do not follow the ground. Each follows the straight
  // ramp between the ground at its two ends. A tunnel may also sink to
  // TUNNEL_DEPTH under the surface once clear of the portals, but is never
  // pushed there: the model reads the roof of an avalanche gallery as that
  // surface, and the terrain is raised over shallow tunnels anyway.
  let i = 0
  while (i < n) {
    const kind = kinds[i]!
    if (kind === 0) {
      i++
      continue
    }
    let end = i
    while (end + 1 < n && kinds[end + 1] === kind) end++
    const before = Math.max(i - 1, 0)
    const after = Math.min(end + 1, n - 1)
    const y0 = rawGround[before]!
    const y1 = rawGround[after]!
    const s0 = chainages[before]!
    const s1 = chainages[after]!
    for (let k = i; k <= end; k++) {
      const s = chainages[k]!
      const f = s1 > s0 ? (s - s0) / (s1 - s0) : 0
      const ramp = y0 + (y1 - y0) * f
      const give = kind === 1 ? TUNNEL_TOLERANCE : tolerance[k]!
      const deepest = kind === 1 && s - s0 > PORTAL_RAMP && s1 - s > PORTAL_RAMP ? rawGround[k]! - TUNNEL_DEPTH : ramp
      below[k] = Math.min(ramp, deepest) - give
      above[k] = ramp + give
    }
    i = end + 1
  }

  const run = new Float64Array(n)
  for (let k = 1; k < n; k++) {
    run[k] = Math.hypot(source[k * 3]! - source[k * 3 - 3]!, source[k * 3 + 2]! - source[k * 3 - 1]!)
  }

  const limited = gradeBand(below, above, run, ENVELOPE_GRADE)
  const profile = movingAverage(limited, ROUND_HALF_WINDOW)

  const points = new Float32Array(n * 3)
  const vectors: Vector3[] = []
  let maxGrade = 0
  for (let k = 0; k < n; k++) {
    const x = source[k * 3]!
    const z = source[k * 3 + 2]!
    const y = profile[k]!
    points[k * 3] = x
    points[k * 3 + 1] = y
    points[k * 3 + 2] = z
    vectors.push(new Vector3(x, y, z))
    if (k > 0 && run[k]! > 0) maxGrade = Math.max(maxGrade, Math.abs(y - profile[k - 1]!) / run[k]!)
  }

  const curve = new CatmullRomCurve3(vectors, false, 'centripetal')
  // The default 200 divisions would put one arc-length sample every 300 m.
  // Four per point keeps the lookup within centimetres.
  curve.arcLengthDivisions = n * 4
  const length = curve.getLength()

  function indexOf(chainage: number): number {
    if (chainage <= chainages[0]!) return 0
    if (chainage >= chainages[n - 1]!) return n - 1
    let lo = 0
    let hi = n - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (chainages[mid]! <= chainage) lo = mid
      else hi = mid
    }
    const s0 = chainages[lo]!
    const s1 = chainages[hi]!
    return lo + (s1 > s0 ? (chainage - s0) / (s1 - s0) : 0)
  }

  const stations: TrackStation[] = packed.header.stations.map((station) => ({
    ...station,
    chainage: station.distance,
  }))

  return {
    curve,
    length,
    chainageLength: chainages[n - 1]!,
    points,
    chainages,
    kinds,
    rawGround,
    benchSpans,
    tunnels,
    bridges,
    passages: packed.header.passages ?? [],
    stations,
    maxGrade,
    pointAtChainage(chainage, out) {
      return curve.getPoint(indexOf(chainage) / (n - 1), out)
    },
    tangentAtChainage(chainage, out) {
      return curve.getTangent(indexOf(chainage) / (n - 1), out)
    },
    pointAt(distance, out) {
      return curve.getPointAt(Math.min(Math.max(distance / length, 0), 1), out)
    },
    tangentAt(distance, out) {
      return curve.getTangentAt(Math.min(Math.max(distance / length, 0), 1), out)
    },
    kindAt(chainage) {
      return KIND_NAMES[kinds[Math.round(indexOf(chainage))]!]!
    },
  }
}
