// Clarinet as a digital waveguide after STK's `Clarinet`: one delay line for the
// bore, an inverting reflection through a one-zero loss filter, and a reed table
// that scatters the mouthpiece pressure. Breath noise rides inside the pressure. A
// slur glides the bore's length, so legato notes stay connected; a tongued note
// starts from no pressure with a small tongue release.
import { F_ACCENT, F_SLUR, F_SOFT, F_STACCATO, R_DUR, R_FLAGS, R_GLIDE, R_HZ, R_VEL, R_VIB_DEPTH, R_VIB_ONSET, R_VIB_RATE } from '../protocol'
import { Biquad, CONTROL, DelayLine, flush, Noise, onePole, PinkSteps, TAU } from './util'
import { Voice } from './voice'

/** The reed table's rest opening and stiffness (STK's 0.7 and -0.3). */
const REED_OFFSET = 0.7
const REED_SLOPE = -0.3
const REFLECTION = -0.95
/** Pressure at the threshold of oscillation and at full blowing. */
const SOFT_PRESSURE = 0.6
const LOUD_PRESSURE = 0.9
/**
 * A pure cylinder gives odd harmonics only, which sounds like a square wave. The
 * real bore's taper, bell and tone holes add even ones, mostly above about
 * 1 kHz; a high-passed square of the bore pressure stands in for them.
 */
const EVEN = 2.5

export class ClarinetVoice extends Voice {
  private readonly bore: DelayLine
  private readonly noise: Noise
  private readonly wander: PinkSteps
  private length = 100
  private target = 100
  private glideK = 1
  private z = 0
  private pressure = 0
  private goal = 0
  private rise = 0
  private velocity = 0.5
  private hold = 0
  private age = 0
  private tongue = 0
  /** Control steps left of the push a player gives to start the reed. */
  private kick = 0
  private steady = 0
  private breathLp = 0
  private breathA = 0
  private radPrev = 0
  private readonly top = new Biquad()
  private evenLp = 0
  private evenA = 0
  private vibDepth = 0
  private vibRate = 5
  private vibOnset = 0.3
  private vibPhase = 0
  private drift = 0
  private tick = 0
  private lengthNow = 100
  private readonly gain = 1.2

  constructor(rate: number, seed: number) {
    super(rate)
    this.bore = new DelayLine(Math.ceil(rate / (2 * 110)) + 8)
    this.noise = new Noise(seed)
    this.wander = new PinkSteps(new Noise(seed ^ 0x3c3c))
    this.breathA = onePole(2500, rate)
    // Above the tone holes' cutoff the bore resonates little, so the upper harmonics fall away quickly.
    this.top.lowpass(2800, 0.6, rate)
    this.evenA = onePole(1200, rate)
  }

  /** Half the period, less the loss filter's half sample. */
  private lengthFor(hz: number): number {
    return Math.max(2.5, this.rate / (2 * hz) - 0.5)
  }

