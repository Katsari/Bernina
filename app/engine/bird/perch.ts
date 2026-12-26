/**
 * Where the eagle can land: what a landing spot is, the spots it can reach
 * from where it flies and which is best, the check that a touchdown point
 * makes sense (slope, surface, room for the wings), and the search for
 * crags, ridge tops, open ground, flat roofs and the ridges of pitched
 * roofs. Pure, no three.js, tested in Node (`npm run test:bird`).
 *
 * Units: metres, m/s, radians. Headings as in `flight.ts`: 0 faces world
 * +Z and grows toward +X.
 */

import type { Surface } from './walk'

export type PerchKind = 'crag' | 'ridge' | 'pylon' | 'tree' | 'train' | 'roof' | 'ground'

export interface PerchSpot {
  kind: PerchKind
  /** World metres of the surface the feet go on. */
  x: number
  y: number
  z: number
  /** Ground velocity of what the spot stands on, m/s; 0 for a fixed spot. */
  vx: number
  vz: number
  /** Heading the approach should end on, or NaN for any: from the open side toward a crag. */
  approach: number
  /** What carries the spot, for moving spots (a train car); -1 for a fixed spot. */
  carrier: number
  /** Metres of standing room round the spot, for walking. */
  room: number
  /** On a roof ridge too steep to stand beside: the ridge's direction, unit, along which the eagle stands and walks. */
  ridge?: { dirX: number; dirZ: number }
}

export const PERCH = {
  /** Farthest and nearest a spot is offered, metres. */
  range: 150,
  nearest: 18,
  /** Half angle of the cone ahead of the eagle's motion that spots must lie in. */
  cone: 38 * (Math.PI / 180),
  /** Fastest closing speed on a spot, m/s; faster would need too hard a brake. */
  closing: 26,
  /** Steepest descent to a spot, as height over distance. */
  descent: 1,
  /** How much the kind of spot weighs in the choice. */
  weight: { crag: 1, ridge: 0.9, pylon: 1, tree: 1, train: 1.1, roof: 0.6, ground: 0.45 } as Record<PerchKind, number>,
  /** Distance the score likes best, metres. */
  best: 60,
  /** Steepest ground the feet stand on, as a tangent (about 28 degrees). */
  slope: 0.53,
  /** Radius of the feet's stance and of the half-open wings that must be clear, metres. */
  stance: 0.35,
  wings: 1.1,
  /** Highest anything may stand above the feet within the wings' radius, metres. */
  wingClear: 0.45,
  /** Radius of the inner ring of the wing check, metres: catches a chimney between the outer ring's points. */
  wingsInner: 0.6,
  /** Farthest the surface under the stance may fall below the plane of the feet, metres, before a foot is in the air: more than a ridge's slopes fall within the stance, less than the eaves' height. */
  footDrop: 0.5,
} as const

const G = 9.81

/** The eagle as the spot search sees it: where it is and its ground velocity. */
export interface Seeker {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
}

/**
 * How good `spot` is to land on from `seeker`, higher is better, or
 * -Infinity when it is out of reach: outside the cone ahead of the motion
 * relative to the spot, too near or far, closing too fast or not at all, too
 * steep below, or higher than the eagle's speed can climb.
 */
export function scoreSpot(seeker: Seeker, spot: PerchSpot): number {
  const p = PERCH
  const rvx = seeker.vx - spot.vx
  const rvz = seeker.vz - spot.vz
  const speed = Math.hypot(rvx, rvz)
  const dx = spot.x - seeker.x
  const dz = spot.z - seeker.z
  const d = Math.hypot(dx, dz)
  if (d < p.nearest || d > p.range || speed < 1) return -Infinity
  const cos = (rvx * dx + rvz * dz) / (speed * d)
  const angle = Math.acos(Math.max(-1, Math.min(1, cos)))
  if (angle > p.cone) return -Infinity
  const closing = speed * cos
  if (closing < 2 || closing > p.closing) return -Infinity
  const above = seeker.y - spot.y
  if (above > p.descent * d) return -Infinity
  // A spot above the eagle costs speed to reach: half its spare energy over a slow approach.
  if (-above > Math.max(0, (speed * speed - 16) / (2 * G)) * 0.5 + 1) return -Infinity
  return p.weight[spot.kind] + 0.8 * (1 - angle / p.cone) + 0.4 * (1 - Math.abs(d - p.best) / p.range)
}

/** The best of `spots` from `seeker`, or null when none is in reach. */
export function pickSpot(seeker: Seeker, spots: readonly PerchSpot[]): PerchSpot | null {
  let best: PerchSpot | null = null
  let bestScore = -Infinity
  for (const spot of spots) {
    const score = scoreSpot(seeker, spot)
    if (score > bestScore) {
      bestScore = score
      best = spot
    }
  }
  return best
}

