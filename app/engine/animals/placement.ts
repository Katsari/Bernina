// Uses the foliage exclusion data, so an animal and a tree answer "can something
// stand here" the same way.
import { Vector3 } from 'three'
import { WORLD } from '../geo'
import { GLACIER_LIMIT, hash01, type FoliageSite } from '../foliage/placement'
import { GROUND_MEADOW, slopeClass } from '../terrain/chunk-build'
import type { TrackLine } from '../track/line'
import { DOG_FROM, DOG_TO, HABITATS, habitatPoint } from './habitats'

export { DOG_FROM, DOG_TO } from './habitats'

/** Metres from the track centre line that every animal but the dog keeps clear of. */
export const ANIMAL_TRACK_CLEARANCE = 15
export const IBEX_PER_HERD = 8
export const IBEX_HERDS = HABITATS.ibex.length
export const IBEX_COUNT = IBEX_PER_HERD * IBEX_HERDS
/** Metres above sea level. */
export const IBEX_LOWEST = 2500
export const CHAMOIS_PER_HERD = 6
export const CHAMOIS_HERDS = HABITATS.chamois.length
export const CHAMOIS_COUNT = CHAMOIS_PER_HERD * CHAMOIS_HERDS
/** Metres above sea level: from the upper forest to the high scree. */
export const CHAMOIS_LOWEST = 1700
export const CHAMOIS_HIGHEST = 2800
const HERD_RADIUS = 35
const HERD_GRID = 5
const HERD_SPACING = 6
const IBEX_STEEPEST = Math.tan((50 * Math.PI) / 180)
const CHAMOIS_STEEPEST = Math.tan((45 * Math.PI) / 180)

/** Clear of the 2.6 m ballast top and the sleeper ends. */
export const DOG_OFFSET = 4.2
/** The dog may cross nothing nearer the track than this, greeting or not. */
export const DOG_TRACK_CLEARANCE = 3.6
const DOG_OFFSETS = [DOG_OFFSET, 6, 8, 10, 12, 15, 18, 22]
const DOG_FARTHEST = 22
/** About 37 degrees off the track. */
const DOG_RAMP = 3
export const DOG_STEP = 4

function elevationOf(y: number): number {
  return y + WORLD.elevationOffset
}

function slopeAt(site: FoliageSite, x: number, z: number, reach: number): number {
  const f = site.field
  const sx = (f.sampleHeight(x + reach, z) - f.sampleHeight(x - reach, z)) / (2 * reach)
  const sz = (f.sampleHeight(x, z + reach) - f.sampleHeight(x, z - reach)) / (2 * reach)
  return Math.sqrt(sx * sx + sz * sz)
}

export function ibexGround(site: FoliageSite, x: number, z: number): boolean {
  const field = site.field
  if (Math.abs(x) >= field.half || Math.abs(z) >= field.half) return false
  if (elevationOf(field.sampleHeight(x, z)) < IBEX_LOWEST) return false
  // The rock and scree the terrain paints, without its per-pixel jitter, so
  // the rule does not flicker along the painted boundary.
  if (slopeClass(field, x, z, 0) === GROUND_MEADOW) return false
  if (slopeAt(site, x, z, 3) > IBEX_STEEPEST) return false
  if (site.glacier.coverage(x, z) > GLACIER_LIMIT) return false
  if (site.lakes.contains(x, z, 3)) return false
  if (site.building(x, z)) return false
  if (site.track.near(x, z, ANIMAL_TRACK_CLEARANCE)) return false
  return true
}

