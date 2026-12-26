// A string-section pad note: two band-limited saws (PolyBLEP) whose detune drifts
// by 1/f noise, through a low-pass that opens with the dynamic. Pad notes play as
// parts, so a chord change moves each part by glide or holds a common tone.
import { F_SLUR, F_SOFT, R_DUR, R_FLAGS, R_GLIDE, R_HZ, R_VEL } from '../protocol'
import { blep, CONTROL, flush, Noise, PinkSteps, Svf } from './util'
import { Voice } from './voice'

export class PadVoice extends Voice {
  private readonly noise: Noise
  private readonly driftA: PinkSteps
  private readonly driftB: PinkSteps
  private readonly filter = new Svf()
  private phaseA = 0
  private phaseB = 0
  private dtA = 0
  private dtB = 0
  private hz = 220
  private target = 220
  private glideK = 1
  private env = 0
  private goal = 0
  private rise = 0
  private velocity = 0.5
  private hold = 0
  private detuneA = 0
  private detuneB = 0
  private spread = 4
  private tick = 0

  constructor(rate: number, seed: number) {
    super(rate)
    this.noise = new Noise(seed)
    this.driftA = new PinkSteps(new Noise(seed ^ 0x1111))
    this.driftB = new PinkSteps(new Noise(seed ^ 0x2222))
  }

  start(rec: Float64Array, o: number, legato: boolean): void {
    const rate = this.rate
    const flags = rec[o + R_FLAGS]!
    this.target = rec[o + R_HZ]!
    this.velocity = rec[o + R_VEL]!
    this.hold = Math.max(1, Math.round(rec[o + R_DUR]! * rate))
    this.goal = 1
    this.decaying = false
    this.spread = 2 + 4 * this.noise.unit()
    if (legato && (flags & F_SLUR) !== 0 && this.env > 0.05) {
      const glide = rec[o + R_GLIDE]! || 0.08
      this.glideK = 1 - Math.exp(-CONTROL / (Math.max(0.01, glide / 3) * rate))
      this.rise = 1 - Math.exp(-CONTROL / (0.3 * rate))
    } else {
      this.hz = this.target
      this.glideK = 1
      const attack = (flags & F_SOFT) !== 0 ? 0.9 : 0.35
      this.rise = 1 - Math.exp(-CONTROL / (attack * rate))
      if (this.env < 0.01) {
        this.filter.reset()
        // Both saws start together and drift apart, so the fundamental does not begin cancelled.
        this.phaseA = this.noise.unit()
        this.phaseB = this.phaseA
      }
    }
    this.tick = 0
  }

  noteOff(): void {
    this.goal = 0
    this.rise = 1 - Math.exp(-CONTROL / (0.55 * this.rate))
    this.decaying = true
  }

  private control(): void {
    const rate = this.rate
    this.env += (this.goal - this.env) * this.rise
    this.hz += (this.target - this.hz) * this.glideK
    this.detuneA += (this.driftA.next() * this.spread - this.detuneA) * 0.05
    this.detuneB += (-this.driftB.next() * this.spread - this.detuneB) * 0.05
    this.dtA = (this.hz * 2 ** (this.detuneA / 1200)) / rate
    this.dtB = (this.hz * 2 ** (this.detuneB / 1200)) / rate
    const cutoff = Math.min(0.4 * rate, 300 + (700 + 1500 * this.velocity) * this.env + this.hz)
    this.filter.tune(cutoff, 0.6, rate)
    this.tick = CONTROL
  }

  render(out: Float64Array, from: number, to: number): void {
    const filter = this.filter
    const level = 0.11 * (0.35 + 0.65 * this.velocity)
    for (let i = from; i < to; i++) {
      if (this.tick === 0) this.control()
      this.tick--
      let a = this.phaseA + this.dtA
      if (a >= 1) a -= 1
      this.phaseA = a
      let b = this.phaseB + this.dtB
      if (b >= 1) b -= 1
      this.phaseB = b
      const saw = 2 * a - 1 - blep(a, this.dtA) + 2 * b - 1 - blep(b, this.dtB)
      out[i] = filter.low(saw) * this.env * level
      if (this.hold > 0 && --this.hold === 0) this.noteOff()
    }
    this.env = flush(this.env)
  }

  override canEnd(): boolean {
    return this.decaying && this.env < 1e-3
  }
}
