/**
 * The running trains without their meshes: the timetable clock, where every
 * unit and car is, and the horn and departure events. The train system
 * draws from it and the cameras ride on it (as a `TrainsView`). No three.js
 * beyond its math, so it runs in Node.
 */
import { Vector3 } from 'three'
import type { TrackLine } from '../track/line'
import { arcOfChainage, lineTimetable, MAX_CARS, TrackFrame, UNIT_CARS, UNIT_COUNT } from './layout'
import { newPosition, setSeason, timeAtArc, trainAt, type ServiceSeason, type Timetable, type TrainPosition } from './timetable'
import type { TrainsView } from './pose'
import type { LampFleet } from './tunnel-lamps'

const STATION_HORN_BEFORE = 150
const TUNNEL_HORN_BEFORE = 100
/** Seconds between two horns of one train. */
const HORN_GAP = 4
/** A move larger than this in one update is a jump, not a run, and fires no events, in metres. */
const JUMP = 50
const LOG_LENGTH = 200

export interface TrainEvent {
  /** Train clock, seconds. */
  time: number
  train: number
  kind: 'station' | 'tunnel' | 'depart'
  /** The station or tunnel, '' on a departure. */
  name: string
}

interface HornPoint {
  arc: number
  kind: 'station' | 'tunnel'
  name: string
}

function hornPoints(line: TrackLine): { down: HornPoint[]; up: HornPoint[] } {
  const down: HornPoint[] = []
  const up: HornPoint[] = []
  for (const station of line.stations) {
    const arc = arcOfChainage(line, station.chainage)
    down.push({ arc: arc - STATION_HORN_BEFORE, kind: 'station', name: station.name })
    up.push({ arc: arc + STATION_HORN_BEFORE, kind: 'station', name: station.name })
  }
  for (const tunnel of line.tunnels) {
    const name = tunnel.name || 'tunnel'
    down.push({ arc: arcOfChainage(line, tunnel.start) - TUNNEL_HORN_BEFORE, kind: 'tunnel', name })
    up.push({ arc: arcOfChainage(line, tunnel.end) + TUNNEL_HORN_BEFORE, kind: 'tunnel', name })
  }
  return { down, up }
}

export class TrainFleet implements TrainsView, LampFleet {
  readonly table: Timetable
  readonly frame: TrackFrame
  readonly positions: TrainPosition[] = Array.from({ length: UNIT_COUNT }, () => newPosition())
  readonly cars = UNIT_CARS
  /** Per car, `MAX_CARS` a train: the middle of the curve between its bogies, world metres. */
  readonly carCentres = new Float32Array(UNIT_COUNT * MAX_CARS * 3)
  /** Per car: the arc lengths of its front and rear bogies from St. Moritz, metres. */
  readonly bogieArcs = new Float64Array(UNIT_COUNT * MAX_CARS * 2)
  /** Per train: drawn this frame. The train system writes it. */
  readonly drawn: boolean[] = Array.from({ length: UNIT_COUNT }, () => false)
  /** Seconds on the timetable's clock. */
  time: number
  /** A held clock stands still, for pinned shots and the first flight. */
  holding = false
  readonly log: TrainEvent[] = []
  onEvent: ((event: TrainEvent) => void) | null = null
  private readonly horns: { down: HornPoint[]; up: HornPoint[] }
  private readonly lastHead = new Float64Array(UNIT_COUNT).fill(NaN)
  private readonly lastSpeed = new Float64Array(UNIT_COUNT)
  private readonly lastHorn = new Float64Array(UNIT_COUNT).fill(-Infinity)
  private readonly front = new Vector3()
  private readonly rear = new Vector3()

  constructor(readonly line: TrackLine, startTime: number) {
    this.table = lineTimetable(line)
    this.frame = new TrackFrame(line, this.table)
    this.time = startTime
    this.horns = hornPoints(line)
    this.advance(0)
  }

  setSeason(season: ServiceSeason): void {
    setSeason(this.table, season)
  }

  /** Jumps the clock; the next update fires no events for the jump. */
  setTime(seconds: number): void {
    this.time = seconds
    this.lastHead.fill(NaN)
  }

  /** Moves the clock on by `dt` seconds unless held, and places every car. */
  advance(dt: number): void {
    if (!this.holding) this.time += dt
    for (let t = 0; t < UNIT_COUNT; t++) {
      const pos = trainAt(this.table, t, this.time, this.positions[t]!)
      if (pos.active) this.events(t, pos)
      else this.lastHead[t] = NaN
      this.placeCars(t, pos)
    }
  }

