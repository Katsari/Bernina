// Horn and alphorn by additive synthesis. One rotating phasor gives the fundamental;
// the harmonics come from the Chebyshev recurrence sin(k x) = 2 cos x sin((k-1) x) -
// sin((k-2) x), two operations each, so no sine is computed per sample. Brightness
// follows breath pressure: the cutoff of the spectral envelope rises with it, so the
// high partials enter late in the attack and grow faster than the low ones with
// loudness (Risset, Beauchamp).
import { F_ACCENT, F_SLUR, F_SOFT, F_STACCATO, R_DUR, R_FLAGS, R_GLIDE, R_HZ, R_VEL, R_VIB_DEPTH, R_VIB_ONSET, R_VIB_RATE } from '../protocol'
import { Biquad, CONTROL, flush, Noise, PinkSteps, TAU } from './util'
import { Voice } from './voice'

const MAX_PARTIALS = 16

export interface BrassModel {
  /** Harmonic k is weighted k^-tilt before the spectral envelope. */
  tilt: number
  /** Cutoff of the spectral envelope at no pressure, and what full pressure at full velocity adds, hertz. */
  cutoff: number
  cutoffRange: number
  /** Steepness of the envelope above its cutoff. */
  slope: number
  /** Level of the fundamental against the recipe. */
  fundamental: number
  /** Time constants of the breath, seconds. */
  attack: number
  release: number
  /** The onset starts this many cents flat (a range) and settles over `settle` seconds. */
  scoop: readonly [number, number]
  settle: number
  /** Breath noise level and band, and the lip buzz at the attack. */
  breath: number
  breathHz: number
  blip: number
  /** Slow pitch wander, cents. */
  drift: number
  /** Default slur time, seconds. */
  slur: number
  gain: number
}

export const HORN: BrassModel = {
  tilt: 0.65,
  cutoff: 420,
  cutoffRange: 2300,
  slope: 3,
  fundamental: 0.75,
  attack: 0.045,
  release: 0.09,
  scoop: [5, 15],
  settle: 0.045,
  breath: 0.006,
  breathHz: 1300,
  blip: 0.08,
  drift: 3,
  slur: 0.04,
  gain: 0.3,
}

/** A long wooden conical horn: darker, slower to speak, breathier and less steady than the horn. */
export const ALPHORN: BrassModel = {
  tilt: 0.4,
  cutoff: 380,
  cutoffRange: 1500,
  slope: 2.5,
  fundamental: 1,
  attack: 0.085,
  release: 0.22,
  scoop: [10, 25],
  settle: 0.08,
  breath: 0.02,
  breathHz: 800,
  blip: 0.05,
  drift: 6,
  slur: 0.07,
  gain: 0.3,
}

/** Cornet: a short conical brass, brighter and quicker than the horn. */
export const CORNET: BrassModel = { ...HORN, tilt: 0.5, cutoff: 700, cutoffRange: 2800, fundamental: 0.7, attack: 0.03, release: 0.07, scoop: [3, 10], breath: 0.005, breathHz: 1800, blip: 0.1, drift: 3, gain: 0.26 }

/** Flugelhorn: wide-bored and dark, the band's alto. */
export const FLUGELHORN: BrassModel = { ...HORN, tilt: 0.75, cutoff: 380, cutoffRange: 1500, fundamental: 1, attack: 0.045, release: 0.1, breath: 0.008, breathHz: 1100, gain: 0.3 }

/** Tuba and euphonium: the low brass, full fundamental and a soft top. */
export const TUBA: BrassModel = { ...HORN, tilt: 0.7, cutoff: 260, cutoffRange: 900, slope: 2.5, fundamental: 1, attack: 0.06, release: 0.12, scoop: [4, 12], breath: 0.006, breathHz: 600, blip: 0.06, drift: 4, gain: 0.36 }

export class HornVoice extends Voice {
  private model: BrassModel = HORN
  private readonly noise: Noise
  private readonly wander: PinkSteps
  private readonly band = new Biquad()
  private readonly amp = new Float64Array(MAX_PARTIALS)
  private readonly step = new Float64Array(MAX_PARTIALS)
  private readonly weight = new Float64Array(MAX_PARTIALS)
  private partials = 1
  private lastCount = 1
  private pc = 1
  private ps = 0
  private cw = 1
  private sw = 0
  private hz = 220
  private target = 220
  private glideK = 1
  private scoop = 0
  private scoopK = 0
  private pressure = 0
  private goal = 0
  private rise = 0
  private velocity = 0.5
  private hold = 0
  private age = 0
  private blipLeft = 0
  private vibDepth = 0
  private vibRate = 5
  private vibOnset = 0.3
  private vibPhase = 0
  private drift = 0
  private tick = 0

  constructor(rate: number, seed: number) {
    super(rate)
    this.noise = new Noise(seed)
    this.wander = new PinkSteps(new Noise(seed ^ 0x5a5a))
    this.setModel(HORN)
  }

  setModel(model: BrassModel): void {
    this.model = model
    for (let k = 0; k < MAX_PARTIALS; k++) this.weight[k] = (k + 1) ** -model.tilt * (k === 0 ? model.fundamental : 1)
  }

