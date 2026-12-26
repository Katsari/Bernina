/**
 * Race leg rules: phases from start perch to results, timer on the train
 * clock from drop, split against the race train, finish gate, and failure
 * checks. Pure, no three.js.
 *
 * Units: metres, seconds. Times are train clock seconds unless named
 * otherwise; race times are seconds since the drop, which comes the head
 * start after the race train's departure.
 */

export type RacePhase = 'off' | 'perch' | 'ready' | 'racing' | 'finished' | 'failed'

/** Why a race ended, or '' while it runs. */
export type RaceEnd = '' | 'gate' | 'landed' | 'early' | 'left'

/** What `LegRace.update` reports happened this step, or '' for nothing. */
export type RaceEvent = '' | 'drop' | 'finish' | 'fail' | 'leave'

export const LEG_RACE = {
  /** Metres outside the line from the start perch to the finish gate past which the race ends. */
  leaveReach: 1000,
  /** Metres the eagle may move from the start perch before the drop without it counting as a false start. */
  perchReach: 4,
  /** Metres from the finish platform within which landing on a roof, the station's own buildings, finishes the race. */
  roofReach: 60,
} as const

/** A box along the platform from the ground up. */
export interface FinishGate {
  /** Middle of the box on the ground, world metres. */
  x: number
  z: number
  ground: number
  /** Unit vector along the platform, world x and z. */
  alongX: number
  alongZ: number
  halfLength: number
  halfWidth: number
  /** Metres of the box over `ground`. */
  height: number
}

/** True when world point (x, y, z) is inside `gate`. */
export function inGate(gate: FinishGate, x: number, y: number, z: number): boolean {
  if (y < gate.ground || y > gate.ground + gate.height) return false
  const dx = x - gate.x
  const dz = z - gate.z
  const along = dx * gate.alongX + dz * gate.alongZ
  const across = -dx * gate.alongZ + dz * gate.alongX
  return Math.abs(along) <= gate.halfLength && Math.abs(across) <= gate.halfWidth
}

/** Metres from world (x, z) to `gate`'s platform: the line along the track through its middle, as long as the gate. */
export function fromPlatform(gate: FinishGate, x: number, z: number): number {
  const dx = x - gate.x
  const dz = z - gate.z
  const along = dx * gate.alongX + dz * gate.alongZ
  const across = -dx * gate.alongZ + dz * gate.alongX
  return Math.hypot(Math.max(0, Math.abs(along) - gate.halfLength), across)
}

/** Everything a leg's race needs, built once from the leg's data, the track and the timetable. */
export interface RaceCourse {
  /** Stable key for saves and ghosts, such as `lagalb-ospizio`. */
  id: string
  from: string
  to: string
  /** Seconds after the race train's departure the eagle may drop. */
  headStart: number
  /** Seconds from the race train's departure to its standing at the finish. */
  trainRun: number
  /** Where the eagle's feet go on the start perch, world metres, and the heading it drops along, radians (0 faces +Z). */
  perch: { x: number; y: number; z: number; heading: number }
  gate: FinishGate
  /** The track between the stations every few metres: world x and z, and seconds from the race train's departure to its reaching there. */
  trackX: Float64Array
  trackZ: Float64Array
  trackSeconds: Float64Array
}

/** What the race reads of the eagle each step. */
/** True when the flown eagle in `mode` counts as landed: standing, or flying an approach or an outlanding down to the ground. */
export function racerLanded(mode: string): boolean {
  return mode === 'ground' || mode === 'approach'
}

export interface RacerView {
  x: number
  y: number
  z: number
  /** True once the eagle stands on something or is landing on it; false in flight and taking off. */
  landed: boolean
  /** The spot it lands on or stands on, world metres, and whether that is a roof; null or absent when none is known. */
  spot?: { x: number; y: number; z: number; roof: boolean } | null
}

/**
 * True when landing on `spot` finishes the race: a spot inside the gate, or
 * a roof within `LEG_RACE.roofReach` of the platform. A landing is judged by
 * where it comes down, since it counts as landed from the start of its
 * approach.
 */
export function finishesOn(gate: FinishGate, spot: { x: number; y: number; z: number; roof: boolean }): boolean {
  if (inGate(gate, spot.x, spot.y + 0.5, spot.z)) return true
  return spot.roof && fromPlatform(gate, spot.x, spot.z) <= LEG_RACE.roofReach
}

function distanceToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax
  const dz = bz - az
  const l2 = dx * dx + dz * dz || 1
  const t = Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / l2))
  return Math.hypot(ax + dx * t - px, az + dz * t - pz)
}

/** Metres from world (x, z) to the line from `course`'s start perch to its finish gate. */
export function offCourse(course: RaceCourse, x: number, z: number): number {
  return distanceToSegment(x, z, course.perch.x, course.perch.z, course.gate.x, course.gate.z)
}

/**
 * Seconds from the race train's departure to its reaching the track
 * nearest world (x, z): the train's time at the eagle's place along the line.
 */