  private placeCars(t: number, pos: TrainPosition): void {
    // Cars are laid out by the way the consist faces, and follow the track
    // the way it runs, which differs while a train runs toward St. Moritz.
    const f = pos.facing
    const cars = this.cars[t]!
    for (let c = 0; c < cars.length; c++) {
      const car = cars[c]!
      const k = t * MAX_CARS + c
      const frontArc = pos.middle + f * car.front
      const rearArc = pos.middle + f * car.rear
      this.bogieArcs[k * 2] = frontArc
      this.bogieArcs[k * 2 + 1] = rearArc
      this.frame.point(frontArc, pos.direction, this.front)
      this.frame.point(rearArc, pos.direction, this.rear)
      this.carCentres[k * 3] = (this.front.x + this.rear.x) / 2
      this.carCentres[k * 3 + 1] = (this.front.y + this.rear.y) / 2
      this.carCentres[k * 3 + 2] = (this.front.z + this.rear.z) / 2
    }
  }

  private events(t: number, pos: TrainPosition): void {
    const head = pos.middle + (pos.direction * this.table.units[t]!.length) / 2
    const last = this.lastHead[t]!
    this.lastHead[t] = head
    const wasStopped = this.lastSpeed[t] === 0
    this.lastSpeed[t] = pos.speed
    if (Number.isNaN(last) || Math.abs(head - last) > JUMP) return
    if (wasStopped && pos.speed > 0) {
      this.fire(t, 'depart', '')
      return
    }
    if (head === last) return
    const points = pos.direction > 0 ? this.horns.down : this.horns.up
    for (let k = 0; k < points.length; k++) {
      const p = points[k]!
      if ((last - p.arc) * (head - p.arc) <= 0 && last !== p.arc) this.fire(t, p.kind, p.name)
    }
  }

  private fire(t: number, kind: TrainEvent['kind'], name: string): void {
    if (this.time - this.lastHorn[t]! < HORN_GAP) return
    this.lastHorn[t] = this.time
    const event: TrainEvent = { time: this.time, train: t, kind, name }
    if (this.log.length > LOG_LENGTH) this.log.shift()
    this.log.push(event)
    this.onEvent?.(event)
  }

  /** The train clock at which the first unit passes `arc` running in `direction`. */
  static timeOnArc(line: TrackLine, arc: number, direction: 1 | -1): number {
    return timeAtArc(lineTimetable(line), arc, direction)
  }

  /** The train clock at which a train passes the track point nearest (x, z). */
  static timeNear(line: TrackLine, x: number, z: number): number {
    const points = line.points
    let nearest = 0
    let nearestD = Infinity
    for (let i = 0; i < line.chainages.length; i++) {
      const d = Math.hypot(points[i * 3]! - x, points[i * 3 + 2]! - z)
      if (d < nearestD) {
        nearestD = d
        nearest = i
      }
    }
    return timeAtArc(lineTimetable(line), arcOfChainage(line, line.chainages[nearest]!))
  }

  /**
   * The train clock that puts a train in view from `from` looking at `to`:
   * open track about 700 m away that crosses the view, else the track
   * nearest `to`. Load time only.
   */
  static timeInView(line: TrackLine, from: Vector3, to: Vector3, groundAt: (x: number, z: number) => number): number {
    const look = new Vector3().subVectors(to, from).normalize()
    const p = new Vector3()
    const ray = new Vector3()
    const tangent = new Vector3()
    let bestArc = -1
    let bestScore = Infinity
    for (let arc = 0; arc < line.length; arc += 20) {
      line.pointAt(arc, p)
      const chainage = line.chainages[Math.min(Math.round((arc / line.length) * (line.chainages.length - 1)), line.chainages.length - 1)]!
      if (line.kindAt(chainage) === 'tunnel') continue
      ray.subVectors(p, from)
      const d = ray.length()
      if (d < 300 || d > 1800 || ray.dot(look) / d < Math.cos((25 * Math.PI) / 180)) continue
      let clear = true
      // The last twentieth is left out: the sight line meets the ground at the train.
      for (let k = 1; k < 38 && clear; k++) {
        const f = k / 40
        const x = from.x + (p.x - from.x) * f
        const z = from.z + (p.z - from.z) * f
        if (from.y + (p.y + 3 - from.y) * f < groundAt(x, z) + 2) clear = false
      }
      if (!clear) continue
      // A train seen end-on from a kilometre is a line two pixels wide, so
      // track that crosses the view scores better than track that runs along it.
      line.pointAt(arc + 20, tangent)
      tangent.sub(p)
      const broadside = Math.abs(ray.x * tangent.z - ray.z * tangent.x) / (Math.hypot(ray.x, ray.z) * Math.hypot(tangent.x, tangent.z) || 1)
      const score = Math.abs(d - 700) / 700 + (1 - broadside) * 1.5
      if (score < bestScore) {
        bestScore = score
        bestArc = arc
      }
    }
    return bestArc >= 0 ? timeAtArc(lineTimetable(line), bestArc) : TrainFleet.timeNear(line, to.x, to.z)
  }
}
