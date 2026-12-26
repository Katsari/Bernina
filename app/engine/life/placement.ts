import { Vector3 } from 'three'
import { hash01, type FoliageSite } from '../foliage/placement'
import { reachable } from '../animals/wild-placement'
import { WORLD } from '../geo'
import type { Stretch } from '../buildings/streets'
import type { TrackLine } from '../track/line'
import { lineTimetable, TrackFrame } from '../train/layout'
import { RAIL_KEEP_OUT, RailClearance } from './rails'

export const HIKER_PARTIES = 30
/** Paths and tracks outside this band carry no hikers, metres above sea level. */
const HIKE_LOW = 1100
const HIKE_HIGH = 2900
const HIKE_SHORTEST = 150
const PARTY_SPACING = 400
/** Hikers keep this much more than `RAIL_KEEP_OUT` from a track, in metres, since a party spreads a little. */
const HIKE_MARGIN = 0.5
const HIKE_SAMPLE = 1

export const GLIDER_SITES = [
  { station: 'Bernina Diavolezza', reach: 3500, count: 3 },
  { station: 'Alp Grüm', reach: 1800, count: 2 },
] as const

const BUSY_STATIONS = ['St. Moritz', 'Pontresina', 'Ospizio Bernina', 'Alp Grüm', 'Poschiavo', 'Tirano RhB']
const TRAILHEADS = ['St. Moritz', 'Pontresina', 'Ospizio Bernina', 'Alp Grüm']
/** A station building is the nearest footprint centre within this of the station node, in metres. */
const BUILDING_REACH = 60
/** Station people keep this much more than `RAIL_KEEP_OUT` from a track, in metres. */
export const PLATFORM_MARGIN = 0.4
/** How far out from the track and along it the platform spots are searched, in metres. */
const PLATFORM_DEPTH = 16
const PLATFORM_ALONG = 40
/** A pacing member of staff walks this far along the platform, in metres. */
export const STAFF_PACE = 4.2
/** People at a station keep this far apart, in metres. */
const STATION_SPACING = 1.6

export interface HikerParty {
  stretch: number
  /** The part of the stretch the party walks, in metres along it: clear of every track. */
  from: number
  to: number
  start: number
  direction: number
  speed: number
  size: number
}

export interface GliderSite {
  launch: { x: number; z: number; y: number }
  landing: { x: number; z: number; y: number }
  count: number
}

export interface StaffSpot {
  x: number
  z: number
  /** Unit direction of the pacing, along the track. */
  ax: number
  az: number
  yaw: number
  station: string
}

export interface WaitingHiker {
  x: number
  z: number
  yaw: number
  station: string
}

export interface StationSide {
  station: string
  /** +1 when the platform lies to the right of the track facing Tirano. */
  side: 1 | -1
  /** Whether a station building decided the side. */
  building: boolean
}

function elevation(site: FoliageSite, x: number, z: number): number {
  return site.field.sampleHeight(x, z) + WORLD.elevationOffset
}

export const HIKE_CLASSES = ['path', 'footway', 'track']

const clearances = new WeakMap<TrackLine, RailClearance>()

/** One per line: the loops come from the timetable, which is built once too. */
export function railClearance(line: TrackLine, half: number): RailClearance {
  let rails = clearances.get(line)
  if (!rails) {
    rails = new RailClearance(line, new TrackFrame(line, lineTimetable(line)), half)
    clearances.set(line, rails)
  }
  return rails
}

/** The longest stretch of path clear of every track, in metres along it. */
export function clearRange(stretch: Stretch, rails: RailClearance): { from: number; to: number } {
  const length = stretch.along[stretch.along.length - 1]!
  const point = { x: 0, z: 0, dx: 0, dz: 0 }
  let best = { from: 0, to: 0 }
  let from = -1
  const steps = Math.ceil(length / HIKE_SAMPLE)
  for (let k = 0; k <= steps; k++) {
    const s = Math.min(k * HIKE_SAMPLE, length)
    stretchPoint(stretch, s, point)
    const clear = rails.measure(point.x, point.z) >= RAIL_KEEP_OUT + HIKE_MARGIN
    if (clear && from < 0) from = s
    if ((!clear || k === steps) && from >= 0) {
      // Turn back a sample short of the first one too near.
      const to = clear ? s : Math.max(from, s - HIKE_SAMPLE)
      if (to - from > best.to - best.from) best = { from, to }
      from = -1
    }
  }
  return best
}

