// Bowed strings after STK's `Bowed`: the string as two delay lines either side of
// the bow, a lossy low-pass reflection at the bridge, and the bow's friction table.
// The bridge's motion drives eight resonances of the body. Bow speed and pressure
// follow a curve per note; separate bows start with a little hair noise; vibrato
// comes in late and grows; a slurred leap may slide.
import { F_ACCENT, F_SLUR, F_SOFT, F_STACCATO, R_DUR, R_EXTRA, R_FLAGS, R_GLIDE, R_HZ, R_VEL, R_VIB_DEPTH, R_VIB_ONSET, R_VIB_RATE } from '../protocol'
import { Biquad, CONTROL, DelayLine, flush, Noise, onePole, PinkSteps, TAU } from './util'
import { Voice } from './voice'

export interface BowedModel {
  /** Body resonances: hertz, Q, level. */
  body: readonly (readonly [number, number, number])[]
  /** Level of the bridge signal that reaches the air without the body. */
  direct: number
  /** Bow position from the bridge as a share of the string. */
  position: number
  /**
   * Bow pressure 0 to 1 at no bow speed, and what full speed adds. A faster
   * bow needs more force to keep the string in Helmholtz motion (Schelleng);
   * below that the string slips twice per period and sounds an octave up.
   */
  pressure: number
  pressureRange: number
  attack: number
  release: number
  gain: number
  /** Lowest note, hertz, for the delay lines. */
  lowest: number
}

/** Cello body modes after published measurements: the air mode near 100 Hz, the main wood modes near 180 and 210 Hz, and the bridge hill. */
export const CELLO: BowedModel = {
  body: [
    [98, 14, 0.8],
    [176, 16, 1],
    [208, 18, 0.9],
    [288, 14, 0.6],
    [405, 12, 0.55],
    [560, 10, 0.45],
    [980, 7, 0.4],
    [1450, 5, 0.3],
  ],
  direct: 0.25,
  position: 0.127,
  pressure: 0.86,
  pressureRange: 0.08,
  attack: 0.09,
  release: 0.12,
  gain: 1.6,
  lowest: 60,
}

/** Violin: the air mode near 275 Hz, the main wood modes near 460 and 540 Hz, and the bridge hill near 2.5 kHz. */
export const VIOLIN: BowedModel = {
  body: [
    [275, 14, 0.8],
    [460, 16, 1],
    [540, 16, 0.9],
    [700, 12, 0.55],
    [1050, 10, 0.5],
    [1600, 8, 0.45],
    [2500, 5, 0.55],
    [3400, 5, 0.3],
  ],
  direct: 0.2,
  position: 0.11,
  pressure: 0.86,
  pressureRange: 0.08,
  attack: 0.07,
  release: 0.1,
  gain: 1.2,
  lowest: 190,
}

export class BowedVoice extends Voice {
  private model: BowedModel
  private readonly neck: DelayLine
  private readonly bridge: DelayLine
  private readonly noise: Noise
  private readonly wander: PinkSteps
  private readonly modes: Biquad[] = []
  private readonly modeGain = new Float64Array(8)
  private base = 100
  private target = 100
  private glideK = 1
  private neckLen = 90
  private bridgeLen = 10
  private neckOut = 0
  private bridgeOut = 0
  private filterY = 0
  private readonly pole: number
  private speed = 0
  private goal = 0
  private rise = 0
  private maxSpeed = 0.1
  private slope = 3
  private velocity = 0.5
  private hold = 0
  private age = 0
  private hair = 0
  private hairA = 0
  private hairLp = 0
  private vibDepth = 0
  private vibRate = 5.5
  private vibOnset = 0.3
  private vibPhase = 0
  private drift = 0
  private tick = 0
  private bowing = false

  constructor(rate: number, seed: number, model: BowedModel = CELLO) {
    super(rate)
    this.model = model
    this.neck = new DelayLine(Math.ceil(rate / 55) + 8)
    this.bridge = new DelayLine(Math.ceil(rate / 55) + 8)
    this.noise = new Noise(seed)
    this.wander = new PinkSteps(new Noise(seed ^ 0x7e7e))
    this.pole = 0.75 - (0.2 * 22050) / rate
    this.hairA = onePole(3000, rate)
    for (let k = 0; k < 8; k++) this.modes.push(new Biquad())
    this.setModel(model)
  }

  setModel(model: BowedModel): void {
    this.model = model
    for (let k = 0; k < 8; k++) {
      const [hz, q, level] = model.body[k] ?? [1000, 1, 0]
      this.modes[k]!.bandpass(hz, q, this.rate)
      this.modeGain[k] = level
    }
  }

  /** The string's delay for a pitch: the period less the delays of the reflection filter and the bow, measured. */
  private baseFor(hz: number): number {
    return Math.max(4, this.rate / hz - 3.62)
  }

