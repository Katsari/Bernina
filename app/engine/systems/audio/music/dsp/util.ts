// Small DSP parts shared by the voices. Nothing here allocates after construction,
// and nothing touches the DOM, so the same code runs in the worklet and in Node.

export const TAU = Math.PI * 2
/** Samples between control-rate updates inside a voice. */
export const CONTROL = 16

/** Values this small are set to zero in feedback loops: denormal floats are slow on x86. */
export const flush = (x: number): number => (x > 1e-15 || x < -1e-15 ? x : 0)

export const centsToRatio = (cents: number): number => 2 ** (cents / 1200)

/** xorshift32 white noise, -1 to 1. */
export class Noise {
  private s: number

  constructor(seed: number) {
    this.s = seed >>> 0 || 0x9e3779b9
  }

  seed(seed: number): void {
    this.s = seed >>> 0 || 0x9e3779b9
  }

  white(): number {
    let s = this.s
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    this.s = s
    return s * 4.656612873077393e-10
  }

  /** 0 to 1. */
  unit(): number {
    return this.white() * 0.5 + 0.5
  }
}

/**
 * Voss-McCartney 1/f noise: eight rows of held random values, one row redrawn
 * per step by the trailing zeros of a counter. Roughly -1 to 1.
 */
export class PinkSteps {
  private readonly rows = new Float64Array(8)
  private sum = 0
  private count = 0

  constructor(private readonly noise: Noise) {
    for (let r = 0; r < 8; r++) {
      this.rows[r] = noise.white()
      this.sum += this.rows[r]!
    }
  }

  next(): number {
    this.count = (this.count + 1) & 0xff
    let r = 0
    let c = this.count
    while (r < 7 && (c & 1) === 0) {
      c >>= 1
      r++
    }
    const fresh = this.noise.white()
    this.sum += fresh - this.rows[r]!
    this.rows[r] = fresh
    return (this.sum + this.noise.white()) / 3
  }
}

/** A power-of-two ring buffer read at a whole or fractional delay. */
export class DelayLine {
  readonly buf: Float64Array
  private readonly mask: number
  private w = 0

  constructor(maxDelay: number) {
    let size = 8
    while (size < maxDelay + 8) size *= 2
    this.buf = new Float64Array(size)
    this.mask = size - 1
  }

  clear(): void {
    this.buf.fill(0)
  }

  write(x: number): void {
    this.buf[this.w] = x
    this.w = (this.w + 1) & this.mask
  }

  /** The sample written `d` writes ago, `d` a whole number of at least 1. */
  at(d: number): number {
    return this.buf[(this.w - d) & this.mask]!
  }

  /** Linear interpolation, `d` at least 1. */
  linear(d: number): number {
    const k = Math.floor(d)
    const f = d - k
    const b = this.buf[(this.w - k) & this.mask]!
    const c = this.buf[(this.w - k - 1) & this.mask]!
    return b + f * (c - b)
  }

  /** Cubic Hermite interpolation, `d` at least 2. */
  hermite(d: number): number {
    const k = Math.floor(d)
    const t = d - k
    const m = this.mask
    const w = this.w
    const a = this.buf[(w - k + 1) & m]!
    const b = this.buf[(w - k) & m]!
    const c = this.buf[(w - k - 1) & m]!
    const e = this.buf[(w - k - 2) & m]!
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - e + t * (3 * (b - c) + e - a)))
  }
}

/** One-pole low-pass coefficient for a cutoff in hertz. */
export const onePole = (hz: number, rate: number): number => 1 - Math.exp((-TAU * hz) / rate)

/** A biquad in transposed direct form II. */
export class Biquad {
  b0 = 1
  b1 = 0
  b2 = 0
  a1 = 0
  a2 = 0
  private z1 = 0
  private z2 = 0

  reset(): void {
    this.z1 = 0
    this.z2 = 0
  }

  run(x: number): number {
    const y = this.b0 * x + this.z1
    this.z1 = flush(this.b1 * x - this.a1 * y + this.z2)
    this.z2 = flush(this.b2 * x - this.a2 * y)
    return y
  }

