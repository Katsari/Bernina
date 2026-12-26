import { Vector3 } from 'three'
import { toWorld } from '../geo'
import type { TrackLine } from '../track/line'
import {
  buildTimetable,
  LIMIT_STEP,
  LOOP_OVERRUN,
  TURNOUT_LENGTH,
  loopOffset,
  nearestCrossing,
  type ServiceSeason,
  type StopPlace,
  type Timetable,
  type UnitSpec,
} from './timetable'

export const CAR_MODELS = ['allegra-end', 'allegra-middle', 'coach', 'panorama', 'abe44'] as const
export type CarModel = (typeof CAR_MODELS)[number]

export const CAR_GAP = 0.6
/**
 * Where a bogie centre sits along a car, as a fraction of its length from
 * the front: the overhang past each bogie is a fifth of the car.
 */
const BOGIE_AT = 0.2

/**
 * Body length of each car, in metres. The Allegra ABe 8/12 is 49.5 m over
 * three cars (RhB, Wikipedia "RhB ABe 8/12"); the split between end and
 * middle cars is read off photos. The Bernina Express panorama coaches of
 * 2006 are 16.45 m over the couplers (German Wikipedia, "Panoramawagen");
 * the ABe 4/4 III is 16.886 m over couplers (German Wikipedia, "RhB ABe 4/4
 * III"), its body taken as that less the couplers' reach; the standard
 * coach length is an estimate.
 */
export const CAR_LENGTHS: Record<CarModel, number> = {
  'allegra-end': 17,
  'allegra-middle': 14.3,
  coach: 17.5,
  panorama: 16.45,
  abe44: 16.3,
}

/**
 * Along a powered car from its middle to the pantograph it runs with,
 * metres; negative is away from its cab, or toward the 2nd class end of the
 * ABe 4/4 III, whose cabs are at both ends.
 */
export const PANTOGRAPH_ALONG: Partial<Record<CarModel, number>> = {
  'allegra-end': -5.2,
  abe44: -4.4,
}

/** The ends of a car body with a cab: +1 the +z end, -1 the -z end. */
export const CAB_ENDS: Record<CarModel, readonly (1 | -1)[]> = {
  'allegra-end': [1],
  'allegra-middle': [],
  coach: [],
  panorama: [],
  abe44: [1, -1],
}

export interface CarLayout {
  model: number
  front: number
  rear: number
  length: number
  pantograph: boolean
  /** Along the car from its middle to the raised pantograph, metres, as `PANTOGRAPH_ALONG`; 0 without one. */
  pantographAt: number
  reversed: boolean
}

export type ConsistKind = 'allegra' | 'allegra-coach' | 'allegra-2-coaches' | 'bernina-express' | 'heritage-abe44'

export interface Consist {
  kind: ConsistKind
  cars: CarLayout[]
  length: number
  /** Cabs at both ends, so it reverses without running round. */
  bothCabs: boolean
  /** Runs on fixed paths a few times a day rather than the hourly regional shuttle. */
  express: boolean
}

interface Part {
  model: CarModel
  reversed?: boolean
  pantograph?: boolean
}

/** The second end car is turned round so its cab faces the other way. */
const ALLEGRA: Part[] = [
  { model: 'allegra-end', pantograph: true },
  { model: 'allegra-middle' },
  { model: 'allegra-end', pantograph: true, reversed: true },
]

/** The heritage special: ABe 4/4 III 56, the only one still running, alone at the head. */
const ABE44: Part[] = [{ model: 'abe44', pantograph: true }]

/** The motor cars at the head of each consist. */
const HEAD: Record<ConsistKind, Part[]> = {
  allegra: ALLEGRA,
  'allegra-coach': ALLEGRA,
  'allegra-2-coaches': ALLEGRA,
  'bernina-express': ALLEGRA,
  'heritage-abe44': ABE44,
}

/** The cars of each consist after its motor cars. The Bernina Express: one 1st and three 2nd class panorama coaches. */
const TRAILING: Record<ConsistKind, CarModel[]> = {
  allegra: [],
  'allegra-coach': ['coach'],
  'allegra-2-coaches': ['coach', 'coach'],
  'bernina-express': ['panorama', 'panorama', 'panorama', 'panorama'],
  'heritage-abe44': ['coach', 'coach'],
}

