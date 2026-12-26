/**
 * The cable car lines planned on the ground and their cabins on the line
 * clock, with no GPU: where each cabin is, how it moves and how its body
 * hangs. Each cabin hangs from its carriage on a damped pendulum driven by
 * the carriage's acceleration and jolted over each pylon saddle; the
 * carriage tilts with the rope.
 */
import { Matrix4, type Vector3 } from 'three'
import {
  CABIN_SIDE,
  CABLE_LINES,
  cabinAt,
  planLine,
  ROPE_TO_CABIN_FLOOR,
  ropeSlope,
  ropeY,
  uAtArc,
  type CabinState,
  type CableLineData,
  type LinePlan,
} from './layout'
import { stationBoxes, type StationBox } from './stations'

/** Gravity, in m/s squared, and the pendulum from carriage pivot to the cabin's centre, in metres. */
const GRAVITY = 9.81
const PENDULUM = 6.3
/** Share of the swing speed lost per second. */
const SWING_DAMPING = 0.35
/** Swing rate a carriage rolling over a pylon saddle at 10 m/s gives its cabin, rad/s. */
const SADDLE_JOLT = 0.045

interface Cabin {
  line: number
  which: 0 | 1
  /** Radians about the across-line axis, and its rate. */
  swing: number
  swingRate: number
  lastU: number
}

export class CableFleet {
  plans: LinePlan[] = []
  stations: StationBox[] = []
  /** Two per cabin: the hanging body at `2 i`, the carriage at `2 i + 1`; rewritten in place. */
  readonly matrices: Matrix4[]
  private readonly cabins: Cabin[] = []
  private readonly state: CabinState = { arc: 0, speed: 0, accel: 0 }
  private readonly body = new Matrix4()
  private clock: number
  /** Line clock seconds every cabin is held at, for review shots; null runs the clock. */
  hold: number | null

  constructor(
    ground: (x: number, z: number) => number,
    hold: number | null = null,
    readonly lines: readonly CableLineData[] = CABLE_LINES,
  ) {
    this.hold = hold
    this.clock = hold ?? 0
    this.replan(ground)
    lines.forEach((_, line) => {
      for (const which of [0, 1] as const) this.cabins.push({ line, which, swing: 0, swingRate: 0, lastU: NaN })
    })
    this.matrices = Array.from({ length: this.cabins.length * 2 }, () => new Matrix4())
    this.place(0)
  }

  /** Plans every line again on `ground`, as its drawn heights change. */
  replan(ground: (x: number, z: number) => number): void {
    this.plans = this.lines.map((line) => planLine(line, ground))
    this.stations = stationBoxes(this.plans, ground)
    for (const c of this.cabins) c.lastU = NaN
  }

  get cabinCount(): number {
    return this.cabins.length
  }

  get time(): number {
    return this.clock
  }

  /** Sets the line clock and places every cabin there at once. */
  set time(seconds: number) {
    this.clock = seconds
    this.place(0)
  }

  /** Runs the clock on by `dt` seconds (unless held) and swings the cabins. */
  advance(dt: number): void {
    if (this.hold === null) this.clock += dt
    this.place(this.hold === null ? dt : 0)
  }

  /** Cabins moving along their rope now. */
  get moving(): number {
    let n = 0
    for (const c of this.cabins) if (cabinAt(this.plans[c.line]!, this.clock, c.which, this.state).speed !== 0) n++
    return n
  }

  cabinPlan(index: number): LinePlan {
    return this.plans[this.cabins[index]!.line]!
  }

  /** The side of the line the cabin runs on, -1 left or 1 right looking toward the top; its door faces that way. */
  cabinSide(index: number): -1 | 1 {
    return CABIN_SIDE[this.cabins[index]!.which]
  }

  /** Radians the body hangs out of plumb along the line. */
  cabinSwing(index: number): number {
    return this.cabins[index]!.swing
  }

  /** Arc along the rope from the valley station, metres, and speed and acceleration toward the top, m/s and m/s squared. */
  cabinMotion(index: number, out: CabinState): CabinState {
    const c = this.cabins[index]!
    return cabinAt(this.plans[c.line]!, this.clock, c.which, out)
  }

