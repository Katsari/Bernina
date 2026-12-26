// The train clock runs at real speed. Every train runs one shared profile, mirrored for
// the run up, so a train meets trains the other way only at run times `LATTICE` apart;
// each meeting sits in a stop at a station with a passing loop.

/** Fastest a train runs, in metres per second: 60 km/h. */
export const LINE_SPEED = 60 / 3.6
export const ACCELERATION = 0.35
export const STOP_DWELL = 30
/** Shortest stop where two trains cross. Both trains stand in the station for all of it. */
export const CROSSING_DWELL = 90
export const HEADWAY = 3600
/** Run time between two meetings a train can have, in seconds: half the gap between trains the other way, halved again by the express paths. */
export const LATTICE = HEADWAY / 4
export const TURNAROUND = 360
/** A train's run end to end, in seconds: the rest of the regionals' 2 h 30 cycle half after the turn. */
export const RUN_TIME = HEADWAY * 2.5 - TURNAROUND
/** One unit's round trip: five units give the hourly regional service. */
export const ROUND_TRIP = 2 * (RUN_TIME + TURNAROUND)
export const DAY = 86400
/** First regional departure from St. Moritz after midnight; the express leaves half an hour later, at xx:29. */
const REGIONAL_PHASE = 59 * 60
export const SEARCH_FROM = 10 * 3600
export const BUFFER_GAP = 8
export const LOOP_SPACING = 4.5
export const LOOP_OVERRUN = 25
export const TURNOUT_LENGTH = 60
const PLATFORM_LINGER = 180
/** Range of the speed scale fitted to a stretch between crossings: the fraction of the curve limits a train runs at. */
const MIN_SCALE = 1
const MAX_SCALE = 2.5
export const LIMIT_STEP = 2
const STEP = LIMIT_STEP

/** The seasons the service knows. Autumn keeps the summer timetable, which runs until 25 October. */
export type ServiceSeason = 'summer' | 'autumn' | 'winter'

/**
 * Paths of the units that do not shuttle, by unit, in hours. The Bernina
 * Express in summer (2 May to 25 October): three paths each way; the rest
 * of the year one. xx:29 from St. Moritz, xx:59 from Tirano. The last entry
 * is the ABe 4/4 III heritage special, one round trip on summer days in
 * free express paths: its days and times are invented, as RhB runs it to
 * no fixed timetable.
 */
const EXPRESS: Record<'summer' | 'winter', { down: number[]; up: number[] }[]> = {
  summer: [
    { down: [8.5, 13.5], up: [11, 16] },
    { down: [9.5], up: [12] },
    { down: [10.5], up: [14] },
  ],
  winter: [{ down: [9.5], up: [14] }, { down: [], up: [] }, { down: [], up: [] }],
}

export interface TrainPosition {
  /** Metres of arc from St. Moritz. */
  middle: number
  /** +1 running toward Tirano, -1 toward St. Moritz. At a terminus it turns halfway through the stop. */
  direction: 1 | -1
  /** An Allegra alone never turns; a unit with coaches runs round them, so its Allegra always leads. */
  facing: 1 | -1
  speed: number
  stoppedAt: string
  active: boolean
}

export function newPosition(): TrainPosition {
  return { middle: 0, direction: 1, facing: 1, speed: 0, stoppedAt: '', active: true }
}

export interface StopPlace {
  name: string
  arc: number
}

export interface ProfileStop {
  name: string
  arc: number
  arrive: number
  depart: number
  crossing: boolean
}

interface Run {
  from: number
  to: number
  start: number
  duration: number
  times: Float64Array
}

export interface UnitPlan {
  length: number
  bothCabs: boolean
  /** Regional: the unit's first departure from St. Moritz, in seconds; it then shuttles for ever. */
  shuttle: number | null
  runs: { depart: number; direction: 1 | -1 }[]
  express: boolean
}

export interface Timetable {
  period: number
  runTime: number
  stops: ProfileStop[]
  runs: Run[]
  crossings: number[]
  crossingNames: string[]
  loopHalf: number
  trainLength: number
  lineLength: number
  first: number
  last: number
  scales: number[]
  /** Half the gap between a train's arrival at a terminus and the next departure the other way, in seconds. */
  offset: number
  units: UnitPlan[]
  season: ServiceSeason
}

export type SpeedLimits = Float32Array