export function chamoisGround(site: FoliageSite, x: number, z: number): boolean {
  const field = site.field
  if (Math.abs(x) >= field.half || Math.abs(z) >= field.half) return false
  const e = elevationOf(field.sampleHeight(x, z))
  if (e < CHAMOIS_LOWEST || e > CHAMOIS_HIGHEST) return false
  // The open edge of the forest and above it, not the dense wood.
  if (site.forest.coverage(x, z) > 0.5) return false
  if (slopeAt(site, x, z, 3) > CHAMOIS_STEEPEST) return false
  if (site.glacier.coverage(x, z) > GLACIER_LIMIT) return false
  if (site.lakes.contains(x, z, 3)) return false
  if (site.rivers?.near(x, z, 3)) return false
  if (site.building(x, z)) return false
  if (site.track.near(x, z, ANIMAL_TRACK_CLEARANCE)) return false
  return true
}

export function dogGround(site: FoliageSite, x: number, z: number): boolean {
  if (site.lakes.contains(x, z, 2)) return false
  if (site.building(x, z)) return false
  if (site.glacier.coverage(x, z) > GLACIER_LIMIT) return false
  if (site.track.near(x, z, DOG_TRACK_CLEARANCE)) return false
  return true
}

export type HerdGround = (site: FoliageSite, x: number, z: number) => boolean

/**
 * x, z and heading per animal of one herd, near `home`. Inside 35 m every
 * allowed spot is as good as another; past it the nearest come first, out to
 * `reach`. Throws when fewer than `count` spots are allowed.
 */
export function placeHerd(site: FoliageSite, home: { x: number; z: number }, count: number, reach: number, ground: HerdGround, seed: number): Float32Array {
  const out = new Float32Array(count * 3)
  let placed = 0
  const cells = Math.ceil(reach / HERD_GRID)
  const candidates: { x: number; z: number; d: number; rank: number; i: number; j: number }[] = []
  for (let j = -cells; j <= cells; j++) {
    for (let i = -cells; i <= cells; i++) {
      const x = home.x + (i + hash01(i, j, seed + 1) - 0.5) * HERD_GRID
      const z = home.z + (j + hash01(i, j, seed + 2) - 0.5) * HERD_GRID
      const d = Math.hypot(x - home.x, z - home.z)
      if (d > reach) continue
      candidates.push({ x, z, d, rank: hash01(i, j, seed + 3), i, j })
    }
  }
  candidates.sort((a, b) => {
    const ka = a.d <= HERD_RADIUS ? a.rank : 1 + a.d
    const kb = b.d <= HERD_RADIUS ? b.rank : 1 + b.d
    return ka - kb
  })
  for (const c of candidates) {
    if (placed >= count) break
    if (!ground(site, c.x, c.z)) continue
    let crowded = false
    for (let k = 0; k < placed && !crowded; k++) {
      if (Math.hypot(out[k * 3]! - c.x, out[k * 3 + 1]! - c.z) < HERD_SPACING) crowded = true
    }
    if (crowded) continue
    out[placed * 3] = c.x
    out[placed * 3 + 1] = c.z
    out[placed * 3 + 2] = hash01(c.i, c.j, seed + 4) * Math.PI * 2
    placed++
  }
  if (placed < count) throw new Error(`only ${placed} of ${count} spots near the herd home at ${home.x.toFixed(0)}, ${home.z.toFixed(0)}`)
  return out
}

/** Every ibex, herd after herd in the order of `HABITATS.ibex`. */
export function placeIbex(site: FoliageSite): Float32Array {
  const out = new Float32Array(IBEX_COUNT * 3)
  HABITATS.ibex.forEach((h, k) => out.set(placeHerd(site, habitatPoint(h), IBEX_PER_HERD, h.radius, ibexGround, 900 + k * 10), k * IBEX_PER_HERD * 3))
  return out
}

export function placeChamois(site: FoliageSite): Float32Array {
  const out = new Float32Array(CHAMOIS_COUNT * 3)
  HABITATS.chamois.forEach((h, k) => out.set(placeHerd(site, habitatPoint(h), CHAMOIS_PER_HERD, h.radius, chamoisGround, 1900 + k * 10), k * CHAMOIS_PER_HERD * 3))
  return out
}

/** Steps out where the verge is blocked, usually by a station building. Throws when a
 * station is missing, the stretch has a tunnel or bridge, or no ground is allowed within 22 m. */