/** What stands on the ground at a point, as the world reports it. */
export type Cover = 'open' | 'water' | 'road' | 'track' | 'house' | 'trees' | 'people'

/** The world under a touchdown point. */
export interface PerchGround {
  /** Terrain height, metres. */
  groundAt(x: number, z: number): number
  /** Highest surface as drawn: terrain, roof slopes, chimneys and decks, not water; metres. */
  surfaceAt(x: number, z: number): number
  coverAt(x: number, z: number): Cover
}

export interface Touchdown {
  ok: boolean
  /** Height of the surface at the point, metres. */
  y: number
  /** Ground slope as a tangent. */
  slope: number
  /** On a roof rather than the ground. */
  roof: boolean
  /** Why not, when not ok; 'edge' when a foot would stand over a drop, past the eaves or a crag's lip. */
  reason: '' | 'steep' | 'edge' | 'cramped' | Exclude<Cover, 'open' | 'house'>
}

const RING = 8
const RINGS = [PERCH.wings, PERCH.wingsInner]

/**
 * Whether the eagle can stand at (x, z): ground or a roof no steeper than
 * `PERCH.slope` under its feet, nothing rising into its half-open wings,
 * and no water, road, track and its wires, trees or people there.
 */
export function checkTouchdown(ground: PerchGround, x: number, z: number, out: Touchdown = { ok: false, y: 0, slope: 0, roof: false, reason: '' }): Touchdown {
  const p = PERCH
  const y = ground.surfaceAt(x, z)
  out.y = y
  out.roof = y > ground.groundAt(x, z) + 2
  out.ok = false
  out.slope = 0
  const cover = ground.coverAt(x, z)
  if (cover !== 'open' && !(cover === 'house' && out.roof)) {
    out.reason = cover === 'house' ? 'people' : cover
    return out
  }
  // The ground's plane under the feet, then anything rising into the wings above that plane.
  const r = p.stance
  const gx = (ground.surfaceAt(x + r, z) - ground.surfaceAt(x - r, z)) / (2 * r)
  const gz = (ground.surfaceAt(x, z + r) - ground.surfaceAt(x, z - r)) / (2 * r)
  const slope = Math.hypot(gx, gz)
  out.slope = slope
  if (slope > p.slope) {
    out.reason = 'steep'
    return out
  }
  for (let k = 0; k < RING; k++) {
    const a = (k / RING) * Math.PI * 2
    const dx = Math.cos(a) * r
    const dz = Math.sin(a) * r
    if (ground.surfaceAt(x + dx, z + dz) < y + gx * dx + gz * dz - p.footDrop) {
      out.reason = 'edge'
      return out
    }
  }
  for (const radius of RINGS) {
    for (let k = 0; k < RING; k++) {
      const a = ((k + (radius === p.wings ? 0 : 0.5)) / RING) * Math.PI * 2
      const dx = Math.cos(a) * radius
      const dz = Math.sin(a) * radius
      if (ground.surfaceAt(x + dx, z + dz) > y + gx * dx + gz * dz + p.wingClear) {
        out.reason = 'cramped'
        return out
      }
      if (radius !== p.wings) continue
      const near = ground.coverAt(x + dx, z + dz)
      if (near === 'water' || near === 'track' || near === 'road' || near === 'people') {
        out.reason = near
        return out
      }
    }
  }
  out.ok = true
  out.reason = ''
  return out
}

/** Distances ahead, metres, and bearings either side of the motion, radians, where open ground is tried. */
const GROUND_AHEAD = [30, 42, 56, 72, 90, 110, 130]
const GROUND_BEARINGS = [0, 0.14, -0.14, 0.28, -0.28]

const touch: Touchdown = { ok: false, y: 0, slope: 0, roof: false, reason: '' }

export const RIDGE = {
  /** Farthest up a roof slope a ridge is looked for, and the climb's step, metres. */
  climb: 8,
  step: 0.25,
  /** Metres either side along a found ridge that must lie level with it, within `level` metres. */
  reach: 0.4,
  level: 0.02,
} as const

/** A point on a roof ridge: where it is, metres, and the ridge's direction, unit. */
export interface RidgePoint {
  x: number
  y: number
  z: number
  dirX: number
  dirZ: number
}

/**
 * The ridge above (x, z) on a roof too steep to stand on: climbs straight
 * up the slope to its top and checks that the top runs level either side,
 * as a gable or hipped roof's ridge does. Writes it into `out` and returns
 * true, or false where the slope is gentle, leads up into something (a
 * chimney, a tower wall) or ends in a point or a hip.
 */