  /** Where the cabin's carriage runs on its track rope now, world metres. */
  cabinPoint(index: number, out: Vector3): Vector3 {
    const c = this.cabins[index]!
    const plan = this.plans[c.line]!
    cabinAt(plan, this.clock, c.which, this.state)
    const u = uAtArc(plan, this.state.arc)
    const b = (CABIN_SIDE[c.which] * plan.spec.trackGap) / 2
    const p0 = plan.supports[0]!
    return out.set(p0.x + plan.dirX * u + plan.rightX * b, ropeY(plan, u), p0.z + plan.dirZ * u + plan.rightZ * b)
  }

  /**
   * The hanging body of cabin `index` as last placed: origin on its track
   * rope, +x toward the top station, +y up, +z right of the line, swing included.
   */
  cabinMatrix(index: number, out: Matrix4): Matrix4 {
    return out.copy(this.matrices[index * 2]!)
  }

  /** The middle of the cabin's body, world metres, as last placed. */
  cabinMiddle(index: number, out: Vector3): Vector3 {
    const height = this.cabinPlan(index).spec.cabin.height
    return out.set(0, -ROPE_TO_CABIN_FLOOR + height / 2, 0).applyMatrix4(this.matrices[index * 2]!)
  }

  /** The cabin whose body middle is nearest `p`, and that distance in metres, into `out`. */
  nearestCabin(p: Vector3, out: { index: number; distance: number }): { index: number; distance: number } {
    out.index = -1
    out.distance = Infinity
    const e = this.body.elements
    for (let i = 0; i < this.cabins.length; i++) {
      this.body.copy(this.matrices[i * 2]!)
      const drop = -ROPE_TO_CABIN_FLOOR + this.cabinPlan(i).spec.cabin.height / 2
      const d = Math.hypot(e[12]! + e[4]! * drop - p.x, e[13]! + e[5]! * drop - p.y, e[14]! + e[6]! * drop - p.z)
      if (d < out.distance) {
        out.distance = d
        out.index = i
      }
    }
    return out
  }

  private place(dt: number): void {
    this.cabins.forEach((c, index) => {
      const plan = this.plans[c.line]!
      const s = cabinAt(plan, this.clock, c.which, this.state)
      const u = uAtArc(plan, s.arc)
      if (dt > 0) {
        // Rolling over a saddle the rope bends, and the cabin swings back a little.
        if (!Number.isNaN(c.lastU)) {
          for (const support of plan.supports) {
            if ((c.lastU - support.u) * (u - support.u) < 0) c.swingRate -= Math.sign(u - c.lastU) * SADDLE_JOLT * (Math.abs(s.speed) / 10)
          }
        }
        // A pendulum driven by the carriage's acceleration along the rope,
        // stepped in small pieces so a long frame stays stable.
        const steps = Math.ceil(dt / 0.02)
        const h = dt / steps
        for (let k = 0; k < steps; k++) {
          const acc = -(GRAVITY / PENDULUM) * Math.sin(c.swing) - (s.accel / PENDULUM) * Math.cos(c.swing)
          c.swingRate = (c.swingRate + acc * h) * (1 - SWING_DAMPING * h)
          c.swing += c.swingRate * h
        }
      }
      c.lastU = u
      const pitch = Math.atan(ropeSlope(plan, u))
      const b = (CABIN_SIDE[c.which] * plan.spec.trackGap) / 2
      const p0 = plan.supports[0]!
      const ox = p0.x + plan.dirX * u + plan.rightX * b
      const oy = ropeY(plan, u)
      const oz = p0.z + plan.dirZ * u + plan.rightZ * b
      // Local x along the line, y up, z to its right, turned in the x-y plane.
      for (let k = 0; k < 2; k++) {
        const angle = k === 0 ? c.swing : pitch
        const ca = Math.cos(angle)
        const sa = Math.sin(angle)
        this.matrices[index * 2 + k]!.set(
          plan.dirX * ca, -plan.dirX * sa, plan.rightX, ox,
          sa, ca, 0, oy,
          plan.dirZ * ca, -plan.dirZ * sa, plan.rightZ, oz,
          0, 0, 0, 1,
        )
      }
    })
  }
}
