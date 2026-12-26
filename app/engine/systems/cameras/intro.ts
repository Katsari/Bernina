// A pure function of the intro clock (the train clock since the start), so a held
// clock holds the picture and a slow frame never lets the camera drift from the train.
import { Vector3 } from 'three'
import type { TrackFrame } from '../../train/layout'
import { newPosition, ROUND_TRIP, SEARCH_FROM, trainAt, type Timetable, type TrainPosition } from '../../train/timetable'
import type { Ground } from './chase'

export const INTRO_SECONDS = 28
/** On the stone viaduct at the top of the loop, read off the OSM line: it spans arc 54,900 to 54,990. */
export const INTRO_START_ARC = 54_933
/** Over the world camera's 2 m near plane, with room for masts and walls. */
export const INTRO_CLEAR = 10
const PROFILE_STEP = 0.1
const FLOOR_WINDOW = 9
/**
 * How fast a rise's lift falls away with time from it, in metres per second
 * squared: the camera climbs and sinks on parabolas, never faster than
 * 2 * 1.5 * 9 = 27 m/s.
 */
const FLOOR_FALLOFF = 1.5
/** The profile is blurred over this many seconds either side of each sample, as a Gaussian with a third of it as sigma. */
const PROFILE_BLUR = 1.5
const SOFT_FLOOR = 6

// Keyframes: seconds, compass angle from the train's start angle (degrees), distance
// from the loop centre, height over the middle car's rails, and look-ahead along the
// train (metres). The loop's radius is about 52 m.
const KEYS: readonly (readonly [number, number, number, number, number])[] = [
  [0, 70, 190, 40, 0],
  [6, 85, 145, 28, 4],
  [12, 125, 105, 17, 4],
  [17, 180, 88, 13, 2],
  [22, 188, 112, 24, 40],
  [28, 172, 150, 42, 62],
]

const DEG = Math.PI / 180

/** Zero tangents at both ends, so the path starts and ends at rest. */
function channel(t: number, c: number): number {
  const n = KEYS.length
  if (t <= KEYS[0]![0]) return KEYS[0]![c + 1]!
  if (t >= KEYS[n - 1]![0]) return KEYS[n - 1]![c + 1]!
  let i = 0
  while (t > KEYS[i + 1]![0]) i++
  const t0 = KEYS[i]![0]
  const t1 = KEYS[i + 1]![0]
  const h = t1 - t0
  const p0 = KEYS[i]![c + 1]!
  const p1 = KEYS[i + 1]![c + 1]!
  const slope = (k: number) =>
    k === 0 || k === n - 1 ? 0 : (KEYS[k + 1]![c + 1]! - KEYS[k - 1]![c + 1]!) / (KEYS[k + 1]![0] - KEYS[k - 1]![0])
  const m0 = slope(i) * h
  const m1 = slope(i + 1) * h
  const u = (t - t0) / h
  const u2 = u * u
  const u3 = u2 * u
  return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * m1
}

function softMax(a: number, b: number): number {
  const d = a - b
  return 0.5 * (a + b + Math.sqrt(d * d + SOFT_FLOOR * SOFT_FLOOR))
}

export interface IntroPose {
  position: Vector3
  target: Vector3
}

export class IntroPath {
  readonly startTime: number
  /** +1 when the train turns clockwise seen from above (compass angle rising), else -1. */
  readonly turn: number
  readonly startAngle: number
  private readonly position: TrainPosition = newPosition()
  private readonly probe = new Vector3()
  private readonly rail = new Vector3()
  private readonly profile = new Float32Array(Math.round(INTRO_SECONDS / PROFILE_STEP) + 1)
  private readonly scratch = new Float32Array(Math.round(INTRO_SECONDS / PROFILE_STEP) + 1)
  private profiled = false

  constructor(
    private readonly frame: TrackFrame,
    private readonly table: Timetable,
    private readonly ground: Ground,
    private readonly centre: { x: number; z: number },
  ) {
    this.startTime = IntroPath.findStart(table)
    const a = frame.point(INTRO_START_ARC, 1, new Vector3())
    const b = frame.point(INTRO_START_ARC + 20, 1, new Vector3())
    this.startAngle = this.angleOf(a)
    const turned = this.angleOf(b) - this.startAngle
    this.turn = Math.sin(turned) >= 0 ? 1 : -1
  }

