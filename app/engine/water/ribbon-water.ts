import type { RiverRibbon } from './rivers'

const CELL = 16
/** The widest clearance `near` answers, in metres. */
export const RIBBON_WATER_REACH = 10

/**
 * Every river and stream as drawn, for keeping things off its water. A
 * ribbon's centre line can stand metres from the mapped line it was made
 * from, so the mapped lines alone let plants grow in the drawn water.
 */
export class RibbonWater {
  private readonly cells = new Map<number, number[]>()

  constructor(private readonly ribbons: readonly RiverRibbon[]) {
    ribbons.forEach((ribbon, r) => {
      const c = ribbon.centres
      const n = ribbon.widths.length
      for (let s = 0; s < n; s++) {
        const joined = s + 1 < n && ribbon.next[s] === 1
        const e = joined ? s + 1 : s
        const reach = Math.max(ribbon.widths[s]!, ribbon.widths[e]!) / 2 + RIBBON_WATER_REACH
        const x0 = Math.min(c[s * 2]!, c[e * 2]!) - reach
        const x1 = Math.max(c[s * 2]!, c[e * 2]!) + reach
        const z0 = Math.min(c[s * 2 + 1]!, c[e * 2 + 1]!) - reach
        const z1 = Math.max(c[s * 2 + 1]!, c[e * 2 + 1]!) + reach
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

  /** True when (x, z) is on a drawn ribbon's water or within `clearance` metres of its edge, at most `RIBBON_WATER_REACH`. Allocates nothing. */
  near(x: number, z: number, clearance: number): boolean {
    const list = this.cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL))
    if (!list) return false
    for (let k = 0; k < list.length; k += 2) {
      const ribbon = this.ribbons[list[k]!]!
      const s = list[k + 1]!
      const c = ribbon.centres
      const e = s + 1 < ribbon.widths.length && ribbon.next[s] === 1 ? s + 1 : s
      const ax = c[s * 2]!
      const az = c[s * 2 + 1]!
      const dx = c[e * 2]! - ax
      const dz = c[e * 2 + 1]! - az
      const l2 = dx * dx + dz * dz
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)) : 0
      const half = (ribbon.widths[s]! + (ribbon.widths[e]! - ribbon.widths[s]!) * t) / 2
      if (Math.hypot(x - ax - t * dx, z - az - t * dz) < half + clearance) return true
    }
    return false
  }
}