export function trainSecondsNear(course: RaceCourse, x: number, z: number): number {
  const tx = course.trackX
  const tz = course.trackZ
  let best = 0
  let bestD = Infinity
  for (let i = 0; i < tx.length; i++) {
    const d = (tx[i]! - x) ** 2 + (tz[i]! - z) ** 2
    if (d < bestD) {
      bestD = d
      best = i
    }
  }
  // Between the nearest sample and its nearer neighbour, by projection.
  const s = course.trackSeconds
  const j = best + 1 < tx.length && (best === 0 || (tx[best + 1]! - x) ** 2 + (tz[best + 1]! - z) ** 2 < (tx[best - 1]! - x) ** 2 + (tz[best - 1]! - z) ** 2) ? best + 1 : best - 1
  if (j < 0) return s[best]!
  const ax = tx[best]!
  const az = tz[best]!
  const dx = tx[j]! - ax
  const dz = tz[j]! - az
  const l2 = dx * dx + dz * dz
  if (l2 <= 0) return s[best]!
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2))
  return s[best]! + (s[j]! - s[best]!) * t
}

/**
 * The race state machine. `off` is free flight; `perch` the eagle stands
 * on a start perch with the race card up; `ready` the train clock has been
 * put at the end of the head start, the race train already out on the
 * line, and the eagle drops on the next step; `racing` it has dropped;
 * `finished` it entered the gate; `failed` it landed short or left the
 * perch early.
 */
export class LegRace {
  phase: RacePhase = 'off'
  course: RaceCourse | null = null
  /** Train clock second the race train leaves, and its unit; NaN and -1 before `ready`. */
  departure = NaN
  unit = -1
  /** Seconds since the drop, negative before it; frozen at the finish. */
  time = 0
  /** Race time at the gate, or NaN. */
  finishTime = NaN
  /** Seconds the eagle is ahead of the train at its place along the line: negative while behind. NaN outside a race. */
  split = NaN
  end: RaceEnd = ''

  /** Seconds since the race train's departure: the race time plus the head start. */
  get sinceDeparture(): number {
    return this.time + (this.course?.headStart ?? 0)
  }

  /** Seconds from the drop to the race train standing at the finish: what bronze must beat. */
  get trainFinish(): number {
    return this.course ? this.course.trainRun - this.course.headStart : NaN
  }

  /** True once the race train stands at the finish while the eagle has not reached it. */
  get trainArrived(): boolean {
    return this.course !== null && this.phase === 'racing' && this.time >= this.trainFinish
  }

  /** The eagle stands on `course`'s start perch: the race card shows. Only from free flight or a finished or failed race. */
  onPerch(course: RaceCourse): void {
    if (this.phase === 'off' || this.phase === 'finished' || this.phase === 'failed' || this.phase === 'perch') {
      this.reset()
      this.course = course
      this.phase = 'perch'
    }
  }

  /** Gets ready on the perch, or retries from any later phase: the race train is the regional unit `unit` leaving at `departure`. */
  ready(departure: number, unit: number): boolean {
    if (!this.course || this.phase === 'off') return false
    const course = this.course
    this.reset()
    this.course = course
    this.departure = departure
    this.unit = unit
    this.time = 0
    this.phase = 'ready'
    return true
  }

  /** Ends the race and goes back to free flight. */
  leave(): void {
    this.reset()
    this.phase = 'off'
  }

  /** Back to free flight when the eagle leaves the perch with the card up, without a race. */
  leftPerch(): void {
    if (this.phase === 'perch') this.leave()
  }

  /** Steps the race to train clock `clock` with the eagle at `racer`; returns what happened. */
  update(clock: number, racer: RacerView): RaceEvent {
    const course = this.course
    if (!course || this.phase === 'off' || this.phase === 'perch') return ''
    if (this.phase === 'finished' || this.phase === 'failed') return ''
    this.time = clock - this.departure - course.headStart
    this.split = trainSecondsNear(course, racer.x, racer.z) - this.sinceDeparture
    if (this.phase === 'ready') {
      const p = course.perch
      if (Math.hypot(racer.x - p.x, racer.z - p.z) > LEG_RACE.perchReach) return this.fail('early')
      if (this.time < 0) return ''
      this.phase = 'racing'
      return 'drop'
    }
    const onStation = racer.landed && racer.spot != null && finishesOn(course.gate, racer.spot)
    if (inGate(course.gate, racer.x, racer.y, racer.z) || onStation) {
      this.finishTime = this.time
      this.split = this.trainFinish - this.time
      this.end = 'gate'
      this.phase = 'finished'
      return 'finish'
    }
    if (racer.landed) return this.fail('landed')
    if (offCourse(course, racer.x, racer.z) > LEG_RACE.leaveReach) {
      this.leave()
      return 'leave'
    }
    return ''
  }

  private fail(end: RaceEnd): RaceEvent {
    this.end = end
    this.phase = 'failed'
    return 'fail'
  }

  private reset(): void {
    this.course = null
    this.departure = NaN
    this.unit = -1
    this.time = 0
    this.finishTime = NaN
    this.split = NaN
    this.end = ''
  }
}
