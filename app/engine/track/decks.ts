/**
 * The railway's bridge decks, and the roofs of its avalanche galleries, as a
 * floor over the terrain, so the flyer keeps above a viaduct as it keeps
 * above the ground, and still flies under its arches. The deck is read from the line's points, 5 m apart, with no
 * three.js, so it is tested in Node.
 */
import type { TrackLine } from './line'
import { GALLERY_PILLAR, GALLERY_SLAB, GALLERY_SPANS } from './tunnel-plan'

/** Metres; each grid cell lists the deck segments that reach into it. */
const CELL = 32

/**
 * World Y of the deck top at (x, z): `top` metres over the track curve,
 * within `halfWidth` metres of it on any bridge span; -Infinity elsewhere.
 * Given `y`, an eye height, a deck whose top is more than `depth` metres
 * over the eye is left out: the eye is under it. Where two decks count, the
 * higher one. `spans` are chainage ranges, the line's bridges unless given.
 */
export function bridgeDeckFloor(
  line: TrackLine,
  halfWidth: number,
  top: number,
  depth: number,
  spans: readonly { start: number; end: number }[] = line.bridges,
): (x: number, z: number, y?: number) => number {
  const { points, chainages } = line
  const cells = new Map<number, number[]>()
  const key = (cx: number, cz: number) => cx * 65536 + cz
  for (const span of spans) {
    for (let k = 0; k + 1 < chainages.length; k++) {
      if (chainages[k + 1]! < span.start || chainages[k]! > span.end) continue
      const x0 = Math.min(points[k * 3]!, points[k * 3 + 3]!) - halfWidth
      const x1 = Math.max(points[k * 3]!, points[k * 3 + 3]!) + halfWidth
      const z0 = Math.min(points[k * 3 + 2]!, points[k * 3 + 5]!) - halfWidth
      const z1 = Math.max(points[k * 3 + 2]!, points[k * 3 + 5]!) + halfWidth
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
        for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
          const list = cells.get(key(cx, cz))
          if (list) list.push(k)
          else cells.set(key(cx, cz), [k])
        }
      }
    }
  }
  const reach = halfWidth * halfWidth
  return (x, z, eye = Infinity) => {
    const list = cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)))
    if (!list) return -Infinity
    let best = -Infinity
    for (const k of list) {
      const ax = points[k * 3]!
      const az = points[k * 3 + 2]!
      const dx = points[k * 3 + 3]! - ax
      const dz = points[k * 3 + 5]! - az
      const length = dx * dx + dz * dz
      const t = length > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / length)) : 0
      const ex = ax + dx * t - x
      const ez = az + dz * t - z
      if (ex * ex + ez * ez > reach) continue
      const y = points[k * 3 + 1]! + (points[k * 3 + 4]! - points[k * 3 + 1]!) * t + top
      if (y > best && eye >= y - depth) best = y
    }
    return best
  }
}

/** The tops of the galleries' roof slabs as a floor, left out under them as `bridgeDeckFloor` leaves a deck out. */
export function galleryRoofFloor(line: TrackLine): (x: number, z: number, y?: number) => number {
  return bridgeDeckFloor(line, GALLERY_SLAB.halfWidth, GALLERY_PILLAR.slabTop, GALLERY_SLAB.depth, GALLERY_SPANS)
}