/**
 * Higher paths weigh three times as much, so most walkers are out on the alps.
 * A path that meets the railway is walked only up to the track and back, so
 * no one walks on a track bed or over a crossing.
 */
export function placeHikers(site: FoliageSite, stretches: Stretch[], classes: string[], parties = HIKER_PARTIES, line: TrackLine | null = null): HikerParty[] {
  const rails = line ? railClearance(line, site.field.half) : null
  const scored: { index: number; key: number; x: number; z: number; from: number; to: number }[] = []
  stretches.forEach((s, index) => {
    if (!HIKE_CLASSES.includes(classes[index]!)) return
    const length = s.along[s.along.length - 1]!
    if (length < HIKE_SHORTEST) return
    const mid = Math.floor(s.along.length / 2)
    const x = s.centre[mid * 2]!
    const z = s.centre[mid * 2 + 1]!
    if (!reachable(site, x, z, 50)) return
    const e = elevation(site, x, z)
    if (e < HIKE_LOW || e > HIKE_HIGH) return
    if (site.village && site.village.coverage(x, z) > 0.2) return
    const { from, to } = rails ? clearRange(s, rails) : { from: 0, to: length }
    if (to - from < HIKE_SHORTEST) return
    const weight = (e > 1700 ? 3 : 1) * Math.min(to - from, 1500)
    // Weighted order without replacement: a larger weight gives a smaller key.
    const key = -Math.log(Math.max(1e-9, hash01(index, 17, 761))) / weight
    scored.push({ index, key, x, z, from, to })
  })
  scored.sort((a, b) => a.key - b.key)
  const out: HikerParty[] = []
  const taken: { x: number; z: number }[] = []
  for (const s of scored) {
    if (out.length >= parties) break
    if (taken.some((t) => Math.hypot(t.x - s.x, t.z - s.z) < PARTY_SPACING)) continue
    taken.push(s)
    const h = hash01(s.index, 3, 762)
    out.push({
      stretch: s.index,
      from: s.from,
      to: s.to,
      start: hash01(s.index, 5, 763) * (s.to - s.from),
      direction: h < 0.5 ? 1 : -1,
      speed: 0.95 + hash01(s.index, 7, 764) * 0.4,
      size: 1 + Math.floor(hash01(s.index, 9, 765) * 2.6),
    })
  }
  return out
}

export function stretchPoint(stretch: Stretch, s: number, out: { x: number; z: number; dx: number; dz: number }): void {
  const along = stretch.along
  const n = along.length
  const t = Math.min(Math.max(s, 0), along[n - 1]!)
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (along[mid]! <= t) lo = mid
    else hi = mid
  }
  const span = along[hi]! - along[lo]! || 1
  const f = (t - along[lo]!) / span
  const c = stretch.centre
  out.dx = c[hi * 2]! - c[lo * 2]!
  out.dz = c[hi * 2 + 1]! - c[lo * 2 + 1]!
  const len = Math.hypot(out.dx, out.dz) || 1
  out.dx /= len
  out.dz /= len
  out.x = c[lo * 2]! + (c[hi * 2]! - c[lo * 2]!) * f
  out.z = c[lo * 2 + 1]! + (c[hi * 2 + 1]! - c[lo * 2 + 1]!) * f
}

export function placeGliders(site: FoliageSite, line: TrackLine): GliderSite[] {
  const out: GliderSite[] = []
  for (const g of GLIDER_SITES) {
    const station = line.stations.find((s) => s.name === g.station)
    if (!station) continue
    const [sx, , sz] = station.world
    let best = { x: sx, z: sz, y: -Infinity }
    for (let r = 100; r <= g.reach; r += 50) {
      for (let k = 0; k < 48; k++) {
        const a = (k / 48) * Math.PI * 2
        const x = sx + Math.cos(a) * r
        const z = sz + Math.sin(a) * r
        if (site.glacier.coverage(x, z) > 0.3) continue
        const y = site.field.sampleHeight(x, z)
        if (y > best.y) best = { x, z, y }
      }
    }
    out.push({ launch: best, landing: { x: sx, z: sz, y: site.field.sampleHeight(sx, sz) }, count: g.count })
  }
  return out
}

export interface StationPeople {
  staff: StaffSpot[]
  waiting: WaitingHiker[]
  sides: StationSide[]
}