function runTable(limits: SpeedLimits, from: number, to: number, scale: number, out: Float64Array | null): number {
  const length = to - from
  const n = Math.ceil(length / STEP)
  let t = 0
  if (out) out[0] = 0
  for (let i = 0; i < n; i++) {
    const x0 = i * STEP
    const x1 = Math.min(length, x0 + STEP)
    const mid = (x0 + x1) / 2
    const k = Math.min(limits.length - 1, Math.max(0, Math.round((from + mid) / STEP)))
    const v = Math.min(LINE_SPEED, limits[k]! * scale, Math.sqrt(2 * ACCELERATION * mid), Math.sqrt(2 * ACCELERATION * (length - mid)))
    t += (x1 - x0) / v
    if (out) out[i + 1] = t
  }
  return t
}

/** Dynamic programming on an estimate of each stretch's run time. Null if no choice fits. */
function chooseLoops(
  limits: SpeedLimits,
  all: { name: string; arc: number; loop: boolean }[],
  meetings: number[],
  first: number,
  last: number,
): number[] | null {
  const cumulative = new Float64Array(limits.length)
  for (let i = 1; i < limits.length; i++) cumulative[i] = cumulative[i - 1]! + STEP / Math.min(LINE_SPEED, limits[i]!)
  const at = (arc: number) => cumulative[Math.min(limits.length - 1, Math.max(0, Math.round(arc / STEP)))]!
  // Each stop costs its dwell and the time lost braking into it and pulling away.
  const stopLoss = LINE_SPEED / ACCELERATION
  const stopsBetween = (a: number, b: number) => all.filter((p) => !p.loop && p.arc > a + 1 && p.arc < b - 1).length
  const cost = (fromArc: number, toArc: number, fromTime: number, toTime: number, ends: number) => {
    const n = stopsBetween(fromArc, toArc)
    const budget = toTime - fromTime - n * STOP_DWELL - ends * (CROSSING_DWELL / 2)
    const need = at(toArc) - at(fromArc) + (n + 1) * stopLoss
    if (budget <= 0) return Infinity
    const scale = need / budget
    return scale > 2.2 || scale < 0.35 ? Infinity : Math.log(scale) ** 2
  }
  const loops = all.map((p, k) => (p.loop ? k : -1)).filter((k) => k >= 0)
  const m = meetings.length
  const best = Array.from({ length: m }, () => new Float64Array(loops.length).fill(Infinity))
  const from = Array.from({ length: m }, () => new Int32Array(loops.length).fill(-1))
  for (let i = 0; i < loops.length; i++) best[0]![i] = cost(first, all[loops[i]!]!.arc, 0, meetings[0]!, 1)
  for (let j = 1; j < m; j++) {
    for (let i = 0; i < loops.length; i++) {
      for (let h = 0; h < i; h++) {
        if (!Number.isFinite(best[j - 1]![h]!) || all[loops[h]!]!.arc > all[loops[i]!]!.arc - 1) continue
        const c = best[j - 1]![h]! + cost(all[loops[h]!]!.arc, all[loops[i]!]!.arc, meetings[j - 1]!, meetings[j]!, 2)
        if (c < best[j]![i]!) {
          best[j]![i] = c
          from[j]![i] = h
        }
      }
    }
  }
  let end = -1
  let endCost = Infinity
  for (let i = 0; i < loops.length; i++) {
    const c = best[m - 1]![i]! + cost(all[loops[i]!]!.arc, last, meetings[m - 1]!, RUN_TIME, 1)
    if (c < endCost) {
      endCost = c
      end = i
    }
  }
  if (end < 0 || !Number.isFinite(endCost)) return null
  const chosen = new Array<number>(m)
  for (let j = m - 1; j >= 0; j--) {
    chosen[j] = loops[end]!
    end = from[j]![end]!
  }
  return chosen
}

