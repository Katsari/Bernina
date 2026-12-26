/**
 * Race ghost: eagle position, heading, bank and wing fold sampled at 10 Hz
 * against race time (seconds since drop), so a changed head start never
 * shifts a saved ghost. Pure, no three.js.
 *
 * Units: world metres, radians (heading 0 faces +Z, bank right wing
 * down), fold 0 wings open to 1 folded, seconds.
 */

export const GHOST = {
  /** Samples a second. */
  rate: 10,
  /** Numbers a sample: x, y, z, heading, bank, fold. */
  fields: 6,
  /** Most samples a run keeps: 15 minutes. */
  capacity: 9000,
  /** First four bytes of a saved ghost, and the layout's version after them. */
  magic: 0x45474853,
  version: 2,
} as const

export interface GhostTrack {
  /** Race time of the first sample, seconds. */
  start: number
  /** Samples, `GHOST.fields` numbers each, `1 / GHOST.rate` seconds apart. */
  samples: Float32Array
}

/** Where the ghost is at one moment; `pitch` is its climb, from the samples either side. */
export interface GhostPose {
  x: number
  y: number
  z: number
  heading: number
  pitch: number
  bank: number
  fold: number
}

export function newGhostPose(): GhostPose {
  return { x: 0, y: 0, z: 0, heading: 0, pitch: 0, bank: 0, fold: 0 }
}

function wrap(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a))
}

/** Records one run into a buffer made once, so nothing is allocated while it flies. */
export class GhostRecorder {
  private readonly data = new Float32Array(GHOST.capacity * GHOST.fields)
  private count = 0
  private start = NaN

  /** Samples kept so far. */
  get length(): number {
    return this.count
  }

  reset(): void {
    this.count = 0
    this.start = NaN
  }

  /** Keeps the eagle at race time `t` for every tenth of a second reached since the last call; the first call sets the start. */
  record(t: number, x: number, y: number, z: number, heading: number, bank: number, fold: number): void {
    if (Number.isNaN(this.start)) this.start = t
    const step = 1 / GHOST.rate
    while (this.count < GHOST.capacity && this.start + this.count * step <= t + 1e-9) {
      const o = this.count * GHOST.fields
      const d = this.data
      d[o] = x
      d[o + 1] = y
      d[o + 2] = z
      d[o + 3] = heading
      d[o + 4] = bank
      d[o + 5] = fold
      this.count++
    }
  }

  /** A copy of the run so far, or null with fewer than two samples. */
  track(): GhostTrack | null {
    if (this.count < 2) return null
    return { start: this.start, samples: this.data.slice(0, this.count * GHOST.fields) }
  }
}

/** Writes the ghost at race time `t` into `out`; false outside the run. */
export function sampleGhost(track: GhostTrack, t: number, out: GhostPose): boolean {
  const n = track.samples.length / GHOST.fields
  const at = (t - track.start) * GHOST.rate
  if (n < 2 || at < 0 || at > n - 1) return false
  const i = Math.min(n - 2, Math.floor(at))
  const f = at - i
  const s = track.samples
  const a = i * GHOST.fields
  const b = a + GHOST.fields
  out.x = s[a]! + (s[b]! - s[a]!) * f
  out.y = s[a + 1]! + (s[b + 1]! - s[a + 1]!) * f
  out.z = s[a + 2]! + (s[b + 2]! - s[a + 2]!) * f
  out.heading = s[a + 3]! + wrap(s[b + 3]! - s[a + 3]!) * f
  out.bank = s[a + 4]! + (s[b + 4]! - s[a + 4]!) * f
  out.fold = s[a + 5]! + (s[b + 5]! - s[a + 5]!) * f
  const run = Math.hypot(s[b]! - s[a]!, s[b + 2]! - s[a + 2]!)
  out.pitch = Math.atan2(s[b + 1]! - s[a + 1]!, Math.max(run, 1e-3))
  return true
}

/** The track as bytes to save: magic, version, start and the samples, little-endian. */
export function encodeGhost(track: GhostTrack): ArrayBuffer {
  const buffer = new ArrayBuffer(16 + track.samples.byteLength)
  const view = new DataView(buffer)
  view.setUint32(0, GHOST.magic, true)
  view.setUint32(4, GHOST.version, true)
  view.setFloat64(8, track.start, true)
  new Float32Array(buffer, 16).set(track.samples)
  return buffer
}

/** The track saved by `encodeGhost`, or null for bytes it did not write. Version 1 ghosts, keyed to the train's departure, come back keyed to race time. */
export function decodeGhost(buffer: ArrayBuffer): GhostTrack | null {
  if (buffer.byteLength < 16 || (buffer.byteLength - 16) % (4 * GHOST.fields) !== 0) return null
  const view = new DataView(buffer)
  const version = view.getUint32(4, true)
  if (view.getUint32(0, true) !== GHOST.magic || (version !== GHOST.version && version !== 1)) return null
  let start = view.getFloat64(8, true)
  if (!Number.isFinite(start)) return null
  // Version 1 started at the head start plus the part of a frame the drop fell in, and head starts are whole seconds.
  if (version === 1) start -= Math.floor(start)
  return { start, samples: new Float32Array(buffer.slice(16)) }
}
