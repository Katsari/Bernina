// Plucked strings by the extended Karplus-Strong method (Jaffe and Smith): a delay
// line tuned by a first-order allpass, a one-pole loss filter set from two decay
// times, and an excitation that already holds the instrument's body (commuted
// synthesis), shaped per note by a pluck-position comb and a brightness filter.
import { R_DUR, R_EXTRA, R_HZ, R_VEL } from '../protocol'
import { DelayLine, flush, Noise, onePole, TAU } from './util'
import { Voice } from './voice'

export interface PluckModel {
  /** T60 in seconds of the fundamental at middle C, and its factor per octave up. */
  t60: number
  t60Octave: number
  /** T60 near the 8th harmonic as a share of the fundamental's. */
  highDecay: number
  /** Body modes of the excitation: hertz, T60 in seconds, level. */
  body: readonly (readonly [number, number, number])[]
  /** Level of the direct impulse of finger or plectrum against the body's ring. */
  strike: number
  /** Share of the string length from the bridge, drawn per note between the two. */
  position: readonly [number, number]
  /** Cutoff of the excitation at velocity 0 and 1, hertz. */
  bright: readonly [number, number]
  /** T60 after the note is let go; 0 lets the string ring out. */
  damp: number
  gain: number
}

/** Concert harp: gut and nylon strings plucked near the middle with the finger pad, a long ring. */
export const HARP: PluckModel = {
  t60: 5.5,
  t60Octave: 0.62,
  highDecay: 0.18,
  body: [
    [155, 0.09, 0.5],
    [280, 0.07, 0.8],
    [420, 0.05, 0.6],
    [640, 0.04, 0.45],
    [930, 0.03, 0.3],
    [1350, 0.025, 0.18],
    [2100, 0.02, 0.1],
  ],
  strike: 0.6,
  position: [0.22, 0.34],
  bright: [900, 4200],
  damp: 0.5,
  gain: 1.6,
}

/** Nylon-string guitar plucked a fifth of the way from the bridge. */
export const GUITAR: PluckModel = {
  t60: 3.2,
  t60Octave: 0.7,
  highDecay: 0.14,
  body: [
    [98, 0.12, 0.9],
    [204, 0.08, 1],
    [255, 0.06, 0.6],
    [390, 0.05, 0.5],
    [530, 0.04, 0.35],
    [820, 0.03, 0.25],
    [1150, 0.02, 0.15],
    [2000, 0.015, 0.08],
  ],
  strike: 0.8,
  position: [0.13, 0.2],
  bright: [1400, 5000],
  damp: 0.25,
  gain: 1.5,
}

/** Double bass pizzicato: a heavy body thump and a short ring, damped at the note's end. */
export const PIZZICATO: PluckModel = {
  t60: 1.9,
  t60Octave: 0.75,
  highDecay: 0.22,
  body: [
    [62, 0.15, 1],
    [108, 0.1, 0.8],
    [175, 0.07, 0.6],
    [290, 0.05, 0.4],
    [460, 0.04, 0.25],
    [800, 0.02, 0.1],
  ],
  strike: 0.7,
  position: [0.14, 0.2],
  bright: [1100, 3200],
  damp: 0.22,
  gain: 2.6,
}

/** Mandolin: paired steel strings struck near the bridge with a plectrum, bright and short. */
export const MANDOLIN: PluckModel = {
  t60: 1.6,
  t60Octave: 0.7,
  highDecay: 0.25,
  body: [
    [180, 0.08, 0.7],
    [320, 0.06, 1],
    [480, 0.05, 0.6],
    [760, 0.04, 0.5],
    [1200, 0.03, 0.35],
    [2100, 0.02, 0.2],
  ],
  strike: 1,
  position: [0.1, 0.14],
  bright: [2500, 7000],
  damp: 0.12,
  gain: 1.1,
}

/**
 * A felt piano: one string of a unison pair, struck by a felt-covered hammer,
 * so the tone is soft and round with a long two-stage ring; the soundboard is
 * the excitation's body.
 */