function fitProfile(
  limits: SpeedLimits,
  places: StopPlace[],
  loops: StopPlace[],
  first: number,
  last: number,
  offset: number,
): { stops: ProfileStop[]; runs: Run[]; scales: number[] } | null {
  const meetings: number[] = []
  for (let j = 1; LATTICE * j - offset < RUN_TIME; j++) meetings.push(LATTICE * j - offset)
  const all = [...places.map((p) => ({ ...p, loop: false })), ...loops.map((p) => ({ ...p, loop: true }))]
  all.sort((a, b) => a.arc - b.arc)
  const chosen = chooseLoops(limits, all, meetings, first, last)
  if (!chosen) return null
  const stops: ProfileStop[] = [{ name: 'St. Moritz', arc: first, arrive: 0, depart: 0, crossing: false }]
  all.forEach((p, k) => {
    const meeting = chosen.indexOf(k)
    if (!p.loop && meeting < 0) stops.push({ name: p.name, arc: p.arc, arrive: 0, depart: 0, crossing: false })
    if (meeting >= 0) stops.push({ name: p.name, arc: p.arc, arrive: meetings[meeting]!, depart: meetings[meeting]!, crossing: true })
  })
  stops.push({ name: 'Tirano', arc: last, arrive: RUN_TIME, depart: RUN_TIME, crossing: false })
  // A loop at a station is one stop, not two: the station's stop moves to the loop.
  for (let k = stops.length - 2; k > 0; k--) {
    const stop = stops[k]!
    if (stop.crossing || k === 0) continue
    if (stops.some((s) => s.crossing && s.name === stop.name && Math.abs(s.arc - stop.arc) < 400)) stops.splice(k, 1)
  }
  // Fix the time at every crossing's middle and at both ends, then fit a
  // speed scale to each stretch between two fixed times. Both trains must
  // stand in a crossing station from `CROSSING_DWELL / 2` before the
  // meeting to as long after it; a stretch that would crawl waits the rest
  // there instead.
  const fixed = stops.map((s, k) => (s.crossing || k === 0 || k === stops.length - 1 ? s.arrive : NaN))
  const runs: Run[] = []
  const scales: number[] = []
  let a = 0
  for (let b = 1; b < stops.length; b++) {
    if (Number.isNaN(fixed[b]!)) continue
    const half = (k: number) => (stops[k]!.crossing ? CROSSING_DWELL / 2 : 0)
    const dwell = (b - a - 1) * STOP_DWELL
    const budget = fixed[b]! - fixed[a]! - half(a) - half(b) - dwell
    const timeAt = (scale: number) => {
      let sum = 0
      for (let k = a; k < b; k++) sum += runTable(limits, stops[k]!.arc, stops[k + 1]!.arc, scale, null)
      return sum
    }
    let lo = MIN_SCALE
    let hi = MAX_SCALE
    if (timeAt(hi) > budget) return null
    let scale = MIN_SCALE
    if (timeAt(lo) > budget) {
      for (let i = 0; i < 40; i++) {
        const mid = Math.sqrt(lo * hi)
        if (timeAt(mid) > budget) lo = mid
        else hi = mid
      }
      scale = hi
    }
    scales.push(scale)
    const spare = budget - timeAt(scale)
    // The spare wait goes to a crossing end: before leaving `a` if the stretch ends at Tirano, else on arriving at `b`.
    const waitAtStart = b === stops.length - 1 ? spare : 0
    let clock = fixed[a]! + half(a) + waitAtStart
    stops[a]!.depart = clock
    for (let k = a; k < b; k++) {
      const from = stops[k]!.arc
      const to = stops[k + 1]!.arc
      const times = new Float64Array(Math.ceil((to - from) / STEP) + 1)
      const duration = runTable(limits, from, to, scale, times)
      runs.push({ from, to, start: clock, duration, times })
      clock += duration
      stops[k + 1]!.arrive = clock
      if (k + 1 < b) {
        clock += STOP_DWELL
        stops[k + 1]!.depart = clock
      }
    }
    stops[b]!.depart = fixed[b]! + half(b)
    a = b
  }
  stops[0]!.arrive = 0
  const end = stops[stops.length - 1]!
  end.arrive = end.depart = RUN_TIME
  return { stops, runs, scales }
}

function expressRuns(season: ServiceSeason, unit: number): { depart: number; direction: 1 | -1 }[] {
  const plan = EXPRESS[season === 'winter' ? 'winter' : 'summer'][unit]
  if (!plan) return []
  const runs = [
    ...plan.down.map((h) => ({ depart: h * 3600 - 60, direction: 1 as const })),
    ...plan.up.map((h) => ({ depart: h * 3600 - 60, direction: -1 as const })),
  ]
  return runs.sort((p, q) => p.depart - q.depart)
}

export interface UnitSpec {
  length: number
  bothCabs: boolean
  express: boolean
}

