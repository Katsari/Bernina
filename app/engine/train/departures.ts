/**
 * When regional trains leave and reach places on the line, read straight
 * from the timetable. Pure, no three.js, so it runs in Node.
 *
 * Times are train clock seconds (`TrainFleet.time`), which never wrap.
 */
import { LIMIT_STEP, ROUND_TRIP, TURNAROUND, type ProfileStop, type Timetable } from './timetable'

export interface Departure {
  /** Index of the unit in `table.units`. */
  unit: number
  /** Train clock second the unit pulls out of the station. */
  time: number
}

function stopNamed(table: Timetable, station: string): ProfileStop | null {
  return table.stops.find((s) => s.name === station) ?? null
}

/** Seconds after a regional unit's shuttle phase at which it leaves `stop` running `direction`. */
function departOffset(table: Timetable, stop: ProfileStop, direction: 1 | -1): number {
  return direction > 0 ? stop.depart : table.runTime + TURNAROUND + (table.runTime - stop.arrive)
}

/**
 * The next regional unit that leaves `station` running `direction` (1
 * toward Tirano) strictly after train clock `after`. Express units are
 * left out, because their paths change with the season. Null when no
 * stop has that name or the timetable has no regional unit. A train
 * leaving a terminus counts as a departure only the way it runs out.
 */
export function nextDeparture(table: Timetable, station: string, direction: 1 | -1, after: number): Departure | null {
  const stop = stopNamed(table, station)
  if (!stop) return null
  const offset = departOffset(table, stop, direction)
  let best: Departure | null = null
  for (let unit = 0; unit < table.units.length; unit++) {
    const shuttle = table.units[unit]!.shuttle
    if (shuttle === null) continue
    const first = shuttle + offset
    const laps = Math.floor((after - first) / ROUND_TRIP) + 1
    const time = first + laps * ROUND_TRIP
    if (!best || time < best.time) best = { unit, time }
  }
  return best
}

/**
 * Seconds of the southbound profile at which a train passes `arc`, metres
 * from St. Moritz: the moment it first reaches it, so at a stop this is
 * the arrival. Clamped to the line's ends.
 */
export function southboundTimeAtArc(table: Timetable, arc: number): number {
  const runs = table.runs
  if (arc <= runs[0]!.from) return runs[0]!.start
  for (const run of runs) {
    if (arc > run.to) continue
    if (arc < run.from) return run.start
    const along = arc - run.from
    const i = Math.min(run.times.length - 2, Math.floor(along / LIMIT_STEP))
    const x0 = i * LIMIT_STEP
    const x1 = Math.min(run.to - run.from, x0 + LIMIT_STEP)
    const f = x1 > x0 ? Math.min(1, (along - x0) / (x1 - x0)) : 0
    return run.start + run.times[i]! + (run.times[i + 1]! - run.times[i]!) * f
  }
  const last = runs[runs.length - 1]!
  return last.start + last.duration
}

/**
 * Seconds from a regional train leaving `station` running `direction` to
 * its first reaching `arc`: negative when `arc` lies behind it. Null when
 * no stop has that name.
 */
export function secondsFromStop(table: Timetable, station: string, direction: 1 | -1, arc: number): number | null {
  const stop = stopNamed(table, station)
  if (!stop) return null
  const t = southboundTimeAtArc(table, arc)
  return direction > 0 ? t - stop.depart : stop.arrive - t
}

/** Seconds from a regional train leaving `from` to standing at `to`, running `direction`. Null when either stop is unknown. */
export function runBetween(table: Timetable, from: string, to: string, direction: 1 | -1): number | null {
  const a = stopNamed(table, from)
  const b = stopNamed(table, to)
  if (!a || !b) return null
  return direction > 0 ? b.arrive - a.depart : a.arrive - b.depart
}

/**
 * Train clock second a regional unit that left `from` at `departure`,
 * running `direction`, leaves `at` farther along: the same train after its
 * run and its stop there. Null when either stop is unknown.
 */
export function laterDeparture(table: Timetable, from: string, departure: number, at: string, direction: 1 | -1): number | null {
  const a = stopNamed(table, from)
  const b = stopNamed(table, at)
  if (!a || !b) return null
  return departure + (direction > 0 ? b.depart - a.depart : a.arrive - b.arrive)
}
