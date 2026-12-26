import { HIDDEN, ROAD_FLAG, type RoadNetwork, type RoadPiece } from './network'

export const SIDE = { guardLeft: 1, guardRight: 2, hillLeft: 4 } as const

/** Spacing of the reflector posts along each edge, in metres (Swiss rule: 50 m). */
export const POST_SPACING = 50
const POST_OUT = 0.9
const RAIL_OUT = 0.45
export const RAIL_SEGMENT = 4
const PIER_SPACING = 24
const PIER_END = 9

/** One placed thing: position, yaw (radians, 0 along +x, turning toward +z), and a pitch along it. */
export interface Placement {
  x: number
  y: number
  z: number
  yaw: number
  pitch: number
}

export interface GalleryRun {
  from: number
  to: number
  hillLeft: boolean
}

function sidesOf(piece: RoadPiece, i: number): number {
  return piece.sides[i]!
}

export function galleryRuns(piece: RoadPiece): GalleryRun[] {
  const out: GalleryRun[] = []
  let i = 0
  while (i < piece.n) {
    if (!(piece.flags[i]! & ROAD_FLAG.gallery)) {
      i++
      continue
    }
    let j = i
    while (j + 1 < piece.n && piece.flags[j + 1]! & ROAD_FLAG.gallery) j++
    // The roof runs to the next section past each end, so the last section is covered too.
    out.push({
      from: piece.along[Math.max(i - 1, 0)]!,
      to: piece.along[Math.min(j + 1, piece.n - 1)]!,
      hillLeft: (sidesOf(piece, i) & SIDE.hillLeft) !== 0,
    })
    i = j + 1
  }
  return out
}

export function pointOn(piece: RoadPiece, s: number, offset: number, out: Placement): Placement {
  let lo = 0
  let hi = piece.n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (piece.along[mid]! <= s) lo = mid
    else hi = mid
  }
  const span = piece.along[hi]! - piece.along[lo]! || 1
  const t = Math.min(1, Math.max(0, (s - piece.along[lo]!) / span))
  const tx = piece.tx[lo]! + (piece.tx[hi]! - piece.tx[lo]!) * t
  const tz = piece.tz[lo]! + (piece.tz[hi]! - piece.tz[lo]!) * t
  const l = Math.hypot(tx, tz) || 1
  out.x = piece.x[lo]! + (piece.x[hi]! - piece.x[lo]!) * t + (tz / l) * offset
  out.z = piece.z[lo]! + (piece.z[hi]! - piece.z[lo]!) * t - (tx / l) * offset
  out.y = piece.y[lo]! + (piece.y[hi]! - piece.y[lo]!) * t
  out.yaw = Math.atan2(tz, tx)
  out.pitch = Math.atan2(piece.y[hi]! - piece.y[lo]!, span)
  return out
}

function lerpAt(piece: RoadPiece, values: Float32Array, s: number): number {
  let lo = 0
  let hi = piece.n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (piece.along[mid]! <= s) lo = mid
    else hi = mid
  }
  const span = piece.along[hi]! - piece.along[lo]! || 1
  const t = Math.min(1, Math.max(0, (s - piece.along[lo]!) / span))
  return values[lo]! + (values[hi]! - values[lo]!) * t
}

const NO_POST = ROAD_FLAG.village | ROAD_FLAG.bridge | ROAD_FLAG.gallery | HIDDEN

export function postPlacements(network: RoadNetwork): Placement[] {
  const out: Placement[] = []
  for (const piece of network.pieces) {
    const length = piece.along[piece.n - 1]!
    for (let s = POST_SPACING / 2; s < length; s += POST_SPACING) {
      const i = sectionIndex(piece, s)
      if (piece.flags[i]! & NO_POST) continue
      const sides = sidesOf(piece, i)
      for (const side of [1, -1]) {
        if (sides & (side === 1 ? SIDE.guardLeft : SIDE.guardRight)) continue
        const offset = (lerpAt(piece, piece.half, s) + POST_OUT) * side
        const post = pointOn(piece, s, offset, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 })
        if (network.offRail(post.x, post.y, post.z)) out.push(post)
      }
    }
  }
  return out
}

export function railPlacements(network: RoadNetwork): Placement[] {
  const out: Placement[] = []
  for (const piece of network.pieces) {
    const length = piece.along[piece.n - 1]!
    for (const side of [1, -1]) {
      const bit = side === 1 ? SIDE.guardLeft : SIDE.guardRight
      for (let s = RAIL_SEGMENT / 2; s < length; s += RAIL_SEGMENT) {
        const i = sectionIndex(piece, s)
        if (!(sidesOf(piece, i) & bit)) continue
        const offset = (lerpAt(piece, piece.half, s) + RAIL_OUT) * side
        const rail = pointOn(piece, s, offset, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 })
        if (network.offRail(rail.x, rail.y, rail.z, RAIL_SEGMENT / 2)) out.push(rail)
      }
    }
  }
  return out
}

export function pierPlacements(piece: RoadPiece, clear: (x: number, z: number) => boolean = () => true): Placement[] {
  const out: Placement[] = []
  let i = 0
  while (i < piece.n) {
    if (!(piece.flags[i]! & ROAD_FLAG.bridge)) {
      i++
      continue
    }
    let j = i
    while (j + 1 < piece.n && piece.flags[j + 1]! & ROAD_FLAG.bridge) j++
    const from = piece.along[Math.max(i - 1, 0)]!
    const to = piece.along[Math.min(j + 1, piece.n - 1)]!
    const span = to - from
    const count = Math.floor((span - 2 * PIER_END) / PIER_SPACING)
    for (let k = 0; k <= count && span > 2 * PIER_END + 4; k++) {
      const s = count === 0 ? (from + to) / 2 : from + PIER_END + ((span - 2 * PIER_END) * k) / count
      const pier = pointOn(piece, s, 0, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 })
      if (clear(pier.x, pier.z)) out.push(pier)
    }
    i = j + 1
  }
  return out
}

function sectionIndex(piece: RoadPiece, s: number): number {
  let lo = 0
  let hi = piece.n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (piece.along[mid]! <= s) lo = mid
    else hi = mid
  }
  return lo
}
