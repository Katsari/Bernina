import type { FallSite } from './sites'

export const FALL_NEAR = 25
export const FALL_SILENT = 1200
const FULL_DROP = 120
/** Winter falls are mostly frozen. */
const WINTER_LEVEL = 0.15

/** Eased to zero at `FALL_SILENT` so there is no step where a fall drops out. */
export function fallGain(distance: number, drop: number, winter: number): number {
  if (!(distance < FALL_SILENT)) return 0
  const size = 0.4 + 0.6 * Math.min(1, drop / FULL_DROP)
  const spread = FALL_NEAR / Math.max(distance, FALL_NEAR)
  const edge = 1 - distance / FALL_SILENT
  return size * spread * edge * edge * (1 - (1 - WINTER_LEVEL) * winter)
}

export function fallMiddles(
  sites: FallSite[],
  height: (x: number, z: number) => number,
  out: Float32Array = new Float32Array(sites.length * 3),
): Float32Array {
  for (let k = 0; k < sites.length; k++) {
    const points = sites[k]!.points
    const m = (points.length >> 2) * 2
    const x = points[m]!
    const z = points[m + 1]!
    out[k * 3] = x
    out[k * 3 + 1] = height(x, z)
    out[k * 3 + 2] = z
  }
  return out
}

export interface FallHeard {
  gain: number
  /** Left -1 to right 1, toward the loudest fall. */
  pan: number
  distance: number
}

export function hearFalls(
  middles: Float32Array,
  sites: FallSite[],
  x: number,
  y: number,
  z: number,
  rightX: number,
  rightZ: number,
  winter: number,
  out: FallHeard,
): FallHeard {
  let sum = 0
  let loudest = 0
  out.pan = 0
  out.distance = Infinity
  for (let k = 0; k < sites.length; k++) {
    const dx = middles[k * 3]! - x
    const dy = middles[k * 3 + 1]! - y
    const dz = middles[k * 3 + 2]! - z
    const d = Math.hypot(dx, dy, dz)
    const g = fallGain(d, sites[k]!.drop, winter)
    sum += g
    if (g > loudest) {
      loudest = g
      out.distance = d
      const flat = Math.hypot(dx, dz)
      out.pan = flat > 1 ? ((dx * rightX + dz * rightZ) / flat) * 0.8 : 0
    }
  }
  out.gain = Math.min(1, sum)
  return out
}