  /** Radians, 0 north and rising clockwise. */
  angleOf(p: { x: number; z: number }): number {
    return Math.atan2(p.x - this.centre.x, -(p.z - this.centre.z))
  }

  private static findStart(table: Timetable): number {
    const probe: TrainPosition = newPosition()
    let best = SEARCH_FROM
    let bestD = Infinity
    for (let t = SEARCH_FROM; t < SEARCH_FROM + ROUND_TRIP; t += 0.25) {
      trainAt(table, 0, t, probe)
      if (probe.direction < 0 || probe.speed <= 0) continue
      const d = Math.abs(probe.middle - INTRO_START_ARC)
      if (d < bestD) {
        bestD = d
        best = t
      }
    }
    return best
  }

  middleAt(t: number): number {
    return trainAt(this.table, 0, this.startTime + t, this.position).middle
  }

  /** y is the wanted height before the floor. */
  private place(t: number, out: Vector3): Vector3 {
    const a = this.startAngle + this.turn * channel(t, 0) * DEG
    const radius = channel(t, 1)
    this.frame.point(this.middleAt(t), 1, this.rail)
    return out.set(this.centre.x + radius * Math.sin(a), this.rail.y + channel(t, 2), this.centre.z - radius * Math.cos(a))
  }

  pose(t: number, out: IntroPose): IntroPose {
    const time = Math.max(0, Math.min(INTRO_SECONDS, t))
    this.place(time, out.position)
    const floor = this.profileAt(time)
    out.position.y = softMax(out.position.y, floor)
    // Looks at the train a little ahead of its middle, and up at its roofs.
    this.frame.point(this.middleAt(time) + channel(time, 3), 1, out.target)
    out.target.y += 2.5
    return out
  }

  /** Call once the ground there has streamed in. About 0.2 ms. */
  refreshFloor(): void {
    const raw = this.scratch
    const out = this.profile
    const n = raw.length
    for (let j = 0; j < n; j++) raw[j] = this.floorUnder(j * PROFILE_STEP)
    const reach = Math.round(FLOOR_WINDOW / PROFILE_STEP)
    for (let j = 0; j < n; j++) {
      let top = -Infinity
      for (let i = Math.max(0, j - reach); i <= Math.min(n - 1, j + reach); i++) {
        const dt = (i - j) * PROFILE_STEP
        const f = raw[i]! - FLOOR_FALLOFF * dt * dt
        if (f > top) top = f
      }
      out[j] = top
    }
    const radius = Math.round(PROFILE_BLUR / PROFILE_STEP)
    const sigma = radius / 3
    for (let j = 0; j < n; j++) raw[j] = out[j]!
    for (let j = 0; j < n; j++) {
      let sum = 0
      let weight = 0
      for (let i = -radius; i <= radius; i++) {
        const w = Math.exp((-i * i) / (2 * sigma * sigma))
        sum += raw[Math.max(0, Math.min(n - 1, j + i))]! * w
        weight += w
      }
      out[j] = sum / weight
    }
    this.profiled = true
  }

  private profileAt(t: number): number {
    if (!this.profiled) this.refreshFloor()
    const p = this.profile
    const last = p.length - 1
    const f = Math.max(0, Math.min(last, t / PROFILE_STEP))
    const i = Math.min(last - 1, Math.floor(f))
    const u = f - i
    const p0 = p[Math.max(0, i - 1)]!
    const p1 = p[i]!
    const p2 = p[i + 1]!
    const p3 = p[Math.min(last, i + 2)]!
    return p1 + 0.5 * u * (p2 - p0 + u * (2 * p0 - 5 * p1 + 4 * p2 - p3 + u * (3 * (p1 - p2) + p3 - p0)))
  }

  private floorUnder(at: number): number {
    this.place(Math.max(0, Math.min(INTRO_SECONDS, at)), this.probe)
    return this.ground.floor(this.probe.x, this.probe.z, INTRO_CLEAR)
  }
}