export function findRidge(ground: PerchGround, x: number, z: number, out: RidgePoint): boolean {
  const r = RIDGE.step
  const gx = (ground.surfaceAt(x + r, z) - ground.surfaceAt(x - r, z)) / (2 * r)
  const gz = (ground.surfaceAt(x, z + r) - ground.surfaceAt(x, z - r)) / (2 * r)
  const slope = Math.hypot(gx, gz)
  if (!(slope > PERCH.slope)) return false
  const ux = gx / slope
  const uz = gz / slope
  const along = (d: number) => ground.surfaceAt(x + ux * d, z + uz * d)
  let last = along(0)
  let d: number = RIDGE.step
  for (; d <= RIDGE.climb; d += RIDGE.step) {
    const h = along(d)
    if (h - last > RIDGE.step * slope * 1.5 + 0.05) return false
    if (h < last) break
    last = h
  }
  if (d > RIDGE.climb) return false
  // The top lies within the last two steps; the slope's profile there is a peak, so a ternary search finds it.
  let lo = Math.max(0, d - 2 * RIDGE.step)
  let hi = d
  for (let k = 0; k < 30; k++) {
    const a = lo + (hi - lo) / 3
    const b = hi - (hi - lo) / 3
    if (along(a) < along(b)) lo = a
    else hi = b
  }
  const top = (lo + hi) / 2
  out.x = x + ux * top
  out.z = z + uz * top
  out.y = ground.surfaceAt(out.x, out.z)
  out.dirX = -uz
  out.dirZ = ux
  if (out.y < ground.groundAt(out.x, out.z) + 2) return false
  for (const s of [1, -1]) {
    const h = ground.surfaceAt(out.x + out.dirX * RIDGE.reach * s, out.z + out.dirZ * RIDGE.reach * s)
    if (Math.abs(h - out.y) > RIDGE.level) return false
  }
  return true
}

/** Of the four headings along and across a ridge, the one nearest `heading`. */
function ridgeHeading(ridge: RidgePoint, heading: number): number {
  const along = Math.atan2(ridge.dirX, ridge.dirZ)
  const quarter = Math.round(Math.atan2(Math.sin(heading - along), Math.cos(heading - along)) / (Math.PI / 2))
  const h = along + quarter * (Math.PI / 2)
  return Math.atan2(Math.sin(h), Math.cos(h))
}

const ridgePoint: RidgePoint = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1 }

/**
 * The best open ground or roof to land on ahead of `seeker`, tried at a few
 * distances and bearings along its motion, or null. On a roof too steep to
 * stand on, the spot moves up to its ridge, approached along or across it.
 * Costs up to 35 touchdown checks, so it runs on the 5 Hz tick.
 */
export function findGroundSpot(seeker: Seeker, ground: PerchGround): PerchSpot | null {
  const speed = Math.hypot(seeker.vx, seeker.vz)
  if (speed < 1) return null
  const heading = Math.atan2(seeker.vx, seeker.vz)
  let best: PerchSpot | null = null
  let bestScore = -Infinity
  const spot: PerchSpot = { kind: 'ground', x: 0, y: 0, z: 0, vx: 0, vz: 0, approach: NaN, carrier: -1, room: 2 }
  for (const ahead of GROUND_AHEAD) {
    for (const bearing of GROUND_BEARINGS) {
      spot.x = seeker.x + Math.sin(heading + bearing) * ahead
      spot.z = seeker.z + Math.cos(heading + bearing) * ahead
      spot.y = ground.surfaceAt(spot.x, spot.z)
      const score = scoreSpot(seeker, spot)
      if (score <= bestScore) continue
      let ridge: RidgePoint | null = null
      if (!checkTouchdown(ground, spot.x, spot.z, touch).ok) {
        if (!(touch.reason === 'steep' && touch.roof && findRidge(ground, spot.x, spot.z, ridgePoint))) continue
        if (!checkTouchdown(ground, ridgePoint.x, ridgePoint.z, touch).ok) continue
        ridge = ridgePoint
      }
      const candidate: PerchSpot = { ...spot, y: touch.y, kind: touch.roof ? 'roof' : 'ground' }
      if (ridge) {
        candidate.x = ridge.x
        candidate.z = ridge.z
        candidate.approach = ridgeHeading(ridge, heading)
        candidate.ridge = { dirX: ridge.dirX, dirZ: ridge.dirZ }
        candidate.room = 1
      }
      const scored = scoreSpot(seeker, candidate)
      if (scored <= bestScore) continue
      bestScore = scored
      best = candidate
    }
  }
  return best
}