  start(rec: Float64Array, o: number, legato: boolean): void {
    const rate = this.rate
    const hz = rec[o + R_HZ]!
    const flags = rec[o + R_FLAGS]!
    this.velocity = rec[o + R_VEL]!
    this.target = this.lengthFor(hz)
    this.hold = Math.max(1, Math.round(rec[o + R_DUR]! * rate))
    if ((flags & F_STACCATO) !== 0) this.hold = Math.min(this.hold, Math.round(0.1 * rate))
    this.vibDepth = rec[o + R_VIB_DEPTH]!
    this.vibRate = rec[o + R_VIB_RATE]! || 5
    this.vibOnset = rec[o + R_VIB_ONSET]!
    this.age = 0
    this.decaying = false
    this.steady = SOFT_PRESSURE + (LOUD_PRESSURE - SOFT_PRESSURE) * this.velocity
    this.goal = this.steady
    if (legato && (flags & F_SLUR) !== 0 && this.pressure > 0.2) {
      const glide = rec[o + R_GLIDE]! || 0.03
      this.glideK = 1 - Math.exp(-1 / (Math.max(0.004, glide / 3) * rate))
      this.pressure *= 0.93
      this.rise = 1 - Math.exp(-CONTROL / (0.03 * rate))
    } else {
      this.glideK = 1
      this.length = this.target
      this.lengthNow = this.target
      const attack = (flags & F_ACCENT) !== 0 ? 0.005 : (flags & F_SOFT) !== 0 ? 0.06 : 0.01
      this.rise = 1 - Math.exp(-CONTROL / (attack * rate))
      if (this.pressure < 0.05) {
        this.bore.clear()
        // A faint wave at the new period seeds the oscillation, as the tongue's release does.
        const period = 2 * this.target
        for (let k = 0; k < Math.ceil(period); k++) this.bore.write(0.04 * Math.sin((TAU * k) / period))
        this.z = 0
        this.radPrev = 0
        this.top.reset()
        this.evenLp = 0
        this.vibPhase = 0
      } else this.pressure *= 0.4
      this.tongue = (flags & F_SOFT) !== 0 ? 0 : Math.round(0.006 * rate)
      // The oscillation builds slowly near the threshold, so the note starts with extra pressure.
      if ((flags & F_SOFT) === 0) {
        this.kick = Math.round((0.03 * rate) / CONTROL)
        this.goal = Math.min(1, this.steady * 1.3)
      }
    }
    this.tick = 0
  }

  noteOff(): void {
    this.kick = 0
    this.goal = 0
    this.rise = 1 - Math.exp(-CONTROL / (0.025 * this.rate))
    this.decaying = true
  }

  private control(): void {
    const rate = this.rate
    if (this.kick > 0 && --this.kick === 0 && !this.decaying) this.goal = this.steady
    this.pressure += (this.goal - this.pressure) * this.rise
    this.drift += (this.wander.next() * 2 - this.drift) * 0.02
    const seconds = this.age / rate
    let cents = this.drift
    if (this.vibDepth > 0 && seconds > this.vibOnset) {
      const grow = Math.min(1, (seconds - this.vibOnset) / 0.4)
      this.vibPhase = (this.vibPhase + (TAU * this.vibRate * CONTROL) / rate) % TAU
      cents += this.vibDepth * grow * Math.sin(this.vibPhase)
    }
    this.lengthNow = this.length * 2 ** (-cents / 1200)
    this.tick = CONTROL
  }

  render(out: Float64Array, from: number, to: number): void {
    const bore = this.bore
    const noise = this.noise
    for (let i = from; i < to; i++) {
      if (this.tick === 0) this.control()
      this.tick--
      if (this.glideK < 1) {
        this.length += (this.target - this.length) * this.glideK
        this.lengthNow += (this.target - this.lengthNow) * this.glideK
      }
      this.breathLp += this.breathA * (noise.white() - this.breathLp)
      let breath = this.pressure * (1 + 0.12 * this.breathLp)
      if (this.tongue > 0) {
        breath += 0.08 * noise.white() * this.pressure
        this.tongue--
      }
      const b = bore.hermite(this.lengthNow)
      const filtered = 0.5 * (b + this.z)
      this.z = b
      const diff = REFLECTION * filtered - breath
      let reed = REED_OFFSET + REED_SLOPE * diff
      if (reed > 1) reed = 1
      else if (reed < -1) reed = -1
      bore.write(flush(breath + diff * reed))
      const square = b * b
      this.evenLp += this.evenA * (square - this.evenLp)
      const shaped = b + EVEN * (square - this.evenLp)
      // The bell and open holes pass the upper partials better than the lower ones.
      const radiated = shaped - 0.6 * this.radPrev
      this.radPrev = shaped
      out[i] = this.top.run(radiated) * this.gain * (0.45 + 0.55 * this.velocity)
      this.age++
      if (this.hold > 0 && --this.hold === 0) this.noteOff()
    }
    this.evenLp = flush(this.evenLp)
    this.breathLp = flush(this.breathLp)
  }

  override canEnd(): boolean {
    return this.decaying && this.pressure < 1e-3
  }
}