export function buildDogRoute(site: FoliageSite, line: TrackLine): Float32Array {
  const from = line.stations.find((s) => s.name === DOG_FROM)
  const to = line.stations.find((s) => s.name === DOG_TO)
  if (!from || !to) throw new Error(`dog route: no station ${from ? DOG_TO : DOG_FROM}`)
  const a = Math.min(from.chainage, to.chainage)
  const b = Math.max(from.chainage, to.chainage)
  const n = Math.ceil((b - a) / DOG_STEP) + 1
  // Track point and unit normal (right of increasing chainage) per route point.
  const px = new Float64Array(n)
  const pz = new Float64Array(n)
  const nx = new Float64Array(n)
  const nz = new Float64Array(n)
  const p = new Vector3()
  const q = new Vector3()
  for (let k = 0; k < n; k++) {
    const c = Math.min(a + k * DOG_STEP, b)
    if (line.kindAt(c) !== 'open') throw new Error(`dog route: ${line.kindAt(c)} at chainage ${Math.round(c)}`)
    line.pointAtChainage(c, p)
    line.pointAtChainage(c + 2, q)
    const len = Math.hypot(q.x - p.x, q.z - p.z) || 1
    px[k] = p.x
    pz[k] = p.z
    nx[k] = -(q.z - p.z) / len
    nz[k] = (q.x - p.x) / len
  }
  let best: Float32Array | null = null
  let bestSum = Infinity
  for (const side of [1, -1]) {
    const offset = new Float64Array(n)
    let clear = true
    for (let k = 0; k < n && clear; k++) {
      const found = DOG_OFFSETS.find((o) => dogGround(site, px[k]! + nx[k]! * o * side, pz[k]! + nz[k]! * o * side))
      if (found === undefined) clear = false
      else offset[k] = found
    }
    if (!clear) continue
    // Ease in and out of each step outward, so the dog walks round an
    // obstacle instead of jumping sideways. A point the easing moves onto
    // blocked ground steps out further, and the easing runs again.
    const at = (k: number, o: number) => dogGround(site, px[k]! + nx[k]! * o * side, pz[k]! + nz[k]! * o * side)
    for (let pass = 0; pass < 20; pass++) {
      for (let k = 1; k < n; k++) offset[k] = Math.max(offset[k]!, offset[k - 1]! - DOG_RAMP)
      for (let k = n - 2; k >= 0; k--) offset[k] = Math.max(offset[k]!, offset[k + 1]! - DOG_RAMP)
      let moved = false
      for (let k = 0; k < n; k++) {
        if (at(k, offset[k]!)) continue
        let o = offset[k]!
        while (o <= DOG_FARTHEST && !at(k, o)) o += 0.5
        offset[k] = o
        moved = true
      }
      if (!moved) break
    }
    const route = new Float32Array(n * 2)
    let sum = 0
    for (let k = 0; k < n && clear; k++) {
      const o = offset[k]! * side
      route[k * 2] = px[k]! + nx[k]! * o
      route[k * 2 + 1] = pz[k]! + nz[k]! * o
      if (offset[k]! > DOG_FARTHEST || !dogGround(site, route[k * 2]!, route[k * 2 + 1]!)) clear = false
      sum += offset[k]!
    }
    if (clear && sum < bestSum) {
      best = route
      bestSum = sum
    }
  }
  if (!best) throw new Error(`dog route: no clear side between ${DOG_FROM} and ${DOG_TO}`)
  return from.chainage <= to.chainage ? best : reversePairs(best)
}

function reversePairs(route: Float32Array): Float32Array {
  const n = route.length / 2
  const out = new Float32Array(route.length)
  for (let k = 0; k < n; k++) {
    out[k * 2] = route[(n - 1 - k) * 2]!
    out[k * 2 + 1] = route[(n - 1 - k) * 2 + 1]!
  }
  return out
}
