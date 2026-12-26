/**
 * The soft life of the wingtip fingers and the tail's edges in the air:
 * each outer primary bends up under the load, the outer ones most, and
 * trembles on its own in gusts, the secondaries' trailing edge flutters,
 * and the outer tail feathers flex and flick the same way. Every feather
 * has its own rates and phases, so no two move in lockstep; all of it
 * grows with speed (the secondaries with the dynamic pressure, speed
 * squared) and rough air, fades in a stoop, and is calm in smooth
 * soaring. Pure, tested in Node.
 *
 * Angles in degrees, added on top of the pose (`solvePose`).
 */

/** Per feather: primaries p1 to p10 of the left then the right wing, lift then twist; secondaries s1 to s14 of each wing, lift; then tail feathers 1 to 6 of the left then the right half, lift then turn. */
export interface Flutter {
  primaryLift: Float32Array
  primaryTwist: Float32Array
  secondaryLift: Float32Array
  rectrixLift: Float32Array
  rectrixTurn: Float32Array
}

/** A flutter as read by the pose solve: any list of numbers, so a review can pass plain arrays. */
export interface FlutterView {
  primaryLift: ArrayLike<number>
  primaryTwist: ArrayLike<number>
  /** Absent for a review that gives only the fingers and the tail. */
  secondaryLift?: ArrayLike<number>
  rectrixLift: ArrayLike<number>
  rectrixTurn: ArrayLike<number>
}

export function newFlutter(): Flutter {
  return { primaryLift: new Float32Array(20), primaryTwist: new Float32Array(20), secondaryLift: new Float32Array(28), rectrixLift: new Float32Array(12), rectrixTurn: new Float32Array(12) }
}

/** What moves the feathers this frame. */
export interface FlutterInput {
  /** m/s. */
  airspeed: number
  /** Gustiness 0 calm to 1 a storm. */
  turbulence: number
  /** Lift over weight, g. */
  load: number
  /** 0 open to 1 folded in a stoop. */
  dive: number
  /** Wingbeat amplitude 0 to 1. */
  flap: number
}

export const FLUTTER = {
  /** Degrees an outer primary bends up per g over 1, p10 most. */
  bendPerG: 3.2,
  /** Largest tremble of an outer primary, degrees, in smooth air at cruise and added at full gust. */
  trembleCalm: 0.6,
  trembleGust: 2.4,
  /** Tremble of the outer tail feathers, degrees. */
  tailCalm: 0.5,
  tailGust: 2,
  /** Flutter of the secondaries' trailing edge, degrees, in smooth air at cruise and added at full gust. */
  secondaryCalm: 0.35,
  secondaryGust: 1.1,
  /** Airspeed, m/s, at which the dynamic pressure counts as 1, and the most it counts for. */
  cruise: 18,
  pressureMost: 2.6,
} as const

/** Share of the bend and tremble each primary takes, p1 to p10: the free fingers most. */
const FINGER = [0.05, 0.08, 0.15, 0.35, 0.55, 0.7, 0.82, 0.92, 1, 0.9]
/** Feathers with a flutter of their own: 20 primaries, 12 tail feathers, 28 secondaries. */
const FEATHERS = 60
/** Share for tail feathers 1 (middle) to 6 (outer). */
const EDGE = [0.05, 0.1, 0.2, 0.4, 0.7, 1]

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

export class FeatherFlutter {
  readonly out = newFlutter()
  private time = 0
  /** Per feather: three rates in Hz and three phases, from a fixed seed. Primaries and tail first, then the secondaries, so the first keep the rates they had. */
  private readonly rates = new Float32Array(FEATHERS * 3)
  private readonly phases = new Float32Array(FEATHERS * 3)
  private strength = 0
  private pressure = 0
  private bend = 0

  constructor(seed = 9173) {
    let s = seed
    const random = (): number => {
      s = (s * 16807) % 2147483647
      return s / 2147483647
    }
    for (let i = 0; i < FEATHERS; i++) {
      for (let k = 0; k < 3; k++) {
        // A slow sway, a flutter and a fast shiver, each a little different per feather.
        this.rates[i * 3 + k] = [1.3, 4.1, 9.2][k]! * (0.75 + 0.5 * random())
        this.phases[i * 3 + k] = random() * Math.PI * 2
      }
    }
  }

  /** The tremble of feather `i` now, about -1 to 1; `shift` radians give the same feather's motion about another axis. */
  private tremble(i: number, shift = 0): number {
    const t = this.time
    const r = this.rates
    const p = this.phases
    return Math.sin(t * r[i * 3]! * 2 * Math.PI + p[i * 3]! + shift) * 0.5 + Math.sin(t * r[i * 3 + 1]! * 2 * Math.PI + p[i * 3 + 1]! + shift * 1.6) * 0.33 + Math.sin(t * r[i * 3 + 2]! * 2 * Math.PI + p[i * 3 + 2]! + shift * 2.3) * 0.17
  }

  /** Advances `dt` seconds and writes `out`. */
  update(dt: number, input: FlutterInput): Flutter {
    const f = FLUTTER
    this.time += dt
    const open = 1 - clamp(input.dive * 1.4, 0, 1)
    const speed = clamp(input.airspeed / f.cruise, 0, 1.6)
    const pressure = clamp((input.airspeed / f.cruise) ** 2, 0, f.pressureMost)
    const gust = clamp(input.turbulence, 0, 1)
    // Eased, so a change in the air never jumps the feathers.
    const ease = 1 - Math.exp(-dt / 0.25)
    this.strength += (open * speed * (1 + 0.4 * input.flap) - this.strength) * ease
    this.pressure += (open * pressure - this.pressure) * ease
    this.bend += (clamp(input.load - 1, -0.5, 2.5) * open - this.bend) * ease
    const tremble = (f.trembleCalm + f.trembleGust * gust) * this.strength
    const tail = (f.tailCalm + f.tailGust * gust) * this.strength
    const trailing = (f.secondaryCalm + f.secondaryGust * gust) * this.pressure
    const o = this.out
    for (let side = 0; side < 2; side++) {
      for (let i = 0; i < 10; i++) {
        const k = side * 10 + i
        const share = FINGER[i]!
        o.primaryLift[k] = f.bendPerG * this.bend * share + tremble * share * this.tremble(k)
        o.primaryTwist[k] = tremble * 0.6 * share * this.tremble(k, 1.7)
      }
      for (let i = 0; i < 14; i++) {
        const k = side * 14 + i
        o.secondaryLift[k] = trailing * (0.55 + 0.45 * (i / 13)) * this.tremble(32 + k)
      }
      for (let i = 0; i < 6; i++) {
        const k = side * 6 + i
        o.rectrixLift[k] = tail * EDGE[i]! * this.tremble(20 + k)
        o.rectrixTurn[k] = tail * 0.6 * EDGE[i]! * this.tremble(20 + k, 2.3)
      }
    }
    return o
  }

  /** Calms every feather at once, as after a teleport or on landing. */
  reset(): void {
    this.strength = 0
    this.pressure = 0
    this.bend = 0
  }
}