/**
 * What the eagle stands and walks on at a spot on the ground, a roof or a
 * crag: the drawn surface, with water, roads, the track and the ground
 * round a house blocked; on a ridge, the ridge's line to keep to.
 */
export function standingSurface(ground: PerchGround, spot: PerchSpot): Surface {
  return {
    heightAt: ground.surfaceAt,
    blocked: (x, z) => {
      const cover = ground.coverAt(x, z)
      return cover === 'water' || cover === 'road' || cover === 'track' || (cover === 'house' && ground.surfaceAt(x, z) < ground.groundAt(x, z) + 2)
    },
    line: spot.ridge ? { x: spot.x, z: spot.z, dirX: spot.ridge.dirX, dirZ: spot.ridge.dirZ } : undefined,
  }
}

/** The steepest fall from (x, z) to 8 points `reach` metres round it, as a tangent. */
function steepest(heightAt: (x: number, z: number) => number, x: number, z: number, reach: number): number {
  const h = heightAt(x, z)
  let most = 0
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4
    most = Math.max(most, (h - heightAt(x + Math.cos(a) * reach, z + Math.sin(a) * reach)) / reach)
  }
  return most
}

/** Height the point stands above the mean of 8 points `reach` metres round it. */
function rise(heightAt: (x: number, z: number) => number, x: number, z: number, h: number, reach: number): number {
  let sum = 0
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4
    sum += heightAt(x + Math.cos(a) * reach, z + Math.sin(a) * reach)
  }
  return h - sum / 8
}

export const CRAGS = {
  /** Grid step of the search, metres. */
  step: 16,
  /** Rise over the ground 12 m round, and over the ground 32 m round, for a crag; and the steepest ground within 12 m of it, as a tangent: a crag has a face. */
  cragNear: 2.2,
  cragFar: 8,
  cragFace: 0.7,
  /** Rise over the ground 80 m round for a ridge top. */
  ridgeFar: 25,
  /** Spots closer than this keep only the higher, metres. */
  spacing: 40,
} as const

/**
 * Crags and ridge tops in the square from (x0, z0) of `size` metres:
 * points that stand clear of the ground round them, flat enough on top to
 * stand on, each with the heading toward it from its open side (the side
 * the ground falls away most steeply), so the approach comes up from below.
 * Spots closer than `CRAGS.spacing` keep only the higher one.
 */
export function findCrags(ground: PerchGround, x0: number, z0: number, size: number): PerchSpot[] {
  const c = CRAGS
  const found: (PerchSpot & { rank: number })[] = []
  const heightAt = ground.groundAt
  for (let z = z0 + c.step / 2; z < z0 + size; z += c.step) {
    for (let x = x0 + c.step / 2; x < x0 + size; x += c.step) {
      const h = heightAt(x, z)
      const far = rise(heightAt, x, z, h, 32)
      const ridge = rise(heightAt, x, z, h, 80)
      const crag = far > c.cragFar && rise(heightAt, x, z, h, 12) > c.cragNear && steepest(heightAt, x, z, 12) > c.cragFace
      if (!crag && !(ridge > c.ridgeFar && far > 2)) continue
      // Climb to the local top within a step, so the spot is the crag's highest point.
      let bx = x
      let bz = z
      let by = h
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2
        for (const r of [2, 4, 6, 8]) {
          const px = x + Math.cos(a) * r
          const pz = z + Math.sin(a) * r
          const py = heightAt(px, pz)
          if (py > by) {
            by = py
            bx = px
            bz = pz
          }
        }
      }
      if (!checkTouchdown(ground, bx, bz, touch).ok || touch.roof) continue
      // The open side: where the ground 20 m out is lowest.
      let open = 0
      let lowest = Infinity
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4
        const g = heightAt(bx + Math.sin(a) * 20, bz + Math.cos(a) * 20)
        if (g < lowest) {
          lowest = g
          open = a
        }
      }
      found.push({ kind: crag ? 'crag' : 'ridge', x: bx, y: touch.y, z: bz, vx: 0, vz: 0, approach: Math.atan2(-Math.sin(open), -Math.cos(open)), carrier: -1, room: 1.5, rank: Math.max(far, ridge * 0.5) })
    }
  }
  found.sort((a, b) => b.rank - a.rank)
  const kept: PerchSpot[] = []
  for (const s of found) {
    if (kept.some((k) => Math.hypot(k.x - s.x, k.z - s.z) < c.spacing)) continue
    const { rank: _, ...spot } = s
    kept.push(spot)
  }
  return kept
}
