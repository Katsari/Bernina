/**
 * The start behind the loading screen. After the first frame the screen
 * stays up, frames undrawn, while every system builds what the opening view
 * shows at its final level; then one frame draws every object to build its
 * pipelines; then ordinary frames are drawn until a few in a row build no
 * shader or pipeline and every system is still ready, and the temporal
 * history has filled. Only then does the game show. No three.js, so it is
 * tested in Node.
 */

/** ms after the first frame the loading screen waits at most for the opening view; a system that never reports ready cannot keep the game hidden. */
export const START_WAIT_MS = 45_000
/** Ordinary frames drawn under the loading screen after the warm frame so temporal history primes before fade-out. */
export const START_FRAMES = 8
/** Frames in a row that must build nothing, with every system ready, before the game shows. */
export const QUIET_FRAMES = 2
/** ms the ordinary frames may take at most before the game shows anyway. */
export const FRAMES_WAIT_MS = 15_000
/** Share of the loading bar the steps before the first frame fill; the rest follows the waits. */
export const START_FIRST_FRAME_SHARE = 0.45
const START_SETTLED_SHARE = 0.85

/** `wait`: go on, the frame drawn or not as `drawing` says. `warm`: draw the frame that builds every pipeline. `show`: lift the loading screen. */
export type StartStep = 'wait' | 'warm' | 'show'

export class StartHold {
  private stage: 'settle' | 'frames' | 'done'
  private readonly seen = new Set<string>()
  /** ms after the first frame each system's view was first ready, for the stats. */
  readonly readyAt = new Map<string, number>()
  private since = -1
  private framesFrom = -1
  private settledShare = 0
  /** Ordinary frames drawn after the warm frame. */
  framesDrawn = 0
  private quiet = 0
  /** 0 to 1, for the loading bar. */
  progress = START_FIRST_FRAME_SHARE
  /** ms from the first frame to the warm frame. */
  settledMs = 0
  /** True when a wait ran out before the view was ready. */
  timedOut = false
  /** What was still not ready when the game showed; empty on a full start. */
  unready: readonly string[] = []

  constructor(held = true) {
    this.stage = held ? 'settle' : 'done'
    if (!held) this.progress = 1
  }

  get holding(): boolean {
    return this.stage !== 'done'
  }

  /** True while the opening view streams in, before the warm frame: frames are left undrawn so streaming has the time. */
  get settling(): boolean {
    return this.stage === 'settle'
  }

  /**
   * Once a frame from the first drawn one. `unready` names the systems whose
   * opening view is not final, `built` is true when the frame just drawn
   * built a shader or pipeline, `now` in ms.
   */
  step(now: number, unready: readonly string[], built = false): StartStep {
    switch (this.stage) {
      case 'done':
        return 'show'
      case 'settle': {
        if (this.since < 0) this.since = now
        for (const name of unready) this.seen.add(name)
        this.noteReady(now, unready)
        const share = this.seen.size === 0 ? 1 : 1 - unready.length / this.seen.size
        this.settledShare = Math.max(this.settledShare, share)
        this.progress = Math.max(this.progress, START_FIRST_FRAME_SHARE + (START_SETTLED_SHARE - START_FIRST_FRAME_SHARE) * this.settledShare)
        const out = now - this.since >= START_WAIT_MS
        if (unready.length > 0 && !out) return 'wait'
        if (out) this.timedOut = true
        this.settledMs = now - this.since
        this.stage = 'frames'
        this.framesFrom = now
        return 'warm'
      }
      case 'frames': {
        this.noteReady(now, unready)
        this.framesDrawn++
        this.quiet = unready.length === 0 && !built ? this.quiet + 1 : 0
        this.progress = Math.max(this.progress, START_SETTLED_SHARE + (0.99 - START_SETTLED_SHARE) * Math.min(this.framesDrawn / START_FRAMES, 1))
        const out = now - this.framesFrom >= FRAMES_WAIT_MS
        if (!out && (this.framesDrawn < START_FRAMES || this.quiet < QUIET_FRAMES)) return 'wait'
        if (out && this.quiet < QUIET_FRAMES) this.timedOut = true
        this.unready = [...unready]
        this.stage = 'done'
        this.progress = 1
        return 'show'
      }
    }
  }

  private noteReady(now: number, unready: readonly string[]): void {
    for (const name of this.seen) {
      if (unready.includes(name) || this.readyAt.has(name)) continue
      this.readyAt.set(name, Math.round(now - this.since))
    }
  }
}
