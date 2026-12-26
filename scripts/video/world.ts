/**
 * The world in Node, for planning shots: heights, the track, stations and
 * the train clock, read from the same files and code the page uses.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Vector3 } from 'three'
import { toWorld, WORLD } from '../../app/engine/geo'
import { arcOfChainage, lineTimetable } from '../../app/engine/train/layout'
import { newPosition, trainAt, type Timetable } from '../../app/engine/train/timetable'
import type { TrackLine } from '../../app/engine/track/line'
import { loadWorldData } from '../../app/engine/world-data'

export const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')

declare global {
  // The engine modules declare debug hooks on `window`; nothing here installs them.
  var window: Window
}

export interface World {
  line: TrackLine
  table: Timetable
  /** Terrain height at (x, z), in world Y. */
  ground(x: number, z: number): number
  /** World point of a latitude, longitude and height above sea level. */
  at(lat: number, lon: number, elevation?: number): Vector3
  /** World point of a latitude and longitude, `above` metres over the ground. */
  over(lat: number, lon: number, above: number): Vector3
  station(name: string): Vector3
  /** Arc length of a station's middle, in metres from St. Moritz. */
  stopArc(name: string): number
  /**
   * The train clock at which `unit` has its middle at `arc`, running in
   * `direction` (+1 toward Tirano), searched from `from` seconds over one day.
   */
  timeAtArc(unit: number, arc: number, direction: 1 | -1, from?: number): number
  /** Where a unit's middle is on the line at a train clock time. */
  unitAt(unit: number, time: number): { arc: number; point: Vector3; direction: number; active: boolean }
  /** Arc length of the track point nearest (x, z). */
  arcNear(x: number, z: number): number
  /** The track's centre line at an arc length, in world metres. */
  trackAt(arc: number): Vector3
  elevationOffset: number
}

export async function loadWorld(): Promise<World> {
  const fetchBytes = async (path: string) => {
    const buffer = readFileSync(join(ROOT, 'public', path))
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
  }
  const data = await loadWorldData(fetchBytes)
  const line = data.line
  const table = lineTimetable(line)
  const ground = (x: number, z: number) => data.field.sampleHeight(x, z)
  const scratch = newPosition()
  const unitAt = (unit: number, time: number) => {
    trainAt(table, unit, time, scratch)
    return { arc: scratch.middle, point: line.pointAt(scratch.middle, new Vector3()), direction: scratch.direction, active: scratch.active }
  }
  return {
    line,
    table,
    ground,
    at(lat, lon, elevation = 0) {
      const p = toWorld(lat, lon)
      return new Vector3(p.x, elevation - WORLD.elevationOffset, p.z)
    },
    over(lat, lon, above) {
      const p = toWorld(lat, lon)
      return new Vector3(p.x, ground(p.x, p.z) + above, p.z)
    },
    station(name) {
      const s = line.stations.find((station) => station.name === name)
      if (!s) throw new Error(`no station ${name}`)
      return new Vector3(s.world[0], s.world[1], s.world[2])
    },
    stopArc(name) {
      const s = table.stops.find((stop) => stop.name === name)
      if (!s) throw new Error(`no stop ${name}`)
      return s.arc
    },
    timeAtArc(unit, arc, direction, from = 0) {
      let best = NaN
      let bestD = Infinity
      for (let t = from; t < from + 86400; t += 2) {
        trainAt(table, unit, t, scratch)
        if (!scratch.active || scratch.direction !== direction || scratch.speed <= 0) continue
        const d = Math.abs(scratch.middle - arc)
        if (d < bestD) {
          bestD = d
          best = t
        }
      }
      if (bestD > 40) throw new Error(`unit ${unit} never runs past arc ${arc} in direction ${direction}`)
      return best
    },
    unitAt,
    arcNear(x, z) {
      let best = 0
      let bestD = Infinity
      for (let i = 0; i < line.chainages.length; i++) {
        const d = Math.hypot(line.points[i * 3]! - x, line.points[i * 3 + 2]! - z)
        if (d < bestD) {
          bestD = d
          best = i
        }
      }
      return arcOfChainage(line, line.chainages[best]!)
    },
    trackAt: (arc) => line.pointAt(arc, new Vector3()),
    elevationOffset: WORLD.elevationOffset,
  }
}
