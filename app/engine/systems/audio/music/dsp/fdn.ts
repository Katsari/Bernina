// One shared stereo reverb: eight delay lines mixed by a Hadamard matrix, a one-pole
// damping filter per line, four input-diffusion allpasses and a few early
// reflections. It runs at half the sample rate. Four of its lines move slowly in
// length so the tail never rings metallic.
import { Room } from '../protocol'
import { DelayLine, flush, TAU } from './util'

export interface RoomPreset {
  /** Seconds to fall 60 dB at low and middle frequencies, and the share of that at the top. */
  t60: number
  high: number
  /** Scales the delay line lengths. */
  size: number
  predelay: number
  /** Early reflections: seconds, level, side (-1 left, 1 right). */
  early: readonly (readonly [number, number, number])[]
  wet: number
}

export const ROOMS: Record<Room, RoomPreset> = {
  // The valley: long, open, with a few late walls rather than a dense room.
  [Room.Valley]: {
    t60: 3.5,
    high: 0.35,
    size: 1.25,
    predelay: 0.03,
    early: [
      [0.061, 0.3, -1],
      [0.097, 0.26, 1],
      [0.149, 0.2, -0.6],
      [0.221, 0.14, 0.7],
    ],
    wet: 1,
  },
  [Room.Descent]: {
    t60: 2.5,
    high: 0.4,
    size: 1,
    predelay: 0.022,
    early: [
      [0.037, 0.3, -1],
      [0.059, 0.25, 1],
      [0.101, 0.18, -0.5],
    ],
    wet: 0.95,
  },
  [Room.Church]: {
    t60: 2.5,
    high: 0.3,
    size: 0.9,
    predelay: 0.018,
    early: [
      [0.011, 0.35, -1],
      [0.017, 0.32, 1],
      [0.023, 0.3, -0.4],
      [0.031, 0.28, 0.6],
      [0.043, 0.24, -0.8],
      [0.052, 0.22, 0.9],
      [0.061, 0.2, -0.2],
      [0.074, 0.17, 0.3],
    ],
    wet: 1.1,
  },
  [Room.Forest]: {
    t60: 1.2,
    high: 0.3,
    size: 0.6,
    predelay: 0.008,
    early: [
      [0.009, 0.25, 1],
      [0.016, 0.22, -1],
      [0.027, 0.18, 0.5],
      [0.041, 0.13, -0.5],
    ],
    wet: 0.8,
  },
  [Room.Piazza]: {
    t60: 1.8,
    high: 0.35,
    size: 0.8,
    predelay: 0.015,
    early: [
      [0.019, 0.3, -1],
      [0.033, 0.28, 1],
      [0.052, 0.22, -0.3],
      [0.071, 0.18, 0.5],
      [0.093, 0.14, -0.7],
    ],
    wet: 0.9,
  },
}

/** Line lengths in samples at 24 kHz for size 1: 43 to 121 ms, no two sharing a factor. */
const LINES = [1031, 1327, 1523, 1801, 2053, 2311, 2621, 2903]
const DIFFUSERS = [142, 107, 379, 277]
const DIFFUSION = [0.75, 0.75, 0.625, 0.625]
/** Which lines wander, their rates in hertz, and the depth in samples. */
const WANDER_RATES = [0.13, 0, 0, 0.21, 0, 0.31, 0, 0.17]
const WANDER_DEPTH = 3
/** Signs of each line in the left and right outputs, chosen so the two are uncorrelated. */
const LEFT = [1, 1, -1, -1, 1, -1, 1, -1]
const RIGHT = [1, -1, 1, -1, -1, 1, 1, -1]
const SCALE = 1 / Math.sqrt(8)

export class Fdn {
  private readonly rate: number
  private readonly lines: DelayLine[] = []
  private readonly length = new Float64Array(8)
  private readonly gain = new Float64Array(8)
  private readonly damp = new Float64Array(8)
  private readonly lp = new Float64Array(8)
  private readonly y = new Float64Array(8)
  private readonly diffusers: DelayLine[] = []
  private readonly diffuserLength = new Int32Array(4)
  private readonly pre: DelayLine
  private readonly earlyAt = new Float64Array(8)
  private readonly earlyL = new Float64Array(8)
  private readonly earlyR = new Float64Array(8)
  private earlyCount = 0
  private predelay = 1
  private wet = 1
  /** LFO phasors of the wandering lines. */
  private readonly lfoC = new Float64Array(8)
  private readonly lfoS = new Float64Array(8)
  private readonly lfoRc = new Float64Array(8)
  private readonly lfoRs = new Float64Array(8)
  private lastL = 0
  private lastR = 0
  /** Largest output in the last block, to know when the tail has died. */
  level = 0

  constructor(sampleRate: number, room: Room = Room.Valley) {
    this.rate = sampleRate / 2
    const scale = this.rate / 24000
    for (let i = 0; i < 8; i++) this.lines.push(new DelayLine(Math.ceil(LINES[i]! * scale * 1.3) + WANDER_DEPTH + 4))
    for (let i = 0; i < 4; i++) this.diffusers.push(new DelayLine(Math.ceil(DIFFUSERS[i]! * scale * 1.3) + 4))
    this.pre = new DelayLine(Math.ceil(0.3 * this.rate))
    for (let i = 0; i < 8; i++) {
      const w = (TAU * WANDER_RATES[i]!) / this.rate
      this.lfoC[i] = 1
      this.lfoS[i] = 0
      this.lfoRc[i] = Math.cos(w)
      this.lfoRs[i] = Math.sin(w)
    }
    this.setRoom(room)
  }