/**
 * Staff and waiting hikers stand on the platform: the side of the track
 * with the station building, clear of the main track and of any passing
 * loop, facing the track. `centres` holds the building footprint centres,
 * x then z; without them the platform is the side away from the loop.
 */
export function placeStationPeople(site: FoliageSite, line: TrackLine, centres: Float32Array | null): StationPeople {
  const rails = railClearance(line, site.field.half)
  const out: StationPeople = { staff: [], waiting: [], sides: [] }
  const p = new Vector3()
  const t = new Vector3()
  const clear = RAIL_KEEP_OUT + PLATFORM_MARGIN
  const taken: { x: number; z: number }[] = []
  const free = (x: number, z: number) => {
    // Past a terminus the nearest track can be far off, so the spot must also stay near one.
    const d = rails.measure(x, z)
    return d >= clear && d <= PLATFORM_DEPTH && !site.building(x, z) && !site.lakes.contains(x, z, 1) && !taken.some((q) => Math.hypot(q.x - x, q.z - z) < STATION_SPACING)
  }

  for (const station of line.stations) {
    if (line.kindAt(station.chainage) !== 'open') continue
    line.pointAtChainage(station.chainage, p)
    line.tangentAtChainage(station.chainage, t)
    const len = Math.hypot(t.x, t.z) || 1
    const ax = t.x / len
    const az = t.z / len
    // Right of the track facing Tirano.
    const rx = -az
    const rz = ax
    let side: 1 | -1 = 1
    let along = 0
    let byBuilding = false
    let nearest = BUILDING_REACH
    for (let i = 0; centres && i < centres.length; i += 2) {
      const dx = centres[i]! - p.x
      const dz = centres[i + 1]! - p.z
      const d = Math.hypot(dx, dz)
      if (d >= nearest || rails.measure(centres[i]!, centres[i + 1]!) < clear) continue
      nearest = d
      side = dx * rx + dz * rz >= 0 ? 1 : -1
      along = dx * ax + dz * az
      byBuilding = true
    }
    if (!byBuilding) {
      rails.measure(p.x, p.z)
      side = rails.at.loop > 0 ? -1 : 1
    }
    out.sides.push({ station: station.name, side, building: byBuilding })
    const yaw = Math.atan2(-rx * side, -rz * side)

    /** The first spot outward from the track, nearest `ahead` metres along from the building, where every point of `shape` is free. */
    const spot = (ahead: number, shape: readonly (readonly [number, number])[]): { x: number; z: number } | null => {
      for (let d = 0; d <= PLATFORM_ALONG; d += 2) {
        for (const sign of d === 0 ? [1] : [1, -1]) {
          const a = along + ahead + d * sign
          for (let across = clear; across <= PLATFORM_DEPTH; across += 0.5) {
            const x = p.x + ax * a + rx * across * side
            const z = p.z + az * a + rz * across * side
            if (shape.every(([u, w]) => free(x + ax * u + rx * w * side, z + az * u + rz * w * side))) return { x, z }
          }
        }
      }
      return null
    }

    if (TRAILHEADS.includes(station.name)) {
      const group = [[0, 0.3, 0.3], [1.1, 1, -0.4], [2.2, 0.45, 0.15]] as const
      const at = spot(8, group.map(([u, w]) => [u, w] as const))
      if (at) {
        for (const [u, w, turn] of group) {
          const x = at.x + ax * u + rx * w * side
          const z = at.z + az * u + rz * w * side
          out.waiting.push({ x, z, yaw: yaw + turn, station: station.name })
          taken.push({ x, z })
        }
      }
    }
    const count = BUSY_STATIONS.includes(station.name) ? 2 : 1
    const pace: [number, number][] = []
    for (let u = 0; u <= STAFF_PACE; u += 0.7) pace.push([u, 0])
    pace.push([STAFF_PACE, 0])
    for (let k = 0; k < count; k++) {
      const at = spot(k === 0 ? -8 : 14, pace)
      if (!at) continue
      out.staff.push({ x: at.x, z: at.z, ax, az, yaw, station: station.name })
      for (const [u] of pace) taken.push({ x: at.x + ax * u, z: at.z + az * u })
    }
  }
  return out
}

export function placeStaff(site: FoliageSite, line: TrackLine, centres: Float32Array | null = null): StaffSpot[] {
  return placeStationPeople(site, line, centres).staff
}