/** `units`: the regional units first (`ROUND_TRIP / HEADWAY` of them), then the express units. */
export function buildTimetable(
  lineLength: number,
  limits: SpeedLimits,
  places: StopPlace[],
  loops: StopPlace[],
  units: UnitSpec[],
  season: ServiceSeason = 'summer',
): Timetable {
  const trainLength = Math.max(...units.map((u) => u.length))
  const first = trainLength / 2 + BUFFER_GAP
  const last = lineLength - trainLength / 2 - BUFFER_GAP
  // The meeting at each terminus falls half a turnaround outside the line:
  // the arriving unit is in, turns, and is itself the next train out.
  const offset = TURNAROUND / 2
  const fit = fitProfile(limits, places, loops, first, last, offset)
  if (!fit) throw new Error('timetable: no loop pattern fits the run time')
  const regional = units.filter((u) => !u.express).length
  let express = 0
  const plans: UnitPlan[] = units.map((u) => {
    if (!u.express) {
      const index = units.indexOf(u)
      return { ...u, shuttle: REGIONAL_PHASE + index * HEADWAY, runs: [] }
    }
    return { ...u, shuttle: null, runs: expressRuns(season, express++) }
  })
  if (regional * HEADWAY !== ROUND_TRIP) throw new Error(`timetable: ${regional} regional units, the hourly pattern needs ${ROUND_TRIP / HEADWAY}`)
  const crossings = fit.stops.filter((s) => s.crossing)
  return {
    period: DAY,
    runTime: RUN_TIME,
    stops: fit.stops,
    runs: fit.runs,
    crossings: crossings.map((s) => s.arc),
    crossingNames: crossings.map((s) => s.name),
    loopHalf: trainLength / 2 + LOOP_OVERRUN,
    trainLength,
    lineLength,
    first,
    last,
    scales: fit.scales,
    offset,
    units: plans,
    season,
  }
}

export function setSeason(table: Timetable, season: ServiceSeason): void {
  if (table.season === season) return
  table.season = season
  let express = 0
  for (const unit of table.units) if (unit.express) unit.runs = expressRuns(season, express++)
}

function profileAt(table: Timetable, runTime: number, out: TrainPosition): void {
  const stops = table.stops
  const runs = table.runs
  const t = Math.min(Math.max(runTime, 0), table.runTime)
  let lo = 0
  let hi = runs.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (runs[mid]!.start <= t) lo = mid
    else hi = mid - 1
  }
  const run = runs[lo]!
  const local = t - run.start
  if (local < 0 || local >= run.duration) {
    const stop = local < 0 ? stops[lo]! : stops[lo + 1]!
    out.middle = stop.arc
    out.speed = 0
    out.stoppedAt = stop.name
    return
  }
  const times = run.times
  let a = 0
  let b = times.length - 1
  while (b - a > 1) {
    const m = (a + b) >> 1
    if (times[m]! <= local) a = m
    else b = m
  }
  const length = run.to - run.from
  const x0 = a * STEP
  const x1 = Math.min(length, b * STEP)
  const dt = times[b]! - times[a]!
  const f = dt > 0 ? (local - times[a]!) / dt : 0
  out.middle = run.from + x0 + (x1 - x0) * f
  out.speed = dt > 0 ? (x1 - x0) / dt : 0
  out.stoppedAt = ''
}

/** At a terminus a unit stands with its end at the buffer gap; the shift tapers out by the first stop. */
function ownMiddle(table: Timetable, length: number, middle: number): number {
  const spare = (table.trainLength - length) / 2
  if (spare <= 0) return middle
  const second = table.stops[1]!.arc
  const penultimate = table.stops[table.stops.length - 2]!.arc
  if (middle < second) return middle - spare * Math.max(0, (second - middle) / (second - table.first))
  if (middle > penultimate) return middle + spare * Math.max(0, (middle - penultimate) / (table.last - penultimate))
  return middle
}

function standAt(table: Timetable, unit: UnitPlan, atTirano: boolean, sinceArrival: number, stop: number, out: TrainPosition): void {
  out.middle = ownMiddle(table, unit.length, atTirano ? table.last : table.first)
  out.speed = 0
  out.stoppedAt = atTirano ? 'Tirano' : 'St. Moritz'
  const turned = sinceArrival >= stop / 2
  const arrivedDirection: 1 | -1 = atTirano ? 1 : -1
  out.direction = turned ? (-arrivedDirection as 1 | -1) : arrivedDirection
  // A unit with coaches runs round them while it stands, so the Allegra leads the way out.
  out.facing = unit.bothCabs ? 1 : out.direction
}

