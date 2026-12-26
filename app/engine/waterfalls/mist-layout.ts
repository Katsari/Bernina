/**
 * Where spray and mist rise over white water within reach of the camera.
 * The layout is redone on the 5 Hz tick; the vertex shader moves every puff
 * on its own clock. No three.js scene objects, so the tests run it in Node.
 */
import { riverFlowSpeed } from '../water/flow'
import type { RiverRibbon } from '../water/rivers'
import { whiteWaterAt } from '../water/white-water'

/** Metres from the camera over which the mist fades out, and the droplets. */
export const MIST_FADE = [150, 210] as const
export const DROPLET_FADE = [25, 45] as const

/** Puffs and droplets at most. */
export const MIST_MAX = 900
/** White water under this raises no mist. */
export const MIST_FROM = 0.3
/** Metres the camera moves before the layout is redone. */
export const MIST_RELAYOUT = 12
const REACH = MIST_FADE[1] + 20
const DROPLET_REACH = 50

function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x1b873593)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h ^= h >>> 13
  return ((h >>> 0) % 100000) / 100000
}

/** A puff: x, y, z, size in metres; seed, downstream x and z, 1 for a droplet; current in m/s and white water. */
export interface MistLayout {
  puff: Float32Array
  mist: Float32Array
  flow: Float32Array
  count: number
}

/**
 * Fills `out` with the spray and mist within reach of (x, z), keeping each
 * puff where it was when the camera moves, so a relayout moves nothing.
 * `share` of the full count is kept, the same ones at every share.
 */
export function layoutMist(ribbons: readonly RiverRibbon[], x: number, z: number, share: number, out: MistLayout): number {
  let n = 0
  const max = out.puff.length / 4
  for (const ribbon of ribbons) {
    const b = ribbon.box
    if (b[0]! > x + REACH || b[2]! < x - REACH || b[1]! > z + REACH || b[3]! < z - REACH) continue
    const position = ribbon.geometry.getAttribute('position')
    const flow = ribbon.geometry.getAttribute('aFlow')
    const water = ribbon.geometry.getAttribute('aWater')
    for (let s = 0; s + 1 < ribbon.widths.length && n < max; s++) {
      if (!ribbon.next[s]) continue
      const cx = ribbon.centres[s * 2]!
      const cz = ribbon.centres[s * 2 + 1]!
      const d = Math.hypot(cx - x, cz - z)
      if (d > REACH) continue
      const white = Math.min(whiteWaterAt(ribbon, s), whiteWaterAt(ribbon, s + 1))
      if (white < MIST_FROM) continue
      const nx = ribbon.centres[s * 2 + 2]!
      const nz = ribbon.centres[s * 2 + 3]!
      const length = Math.hypot(nx - cx, nz - cz)
      const half = ribbon.widths[s]! / 2
      const y0 = position.getY(s * 2)
      const y1 = position.getY(s * 2 + 2)
      const speed = riverFlowSpeed(water.getZ(s * 2))
      const g = ribbon.ground
      const puffs = Math.round((white - MIST_FROM) * 4 * (length / 8) * (0.6 + half / 5))
      const droplets = d < DROPLET_REACH ? Math.round((white - MIST_FROM) * 14 * (length / 8)) : 0
      for (let k = 0; k < puffs + droplets && n < max; k++) {
        const seed = hash(Math.round(cx * 4), Math.round(cz * 4), k)
        if (hash(k, Math.round(cx), Math.round(cz)) >= share) continue
        const t = hash(k + 7, Math.round(cz * 4), Math.round(cx * 4))
        const u = hash(k + 13, Math.round(cx * 3), Math.round(cz * 5))
        const across = 0.15 + 0.7 * u
        const lx = g[s * 4]! + (g[s * 4 + 4]! - g[s * 4]!) * t
        const lz = g[s * 4 + 1]! + (g[s * 4 + 5]! - g[s * 4 + 1]!) * t
        const rx = g[s * 4 + 2]! + (g[s * 4 + 6]! - g[s * 4 + 2]!) * t
        const rz = g[s * 4 + 3]! + (g[s * 4 + 7]! - g[s * 4 + 3]!) * t
        const droplet = k >= puffs
        const o = n * 4
        out.puff[o] = lx + (rx - lx) * across
        out.puff[o + 1] = y0 + (y1 - y0) * t + 0.05
        out.puff[o + 2] = lz + (rz - lz) * across
        out.puff[o + 3] = droplet ? 0.025 + 0.03 * seed : (0.5 + 1.1 * seed) * (0.6 + 0.4 * white) * Math.min(1.5, 0.6 + half / 6)
        out.mist[o] = seed
        out.mist[o + 1] = flow.getX(s * 2)
        out.mist[o + 2] = flow.getY(s * 2)
        out.mist[o + 3] = droplet ? 1 : 0
        out.flow[n * 2] = speed
        out.flow[n * 2 + 1] = white
        n++
      }
    }
  }
  out.count = n
  return n
}