/** True when the part has a cab at the consist's end `side` (+1 front, -1 rear). */
function cabAt(part: Part, side: 1 | -1): boolean {
  return CAB_ENDS[part.model].includes((part.reversed ? -side : side) as 1 | -1)
}

function buildConsist(kind: ConsistKind): Consist {
  const parts: Part[] = [...HEAD[kind], ...TRAILING[kind].map((model) => ({ model }))]
  const length = parts.reduce((sum, p) => sum + CAR_LENGTHS[p.model], 0) + CAR_GAP * (parts.length - 1)
  const cars: CarLayout[] = []
  let front = length / 2
  for (const part of parts) {
    const car = CAR_LENGTHS[part.model]
    const centre = front - car / 2
    const bogie = (0.5 - BOGIE_AT) * car
    cars.push({
      model: CAR_MODELS.indexOf(part.model),
      front: centre + bogie,
      rear: centre - bogie,
      length: car,
      pantograph: part.pantograph === true,
      pantographAt: part.pantograph === true ? PANTOGRAPH_ALONG[part.model] ?? 0 : 0,
      reversed: part.reversed === true,
    })
    front = centre - car / 2 - CAR_GAP
  }
  return { kind, cars, length, bothCabs: cabAt(parts[0]!, 1) && cabAt(parts[parts.length - 1]!, -1), express: kind === 'bernina-express' || kind === 'heritage-abe44' }
}

export const CONSISTS: Record<ConsistKind, Consist> = {
  allegra: buildConsist('allegra'),
  'allegra-coach': buildConsist('allegra-coach'),
  'allegra-2-coaches': buildConsist('allegra-2-coaches'),
  'bernina-express': buildConsist('bernina-express'),
  'heritage-abe44': buildConsist('heritage-abe44'),
}

/** Unit 0 is a regional that runs all day, the one the first flight and the review shots follow. */
export const UNIT_CONSISTS: readonly ConsistKind[] = [
  'allegra',
  'allegra-coach',
  'allegra',
  'allegra-2-coaches',
  'allegra-coach',
  'bernina-express',
  'bernina-express',
  'heritage-abe44',
]
export const UNIT_COUNT = UNIT_CONSISTS.length
export const UNIT_CARS: readonly (readonly CarLayout[])[] = UNIT_CONSISTS.map((kind) => CONSISTS[kind].cars)
/** Most cars in any consist: the stride of per-car arrays. */
export const MAX_CARS = Math.max(...UNIT_CARS.map((cars) => cars.length))

/**
 * Places with a passing loop, from OpenStreetMap: stations where the line
 * has two or more through tracks, and the loops outside stations
 * (`railway=service_station`). Bernina Diavolezza gave up its loop to
 * Bernina Lagalb and Le Prese lost its own in 1975, so neither is here.
 */
const LOOP_STATIONS = [
  'Pontresina',
  'Morteratsch',
  'Bernina Suot',
  'Bernina Lagalb',
  'Ospizio Bernina',
  'Cavaglia',
  'Cadera',
  'Poschiavo',
  'Miralago',
] as const
const LOOP_PLACES: readonly { name: string; lat: number; lon: number }[] = [
  { name: 'Alp Nouva', lat: 46.4538275, lon: 9.9362399 },
  { name: 'Pradei', lat: 46.3208817, lon: 10.0560048 },
  { name: 'Le Prese Spinadascio', lat: 46.2987342, lon: 10.0742608 },
  { name: 'Campocologno', lat: 46.2337052, lon: 10.1416693 },
]

/**
 * Which side of the main track each loop lies on, by place: +1 is to the
 * right when facing Tirano. `npm run test:trains` prints the ground under
 * both sides; these are the sides nearer the track bed.
 */
export const LOOP_SIDES: Record<string, 1 | -1> = {
  Pontresina: 1,
  Morteratsch: 1,
  'Alp Nouva': 1,
  'Bernina Suot': -1,
  'Bernina Lagalb': -1,
  'Ospizio Bernina': 1,


  Cavaglia: 1,
  Cadera: -1,
  Pradei: 1,
  Poschiavo: 1,
  'Le Prese Spinadascio': 1,
  Miralago: 1,

  Campocologno: 1,
}