  private set(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): this {
    this.b0 = b0 / a0
    this.b1 = b1 / a0
    this.b2 = b2 / a0
    this.a1 = a1 / a0
    this.a2 = a2 / a0
    return this
  }

  lowpass(hz: number, q: number, rate: number): this {
    const w = (TAU * hz) / rate
    const c = Math.cos(w)
    const alpha = Math.sin(w) / (2 * q)
    return this.set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha)
  }

  highpass(hz: number, q: number, rate: number): this {
    const w = (TAU * hz) / rate
    const c = Math.cos(w)
    const alpha = Math.sin(w) / (2 * q)
    return this.set((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha)
  }

  /** Peak gain 1 at the centre. */
  bandpass(hz: number, q: number, rate: number): this {
    const w = (TAU * hz) / rate
    const c = Math.cos(w)
    const alpha = Math.sin(w) / (2 * q)
    return this.set(alpha, 0, -alpha, 1 + alpha, -2 * c, 1 - alpha)
  }

  peaking(hz: number, q: number, db: number, rate: number): this {
    const a = 10 ** (db / 40)
    const w = (TAU * hz) / rate
    const c = Math.cos(w)
    const alpha = Math.sin(w) / (2 * q)
    return this.set(1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a)
  }

  lowShelf(hz: number, db: number, rate: number): this {
    const a = 10 ** (db / 40)
    const w = (TAU * hz) / rate
    const c = Math.cos(w)
    const alpha = (Math.sin(w) / 2) * Math.SQRT2
    const s = 2 * Math.sqrt(a) * alpha
    return this.set(a * (a + 1 - (a - 1) * c + s), 2 * a * (a - 1 - (a + 1) * c), a * (a + 1 - (a - 1) * c - s), a + 1 + (a - 1) * c + s, -2 * (a - 1 + (a + 1) * c), a + 1 + (a - 1) * c - s)
  }

  highShelf(hz: number, db: number, rate: number): this {
    const a = 10 ** (db / 40)
    const w = (TAU * hz) / rate
    const c = Math.cos(w)
    const alpha = (Math.sin(w) / 2) * Math.SQRT2
    const s = 2 * Math.sqrt(a) * alpha
    return this.set(a * (a + 1 + (a - 1) * c + s), -2 * a * (a - 1 + (a + 1) * c), a * (a + 1 + (a - 1) * c - s), a + 1 - (a - 1) * c + s, 2 * (a - 1 - (a + 1) * c), a + 1 - (a - 1) * c - s)
  }
}

/**
 * The topology-preserving state-variable filter (Simper), stable while its
 * cutoff moves. `tune` sets the cutoff; `low` runs one sample.
 */
export class Svf {
  private ic1 = 0
  private ic2 = 0
  private a1 = 1
  private a2 = 0
  private a3 = 0

  reset(): void {
    this.ic1 = 0
    this.ic2 = 0
  }

  tune(hz: number, q: number, rate: number): void {
    const g = Math.tan((Math.PI * Math.min(hz, rate * 0.45)) / rate)
    const k = 1 / q
    this.a1 = 1 / (1 + g * (g + k))
    this.a2 = g * this.a1
    this.a3 = g * this.a2
  }

  low(x: number): number {
    const v3 = x - this.ic2
    const v1 = this.a1 * this.ic1 + this.a2 * v3
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3
    this.ic1 = flush(2 * v1 - this.ic1)
    this.ic2 = flush(2 * v2 - this.ic2)
    return v2
  }
}

/** The PolyBLEP correction for a step at phase 0 of an oscillator advancing `dt` per sample. */
export function blep(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt
    return x + x - x * x - 1
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt
    return x * x + x + x + 1
  }
  return 0
}

/** Constant-power pan gains for -1 (left) to 1 (right), written into `out`. */
export function panGains(pan: number, out: Float64Array): void {
  const p = pan < -1 ? -1 : pan > 1 ? 1 : pan
  const a = ((p + 1) * Math.PI) / 4
  out[0] = Math.cos(a)
  out[1] = Math.sin(a)
}

/** Seconds of a T60 decay to the per-sample gain. */
export const decayPerSample = (t60: number, rate: number): number => (t60 > 0 ? 10 ** (-3 / (t60 * rate)) : 0)