  start(rec: Float64Array, o: number, legato: boolean): void {
    const m = this.model
    const rate = this.rate
    this.target = rec[o + R_HZ]!
    this.velocity = rec[o + R_VEL]!
    const flags = rec[o + R_FLAGS]!
    this.hold = Math.max(1, Math.round(rec[o + R_DUR]! * rate))
    this.vibDepth = rec[o + R_VIB_DEPTH]!
    this.vibRate = rec[o + R_VIB_RATE]! || 5
    this.vibOnset = rec[o + R_VIB_ONSET]!
    this.age = 0
    this.goal = 1
    this.decaying = false
    const slurred = legato && (flags & F_SLUR) !== 0 && this.pressure > 0.05
    if (slurred) {
      const glide = rec[o + R_GLIDE]! || m.slur
      this.glideK = 1 - Math.exp(-CONTROL / (Math.max(0.005, glide / 3) * rate))
      // A lip slur passes through a brief dip in the tone.
      this.pressure *= 0.85
      this.rise = 1 - Math.exp(-CONTROL / (m.attack * rate))
    } else {
      this.hz = this.target
      this.glideK = 1
      const accent = (flags & F_ACCENT) !== 0
      const soft = (flags & F_SOFT) !== 0
      const attack = m.attack * (accent ? 0.5 : soft ? 2 : 1) * (1.2 - 0.4 * this.velocity)
      this.rise = 1 - Math.exp(-CONTROL / (attack * rate))
      this.scoop = -(m.scoop[0] + (m.scoop[1] - m.scoop[0]) * this.noise.unit()) * (soft ? 0.5 : 1)
      this.scoopK = 1 - Math.exp(-CONTROL / (m.settle * rate))
      this.blipLeft = Math.round(0.018 * rate) * (soft ? 0 : 1)
      if (this.pressure < 0.02) {
        this.pc = 1
        this.ps = 0
        this.amp.fill(0)
        this.band.reset()
        this.vibPhase = 0
      }
      if ((flags & F_STACCATO) !== 0) this.hold = Math.min(this.hold, Math.round(0.12 * rate))
    }
    this.band.bandpass(m.breathHz, 0.8, rate)
    this.tick = 0
  }

  noteOff(): void {
    this.goal = 0
    this.rise = 1 - Math.exp(-CONTROL / (this.model.release * this.rate))
    this.decaying = true
  }

  private control(): void {
    const m = this.model
    const rate = this.rate
    this.pressure += (this.goal - this.pressure) * this.rise
    this.hz += (this.target - this.hz) * this.glideK
    this.scoop -= this.scoop * this.scoopK
    this.drift += (this.wander.next() * m.drift - this.drift) * 0.02
    const seconds = this.age / rate
    let vib = 0
    if (this.vibDepth > 0 && seconds > this.vibOnset) {
      const grow = Math.min(1, (seconds - this.vibOnset) / 0.3)
      const rateHz = this.vibRate * (1 + 0.1 * Math.min(1, this.age / Math.max(1, this.age + this.hold)))
      this.vibPhase = (this.vibPhase + (TAU * rateHz * CONTROL) / rate) % TAU
      vib = this.vibDepth * grow * Math.sin(this.vibPhase)
    }
    const f = this.hz * 2 ** ((this.scoop + this.drift + vib) / 1200)
    const w = (TAU * f) / rate
    this.cw = Math.cos(w)
    this.sw = Math.sin(w)
    const limit = Math.min(0.45 * rate, 8000)
    const count = Math.max(1, Math.min(MAX_PARTIALS, Math.floor(limit / f)))
    const p = this.pressure
    const v = this.velocity
    const cutoff = m.cutoff + m.cutoffRange * p * v
    const level = m.gain * p * (0.15 + 0.85 * v)
    for (let k = 0; k < MAX_PARTIALS; k++) {
      let a = 0
      if (k < count) {
        const r = (f * (k + 1)) / cutoff
        a = (level * this.weight[k]!) / (1 + r ** m.slope)
      }
      this.step[k] = (a - this.amp[k]!) / CONTROL
    }
    // Partials just dropped above the limit still ramp down this block.
    this.partials = Math.max(count, this.lastCount)
    this.lastCount = count
    this.tick = CONTROL
  }

  render(out: Float64Array, from: number, to: number): void {
    const amp = this.amp
    const step = this.step
    const m = this.model
    const band = this.band
    for (let i = from; i < to; i++) {
      if (this.tick === 0) this.control()
      this.tick--
      const c = this.pc * this.cw - this.ps * this.sw
      const s = this.pc * this.sw + this.ps * this.cw
      this.pc = c
      this.ps = s
      const twoC = 2 * c
      let prev = 0
      let cur = s
      let y = 0
      const count = this.partials
      for (let k = 0; k < count; k++) {
        amp[k]! += step[k]!
        y += amp[k]! * cur
        const next = twoC * cur - prev
        prev = cur
        cur = next
      }
      let air = this.noise.white() * m.breath * this.pressure
      if (this.blipLeft > 0) {
        air += this.noise.white() * m.blip * this.velocity * (this.blipLeft / (0.018 * this.rate))
        this.blipLeft--
      }
      out[i] = y + band.run(air)
      this.age++
      if (this.hold > 0 && --this.hold === 0) this.noteOff()
    }
    // Keep the phasor on the unit circle against rounding.
    const fix = 1.5 - 0.5 * (this.pc * this.pc + this.ps * this.ps)
    this.pc = flush(this.pc * fix)
    this.ps = flush(this.ps * fix)
  }

  override canEnd(): boolean {
    return this.decaying && this.pressure < 1e-3
  }
}
