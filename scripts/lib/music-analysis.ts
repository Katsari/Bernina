/**
 * Node-side tools for the worklet score: render note records through the DSP
 * engine directly, write WAV files, and measure pitch, decay and brightness.
 * Shared by `scripts/music-lab.ts` and the music tests.
 */
import { writeFileSync } from 'node:fs'
import { Conductor, type Piece, type PieceOptions, type Sink } from '../../app/engine/systems/audio/music/conductor'
import { Engine } from '../../app/engine/systems/audio/music/dsp/engine'
import { C_HUSH, R_DUR, R_EXTRA, R_FLAGS, R_GLIDE, R_HZ, R_INST, R_PAN, R_PART, R_PHRASE, R_TIME, R_VEL, R_VIB_DEPTH, R_VIB_ONSET, R_VIB_RATE, RECORD } from '../../app/engine/systems/audio/music/protocol'

export const RATE = 48000

export interface NoteSpec {
  time: number
  inst: number
  hz: number
  vel?: number
  dur?: number
  flags?: number
  pan?: number
  part?: number
  phrase?: number
  vibDepth?: number
  vibRate?: number
  vibOnset?: number
  glide?: number
  extra?: number
}

export function records(notes: NoteSpec[]): Float64Array {
  const out = new Float64Array(notes.length * RECORD)
  notes.forEach((n, k) => {
    const o = k * RECORD
    out[o + R_TIME] = n.time
    out[o + R_INST] = n.inst
    out[o + R_HZ] = n.hz
    out[o + R_VEL] = n.vel ?? 0.7
    out[o + R_DUR] = n.dur ?? 1
    out[o + R_FLAGS] = n.flags ?? 0
    out[o + R_PAN] = n.pan ?? 0
    out[o + R_PART] = n.part ?? -1
    out[o + R_PHRASE] = n.phrase ?? 0
    out[o + R_VIB_DEPTH] = n.vibDepth ?? 0
    out[o + R_VIB_RATE] = n.vibRate ?? 5.5
    out[o + R_VIB_ONSET] = n.vibOnset ?? 0.3
    out[o + R_GLIDE] = n.glide ?? 0
    out[o + R_EXTRA] = n.extra ?? 0
  })
  return out
}

export interface Rendered {
  left: Float32Array
  right: Float32Array
  rate: number
  /** Wall-clock nanoseconds per frame spent in `Engine.process`. */
  nsPerFrame: number
  engine: Engine
}

/** Renders `seconds` of the engine with `notes` queued at the start. `dry` turns the reverb send off. */
export function renderNotes(notes: NoteSpec[] | Float64Array, seconds: number, options: { seed?: number; master?: number; dry?: boolean } = {}): Rendered {
  const engine = new Engine(RATE, options.seed ?? 1)
  engine.master = options.master ?? 1
  if (options.dry) engine.reverbSend = 0
  engine.push(notes instanceof Float64Array ? notes : records(notes))
  const frames = Math.ceil((seconds * RATE) / 128) * 128
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  const began = process.hrtime.bigint()
  for (let f = 0; f < frames; f += 128) engine.process(left.subarray(f, f + 128), right.subarray(f, f + 128), 128, f)
  const ns = Number(process.hrtime.bigint() - began)
  return { left, right, rate: RATE, nsPerFrame: ns / frames, engine }
}

/** 16-bit stereo WAV. */
export function writeStereoWav(path: string, left: Float32Array, right: Float32Array, rate: number): void {
  const n = left.length
  const data = Buffer.alloc(n * 4)
  for (let i = 0; i < n; i++) {
    data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(left[i]! * 32767))), i * 4)
    data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(right[i]! * 32767))), i * 4 + 2)
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(2, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 4, 28)
  header.writeUInt16LE(4, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  writeFileSync(path, Buffer.concat([header, data]))
}

export const mono = (r: { left: Float32Array; right: Float32Array }): Float32Array => {
  const out = new Float32Array(r.left.length)
  for (let i = 0; i < out.length; i++) out[i] = (r.left[i]! + r.right[i]!) * 0.5
  return out
}

/**
 * YIN pitch (de Cheveigné and Kawahara) of `x` over `from` to `from + window`
 * samples, in hertz, with parabolic refinement; NaN when no period is clear.
 */
export function yin(x: Float32Array, rate: number, from: number, window = 4096, minHz = 50, maxHz = 2000): number {
  const maxLag = Math.min(Math.floor(rate / minHz), Math.floor(window / 2))
  const minLag = Math.floor(rate / maxHz)
  const d = new Float64Array(maxLag + 2)
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    let s = 0
    for (let i = 0; i < window - maxLag - 1; i++) {
      const e = x[from + i]! - x[from + i + lag]!
      s += e * e
    }
    d[lag] = s
  }
  const cmnd = new Float64Array(maxLag + 2)
  cmnd[0] = 1
  let running = 0
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    running += d[lag]!
    cmnd[lag] = running > 0 ? (d[lag]! * lag) / running : 1
  }
  let best = -1
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (cmnd[lag]! < 0.15) {
      while (lag + 1 <= maxLag && cmnd[lag + 1]! < cmnd[lag]!) lag++
      best = lag
      break
    }
  }
  if (best < 0) {
    let min = Infinity
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (cmnd[lag]! < min) {
        min = cmnd[lag]!
        best = lag
      }
    }
    if (min > 0.4) return NaN
  }
  const a = cmnd[best - 1]!
  const b = cmnd[best]!
  const c = cmnd[best + 1]!
  const shift = (a - c) / (2 * (a - 2 * b + c))
  return rate / (best + (Number.isFinite(shift) ? shift : 0))
}

