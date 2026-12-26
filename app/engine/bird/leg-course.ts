/**
 * A raced leg's course in the world: the start perch on its mast's pole
 * top, the finish gate round the finish station's stop, and the track
 * between them timed by the timetable. Pure, no three.js scene, so it is
 * tested in Node.
 *
 * Units: metres, seconds, radians (heading 0 faces +Z).
 */
import { Vector3 } from 'three'
import type { TrackLine } from '../track/line'
import { POLE } from '../track/masts'
import { runBetween, secondsFromStop } from '../train/departures'
import type { Timetable } from '../train/timetable'
import type { RaceCourse } from './leg-race'
import type { LinePoint } from './autopilot'
import type { Leg, RoutePart } from './legs'

/** Metres between the track samples the split reads. */
export const TRACK_SAMPLE = 10

/** The top of the pole of the catenary mast at `chainage`, as the track system draws it, world metres. */
export function mastTop(line: TrackLine, chainage: number): { x: number; y: number; z: number } {
  const p = line.pointAtChainage(chainage, new Vector3())
  const t = line.tangentAtChainage(chainage, new Vector3())
  const l = Math.hypot(t.x, t.z) || 1
  // The mast's +x side: right of the way the chainage grows.
  return { x: p.x + (t.z / l) * POLE.out, y: p.y + POLE.top, z: p.z - (t.x / l) * POLE.out }
}

/** Metres between the points a stretch along the track is drawn with. */
const STRETCH_STEP = 20

/** `route` as points the autopilot flies, its stretches along the track drawn every `STRETCH_STEP` metres on `line`, their height over the rail. */
export function routeLine(route: readonly RoutePart[], line: TrackLine): LinePoint[] {
  const out: LinePoint[] = []
  const p = new Vector3()
  const t = new Vector3()
  for (const part of route) {
    if (!('from' in part)) {
      out.push(part)
      continue
    }
    const n = Math.max(1, Math.round(Math.abs(part.to - part.from) / STRETCH_STEP))
    for (let i = 0; i <= n; i++) {
      const c = part.from + ((part.to - part.from) * i) / n
      line.pointAtChainage(c, p)
      line.tangentAtChainage(c, t)
      const l = Math.hypot(t.x, t.z) || 1
      // The masts stand right of the way the chainage grows, as `mastTop` places them.
      out.push({ x: p.x + (t.z / l) * part.side, z: p.z - (t.x / l) * part.side, above: part.above, y: p.y + part.above })
    }
  }
  return out
}

/** `leg`'s course on `line` under `table`, or null when the leg cannot be raced or a station is unknown. */
export function raceCourse(leg: Leg, line: TrackLine, table: Timetable): RaceCourse | null {
  const race = leg.race
  if (!race) return null
  const from = table.stops.find((s) => s.name === leg.from)
  const to = table.stops.find((s) => s.name === leg.to)
  const trainRun = runBetween(table, leg.from, leg.to, 1)
  if (!from || !to || trainRun === null) return null
  const perch = mastTop(line, race.mastChainage)
  const middle = line.pointAt(to.arc, new Vector3())
  const along = line.tangentAt(to.arc, new Vector3())
  const l = Math.hypot(along.x, along.z) || 1
  const end = to.arc + race.gateHalfLength
  const n = Math.ceil((end - from.arc) / TRACK_SAMPLE) + 1
  const trackX = new Float64Array(n)
  const trackZ = new Float64Array(n)
  const trackSeconds = new Float64Array(n)
  const p = new Vector3()
  for (let i = 0; i < n; i++) {
    const arc = Math.min(end, from.arc + i * TRACK_SAMPLE)
    line.pointAt(arc, p)
    trackX[i] = p.x
    trackZ[i] = p.z
    trackSeconds[i] = secondsFromStop(table, leg.from, 1, arc)!
  }
  return {
    id: race.id,
    from: leg.from,
    to: leg.to,
    headStart: race.headStart,
    trainRun,
    perch: { ...perch, heading: Math.atan2(race.dropX - perch.x, race.dropZ - perch.z) },
    gate: {
      x: middle.x,
      z: middle.z,
      ground: middle.y,
      alongX: along.x / l,
      alongZ: along.z / l,
      halfLength: race.gateHalfLength,
      halfWidth: race.gateHalfWidth,
      height: race.gateHeight,
    },
    trackX,
    trackZ,
    trackSeconds,
  }
}