  start(rec: Float64Array, o: number, legato: boolean): void {
    const m = this.model
    const rate = this.rate
    const hz = rec[o + R_HZ]!
    const flags = rec[o + R_FLAGS]!
    this.velocity = rec[o + R_VEL]!
    this.target = this.baseFor(hz)
    this.hold = Math.max(1, Math.round(rec[o + R_DUR]! * rate))
    if ((flags & F_STACCATO) !== 0) this.hold = Math.min(this.hold, Math.round(0.14 * rate))
    this.vibDepth = rec[o + R_VIB_DEPTH]!
    this.vibRate = rec[o + R_VIB_RATE]! || 5.5
    this.vibOnset = rec[o + R_VIB_ONSET]!
    this.age = 0
    this.decaying = false
    this.bowing = true
    // Above this speed the model leaves Helmholtz motion on some notes.
    const speed = Math.min(0.8, this.velocity)
    const pressure = rec[o + R_EXTRA]! || m.pressure + m.pressureRange * speed
    this.slope = 5 - 4 * pressure
    this.maxSpeed = 0.03 + 0.2 * speed
    this.goal = 1
    if (legato && (flags & F_SLUR) !== 0 && this.speed > 0.1) {
      const glide = rec[o + R_GLIDE]! || 0.03
      this.glideK = 1 - Math.exp(-1 / (Math.max(0.004, glide / 3) * rate))
      this.rise = 1 - Math.exp(-CONTROL / (0.05 * rate))
    } else {
      this.glideK = 1
      this.base = this.target
      const attack = m.attack * ((flags & F_ACCENT) !== 0 ? 0.4 : (flags & F_SOFT) !== 0 ? 2 : 1)
      this.rise = 1 - Math.exp(-CONTROL / (attack * rate))
      if (this.speed < 0.02) {
        this.neck.clear()
        this.bridge.clear()
        this.neckOut = 0
        this.bridgeOut = 0
        this.filterY = 0
        for (const mode of this.modes) mode.reset()
        this.vibPhase = 0
      } else this.speed *= 0.3
      // A new bow stroke: the hair catches the string with a short scratch.
      this.hair = (flags & F_SOFT) !== 0 ? 0 : Math.round(0.035 * rate)
    }
    this.tick = 0
  }

  noteOff(): void {
    this.goal = 0
    this.rise = 1 - Math.exp(-CONTROL / (this.model.release * this.rate))
    this.decaying = true
  }

  private control(): void {
    const rate = this.rate
    this.speed += (this.goal - this.speed) * this.rise
    if (this.decaying && this.speed < 0.01) this.bowing = false
    this.drift += (this.wander.next() * 3 - this.drift) * 0.02
    const seconds = this.age / rate
    let cents = this.drift
    if (this.vibDepth > 0 && seconds > this.vibOnset) {
      const grow = Math.min(1, (seconds - this.vibOnset) / 0.35)
      const rateHz = this.vibRate * (1 + 0.12 * Math.min(1, this.age / Math.max(1, this.age + this.hold)))
      this.vibPhase = (this.vibPhase + (TAU * rateHz * CONTROL) / rate) % TAU
      cents += this.vibDepth * grow * Math.sin(this.vibPhase)
    }
    const len = this.base * 2 ** (-cents / 1200)
    this.bridgeLen = Math.max(2, len * this.model.position + 1)
    this.neckLen = Math.max(2, len * (1 - this.model.position) + 1)
    this.tick = CONTROL
  }

  render(out: Float64Array, from: number, to: number): void {
    const neck = this.neck
    const bridge = this.bridge
    const pole = this.pole
    const b0 = 0.95 * (1 - pole)
    const modes = this.modes
    const gains = this.modeGain
    const m = this.model
    for (let i = from; i < to; i++) {
      if (this.tick === 0) this.control()
      this.tick--
      if (this.glideK < 1) this.base += (this.target - this.base) * this.glideK
      let bow = this.maxSpeed * this.speed
      this.hairLp += this.hairA * (this.noise.white() - this.hairLp)
      bow += bow * 0.03 * this.hairLp
      if (this.hair > 0) {
        bow += 0.25 * this.maxSpeed * this.hairLp
        this.hair--
      }
      this.filterY = flush(b0 * this.bridgeOut + pole * this.filterY)
      const bridgeReflection = -this.filterY
      const nutReflection = -this.neckOut
      const stringVelocity = bridgeReflection + nutReflection
      const dv = bow - stringVelocity
      let push = 0
      if (this.bowing) {
        const t = Math.abs((dv + 0.001) * this.slope) + 0.75
        const t2 = t * t
        let f = 1 / (t2 * t2)
        if (f < 0.01) f = 0.01
        else if (f > 0.98) f = 0.98
        push = dv * f
      }
      neck.write(bridgeReflection + push)
      bridge.write(nutReflection + push)
      this.neckOut = neck.hermite(this.neckLen)
      this.bridgeOut = bridge.hermite(this.bridgeLen)
      const x = this.bridgeOut
      let y = x * m.direct
      for (let k = 0; k < 8; k++) y += modes[k]!.run(x) * gains[k]!
      out[i] = y * m.gain
      this.age++
      if (this.hold > 0 && --this.hold === 0) this.noteOff()
    }
    this.hairLp = flush(this.hairLp)
  }

  override canEnd(): boolean {
    return this.decaying && !this.bowing
  }
}
