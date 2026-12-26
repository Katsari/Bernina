/**
 * The road bridges' decks as a floor over the terrain, so the flyer keeps
 * above a road bridge as it keeps above a railway viaduct, and still flies
 * under it. Read from the planned road pieces with no three.js, so it is
 * tested in Node.
 */
import { ROAD_FLAG, type RoadPiece } from './network'

/** Metres; each grid cell lists the deck segments that reach into it. */
const CELL = 32

/**
 * World Y of a road bridge's surface at (x, z), within `edge` metres beyond
 * the asphalt's half-width (the curb and parapet), on any bridge segment;
 * -Infinity elsewhere. Given `y`, an eye height, a deck whose surface is
 * more than `depth` metres over the eye is left out: the eye is under it.
 */
export function roadDeckFloor(pieces: readonly RoadPiece[], edge: number, depth: number): (x: number, z: number, y?: number) => number {
  const cells = new Map<number, [RoadPiece, number][]>()
  const key = (cx: number, cz: number) => cx * 65536 + cz
  for (const piece of pieces) {
    for (let i = 0; i + 1 < piece.n; i++) {
      if (!(piece.flags[i]! & ROAD_FLAG.bridge) || !(piece.flags[i + 1]! & ROAD_FLAG.bridge)) continue
      const reach = Math.max(piece.half[i]!, piece.half[i + 1]!) + edge
      const x0 = Math.min(piece.x[i]!, piece.x[i + 1]!) - reach
      const x1 = Math.max(piece.x[i]!, piece.x[i + 1]!) + reach
      const z0 = Math.min(piece.z[i]!, piece.z[i + 1]!) - reach
      const z1 = Math.max(piece.z[i]!, piece.z[i + 1]!) + reach
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
        for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
          const list = cells.get(key(cx, cz))
          if (list) list.push([piece, i])
          else cells.set(key(cx, cz), [[piece, i]])
        }
      }
    }
  }
  return (x, z, eye = Infinity) => {
    const list = cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)))
    if (!list) return -Infinity
    let best = -Infinity
    for (const [p, i] of list) {
      const ax = p.x[i]!
      const az = p.z[i]!
      const dx = p.x[i + 1]! - ax
      const dz = p.z[i + 1]! - az
      const length = dx * dx + dz * dz
      const t = length > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / length)) : 0
      const ex = ax + dx * t - x
      const ez = az + dz * t - z
      const reach = p.half[i]! + (p.half[i + 1]! - p.half[i]!) * t + edge
      if (ex * ex + ez * ez > reach * reach) continue
      const y = p.y[i]! + (p.y[i + 1]! - p.y[i]!) * t
      if (y > best && eye >= y - depth) best = y
    }
    return best
  }
}
