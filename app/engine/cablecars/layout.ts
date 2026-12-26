// Plan from OSM (`lines.json`). Heights are not in OSM, so they are planned on
// the terrain: each pylon as tall as a cabin needs to clear the ground.
// Reversible tramways: one haul rope pulls both cabins, so they pass mid-rope.
import linesJson from './lines.json'

export type SupportKind = 'bottom' | 'pylon' | 'top'

export interface CableLineData {
  id: string
  name: string
  osmWay: number
  points: { kind: SupportKind; osm: number; x: number; z: number; ele: number | null }[]
  footprints: number[][]
}

export const CABLE_LINES = (linesJson as { lines: CableLineData[] }).lines

// Diavolezza (skiresort.info, lift l97493): Garaventa 2012, 2093 to 2978 m,
// 3574 m of rope, 10 m/s, about 6:30 a ride, 105 people a cabin, 750 an hour.
// Lagalb (skiresort.info, lift l92630): Garaventa 1994, 2107 to 2893 m, 2342 m,
// 10 m/s, 5:50 a ride, 80 people a cabin, 540 an hour.
// Dwell is 3600 * cabin / capacity less the ride: 114 s and 183 s.
export interface CableSpec {
  rideSeconds: number
  /** The drawn cruise is lower, see `cruiseSpeed`. */
  topSpeed: number
  dwellSeconds: number
  /** Invented. */
  trackGap: number
  cabin: { length: number; width: number; height: number }
  /** Invented from the style of the line's era. */
  paint: 'silver' | 'red'
  /** So the two lines do not move in step. */
  phase: number
}

export const CABLE_SPECS: Record<string, CableSpec> = {
  diavolezza: {
    rideSeconds: 390,
    topSpeed: 10,
    dwellSeconds: 114,
    trackGap: 9,
    cabin: { length: 7.6, width: 3.3, height: 2.7 },
    paint: 'silver',
    phase: 0,
  },
  lagalb: {
    rideSeconds: 350,
    topSpeed: 10,
    dwellSeconds: 183,
    trackGap: 7.5,
    cabin: { length: 6.4, width: 3, height: 2.6 },
    paint: 'red',
    phase: 0.37,
  },
}

/** m/s squared, a usual figure for large tramways. */
export const ACCEL = 0.5
/** Track rope over the platform floor at a station node, in metres: cabin, hanger and carriage. */
export const ROPE_OVER_FLOOR = 8
/** Rope to the cabin floor, in metres, as `meshes.ts` builds the cabin. */
export const ROPE_TO_CABIN_FLOOR = 7.6
/** Midspan sag over chord length. Loaded track ropes sag 3 to 5 percent. */
export const SAG_RATIO = 0.035
/** Cabin floor over the ground mid span, in metres. Lower near the stations, see `clearanceAt`. */
export const CLEARANCE = 12
export const PYLON_MIN = 16
export const PYLON_MAX = 75
export const STATION_LIFT = 6
const SAMPLE = 2

export interface Support {
  kind: SupportKind
  x: number
  z: number
  ground: number
  rope: number
  u: number
}

export interface LinePlan {
  data: CableLineData
  spec: CableSpec
  dirX: number
  dirZ: number
  rightX: number
  rightZ: number
  supports: Support[]
  sag: number[]
  length: number
  ropeLength: number
  cruise: number
  tableU: Float64Array
  tableS: Float64Array
}

export const STATION_REACH = 10

export function clearanceAt(d: number): number {
  return d < STATION_REACH ? -Infinity : Math.min(CLEARANCE, 1 + 0.2 * d)
}

export function ropeY(plan: LinePlan, u: number): number {
  const s = plan.supports
  if (u <= 0) return s[0]!.rope
  if (u >= plan.length) return s[s.length - 1]!.rope
  let i = 0
  while (i < s.length - 2 && u > s[i + 1]!.u) i++
  const a = s[i]!
  const b = s[i + 1]!
  const t = (u - a.u) / (b.u - a.u)
  return a.rope + (b.rope - a.rope) * t - 4 * plan.sag[i]! * t * (1 - t)
}

