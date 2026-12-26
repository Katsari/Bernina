import type { QualityLevel } from '../engine/api/state'

/** All times in ms of frames seen; frame times are the smoothed frame time. */
interface Tuning {
  start: QualityLevel
  slowMs: number
  downHoldMs: number
  /** Frames over this lower the render scale and the level in one step. */
  severeMs: number
  fastMs: number
  upHoldMs: number
  highHoldMs: number
  /** No step up of any kind for this long after a step down. */
  downBlockMs: number
  /** Level drops after which the governor never climbs again this session. */
  maxLevelDrops: number
  /** Highest level a trial on steady frames may reach; -1 lets it raise the render scale only. */
  trialTop: number
  /** Frames ignored after a scale change and after a level change. */
  settleScaleMs: number
  settleLevelMs: number
  /**
   * The order slow frames take cuts in. `detail` draws the foliage and terrain
   * detail of the level below. A severe run takes two steps at once.
   */
  cuts: readonly Cut[]
  /** False: only a locked level cuts detail, since an auto one drops the level instead. */
  detailWhenAuto: boolean
}

type Cut = 'level' | 'detail' | 'scale'

// Desktop, tuned on the Beelink. 18 ms sits past a 60 Hz frame, so a 60 fps device
// never steps down; 11 ms only shows on a 90 or 120 Hz display. Settle times cover
// the frame or two a replan or buffer reallocation stalls. A thinner far forest shows
// less than a softer frame, and High's finishing pass more than either, so detail
// goes first and resolution last.
const DESKTOP: Tuning = {
  start: 'medium',
  slowMs: 18,
  downHoldMs: 2000,
  severeMs: Infinity,
  fastMs: 11,
  upHoldMs: 8000,
  highHoldMs: 8000,
  downBlockMs: 0,
  maxLevelDrops: Infinity,
  trialTop: 1,
  settleScaleMs: 1000,
  settleLevelMs: 3000,
  cuts: ['detail', 'level', 'scale'],
  detailWhenAuto: true,
}

// Phones start on low and must earn each level: a Redmi Note 13 Pro ran medium at 25
// to 35 ms a frame. The 60 s block and the cap of two level drops stop a phone on the
// edge of a level from cycling all session. A small screen shows a lower resolution
// far more than a thinner far forest, so detail goes first.
const PHONE: Tuning = {
  start: 'low',
  slowMs: 20,
  downHoldMs: 1000,
  severeMs: 28,
  fastMs: 12,
  upHoldMs: 8000,
  highHoldMs: 16_000,
  downBlockMs: 60_000,
  maxLevelDrops: 2,
  trialTop: -1,
  settleScaleMs: 1000,
  settleLevelMs: 1000,
  cuts: ['level', 'detail', 'scale'],
  detailWhenAuto: false,
}

/** A 60 Hz display never shows headroom, so after this long at the display's own rate the governor tries one step up. */
export const RECOVER_HOLD_MS = 20_000
const STEADY_MARGIN = 1.05
const MAX_FAILED_TRIALS = 2
/**
 * The first frames compile shaders and upload the world; they say nothing
 * about the device.
 */
const SETTLE_START_MS = 3000
/** A step down this soon after a step up blocks further steps up, doubling each time. */
const BOUNCE_WINDOW_MS = 30_000
const UP_BLOCK_START_MS = 120_000
const UP_BLOCK_MAX_MS = 600_000

/**
 * Each desktop step removes about a quarter of the pixels; a 1080p desktop turns
 * blurry below 0.75. The phone floor times the 1.5 pixel ratio cap is one CSS pixel.
 */
const SCALES_PHONE = [1, 0.84, 0.67] as const
const SCALES_DESKTOP = [1, 0.87, 0.75] as const

const LEVELS: readonly QualityLevel[] = ['low', 'medium', 'high']

/** Under a frame cap, frames this far over the cap are slow, and this far severe: about 27 and 22 fps at a 30 fps cap. */
const CAP_SLOW = 1.12
const CAP_SEVERE = 1.35

export interface PerformanceReport {
  fps: number
  frameTime: number
  renderScale: number
  quality: QualityLevel
  /** Level the foliage and terrain detail are drawn at: `quality`, or one below it on a phone short of time. */
  detail: QualityLevel
  auto: boolean
  changed: boolean
}