function onRun(table: Timetable, unit: UnitPlan, direction: 1 | -1, since: number, out: TrainPosition): void {
  profileAt(table, direction > 0 ? since : table.runTime - since, out)
  out.middle = ownMiddle(table, unit.length, out.middle)
  out.direction = direction
  out.facing = unit.bothCabs ? 1 : direction
}

/** `time` is any train clock value; the day wraps. */
export function trainAt(table: Timetable, index: number, time: number, out: TrainPosition): TrainPosition {
  const unit = table.units[index]!
  const run = table.runTime
  out.active = true
  if (unit.shuttle !== null) {
    let phase = (time - unit.shuttle) % ROUND_TRIP
    if (phase < 0) phase += ROUND_TRIP
    if (phase < run) onRun(table, unit, 1, phase, out)
    else if (phase < run + TURNAROUND) standAt(table, unit, true, phase - run, TURNAROUND, out)
    else if (phase < 2 * run + TURNAROUND) onRun(table, unit, -1, phase - run - TURNAROUND, out)
    else standAt(table, unit, false, phase - 2 * run - TURNAROUND, TURNAROUND, out)
    return out
  }
  let day = time % DAY
  if (day < 0) day += DAY
  const runs = unit.runs
  if (runs.length === 0) {
    out.active = false
    standAt(table, unit, false, 0, 1, out)
    return out
  }
  let k = -1
  for (let i = 0; i < runs.length; i++) if (runs[i]!.depart <= day) k = i
  const previous = k >= 0 ? runs[k]! : runs[runs.length - 1]!
  const since = k >= 0 ? day - previous.depart : day + DAY - previous.depart
  if (since < run) {
    onRun(table, unit, previous.direction, since, out)
    return out
  }
  const next = k + 1 < runs.length ? runs[k + 1]! : runs[0]!
  const until = k + 1 < runs.length ? next.depart - day : next.depart + DAY - day
  const atTirano = previous.direction > 0
  const sinceArrival = since - run
  const wait = sinceArrival + until
  const sameEnd = (next.direction > 0) !== atTirano
  if (sameEnd && wait <= TURNAROUND + 1) {
    standAt(table, unit, atTirano, sinceArrival, wait, out)
    return out
  }
  if (sinceArrival < PLATFORM_LINGER) {
    standAt(table, unit, atTirano, 0, Infinity, out)
    return out
  }
  if (until < PLATFORM_LINGER && sameEnd) {
    standAt(table, unit, atTirano, 1, 1, out)
    return out
  }
  out.active = false
  standAt(table, unit, !sameEnd ? !atTirano : atTirano, 0, Infinity, out)
  return out
}

/** Trains running toward Tirano always keep the main track. */
export function loopOffset(table: Timetable, arc: number): number {
  const k = nearestCrossing(table, arc)
  const d = Math.abs(arc - table.crossings[k]!)
  if (d <= table.loopHalf) return LOOP_SPACING
  if (d >= table.loopHalf + TURNOUT_LENGTH) return 0
  const f = 1 - (d - table.loopHalf) / TURNOUT_LENGTH
  return LOOP_SPACING * f * f * (3 - 2 * f)
}

export function nearestCrossing(table: Timetable, arc: number): number {
  const c = table.crossings
  let lo = 0
  let hi = c.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (c[mid]! <= arc) lo = mid
    else hi = mid
  }
  return Math.abs(arc - c[lo]!) <= Math.abs(arc - c[hi]!) ? lo : hi
}

/** Searched in 1 s steps, once at load. Without `direction` a train running toward Tirano is preferred; with it, only that direction counts. */
export function timeAtArc(table: Timetable, arc: number, direction?: 1 | -1): number {
  const wrongWay = direction === undefined ? 1 : 1e6
  const probe = newPosition()
  let best = SEARCH_FROM
  let bestD = Infinity
  for (let t = SEARCH_FROM; t < SEARCH_FROM + ROUND_TRIP; t += 1) {
    trainAt(table, 0, t, probe)
    const d = Math.abs(probe.middle - arc) + (probe.speed > 0 ? 0 : 1e6) + (probe.direction === (direction ?? 1) ? 0 : wrongWay)
    if (d < bestD) {
      bestD = d
      best = t
    }
  }
  return best
}
