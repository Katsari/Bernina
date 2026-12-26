// Free reeds of a Schwyzerörgeli or an Italian accordion: two or three band-limited
// reeds per note, tuned apart for the musette beat, through a fixed reed-chamber
// resonance, with a bellows envelope and a key click.
import { F_ACCENT, F_STACCATO, R_DUR, R_FLAGS, R_HZ, R_VEL } from '../protocol'
import { Biquad, blep, CONTROL, flush, Noise } from './util'
import { Voice } from './voice'

export interface ReedModel {
  /** Each reed: cents from the note, octave (1 or 2), level, and pulse width (0 for a saw). */
  reeds: readonly (readonly [number, number, number, number])[]
  /** Reed-chamber resonance: hertz, Q, gain in dB; and the top cut. */
  chamber: readonly [number, number, number]
  top: number
  attack: number
  release: number
  /** dB the bellows add over a long note's first second. */
  swell: number
  click: number
  gain: number
}

/** Schwyzerörgeli treble: two reeds five cents apart about the note, and one an octave up. */
export const ORGELI: ReedModel = {
  reeds: [
    [-2, 1, 1, 0],
    [3, 1, 0.8, 0.4],
    [0, 2, 0.35, 0],
  ],
  chamber: [1400, 1.1, 4],
  top: 5200,
  attack: 0.012,
  release: 0.03,
  swell: 1.2,
  click: 0.04,
  gain: 0.075,
}

/** Italian musette: three reeds, one flat and one sharp by about 20 cents, wide and sweet. */
export const FISARMONICA: ReedModel = {
  reeds: [
    [0, 1, 1, 0],
    [-18, 1, 0.8, 0.45],
    [21, 1, 0.8, 0.35],
  ],
  chamber: [1100, 0.9, 3],
  top: 4200,
  attack: 0.03,
  release: 0.06,
  swell: 1.8,
  click: 0.02,
  gain: 0.07,
}

export class ReedVoice extends Voice {
  private model: ReedModel = ORGELI
  private readonly noise: Noise
  private readonly chamber = new Biquad()
  private readonly topCut = new Biquad()
  private readonly phase = new Float64Array(3)
  private readonly dt = new Float64Array(3)
  private readonly level = new Float64Array(3)
  private readonly width = new Float64Array(3)
  private count = 0
  private env = 0
  private goal = 0
  private rise = 0
  private velocity = 0.5
  private hold = 0
  private age = 0
  private click = 0
  private tick = 0

  constructor(rate: number, seed: number) {
    super(rate)
    this.noise = new Noise(seed)
  }

  setModel(model: ReedModel): void {
    this.model = model
    this.chamber.peaking(model.chamber[0], model.chamber[1], model.chamber[2], this.rate)
    this.topCut.lowpass(model.top, 0.7, this.rate)
  }

  start(rec: Float64Array, o: number): void {
    const m = this.model
    const rate = this.rate
    const hz = rec[o + R_HZ]!
    const flags = rec[o + R_FLAGS]!
    this.velocity = rec[o + R_VEL]!
    this.hold = Math.max(1, Math.round(rec[o + R_DUR]! * rate))
    if ((flags & F_STACCATO) !== 0) this.hold = Math.min(this.hold, Math.round(0.09 * rate))
    this.count = Math.min(3, m.reeds.length)
    for (let k = 0; k < this.count; k++) {
      const [cents, octave, level, width] = m.reeds[k]!
      this.dt[k] = Math.min(0.45, (hz * octave * 2 ** (cents / 1200)) / rate)
      this.level[k] = level
      this.width[k] = width
    }
    // The reeds of one key speak together, so they start in phase and beat apart.
    if (this.env < 0.01) this.phase.fill(this.noise.unit())
    if (this.env < 0.01) {
      this.chamber.reset()
      this.topCut.reset()
    }
    const attack = m.attack * ((flags & F_ACCENT) !== 0 ? 0.6 : 1)
    this.goal = 1
    this.rise = 1 - Math.exp(-CONTROL / (attack * rate))
    this.click = Math.round(0.003 * rate)
    this.age = 0
    this.decaying = false
    this.tick = 0
  }

  noteOff(): void {
    this.goal = 0
    this.rise = 1 - Math.exp(-CONTROL / (this.model.release * this.rate))
    this.decaying = true
  }

  private control(): void {
    this.env += (this.goal - this.env) * this.rise
    this.tick = CONTROL
  }

  render(out: Float64Array, from: number, to: number): void {
    const m = this.model
    const rate = this.rate
    const swellDb = m.swell * Math.min(1, this.age / rate)
    const level = m.gain * (0.3 + 0.7 * this.velocity) * 10 ** (swellDb / 20)
    for (let i = from; i < to; i++) {
      if (this.tick === 0) this.control()
      this.tick--
      let y = 0
      for (let k = 0; k < this.count; k++) {
        const dt = this.dt[k]!
        let p = this.phase[k]! + dt
        if (p >= 1) p -= 1
        this.phase[k] = p
        let v = 2 * p - 1 - blep(p, dt)
        const w = this.width[k]!
        if (w > 0) {
          // A pulse is the difference of two saws a width apart.
          let q = p + w
          if (q >= 1) q -= 1
          v -= 2 * q - 1 - blep(q, dt)
        }
        y += v * this.level[k]!
      }
      y *= this.env
      if (this.click > 0) {
        y += this.noise.white() * m.click * 20 * this.velocity * (this.click / (0.003 * rate))
        this.click--
      }
      out[i] = this.topCut.run(this.chamber.run(y)) * level
      this.age++
      if (this.hold > 0 && --this.hold === 0) this.noteOff()
    }
    this.env = flush(this.env)
  }

  override canEnd(): boolean {
    return this.decaying && this.env < 1e-3
  }
}
