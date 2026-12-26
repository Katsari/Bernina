/**
 * CPU time per named slot (a system's update, its tick, a streaming job,
 * the render submit) summed per frame, with the worst frames kept with
 * their breakdown. No three.js and no allocation per frame once every slot
 * is named, so it runs in Node and in the frame loop.
 */

export interface CpuSlotTimes {
  /** Mean ms per frame over the frames read, counting frames the slot did not run. */
  mean: number
  /** Most ms in one frame. */
  max: number
}

export interface CpuHitch {
  /** Wall ms from the frame before to this one. */
  wallMs: number
  /** ms per slot in the frame before the gap, slots under 0.5 ms left out. */
  slots: Record<string, number>
}

export interface CpuProfileRead {
  frames: number
  /** Mean wall ms per frame. */
  meanWallMs: number
  slots: Record<string, CpuSlotTimes>
  /** The longest gaps, longest first. */
  hitches: CpuHitch[]
}

/** Wall ms; a longer gap between two frames is kept as a hitch. */
export const HITCH_MS = 100
const KEPT_HITCHES = 40

export class CpuProfile {
  private readonly names: string[] = []
  private readonly index = new Map<string, number>()
  private current = new Float64Array(16)
  private previous = new Float64Array(16)
  private sums = new Float64Array(16)
  private maxes = new Float64Array(16)
  private frames = 0
  private wallSum = 0
  private hitches: CpuHitch[] = []

  constructor(readonly clock: () => number = () => performance.now()) {}

  /** The slot's number, made on first use. */
  slot(name: string): number {
    const known = this.index.get(name)
    if (known !== undefined) return known
    const k = this.names.length
    this.names.push(name)
    this.index.set(name, k)
    if (k >= this.current.length) {
      const grow = (a: Float64Array) => {
        const b = new Float64Array(a.length * 2)
        b.set(a)
        return b
      }
      this.current = grow(this.current)
      this.previous = grow(this.previous)
      this.sums = grow(this.sums)
      this.maxes = grow(this.maxes)
    }
    return k
  }

  add(slot: number, ms: number): void {
    this.current[slot]! += ms
  }

  /**
   * Call at the start of each frame with the wall ms since the last one:
   * it closes the frame before, whose work that gap mostly measures.
   */
  frame(wallMs: number): void {
    const n = this.names.length
    if (wallMs > HITCH_MS && this.frames > 0) this.keepHitch(wallMs)
    for (let k = 0; k < n; k++) {
      const ms = this.current[k]!
      this.sums[k]! += ms
      if (ms > this.maxes[k]!) this.maxes[k] = ms
      this.previous[k] = ms
      this.current[k] = 0
    }
    this.frames++
    this.wallSum += wallMs
  }

  private keepHitch(wallMs: number): void {
    const slots: Record<string, number> = {}
    for (let k = 0; k < this.names.length; k++) {
      const ms = this.current[k]!
      if (ms >= 0.5) slots[this.names[k]!] = Math.round(ms * 10) / 10
    }
    this.hitches.push({ wallMs: Math.round(wallMs), slots })
    this.hitches.sort((a, b) => b.wallMs - a.wallMs)
    if (this.hitches.length > KEPT_HITCHES) this.hitches.length = KEPT_HITCHES
  }

  /** Each slot's ms so far in the frame not yet closed, slots under `minMs` left out; for traces, not the frame loop. */
  frameSlots(minMs: number): Record<string, number> {
    const slots: Record<string, number> = {}
    for (let k = 0; k < this.names.length; k++) {
      const ms = this.current[k]!
      if (ms >= minMs) slots[this.names[k]!] = Math.round(ms * 10) / 10
    }
    return slots
  }

  /** The times since the last read, then starts again. */
  read(): CpuProfileRead {
    const frames = Math.max(this.frames, 1)
    const round = (v: number) => Math.round(v * 100) / 100
    const slots: Record<string, CpuSlotTimes> = {}
    this.names.forEach((name, k) => {
      slots[name] = { mean: round(this.sums[k]! / frames), max: round(this.maxes[k]!) }
    })
    const result = { frames: this.frames, meanWallMs: round(this.wallSum / frames), slots, hitches: this.hitches }
    this.sums.fill(0)
    this.maxes.fill(0)
    this.frames = 0
    this.wallSum = 0
    this.hitches = []
    return result
  }
}