/** Sideways acceleration a train keeps to in curves, in metres per second squared: about 36 km/h round the Brusio spiral, the speed the first flight is timed to. */
const LATERAL = 2.2
/** Half the stretch over which a curve slows the train, in metres: a train is slow for its whole length. */
const LIMIT_WINDOW = 60

function speedLimits(line: TrackLine): Float32Array {
  const n = Math.ceil(line.length / LIMIT_STEP) + 1
  const raw = new Float32Array(n)
  const a = new Vector3()
  const b = new Vector3()
  const half = 15
  for (let i = 0; i < n; i++) {
    const s = i * LIMIT_STEP
    line.tangentAt(Math.max(0, s - half), a)
    line.tangentAt(Math.min(line.length, s + half), b)
    const dot = (a.x * b.x + a.z * b.z) / (Math.hypot(a.x, a.z) * Math.hypot(b.x, b.z) || 1)
    const angle = Math.acos(Math.min(1, Math.max(-1, dot)))
    const radius = angle > 1e-5 ? (2 * half) / angle : 1e6
    raw[i] = Math.sqrt(LATERAL * radius)
  }
  const out = new Float32Array(n)
  const w = Math.round(LIMIT_WINDOW / LIMIT_STEP)
  for (let i = 0; i < n; i++) {
    let v = Infinity
    for (let k = Math.max(0, i - w); k <= Math.min(n - 1, i + w); k++) v = Math.min(v, raw[k]!)
    out[i] = v
  }
  return out
}

function arcNear(line: TrackLine, x: number, z: number): number {
  let nearest = 0
  let best = Infinity
  for (let i = 0; i < line.chainages.length; i++) {
    const d = Math.hypot(line.points[i * 3]! - x, line.points[i * 3 + 2]! - z)
    if (d < best) {
      best = d
      nearest = i
    }
  }
  return arcOfChainage(line, line.chainages[nearest]!)
}

/**
 * Arc length at a chainage. Chainage is horizontal distance along the OSM
 * line (stations, tunnels); arc length is what the trains run on.
 */
export function arcOfChainage(line: TrackLine, chainage: number): number {
  const chainages = line.chainages
  const n = chainages.length
  let index = 0
  if (chainage >= chainages[n - 1]!) index = n - 1
  else if (chainage > chainages[0]!) {
    let lo = 0
    let hi = n - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (chainages[mid]! <= chainage) lo = mid
      else hi = mid
    }
    index = lo + (chainage - chainages[lo]!) / (chainages[hi]! - chainages[lo]!)
  }
  const lengths = line.curve.getLengths()
  const f = (index / (n - 1)) * (lengths.length - 1)
  const k = Math.min(Math.floor(f), lengths.length - 2)
  return lengths[k]! + (lengths[k + 1]! - lengths[k]!) * (f - k)
}

export function chainageOfArc(line: TrackLine, arc: number): number {
  const lengths = line.curve.getLengths()
  const last = lengths.length - 1
  let f = 0
  if (arc >= lengths[last]!) f = last
  else if (arc > 0) {
    let lo = 0
    let hi = last
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (lengths[mid]! <= arc) lo = mid
      else hi = mid
    }
    f = lo + (arc - lengths[lo]!) / (lengths[hi]! - lengths[lo]!)
  }
  const chainages = line.chainages
  const index = (f / last) * (chainages.length - 1)
  const i = Math.min(Math.floor(index), chainages.length - 2)
  return chainages[i]! + (chainages[i + 1]! - chainages[i]!) * (index - i)
}

export function stopPlaces(line: TrackLine): { places: StopPlace[]; loops: StopPlace[] } {
  const stations = line.stations.map((s) => ({ name: s.name, arc: arcOfChainage(line, s.chainage) })).sort((a, b) => a.arc - b.arc)
  const places = stations.slice(1, -1)
  const found: StopPlace[] = places.filter((p) => (LOOP_STATIONS as readonly string[]).includes(p.name))
  for (const place of LOOP_PLACES) {
    const at = toWorld(place.lat, place.lon)
    found.push({ name: place.name, arc: arcNear(line, at.x, at.z) })
  }
  const turn = turning(line)
  const longest = Math.max(...Object.values(CONSISTS).map((c) => c.length))
  const reach = longest / 2 + LOOP_OVERRUN + TURNOUT_LENGTH
  const loops = found.map((p) => ({ name: p.name, arc: straightest(turn, p.arc, reach) }))
  loops.sort((a, b) => a.arc - b.arc)
  return { places, loops }
}

