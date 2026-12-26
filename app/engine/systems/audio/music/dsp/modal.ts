// Struck and rubbed idiophones as sums of decaying modes. Each mode is a phasor
// turned and shrunk by one complex multiply per sample, so its decay is exact. A
// struck note adds a short burst of strike noise; glass swells in and out instead.
import { R_DUR, R_HZ, R_VEL } from '../protocol'
import { flush, Noise, onePole, TAU } from './util'
import { Voice } from './voice'

const MODES = 8

export interface ModalModel {
  /** Each mode: frequency ratio to the note, level, T60 in seconds at middle C. */
  modes: readonly (readonly [number, number, number])[]
  /** T60 factor per octave up. */
  t60Octave: number
  /** High modes are this much weaker at velocity 0 than at 1, as a softer strike excites less of them. */
  soften: number
  strike: number
  strikeHz: number
  /** Hammer contact in seconds: the modes fade in over it. 0 is a hard strike. */
  contact: number
  /** Swell and fade times for glass, which is rubbed, not struck; 0 for struck models. */
  swell: number
  fade: number
  gain: number
}

/**
 * A church bell tuned to its strike note (the nominal): hum two octaves below,
 * prime, the minor-third tierce, quint, nominal and superquint; the tierce and
 * nominal are split into doublets that beat.
 */
export const CHURCH_BELL: ModalModel = {
  modes: [
    [0.25, 0.35, 30],
    [0.5, 0.5, 18],
    [0.6, 0.55, 12],
    [0.6015, 0.35, 11],
    [0.75, 0.25, 7],
    [1, 0.9, 8],
    [1.0022, 0.6, 7.5],
    [1.5, 0.35, 3.5],
  ],
  t60Octave: 0.75,
  soften: 0.5,
  strike: 0.3,
  strikeHz: 3200,
  contact: 0,
  swell: 0,
  fade: 0,
  gain: 0.12,
}

/** Celesta: steel bars over wooden resonators; the fundamental dominates, the bar's inharmonic modes ring briefly. */
export const CELESTA: ModalModel = {
  modes: [
    [1, 1, 2.4],
    [2.0, 0.08, 1.2],
    [2.756, 0.16, 0.45],
    [5.404, 0.06, 0.16],
    [8.933, 0.025, 0.07],
  ],
  t60Octave: 0.7,
  soften: 0.7,
  strike: 0.05,
  strikeHz: 5000,
  contact: 0.0015,
  swell: 0,
  fade: 0,
  gain: 0.16,
}

/** Glass partials, rubbed: a pure tone with a faint octave and a beating twin, swelling in and fading out. */
export const GLASS: ModalModel = {
  modes: [
    [1, 1, 40],
    [1.0009, 0.5, 40],
    [2.001, 0.12, 30],
    [2.32, 0.05, 20],
  ],
  t60Octave: 0.9,
  soften: 0,
  strike: 0,
  strikeHz: 3000,
  contact: 0,
  swell: 0.6,
  fade: 1.4,
  gain: 0.07,
}

export class ModalVoice extends Voice {
  private model: ModalModel = CELESTA
  private readonly noise: Noise
  private readonly re = new Float64Array(MODES)
  private readonly im = new Float64Array(MODES)
  private readonly cr = new Float64Array(MODES)
  private readonly ci = new Float64Array(MODES)
  private count = 0
  private strikeLeft = 0
  private strikeLength = 1
  private strikeLp = 0
  private strikeA = 0
  private strikeLevel = 0
  private contact = 0
  private contactLength = 0
  private env = 1
  private envStep = 0
  private hold = 0
  private age = 0

  constructor(rate: number, seed: number) {
    super(rate)
    this.noise = new Noise(seed)
  }

  setModel(model: ModalModel): void {
    this.model = model
  }

  start(rec: Float64Array, o: number): void {
    const m = this.model
    const rate = this.rate
    const hz = rec[o + R_HZ]!
    const v = rec[o + R_VEL]!
    this.count = Math.min(MODES, m.modes.length)
    const octaves = Math.log2(hz / 261.63)
    let n = 0
    for (let k = 0; k < this.count; k++) {
      const [ratio, level, t60] = m.modes[k]!
      const f = hz * ratio
      if (f > 0.45 * rate) continue
      const decay = 10 ** (-3 / (t60 * m.t60Octave ** octaves * rate))
      const w = (TAU * f) / rate
      const soft = 1 - m.soften * (1 - v) * Math.min(1, Math.max(0, (ratio - 1) / 3))
      this.re[n] = level * soft * m.gain * (0.3 + 0.7 * v)
      this.im[n] = 0
      this.cr[n] = decay * Math.cos(w)
      this.ci[n] = decay * Math.sin(w)
      n++
    }
    this.count = n
    this.strikeLength = Math.max(1, Math.round(0.006 * rate))
    this.strikeLeft = m.strike > 0 ? this.strikeLength : 0
    this.strikeA = onePole(m.strikeHz, rate)
    this.strikeLevel = m.strike * m.gain * v
    this.contactLength = Math.round(m.contact * rate)
    this.contact = 0
    this.hold = Math.max(1, Math.round(rec[o + R_DUR]! * rate))
    this.age = 0
    if (m.swell > 0) {
      this.env = 0
      this.envStep = 1 / (m.swell * rate)
      this.decaying = false
    } else {
      this.env = 1
      this.envStep = 0
      this.decaying = true
    }
  }

  noteOff(): void {
    if (this.model.fade > 0) this.envStep = -1 / (this.model.fade * this.rate)
    this.decaying = true
  }

  render(out: Float64Array, from: number, to: number): void {
    const re = this.re
    const im = this.im
    const cr = this.cr
    const ci = this.ci
    const count = this.count
    for (let i = from; i < to; i++) {
      let y = 0
      for (let k = 0; k < count; k++) {
        const r = re[k]!
        const j = im[k]!
        re[k] = r * cr[k]! - j * ci[k]!
        im[k] = r * ci[k]! + j * cr[k]!
        y += j
      }
      if (this.contact < this.contactLength) {
        const x = this.contact / this.contactLength
        y *= x * x * (3 - 2 * x)
        this.contact++
      }
      if (this.envStep !== 0) {
        this.env += this.envStep
        if (this.env >= 1) {
          this.env = 1
          this.envStep = 0
        } else if (this.env <= 0) {
          this.env = 0
          this.envStep = 0
        }
      }
      y *= this.env
      if (this.strikeLeft > 0) {
        const x = this.noise.white() * (this.strikeLeft / this.strikeLength)
        this.strikeLp += this.strikeA * (x - this.strikeLp)
        y += (x - this.strikeLp) * this.strikeLevel
        this.strikeLeft--
      }
      out[i] = y
      this.age++
      if (this.hold > 0 && --this.hold === 0) this.noteOff()
    }
    for (let k = 0; k < count; k++) {
      re[k] = flush(re[k]!)
      im[k] = flush(im[k]!)
    }
  }

  override canEnd(): boolean {
    return this.decaying && this.envStep <= 0 && this.age > 0.05 * this.rate
  }
}
