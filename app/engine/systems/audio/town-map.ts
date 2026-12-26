// Where the villages are, for their sound: no Web Audio, so it is tested in Node.

/** Metres of the grid the houses are counted on. */
const TOWN_CELL = 250
/** Houses in a cell for it to sound like a village. */
const TOWN_HOUSES = 25
/** Heard at full within this many metres of a village's middle, silent past the second. */
export const TOWN_NEAR = 40
export const TOWN_SILENT = 700

export interface TownSource {
  x: number
  z: number
  /** Houses counted round it. */
  houses: number
}

/** Village middles from building centres given as x, z pairs in world metres: the mean of each grid cell with enough houses. */
export function townSources(centres: ArrayLike<number>): TownSource[] {
  const cells = new Map<string, { x: number; z: number; n: number }>()
  for (let b = 0; b + 1 < centres.length; b += 2) {
    const x = centres[b]!
    const z = centres[b + 1]!
    const key = `${Math.floor(x / TOWN_CELL)},${Math.floor(z / TOWN_CELL)}`
    const cell = cells.get(key)
    if (cell) {
      cell.x += x
      cell.z += z
      cell.n++
    } else cells.set(key, { x, z, n: 1 })
  }
  const out: TownSource[] = []
  for (const cell of cells.values()) if (cell.n >= TOWN_HOUSES) out.push({ x: cell.x / cell.n, z: cell.z / cell.n, houses: cell.n })
  return out
}