export function ropeSlope(plan: LinePlan, u: number): number {
  const s = plan.supports
  const c = Math.min(Math.max(u, 0), plan.length)
  let i = 0
  while (i < s.length - 2 && c > s[i + 1]!.u) i++
  const a = s[i]!
  const b = s[i + 1]!
  const span = b.u - a.u
  const t = (c - a.u) / span
  return (b.rope - a.rope) / span - (4 * plan.sag[i]! * (1 - 2 * t)) / span
}

export function planLine(data: CableLineData, ground: (x: number, z: number) => number): LinePlan {
  const spec = CABLE_SPECS[data.id]
  if (!spec) throw new Error(`no cable spec for ${data.id}`)
  const p0 = data.points[0]!
  const p1 = data.points[data.points.length - 1]!
  const length = Math.hypot(p1.x - p0.x, p1.z - p0.z)
  const dirX = (p1.x - p0.x) / length
  const dirZ = (p1.z - p0.z) / length
  const supports: Support[] = data.points.map((p) => {
    const g = ground(p.x, p.z)
    return {
      kind: p.kind,
      x: p.x,
      z: p.z,
      ground: g,
      rope: g + (p.kind === 'pylon' ? PYLON_MIN : ROPE_OVER_FLOOR),
      u: (p.x - p0.x) * dirX + (p.z - p0.z) * dirZ,
    }
  })
  const sag = supports.slice(1).map((b, i) => {
    const a = supports[i]!
    return SAG_RATIO * Math.hypot(b.u - a.u, b.rope - a.rope)
  })
  const plan: LinePlan = {
    data, spec, dirX, dirZ, rightX: -dirZ, rightZ: dirX, supports, sag, length,
    ropeLength: 0, cruise: 0, tableU: new Float64Array(0), tableS: new Float64Array(0),
  }

  // Raise pylons, then lessen the sag, until every cabin floor clears the
  // ground. Lifting one end of a span by h lifts the point at t by h (1 - t)
  // or h t, so the deficit tells how much to lift.
  const need = (u: number) => clearanceAt(Math.min(u, length - u))
  const at = (u: number) => {
    const x = p0.x + dirX * u
    const z = p0.z + dirZ * u
    // Both track ropes, since the ground can fall away across the line.
    let worst = -Infinity
    for (const side of [-1, 1]) {
      const o = (side * spec.trackGap) / 2
      worst = Math.max(worst, ground(x + plan.rightX * o, z + plan.rightZ * o))
    }
    return worst
  }
  // A station may stand its platform up on a plinth where the slope under the rope rises steeply.
  const cap = (s: Support) => s.ground + (s.kind === 'pylon' ? PYLON_MAX : ROPE_OVER_FLOOR + STATION_LIFT)
  for (let pass = 0; pass < 60; pass++) {
    let changed = false
    for (let i = 0; i + 1 < supports.length; i++) {
      const a = supports[i]!
      const b = supports[i + 1]!
      let deficit = 0
      let where = 0
      for (let u = a.u + SAMPLE; u < b.u; u += SAMPLE) {
        const d = at(u) + need(u) - (ropeY(plan, u) - ROPE_TO_CABIN_FLOOR)
        if (d > deficit) {
          deficit = d
          where = (u - a.u) / (b.u - a.u)
        }
      }
      if (deficit <= 0.01) continue
      changed = true
      // Taller pylons first, then a tighter span, then a raised station platform.
      const pylonShare = (a.kind === 'pylon' && a.rope < cap(a) ? 1 - where : 0) + (b.kind === 'pylon' && b.rope < cap(b) ? where : 0)
      const bend = 4 * where * (1 - where)
      if (pylonShare > 0.2 || plan.sag[i]! <= 0) {
        const liftA = a.rope < cap(a) && (a.kind === 'pylon' || pylonShare <= 0.2)
        const liftB = b.rope < cap(b) && (b.kind === 'pylon' || pylonShare <= 0.2)
        const share = (liftA ? 1 - where : 0) + (liftB ? where : 0)
        if (share <= 0) continue
        const h = deficit / share + 0.2
        if (liftA) a.rope = Math.min(cap(a), a.rope + h)
        if (liftB) b.rope = Math.min(cap(b), b.rope + h)
      } else {
        plan.sag[i] = Math.max(0, plan.sag[i]! - deficit / Math.max(bend, 0.2) - 0.2)
      }
    }
    if (!changed) break
  }

  const count = Math.ceil(length / SAMPLE) + 1
  const tableU = new Float64Array(count)
  const tableS = new Float64Array(count)
  let prevY = ropeY(plan, 0)
  for (let k = 1; k < count; k++) {
    const u = Math.min(length, k * SAMPLE)
    const y = ropeY(plan, u)
    tableU[k] = u
    tableS[k] = tableS[k - 1]! + Math.hypot(u - tableU[k - 1]!, y - prevY)
    prevY = y
  }
  plan.tableU = tableU
  plan.tableS = tableS
  plan.ropeLength = tableS[count - 1]!
  plan.cruise = cruiseSpeed(plan.ropeLength, spec.rideSeconds)
  return plan
}

