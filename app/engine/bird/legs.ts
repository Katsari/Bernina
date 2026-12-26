/**
 * The race legs of the first slice as data: each leg's safe line along the
 * valley and its pinned air (`legs.json`), turned into world points the
 * autopilot flies. Pure, no three.js scene, so it runs in Node.
 */
import { toWorld } from '../geo'
import type { LinePoint } from './autopilot'
import type { FlightWorld } from './flight'
import legData from './legs.json'

/** The air a leg is flown in, the same on every try. */
export interface LegAir {
  /** Unit direction the wind blows toward, world x and z, and its speed, m/s. */
  windToward: readonly [number, number]
  windSpeed: number
  /** Unit vector toward the sun, world space. */
  sun: readonly [number, number, number]
  /** The thermal clock at the drop, seconds; thermals rise and fade on it. */
  thermalTime: number
}

/** What a leg that can be raced adds: its start perch, finish gate and head start. */
export interface LegRaceData {
  /** Stable key for saves and ghosts. */
  id: string
  /** Chainage of the catenary mast whose pole top is the start perch, metres. */
  mastChainage: number
  /** World point the drop off the perch aims at. */
  dropX: number
  dropZ: number
  /** The finish gate round the finish station's stop: half length along the track and half width across, metres, and height over the rail. */
  gateHalfLength: number
  gateHalfWidth: number
  gateHeight: number
  /** Seconds after the race train's departure the eagle may drop. */
  headStart: number
}

/** A stretch of the par bot's line along the track: chainages from and to, metres, metres from the track's centre toward the masts (negative away from them), and metres over the rail. */
export interface TrackStretch {
  from: number
  to: number
  side: number
  above: number
}

/** One part of the par bot's line: a point, or a stretch along the track. */
export type RoutePart = LinePoint | TrackStretch

export interface Leg {
  /** Station names, as in `track.bin`. */
  from: string
  to: string
  air: LegAir
  /** The safe line, world metres, from the start to the finish station. */
  line: LinePoint[]
  /** The par bot's line, the fastest found: points and stretches along the track; the safe line when the leg has none. */
  route: RoutePart[]
  /** Null for a leg that cannot be raced yet. */
  race: LegRaceData | null
}

interface LegRecord {
  id?: string
  from: string
  to: string
  air: LegAir
  line: [number, number, number][]
  par?: ([number, number, number] | { track: [number, number]; side: number; above: number })[]
  start?: { mastChainage: number; dropToward: [number, number] }
  gate?: { halfLength: number; halfWidth: number; height: number }
  headStart?: number
}

function raceData(leg: LegRecord): LegRaceData | null {
  if (!leg.id || !leg.start || !leg.gate || leg.headStart === undefined) return null
  const drop = toWorld(leg.start.dropToward[0], leg.start.dropToward[1])
  return {
    id: leg.id,
    mastChainage: leg.start.mastChainage,
    dropX: drop.x,
    dropZ: drop.z,
    gateHalfLength: leg.gate.halfLength,
    gateHalfWidth: leg.gate.halfWidth,
    gateHeight: leg.gate.height,
    headStart: leg.headStart,
  }
}

function point([lat, lon, above]: [number, number, number]): LinePoint {
  const p = toWorld(lat, lon)
  return { x: p.x, z: p.z, above }
}

export const LEGS: readonly Leg[] = (legData as unknown as { legs: LegRecord[] }).legs.map((leg) => {
  const line = leg.line.map(point)
  return {
    from: leg.from,
    to: leg.to,
    air: leg.air,
    line,
    route: leg.par ? leg.par.map((part) => (Array.isArray(part) ? point(part) : { from: part.track[0], to: part.track[1], side: part.side, above: part.above })) : line,
    race: raceData(leg),
  }
})

/** Sets `world`'s wind, sun and thermal clock to `air`. */
export function pinAir(world: FlightWorld, air: LegAir): void {
  world.windDirection.x = air.windToward[0]
  world.windDirection.z = air.windToward[1]
  world.windSpeed = air.windSpeed
  world.sun.x = air.sun[0]
  world.sun.y = air.sun[1]
  world.sun.z = air.sun[2]
  world.time = air.thermalTime
}
