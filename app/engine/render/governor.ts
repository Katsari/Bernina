/**
 * Picks the tier while the quality is on auto: Ultra when the GPU is not an
 * integrated one and the measured frame shows room for it, High when Ultra
 * runs slow. No three.js, so it is tested in Node (`npm run test:render`).
 */
import type { Tier } from './settings'

/** What the adapter's name says of the GPU; `unknown` leaves the choice to the measured frame. */
export type GpuClass = 'dedicated' | 'integrated' | 'unknown'

/** Integrated GPUs by name: AMD APU graphics, Intel's integrated series, Apple and phone GPUs. */
const INTEGRATED = /vega|renoir|lucienne|cezanne|barcelo|rembrandt|phoenix|hawk ?point|raphael|strix|radeon\(tm\) graphics|radeon graphics|\b(610|660|680|740|760|780|880|890)m\b|intel.*(uhd|iris|hd graphics|xe graphics)|\bgen-?1[0-2]\b|apple|mali|adreno|powervr/i
const DEDICATED = /nvidia|geforce|rtx|gtx|quadro|radeon rx|\brx ?\d{4}\b|radeon pro|intel.*arc|\barc a\d/i

/** `adapter` is the vendor, architecture and description the adapter reports, as one string. */
export function gpuClass(adapter: string): GpuClass {
  if (INTEGRATED.test(adapter)) return 'integrated'
  if (DEDICATED.test(adapter)) return 'dedicated'
  return 'unknown'
}

/** Max GPU frame time in ms for the Ultra tier on its target hardware. */
export const ULTRA_GPU_BUDGET_MS = 14
/** ms of render submit on the CPU a frame on High that leaves room for Ultra's extra cascade and full size passes at 60 fps. */
export const ULTRA_CPU_MS = 8
/** Ultra's cost over High's beyond the pixel count: a fourth cascade, a longer shadow reach and full size post. */
const ULTRA_EXTRA_COST = 1.25

/**
 * Ultra's GPU time over High's for the same view: the ratio of scene pixels
 * times the extra passes. `highScale` and `ultraScale` are the scene
 * scales, `highRatio` and `ultraRatio` the pixel ratios each tier draws at.
 */
export function ultraCostFactor(highScale: number, highRatio: number, ultraScale: number, ultraRatio: number): number {
  const pixels = (ultraScale * ultraRatio) ** 2 / Math.max((highScale * highRatio) ** 2, 1e-6)
  return pixels * ULTRA_EXTRA_COST
}

/** A frame at least this long is a stall of streaming or a compile, not a sign of the tier's cost, and is left out. */
const HITCH_MS = 100
/** ms after a tier change whose frames are left out: the new passes allocate and warm. */
const SETTLE_MS = 3000
/**
 * ms from the first frame measured (the game showing) whose frames are left
 * out: the world round the player still streams in and the temporal
 * histories fill, so those frames say nothing of the tier's cost. Judged
 * from them, Ultra stepped down within seconds of the start and stayed down.
 */
export const START_SETTLE_MS = 10_000
/** Smoothed frame ms over which Ultra is too slow: under 48 fps. */
const SLOW_MS = 1000 / 48
/** ms of slow frames in a row before Ultra steps down. */
const DOWN_HOLD_MS = 3000
/** ms of room in a row before High steps up. */
const UP_HOLD_MS = 6000
/** Smoothed frame ms over which Ultra may soon step down, so High's pipelines start to build: under 54 fps. */
const NEAR_SLOW_MS = 1000 / 54
/** ms a step down waits at most for the other tier's pipelines once it is due. */
const DOWN_WAIT_MS = 10_000
/** Steps up are blocked this long after a step down, doubling with each one up to the most. */
const UP_BLOCK_MS = 120_000
const UP_BLOCK_MAX_MS = 600_000
/** Weight of each new frame in the smoothed frame time. */
const SMOOTHING = 0.05

export interface GovernorSample {
  /** Wall ms of the frame. */
  frameMs: number
  /** GPU ms a frame from the last timestamp reading, null without timestamps. */
  gpuMs: number | null
  /** CPU ms the render submit took this frame. */
  renderMs: number
}

export class TierGovernor {
  /** False while the player has pinned a level; the governor then only watches. */
  auto = true
  private clock = 0
  private settleUntil = START_SETTLE_MS
  private smoothed = 0
  private slowFor = 0
  private roomFor = 0
  private upBlockedUntil = 0
  private upBlock = UP_BLOCK_MS

  constructor(
    private readonly gpu: GpuClass,
    /** `ultraCostFactor` for this display. */
    private readonly ultraCost: number,
    public tier: Tier = 'high',
  ) {}

  /** True when a High frame of `gpuMs` and `renderMs` leaves room for Ultra. Without timestamps only a dedicated GPU tries Ultra. */
  roomForUltra(gpuMs: number | null, renderMs: number): boolean {
    if (this.gpu === 'integrated') return false
    if (gpuMs === null) return this.gpu === 'dedicated'
    return gpuMs * this.ultraCost <= ULTRA_GPU_BUDGET_MS && renderMs <= ULTRA_CPU_MS
  }

  /** The tier was set from outside, by the player or the start; frames start counting again. */
  set(tier: Tier): void {
    this.tier = tier
    this.settleUntil = this.clock + SETTLE_MS
    this.smoothed = 0
    this.slowFor = 0
    this.roomFor = 0
  }

  /** The governor's state for traces: smoothed frame ms, and ms of room for Ultra or of slow Ultra in a row. */
  readout(): { smoothedMs: number; roomMs: number; slowMs: number; settling: boolean } {
    return { smoothedMs: Math.round(this.smoothed * 10) / 10, roomMs: Math.round(this.roomFor), slowMs: Math.round(this.slowFor), settling: this.clock < this.settleUntil }
  }

  /**
   * True while a change of tier may come soon: High has room for Ultra, or
   * Ultra runs near its limit. The other tier's pipelines are built only
   * then, since building them costs frames.
   */
  get wantsOther(): boolean {
    if (!this.auto) return false
    return this.tier === 'ultra' ? this.slowFor > 0 || this.smoothed > NEAR_SLOW_MS : this.roomFor > 0
  }

  /**
   * Once a frame; returns the tier to change to, or null to stay.
   * `otherReady` is true once the other tier's pipelines are built: a step
   * up waits for it, a step down at most `DOWN_WAIT_MS`.
   */
  update(sample: GovernorSample, otherReady = true): Tier | null {
    const ms = Math.min(sample.frameMs, HITCH_MS)
    this.clock += ms
    if (!this.auto || sample.frameMs >= HITCH_MS || this.clock < this.settleUntil) return null
    this.smoothed = this.smoothed === 0 ? sample.frameMs : this.smoothed + (sample.frameMs - this.smoothed) * SMOOTHING
    if (this.tier === 'ultra') {
      this.slowFor = this.smoothed > SLOW_MS ? this.slowFor + ms : 0
      if (this.slowFor < DOWN_HOLD_MS || (!otherReady && this.slowFor < DOWN_HOLD_MS + DOWN_WAIT_MS)) return null
      this.upBlockedUntil = this.clock + this.upBlock
      this.upBlock = Math.min(this.upBlock * 2, UP_BLOCK_MAX_MS)
      this.set('high')
      return 'high'
    }
    const room = this.clock >= this.upBlockedUntil && this.smoothed < SLOW_MS && this.roomForUltra(sample.gpuMs, sample.renderMs)
    this.roomFor = room ? this.roomFor + ms : 0
    if (this.roomFor < UP_HOLD_MS || !otherReady) return null
    this.set('ultra')
    return 'ultra'
  }
}