/** Real rides slow over each pylon and creep into the stations; one lower cruise stands in for both. */
export function cruiseSpeed(length: number, seconds: number): number {
  const a = ACCEL
  return (a * seconds - Math.sqrt(a * a * seconds * seconds - 4 * a * length)) / 2
}

export function uAtArc(plan: LinePlan, s: number): number {
  const S = plan.tableS
  const U = plan.tableU
  if (s <= 0) return 0
  if (s >= plan.ropeLength) return plan.length
  let lo = 0
  let hi = S.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (S[mid]! <= s) lo = mid
    else hi = mid
  }
  const t = (s - S[lo]!) / (S[hi]! - S[lo]! || 1)
  return U[lo]! + (U[hi]! - U[lo]!) * t
}

export interface CabinState {
  arc: number
  speed: number
  accel: number
}

export function cycleSeconds(spec: CableSpec): number {
  return 2 * (spec.rideSeconds + spec.dwellSeconds)
}

function ride(plan: LinePlan, t: number, out: CabinState): void {
  const v = plan.cruise
  const L = plan.ropeLength
  const T = plan.spec.rideSeconds
  const ramp = v / ACCEL
  if (t < ramp) {
    out.arc = 0.5 * ACCEL * t * t
    out.speed = ACCEL * t
    out.accel = ACCEL
  } else if (t < T - ramp) {
    out.arc = 0.5 * ACCEL * ramp * ramp + v * (t - ramp)
    out.speed = v
    out.accel = 0
  } else {
    const left = Math.max(0, T - t)
    out.arc = L - 0.5 * ACCEL * left * left
    out.speed = ACCEL * left
    out.accel = -ACCEL
  }
}

/** Cabin 1 is always the mirror of cabin 0 along the rope. */
export function cabinAt(plan: LinePlan, seconds: number, which: 0 | 1, out: CabinState): CabinState {
  const spec = plan.spec
  const cycle = cycleSeconds(spec)
  let t = (seconds + spec.phase * cycle) % cycle
  if (t < 0) t += cycle
  const T = spec.rideSeconds
  const D = spec.dwellSeconds
  if (t < T) {
    ride(plan, t, out)
  } else if (t < T + D) {
    out.arc = plan.ropeLength
    out.speed = 0
    out.accel = 0
  } else if (t < 2 * T + D) {
    ride(plan, t - T - D, out)
    out.arc = plan.ropeLength - out.arc
    out.speed = -out.speed
    out.accel = -out.accel
  } else {
    out.arc = 0
    out.speed = 0
    out.accel = 0
  }
  if (which === 1) {
    out.arc = plan.ropeLength - out.arc
    out.speed = -out.speed
    out.accel = -out.accel
  }
  return out
}

export const CABIN_SIDE = [-1, 1] as const