export const FELT_PIANO: PluckModel = {
  t60: 7,
  t60Octave: 0.6,
  highDecay: 0.12,
  body: [
    [110, 0.12, 0.6],
    [230, 0.1, 0.8],
    [390, 0.08, 0.6],
    [620, 0.06, 0.45],
    [950, 0.05, 0.3],
    [1500, 0.04, 0.2],
    [2400, 0.03, 0.1],
  ],
  strike: 0.8,
  position: [0.11, 0.13],
  bright: [700, 2600],
  damp: 0.35,
  gain: 1.3,
}

/** An excitation table: the body's ring plus the strike, about 70 ms. */
export function buildExcitation(model: PluckModel, rate: number, seed: number): Float64Array {
  const n = Math.round(0.07 * rate)
  const out = new Float64Array(n)
  const noise = new Noise(seed)
  // The finger's contact: a smooth pulse of about half a millisecond, then a little friction noise.
  const pulse = Math.max(2, Math.round(0.0005 * rate))
  for (let i = 0; i < pulse; i++) out[i] = (model.strike * (1 - Math.cos((2 * Math.PI * (i + 0.5)) / pulse))) / 2
  for (let i = 1; i < n; i++) out[i]! += model.strike * 0.2 * noise.white() * Math.exp(-i / (0.001 * rate))
  let peak = 0
  const ring = new Float64Array(n)
  for (const [hz, t60, level] of model.body) {
    const decay = Math.log(1000) / (0.5 * t60)
    for (let i = 0; i < n; i++) ring[i]! += level * Math.exp((-decay * i) / rate) * Math.sin((TAU * hz * i) / rate)
  }
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(ring[i]!))
  // The ring colours the pluck without letting one mode decide how loud a note is.
  for (let i = 0; i < n; i++) out[i]! += (0.12 * ring[i]!) / peak
  // A fade over the last 10 ms so the table's end is no step.
  const tail = Math.round(0.01 * rate)
  for (let i = n - tail; i < n; i++) out[i]! *= (n - i) / tail
  return out
}

/** Per-period gain at DC and the one-pole coefficient for a T60 at f0 and a shorter one at the 8th harmonic. */
export function lossFilter(f0: number, t60: number, t60High: number, rate: number): { g: number; a: number } {
  const g = 10 ** (-3 / (t60 * f0))
  const gh = 10 ** (-3 / (t60High * f0))
  const r = Math.min(0.999999, gh / g)
  const w = Math.min(Math.PI * 0.9, (TAU * 8 * f0) / rate)
  const c = Math.cos(w)
  const r2 = r * r
  const qa = 1 - r2
  const qb = -2 + 2 * r2 * c
  const disc = qb * qb - 4 * qa * qa
  const a = disc > 0 ? (-qb - Math.sqrt(disc)) / (2 * qa) : 0
  return { g, a: Math.max(0, Math.min(0.95, a)) }
}

/** Phase delay in samples of the one-pole low-pass `(1 - a) / (1 - a z^-1)` at `w` radians per sample. */
const onePoleDelay = (a: number, w: number): number => Math.atan2(a * Math.sin(w), 1 - a * Math.cos(w)) / w

/** Phase delay of the first-order allpass `(c + z^-1) / (1 + c z^-1)` at `w`. */
const allpassDelay = (c: number, w: number): number => {
  const num = Math.atan2(-Math.sin(w), c + Math.cos(w))
  const den = Math.atan2(-c * Math.sin(w), 1 + c * Math.cos(w))
  return -(num - den) / w
}

export class PluckVoice extends Voice {
  private readonly line: DelayLine
  private readonly noise: Noise
  private excitation: Float64Array = new Float64Array(1)
  private model: PluckModel = HARP
  private length = 100
  private ap = 0
  private apX = 0
  private apY = 0
  private b = 0
  private a = 0
  private lp = 0
  private brightA = 0
  private brightY = 0
  private brightZ = 0
  private exciteAt = 0
  private comb = 0
  private hold = 0
  private f0 = 220
  private gain = 1

