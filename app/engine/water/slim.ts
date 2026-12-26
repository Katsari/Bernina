import type { RiverRibbon } from './rivers'
import { isSlim, SLIM, SLIM_FALL_MAX, slimShape, STREAM_MAX_WIDTH } from './river-width'

const CELL = 8
/** Past this many metres from a slim stream's edge the meadow no longer knows it. */
export const SLIM_REACH = slimShape(SLIM.run, STREAM_MAX_WIDTH / 2) + SLIM_FALL_MAX + 0.5

/**
 * The slim streams as drawn (`isSlim`), for the meadow round them: where a
 * point lies against the nearest one. The water height is read from the
 * ribbon on every query, so it follows the ribbon when the ground is refined.
 */
export class SlimStreams {
  /**
   * Of the last `find` that returned true, in metres: out from the water's
   * edge (negative in the water), half-width, water surface, and the nearest
   * point of the centre line with the unit direction from it to the point asked.
   */
  past = 0
  half = 0
  water = 0
  x = 0
  z = 0
  dx = 1
  dz = 0
  private readonly cells = new Map<number, number[]>()

  constructor(private readonly ribbons: RiverRibbon[]) {
    ribbons.forEach((ribbon, r) => {
      const c = ribbon.centres
      for (let s = 0; s + 1 < ribbon.widths.length; s++) {
        if (!ribbon.next[s] || !isSlim(ribbon.widths[s]! / 2) || !isSlim(ribbon.widths[s + 1]! / 2)) continue
        const x0 = Math.min(c[s * 2]!, c[s * 2 + 2]!) - SLIM_REACH - 1
        const x1 = Math.max(c[s * 2]!, c[s * 2 + 2]!) + SLIM_REACH + 1
        const z0 = Math.min(c[s * 2 + 1]!, c[s * 2 + 3]!) - SLIM_REACH - 1
        const z1 = Math.max(c[s * 2 + 1]!, c[s * 2 + 3]!) + SLIM_REACH + 1
        for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
          for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
            const key = cx * 100003 + cz
            let list = this.cells.get(key)
            if (!list) this.cells.set(key, (list = []))
            list.push(r, s)
          }
        }
      }
    })
  }

  /** True when a slim stream's edge is within `SLIM_REACH` of (x, z); then `past`, `half` and `water` describe the nearest. Allocates nothing. */
  find(x: number, z: number): boolean {
    const list = this.cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL))
    if (!list) return false
    let best = SLIM_REACH
    let found = false
    for (let k = 0; k < list.length; k += 2) {
      const ribbon = this.ribbons[list[k]!]!
      const s = list[k + 1]!
      const c = ribbon.centres
      const ax = c[s * 2]!
      const az = c[s * 2 + 1]!
      const dx = c[s * 2 + 2]! - ax
      const dz = c[s * 2 + 3]! - az
      const l2 = dx * dx + dz * dz
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)) : 0
      const half = (ribbon.widths[s]! + (ribbon.widths[s + 1]! - ribbon.widths[s]!) * t) / 2
      const px = ax + t * dx
      const pz = az + t * dz
      const d = Math.hypot(x - px, z - pz)
      const past = d - half
      if (past >= best) continue
      const position = ribbon.geometry.getAttribute('position')
      best = past
      found = true
      this.past = past
      this.half = half
      this.x = px
      this.z = pz
      this.dx = d > 1e-6 ? (x - px) / d : -dz / Math.sqrt(l2 || 1)
      this.dz = d > 1e-6 ? (z - pz) / d : dx / Math.sqrt(l2 || 1)
      this.water = position.getY(s * 2) + (position.getY(s * 2 + 2) - position.getY(s * 2)) * t
    }
    return found
  }
}
