import { CABLE_LINES } from './layout'

export const HUM_NEAR = 25
export const HUM_SILENT = 220

const STATIONS = CABLE_LINES.flatMap((line) => {
  const a = line.points[0]!
  const b = line.points[line.points.length - 1]!
  return [a.x, a.z, b.x, b.z]
})

/**
 * The hum of the nearest cableway drive heard at (x, y, z), 0 to 1. With
 * `toward`, the horizontal x, z from the listener to that station is
 * written into it, for the stereo position.
 */
export function humGain(x: number, y: number, z: number, ground: (x: number, z: number) => number, toward?: { x: number; z: number }): number {
  let best = Infinity
  for (let i = 0; i < STATIONS.length; i += 2) {
    const sx = STATIONS[i]!
    const sz = STATIONS[i + 1]!
    const flat = Math.hypot(x - sx, z - sz)
    if (flat > HUM_SILENT) continue
    const d = Math.hypot(flat, y - ground(sx, sz) - 6)
    if (d < best) {
      best = d
      if (toward) {
        toward.x = sx - x
        toward.z = sz - z
      }
    }
  }
  if (best >= HUM_SILENT) return 0
  const t = Math.min(1, Math.max(0, (best - HUM_NEAR) / (HUM_SILENT - HUM_NEAR)))
  return (1 - t) * (1 - t)
}