const TURN_STEP = 5
/** A loop may stand this far along the line from its station's middle, in metres, to find straighter track. */
const LOOP_SHIFT = 160

function turning(line: TrackLine): Float32Array {
  const n = Math.floor(line.length / TURN_STEP) + 1
  const out = new Float32Array(n)
  const a = new Vector3()
  const b = new Vector3()
  for (let i = 0; i < n; i++) {
    const s = i * TURN_STEP
    line.tangentAt(Math.max(0, s - 10), a)
    line.tangentAt(Math.min(line.length, s + 10), b)
    const cross = (a.x * b.z - a.z * b.x) / (Math.hypot(a.x, a.z) * Math.hypot(b.x, b.z) || 1)
    out[i] = Math.asin(Math.max(-1, Math.min(1, cross))) / 20
  }
  return out
}

/** A loop beside a tight curve is shorter or longer than the main track, and would stretch the couplings. */
function straightest(turn: Float32Array, arc: number, reach: number): number {
  let best = arc
  let bestSharpest = Infinity
  for (let c = arc - LOOP_SHIFT; c <= arc + LOOP_SHIFT; c += 10) {
    let sharpest = 0
    for (let s = c - reach; s <= c + reach; s += TURN_STEP) {
      const i = Math.round(s / TURN_STEP)
      if (i < 0 || i >= turn.length) {
        sharpest = Infinity
        break
      }
      sharpest = Math.max(sharpest, Math.abs(turn[i]!))
    }
    // Ties go to the place nearer the station.
    if (sharpest < bestSharpest - 1e-4 || (Math.abs(sharpest - bestSharpest) <= 1e-4 && Math.abs(c - arc) < Math.abs(best - arc))) {
      bestSharpest = sharpest
      best = c
    }
  }
  return best
}

const tables = new WeakMap<TrackLine, Timetable>()

/** One per line, so a season change reaches the trains, the track bed and the cameras. */
export function lineTimetable(line: TrackLine, season: ServiceSeason = 'summer'): Timetable {
  const known = tables.get(line)
  if (known) return known
  const { places, loops } = stopPlaces(line)
  const units: UnitSpec[] = UNIT_CONSISTS.map((kind) => ({
    length: CONSISTS[kind].length,
    bothCabs: CONSISTS[kind].bothCabs,
    express: CONSISTS[kind].express,
  }))
  const table = buildTimetable(line.length, speedLimits(line), places, loops, units, season)
  tables.set(line, table)
  return table
}

export class TrackFrame {
  private readonly a = new Vector3()
  private readonly b = new Vector3()
  private readonly ahead = new Vector3()
  readonly sides: Int8Array

  constructor(
    readonly line: TrackLine,
    readonly table: Timetable,
  ) {
    this.sides = Int8Array.from(table.crossingNames, (name) => LOOP_SIDES[name] ?? 1)
  }

  /** Sideways offset at `arc` for a train running `direction`, in metres to the right facing Tirano. */
  lateral(arc: number, direction: number): number {
    if (direction > 0) return 0
    const offset = loopOffset(this.table, arc)
    return offset === 0 ? 0 : this.sides[nearestCrossing(this.table, arc)]! * offset
  }

  point(arc: number, direction: number, out: Vector3): Vector3 {
    const line = this.line
    line.pointAt(arc, out)
    const side = this.lateral(arc, direction)
    if (side !== 0) {
      line.pointAt(arc - 0.5, this.a)
      line.pointAt(arc + 0.5, this.b)
      const tx = this.b.x - this.a.x
      const tz = this.b.z - this.a.z
      const len = Math.hypot(tx, tz) || 1
      // Right of the direction of increasing arc, seen from above with y up.
      out.x += (-tz / len) * side
      out.z += (tx / len) * side
    }
    return out
  }

  tangent(arc: number, direction: number, out: Vector3): Vector3 {
    this.point(arc + 1, direction, this.ahead)
    this.point(arc - 1, direction, out)
    out.subVectors(this.ahead, out).normalize()
    if (direction < 0) out.negate()
    return out
  }
}

export function loopChainages(line: TrackLine): number[] {
  return lineTimetable(line).crossings.map((arc) => chainageOfArc(line, arc))
}