export class PerformanceGovernor {
  private readonly report: PerformanceReport
  private readonly scales: readonly number[]
  private tuning: Tuning
  private scaleIndex = 0
  private slowTime = 0
  private fastTime = 0
  private settle = 0
  private clock = 0
  private steadyTime = 0
  private lastUpAt = -Infinity
  private lastDownAt = -Infinity
  private lastUpTrial = false
  private failedTrials = 0
  private levelDrops = 0
  /** Fastest smoothed frame time seen: the display's refresh interval, near enough. */
  private refresh = Infinity
  private blockedUntil = 0
  private upBlock = UP_BLOCK_START_MS
  private pinned = false
  private smoothedFrameTime = 16.7

  constructor(mobile = false) {
    this.scales = mobile ? SCALES_PHONE : SCALES_DESKTOP
    this.tuning = mobile ? PHONE : DESKTOP
    this.report = {
      fps: 60,
      frameTime: 16.7,
      renderScale: 1,
      quality: this.tuning.start,
      detail: this.tuning.start,
      auto: true,
      changed: false,
    }
    this.settle = SETTLE_START_MS
  }

  lockQuality(quality: QualityLevel): void {
    this.report.quality = quality
    this.report.detail = quality
    this.report.auto = false
    this.resetTimers(this.tuning.settleLevelMs)
  }

  unlockQuality(): void {
    if (this.pinned) return
    this.report.auto = true
    this.report.detail = this.report.quality
    this.blockedUntil = 0
    this.upBlock = UP_BLOCK_START_MS
    this.failedTrials = 0
    this.levelDrops = 0
    this.lastDownAt = -Infinity
    // The level does not change here, so there is no replan stall to wait out.
    this.resetTimers(0)
  }

  /** Frame times are still measured for the overlay, but neither dial moves, so two runs of one URL match. */
  pin(quality: QualityLevel, renderScale: number): void {
    this.report.quality = quality
    this.report.detail = quality
    this.report.renderScale = renderScale
    this.report.auto = false
    this.pinned = true
  }

  /**
   * Frames are held to one per `intervalMs`, so a steady frame at the cap is on
   * time, not slow. Headroom under the cap cannot be seen, so only a trial on
   * steady frames steps up.
   */
  capFrames(intervalMs: number): void {
    const tuning = this.tuning
    this.tuning = { ...tuning, slowMs: Math.max(tuning.slowMs, intervalMs * CAP_SLOW), severeMs: Math.max(tuning.severeMs, intervalMs * CAP_SEVERE) }
  }

  get current(): Readonly<PerformanceReport> {
    return this.report
  }

  /** Returns the same object every call; do not keep it. */
  update(deltaMs: number): PerformanceReport {
    const report = this.report
    const tuning = this.tuning
    report.changed = false
    this.clock += deltaMs

    // An exponential average, so one stalled frame from a texture upload does
    // not trip the scaler.
    this.smoothedFrameTime += (deltaMs - this.smoothedFrameTime) * 0.1
    report.frameTime = this.smoothedFrameTime
    report.fps = this.smoothedFrameTime > 0 ? 1000 / this.smoothedFrameTime : 0

    if (this.pinned) return report
    if (this.settle > 0) {
      this.settle -= deltaMs
      return report
    }

    // Only an unbroken run counts. Frames that wander around a threshold
    // reset the run, so noise alone never moves a dial.
    const t = this.smoothedFrameTime
    if (t < this.refresh) this.refresh = t
    this.slowTime = t > tuning.slowMs ? this.slowTime + deltaMs : 0
    this.fastTime = t < tuning.fastMs ? this.fastTime + deltaMs : 0
    this.steadyTime = t < this.refresh * STEADY_MARGIN ? this.steadyTime + deltaMs : 0

    const upHold = report.quality === 'medium' && this.scaleIndex === 0 ? tuning.highHoldMs : tuning.upHoldMs
    if (this.slowTime >= tuning.downHoldMs) this.stepDown(t > tuning.severeMs)
    else if (this.fastTime >= upHold) this.stepUp(false)
    else if (this.steadyTime >= RECOVER_HOLD_MS && this.failedTrials < MAX_FAILED_TRIALS) this.stepUp(true)
    return report
  }