  setRoom(room: Room): void {
    const p = ROOMS[room]
    const scale = (this.rate / 24000) * p.size
    for (let i = 0; i < 8; i++) {
      const m = Math.round(LINES[i]! * scale) | 1
      this.length[i] = m
      const g = 10 ** ((-3 * m) / (p.t60 * this.rate))
      const gh = 10 ** ((-3 * m) / (p.t60 * p.high * this.rate))
      const q = gh / g
      this.gain[i] = g
      this.damp[i] = (1 - q) / (1 + q)
    }
    for (let i = 0; i < 4; i++) this.diffuserLength[i] = Math.max(2, Math.round(DIFFUSERS[i]! * scale))
    this.predelay = Math.max(1, Math.round(p.predelay * this.rate))
    this.earlyCount = Math.min(8, p.early.length)
    for (let k = 0; k < this.earlyCount; k++) {
      const [at, level, side] = p.early[k]!
      this.earlyAt[k] = Math.max(1, Math.round(at * this.rate))
      const a = ((side + 1) * Math.PI) / 4
      this.earlyL[k] = level * Math.cos(a)
      this.earlyR[k] = level * Math.sin(a)
    }
    this.wet = p.wet
  }

  clear(): void {
    for (const line of this.lines) line.clear()
    for (const d of this.diffusers) d.clear()
    this.pre.clear()
    this.lp.fill(0)
    this.lastL = 0
    this.lastR = 0
    this.level = 0
  }

  /** Adds the reverb of `inL` and `inR` into `outL` and `outR`, frames `0` to `n`, `n` even. */
  process(inL: Float64Array, inR: Float64Array, outL: Float64Array, outR: Float64Array, n: number): void {
    const lines = this.lines
    const len = this.length
    const gain = this.gain
    const damp = this.damp
    const lp = this.lp
    const y = this.y
    const pre = this.pre
    let level = 0
    for (let i = 0; i < n; i += 2) {
      const x = (inL[i]! + inR[i]! + inL[i + 1]! + inR[i + 1]!) * 0.25
      pre.write(x)
      let eL = 0
      let eR = 0
      for (let k = 0; k < this.earlyCount; k++) {
        const s = pre.at(this.earlyAt[k]!)
        eL += s * this.earlyL[k]!
        eR += s * this.earlyR[k]!
      }
      let d = pre.at(this.predelay)
      for (let k = 0; k < 4; k++) {
        const line = this.diffusers[k]!
        const g = DIFFUSION[k]!
        const delayed = line.at(this.diffuserLength[k]!)
        const v = d + g * delayed
        line.write(flush(v))
        d = delayed - g * v
      }
      for (let k = 0; k < 8; k++) {
        let m = len[k]!
        if (WANDER_RATES[k]! > 0) {
          const c = this.lfoC[k]!
          const s = this.lfoS[k]!
          this.lfoC[k] = c * this.lfoRc[k]! - s * this.lfoRs[k]!
          this.lfoS[k] = c * this.lfoRs[k]! + s * this.lfoRc[k]!
          m += WANDER_DEPTH * s
        }
        const s = WANDER_RATES[k]! > 0 ? lines[k]!.linear(m) : lines[k]!.at(m)
        const f = flush(s + damp[k]! * (lp[k]! - s))
        lp[k] = f
        y[k] = f * gain[k]!
      }
      // Hadamard mixing, unrolled as three butterfly stages.
      let a0 = y[0]! + y[1]!
      let a1 = y[0]! - y[1]!
      let a2 = y[2]! + y[3]!
      let a3 = y[2]! - y[3]!
      let a4 = y[4]! + y[5]!
      let a5 = y[4]! - y[5]!
      let a6 = y[6]! + y[7]!
      let a7 = y[6]! - y[7]!
      const b0 = a0 + a2
      const b2 = a0 - a2
      const b1 = a1 + a3
      const b3 = a1 - a3
      const b4 = a4 + a6
      const b6 = a4 - a6
      const b5 = a5 + a7
      const b7 = a5 - a7
      a0 = (b0 + b4) * SCALE
      a4 = (b0 - b4) * SCALE
      a1 = (b1 + b5) * SCALE
      a5 = (b1 - b5) * SCALE
      a2 = (b2 + b6) * SCALE
      a6 = (b2 - b6) * SCALE
      a3 = (b3 + b7) * SCALE
      a7 = (b3 - b7) * SCALE
      lines[0]!.write(a0 + d)
      lines[1]!.write(a1 - d)
      lines[2]!.write(a2 + d)
      lines[3]!.write(a3 - d)
      lines[4]!.write(a4 + d)
      lines[5]!.write(a5 - d)
      lines[6]!.write(a6 + d)
      lines[7]!.write(a7 - d)
      let l = 0
      let r = 0
      for (let k = 0; k < 8; k++) {
        l += y[k]! * LEFT[k]!
        r += y[k]! * RIGHT[k]!
      }
      l = (l * 0.35 + eL) * this.wet
      r = (r * 0.35 + eR) * this.wet
      outL[i]! += 0.5 * (this.lastL + l)
      outR[i]! += 0.5 * (this.lastR + r)
      outL[i + 1]! += l
      outR[i + 1]! += r
      this.lastL = l
      this.lastR = r
      const al = l < 0 ? -l : l
      if (al > level) level = al
    }
    this.level = level
    // The LFO phasors drift in length from rounding; pull them back to the unit circle once a block.
    for (let k = 0; k < 8; k++) {
      const c = this.lfoC[k]!
      const s = this.lfoS[k]!
      const fix = 1.5 - 0.5 * (c * c + s * s)
      this.lfoC[k] = c * fix
      this.lfoS[k] = s * fix
    }
  }
}
