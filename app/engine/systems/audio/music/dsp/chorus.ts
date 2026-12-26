// Three slowly moving taps on one delay line, shared by every pad note, so two
// saws per note sound like a section rather than one player.
import { DelayLine, TAU } from './util'

const TAPS = [0.009, 0.014, 0.02]
const DEPTH = 0.0012
const RATES = [0.31, 0.47, 0.73]
const WET = 0.45

export class Chorus {
  private readonly line: DelayLine
  private readonly base = new Float64Array(3)
  private readonly depth: number
  private readonly c = new Float64Array(3)
  private readonly s = new Float64Array(3)
  private readonly rc = new Float64Array(3)
  private readonly rs = new Float64Array(3)

  constructor(rate: number) {
    this.line = new DelayLine(Math.ceil((TAPS[2]! + DEPTH) * rate) + 4)
    this.depth = DEPTH * rate
    for (let k = 0; k < 3; k++) {
      this.base[k] = TAPS[k]! * rate
      this.c[k] = Math.cos(k * 2.1)
      this.s[k] = Math.sin(k * 2.1)
      const w = (TAU * RATES[k]!) / rate
      this.rc[k] = Math.cos(w)
      this.rs[k] = Math.sin(w)
    }
  }

  clear(): void {
    this.line.clear()
  }

  /** Adds the section spread to `left` and `right` in place, frames 0 to `n`. */
  process(left: Float64Array, right: Float64Array, n: number): void {
    const line = this.line
    for (let i = 0; i < n; i++) {
      line.write((left[i]! + right[i]!) * 0.5)
      let t0 = 0
      let t1 = 0
      let t2 = 0
      for (let k = 0; k < 3; k++) {
        const c = this.c[k]! * this.rc[k]! - this.s[k]! * this.rs[k]!
        const s = this.c[k]! * this.rs[k]! + this.s[k]! * this.rc[k]!
        this.c[k] = c
        this.s[k] = s
        const tap = line.linear(this.base[k]! + this.depth * s)
        if (k === 0) t0 = tap
        else if (k === 1) t1 = tap
        else t2 = tap
      }
      left[i]! += WET * 0.5 * (t0 + t2)
      right[i]! += WET * 0.5 * (t1 + t2)
    }
    for (let k = 0; k < 3; k++) {
      const fix = 1.5 - 0.5 * (this.c[k]! * this.c[k]! + this.s[k]! * this.s[k]!)
      this.c[k]! *= fix
      this.s[k]! *= fix
    }
  }
}