  private stepDown(severe: boolean): void {
    const report = this.report
    const tuning = this.tuning
    if (this.clock - this.lastUpAt < BOUNCE_WINDOW_MS) {
      this.blockedUntil = this.clock + this.upBlock
      this.upBlock = Math.min(this.upBlock * 2, UP_BLOCK_MAX_MS)
      this.lastUpAt = -Infinity
      if (this.lastUpTrial) this.failedTrials++
    }
    let replan = false
    const steps = severe ? 2 : 1
    for (let k = 0; k < steps; k++) {
      // One level at most per step: a severe run on high lands on medium, not low.
      const cut = this.nextCut(!replan)
      if (cut === 'level') {
        report.quality = LEVELS[LEVELS.indexOf(report.quality) - 1]!
        report.detail = report.quality
        this.levelDrops++
        replan = true
      } else if (cut === 'detail') {
        report.detail = LEVELS[LEVELS.indexOf(report.quality) - 1]!
        replan = true
      } else if (cut === 'scale') {
        this.scaleIndex++
        report.renderScale = this.scales[this.scaleIndex]!
      } else break
      report.changed = true
    }
    if (report.changed) this.lastDownAt = this.clock
    this.resetTimers(replan ? tuning.settleLevelMs : report.changed ? tuning.settleScaleMs : 0)
  }

  private nextCut(levelAllowed: boolean): Cut | null {
    const report = this.report
    const level = LEVELS.indexOf(report.quality)
    for (const cut of this.tuning.cuts) {
      if (cut === 'level' && levelAllowed && report.auto && level > 0) return cut
      if (cut === 'detail' && level > 0 && report.detail === report.quality && (this.tuning.detailWhenAuto || !report.auto)) return cut
      if (cut === 'scale' && this.scaleIndex < this.scales.length - 1) return cut
    }
    return null
  }

  private stepUp(trial: boolean): void {
    const report = this.report
    const tuning = this.tuning
    const blocked =
      this.clock < this.blockedUntil ||
      this.clock - this.lastDownAt < tuning.downBlockMs ||
      this.levelDrops >= tuning.maxLevelDrops
    if (blocked) {
      this.resetTimers(0)
      return
    }
    if (this.scaleIndex > 0) {
      this.scaleIndex--
      report.renderScale = this.scales[this.scaleIndex]!
      report.changed = true
      this.lastUpAt = this.clock
      this.lastUpTrial = trial
      this.resetTimers(tuning.settleScaleMs)
      return
    }
    // The governor took this detail itself, so a trial may give it back.
    if (report.detail !== report.quality) {
      report.detail = report.quality
      report.changed = true
      this.lastUpAt = this.clock
      this.lastUpTrial = trial
      this.resetTimers(tuning.settleLevelMs)
      return
    }
    const level = LEVELS.indexOf(report.quality)
    const top = trial ? tuning.trialTop : LEVELS.length - 1
    if (!report.auto || level >= top) {
      this.resetTimers(0)
      return
    }
    report.quality = LEVELS[level + 1]!
    report.detail = report.quality
    report.changed = true
    this.lastUpAt = this.clock
    this.lastUpTrial = trial
    this.resetTimers(tuning.settleLevelMs)
  }

  private resetTimers(settle: number): void {
    this.slowTime = 0
    this.fastTime = 0
    this.steadyTime = 0
    this.settle = settle
  }
}

/** Phones share the desktop cap: at 1.0 a 2.6x phone screen looked soft, and the render scale takes the cost back. */
export function pixelRatioCap(): number {
  return 1.5
}

export interface LevelSettings {
  rippleLayers: 1 | 2
  /** Rain and snow box half side around the camera, in metres. */
  particleRadius: number
  particleShare: number
  /** Metres within which a train's or cabin's interior shows through its glass; 0 keeps the painted panes. */
  interiorRange: number
}

const DESKTOP_SETTINGS: Record<QualityLevel, LevelSettings> = {
  high: { rippleLayers: 2, particleRadius: 60, particleShare: 1, interiorRange: 220 },
  medium: { rippleLayers: 2, particleRadius: 60, particleShare: 0.75, interiorRange: 150 },
  low: { rippleLayers: 2, particleRadius: 60, particleShare: 0.5, interiorRange: 80 },
}

/** Low keeps a 30 m box with a sixth of desktop's count. */
const PHONE_SETTINGS: Record<QualityLevel, LevelSettings> = {
  high: { rippleLayers: 2, particleRadius: 45, particleShare: 1, interiorRange: 60 },
  medium: { rippleLayers: 2, particleRadius: 45, particleShare: 0.75, interiorRange: 0 },
  low: { rippleLayers: 1, particleRadius: 30, particleShare: 1 / 6 / 0.6, interiorRange: 0 },
}

/** Phone rain and snow buffer as a share of desktop's. At 45 m that is a little denser than desktop's 60 m field. */
export const PHONE_PARTICLE_SHARE = 0.6

export function levelSettings(level: QualityLevel, mobile: boolean): LevelSettings {
  return (mobile ? PHONE_SETTINGS : DESKTOP_SETTINGS)[level]
}