  constructor(rate: number, seed: number) {
    super(rate)
    this.line = new DelayLine(Math.ceil(rate / 30))
    this.noise = new Noise(seed)
  }

  setModel(model: PluckModel, excitation: Float64Array): void {
    this.model = model
    this.excitation = excitation
  }

  start(rec: Float64Array, o: number): void {
    const model = this.model
    const rate = this.rate
    const f0 = Math.max(30, Math.min(rate / 8, rec[o + R_HZ]!))
    this.f0 = f0
    const v = rec[o + R_VEL]!
    const t60 = model.t60 * model.t60Octave ** Math.log2(f0 / 261.63)
    this.setLoss(t60, t60 * model.highDecay)
    const w = (TAU * f0) / rate
    const total = rate / f0 - onePoleDelay(this.a, w)
    this.length = Math.floor(total - 0.3)
    this.ap = this.tuneAllpass(total - this.length, w)
    const extra = rec[o + R_EXTRA]!
    const position = extra > 0 ? extra : model.position[0] + (model.position[1] - model.position[0]) * this.noise.unit()
    this.comb = Math.max(1, Math.round(position * (rate / f0)))
    const bright = model.bright[0] + (model.bright[1] - model.bright[0]) * v * v
    this.brightA = onePole(Math.min(bright, f0 * 24), rate)
    this.line.clear()
    this.apX = 0
    this.apY = 0
    this.lp = 0
    this.brightY = 0
    this.brightZ = 0
    this.exciteAt = 0
    this.hold = Math.round(rec[o + R_DUR]! * rate)
    // A short string gathers less of the pluck's energy; a player evens that out by ear.
    const evenOut = Math.min(3, Math.max(0.5, Math.sqrt(f0 / 261.63)))
    this.gain = model.gain * (0.25 + 0.75 * v) * evenOut
    this.decaying = true
  }

  private setLoss(t60: number, t60High: number): void {
    const { g, a } = lossFilter(this.f0, t60, t60High, this.rate)
    this.a = a
    this.b = g * (1 - a)
  }

  /** The allpass coefficient whose phase delay at `w` is `delta` samples, by Newton steps from the low-frequency guess. */
  private tuneAllpass(delta: number, w: number): number {
    let c = (1 - delta) / (1 + delta)
    for (let k = 0; k < 4; k++) {
      const err = allpassDelay(c, w) - delta
      const slope = (allpassDelay(c + 1e-4, w) - allpassDelay(c - 1e-4, w)) / 2e-4
      if (slope === 0) break
      c -= err / slope
      c = Math.max(-0.95, Math.min(0.95, c))
    }
    return c
  }

  noteOff(): void {
    if (this.model.damp > 0) this.setLoss(this.model.damp, this.model.damp * 0.5)
  }

  render(out: Float64Array, from: number, to: number): void {
    const line = this.line
    const exc = this.excitation
    const n = exc.length
    const len = this.length
    const c = this.ap
    let b = this.b
    let a = this.a
    const ba = this.brightA
    const comb = this.comb
    const gain = this.gain
    let apX = this.apX
    let apY = this.apY
    let lp = this.lp
    let by = this.brightY
    let bz = this.brightZ
    let k = this.exciteAt
    for (let i = from; i < to; i++) {
      let x = 0
      if (k < n) {
        x = exc[k]! - (k >= comb ? exc[k - comb]! : 0)
        k++
      }
      // Two poles, so the pluck's top falls at 12 dB an octave as a finger's does.
      by += ba * (x - by)
      bz += ba * (by - bz)
      const v = line.at(len)
      const y1 = c * v + apX - c * apY
      apX = v
      apY = flush(y1)
      lp = flush(b * apY + a * lp)
      const y = bz + lp
      line.write(y)
      out[i] = y * gain
      if (--this.hold === 0) {
        this.noteOff()
        b = this.b
        a = this.a
      }
    }
    this.apX = apX
    this.apY = apY
    this.lp = lp
    this.brightY = by
    this.brightZ = bz
    this.exciteAt = k
  }
}