export const cents = (a: number, b: number): number => 1200 * Math.log2(a / b)

/** RMS in dB of `n` samples from `from`. */
export function rmsDb(x: Float32Array, from: number, n: number): number {
  let s = 0
  for (let i = from; i < from + n && i < x.length; i++) s += x[i]! * x[i]!
  return 10 * Math.log10(s / n + 1e-30)
}

/**
 * T60 in seconds from the slope of the RMS level in 20 ms windows, fitted
 * between `fromDb` and `toDb` below the level at `start`.
 */
export function t60(x: Float32Array, rate: number, start: number, fromDb = -5, toDb = -35): number {
  const win = Math.round(0.02 * rate)
  const levels: number[] = []
  for (let i = start; i + win < x.length; i += win) levels.push(rmsDb(x, i, win))
  const top = Math.max(...levels.slice(0, 10))
  const pts: [number, number][] = []
  for (let k = 0; k < levels.length; k++) {
    const rel = levels[k]! - top
    if (rel <= fromDb && rel >= toDb) pts.push([(k * win) / rate, levels[k]!])
    if (rel < toDb) break
  }
  if (pts.length < 3) return NaN
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length
  const my = pts.reduce((s, p) => s + p[1], 0) / pts.length
  let num = 0
  let den = 0
  for (const [px, py] of pts) {
    num += (px - mx) * (py - my)
    den += (px - mx) * (px - mx)
  }
  const slope = num / den
  return -60 / slope
}

/** Magnitude spectrum by a plain DFT at the given frequencies, over a Hann window. */
export function magnitudes(x: Float32Array, rate: number, from: number, n: number, freqs: number[]): number[] {
  return freqs.map((f) => {
    let re = 0
    let im = 0
    const w = (2 * Math.PI * f) / rate
    for (let i = 0; i < n; i++) {
      const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))
      const v = x[from + i]! * h
      re += v * Math.cos(w * i)
      im -= v * Math.sin(w * i)
    }
    return Math.hypot(re, im) / (n / 4)
  })
}

/** Amplitudes of harmonics 1 to `count` of `f0`. */
export const harmonics = (x: Float32Array, rate: number, from: number, n: number, f0: number, count: number): number[] =>
  magnitudes(
    x,
    rate,
    from,
    n,
    Array.from({ length: count }, (_, k) => f0 * (k + 1)),
  )

/** Spectral centroid in hertz from the harmonic amplitudes of `f0`. */
export function centroid(x: Float32Array, rate: number, from: number, n: number, f0: number): number {
  const count = Math.max(1, Math.floor(8000 / f0))
  const h = harmonics(x, rate, from, n, f0, count)
  let s = 0
  let w = 0
  h.forEach((a, k) => {
    s += a * a * f0 * (k + 1)
    w += a * a
  })
  return w > 0 ? s / w : 0
}

/**
 * Plays one piece through the conductor straight into the engine, ticking at
 * 20 Hz as the game does, with no Web Audio after it. For quick listening and
 * the score checks; the full chain is in `music-render.ts`.
 */
export function renderPiece(
  piece: Piece,
  seconds: number,
  options: { seed?: number; riding?: number; master?: number; only?: number[]; piece?: Partial<PieceOptions> } = {},
): Rendered & { conductor: Conductor; notes: { time: number; inst: number; hz: number; vel: number; dur: number; flags: number; part: number }[] } {
  const engine = new Engine(RATE, options.seed ?? 1)
  engine.master = options.master ?? 0.55
  const notes: { time: number; inst: number; hz: number; vel: number; dur: number; flags: number; part: number }[] = []
  const pending: NoteSpec[] = []
  const sink: Sink = {
    note(time, inst, hz, vel, dur, flags, pan, part, phrase, vibDepth, vibRate, vibOnset, glide) {
      notes.push({ time, inst, hz, vel, dur, flags, part })
      if (options.only && !options.only.includes(inst)) return
      pending.push({ time, inst, hz, vel, dur, flags, pan, part, phrase, vibDepth, vibRate, vibOnset, glide })
    },
    hush(time, mask, fade) {
      const r = records([{ time, inst: C_HUSH, hz: mask, dur: fade }])
      engine.push(r)
    },
  }
  const conductor = new Conductor(sink, (options.seed ?? 1) + 7)
  const bar = options.riding ?? 0
  conductor.begin(1, piece, seconds - 8, { ridingBar: bar, ...options.piece })
  const frames = Math.ceil((seconds * RATE) / 128) * 128
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  let ns = 0
  for (let f = 0; f < frames; f += 128) {
    if (f % 1024 === 0) {
      const now = f / RATE
      conductor.update({ now, lead: 0.3, ridingBar: bar, downbeat: (at, b) => (b > 0 ? Math.ceil(at / b - 1e-6) * b : at), rhythm: 1, quiet: false })
      if (pending.length) {
        engine.push(records(pending))
        pending.length = 0
      }
    }
    const t0 = process.hrtime.bigint()
    engine.process(left.subarray(f, f + 128), right.subarray(f, f + 128), 128, f)
    ns += Number(process.hrtime.bigint() - t0)
  }
  return { left, right, rate: RATE, nsPerFrame: ns / frames, engine, conductor, notes }
}
