/**
 * Work spread over frames within a time budget. A job is a step function
 * that does one small piece and says whether more is waiting; each frame
 * `run` calls every job's step until it has nothing left, its own budget in
 * ms is spent, or the frame's budget shared by all jobs is. The job that
 * goes first turns each frame, so a busy job cannot starve the others. No
 * three.js, so it is tested in Node.
 */

import type { CpuProfile } from './cpu-profile'

export type StreamStep = () => boolean

interface Job {
  step: StreamStep
  budgetMs: number
  stopped: boolean
  /** The job's slot in the profile, -1 when not profiled. */
  slot: number
}

/** Per job and frame while the loading screen covers the game and no frame rate is watched. */
export const HURRY_BUDGET_MS = 80
/**
 * Bytes of new geometry a frame may send to the GPU beyond its first piece.
 * Making a geometry costs the job little; three.js uploads it when it is
 * first drawn, and several at once held frames up by 20 to 45 ms.
 */
export const UPLOAD_BUDGET_BYTES = 2_000_000

export class Streamer {
  private readonly jobs: Job[] = []
  private running = false
  private stoppedWhileRunning = false
  private first = 0
  /** While true every job gets `HURRY_BUDGET_MS` and the frame has no shared limit. */
  hurry = false
  /** ms a frame all jobs share; the first job in turn always gets one step. */
  frameBudgetMs = Infinity
  private uploaded = 0

  constructor(
    private readonly clock: () => number = () => performance.now(),
    private readonly profile: CpuProfile | null = null,
  ) {}

  /** Runs `step` every frame from now on; the returned function stops it. `name` labels its time in the profile. */
  schedule(step: StreamStep, budgetMs: number, name = 'streaming'): () => void {
    const job: Job = { step, budgetMs, stopped: false, slot: this.profile ? this.profile.slot(`${name} stream`) : -1 }
    this.jobs.push(job)
    return () => {
      if (job.stopped) return
      job.stopped = true
      // A step may stop its own job; removing it mid-run would skip the next one.
      if (this.running) this.stoppedWhileRunning = true
      else this.jobs.splice(this.jobs.indexOf(job), 1)
    }
  }

  /**
   * Call once a frame. The first job in turn runs at least one step, however
   * small the budgets; the others run while the frame's budget lasts.
   */
  run(): void {
    this.running = true
    const count = this.jobs.length
    const frameEnd = this.hurry ? Infinity : this.clock() + this.frameBudgetMs
    try {
      for (let k = 0; k < count; k++) {
        const job = this.jobs[(this.first + k) % count]!
        if (job.stopped) continue
        const start = this.clock()
        if (k > 0 && start >= frameEnd) break
        const deadline = Math.min(start + (this.hurry ? HURRY_BUDGET_MS : job.budgetMs), frameEnd)
        while (job.step() && !job.stopped && this.clock() < deadline);
        if (job.slot >= 0) this.profile!.add(job.slot, this.clock() - start)
      }
    } finally {
      this.running = false
    }
    this.first = count > 0 ? (this.first + 1) % count : 0
    this.uploaded = 0
    if (!this.stoppedWhileRunning) return
    this.stoppedWhileRunning = false
    let kept = 0
    for (const job of this.jobs) if (!job.stopped) this.jobs[kept++] = job
    this.jobs.length = kept
  }

  /**
   * True when `bytes` of new geometry may be shown this frame: the first
   * claim of a frame always, later ones while `UPLOAD_BUDGET_BYTES` lasts,
   * every one while `hurry` is set. A job told no keeps the work for a later
   * frame. Claims count from one `run` to the next.
   */
  claimUpload(bytes: number): boolean {
    if (!this.hurry && this.uploaded > 0 && this.uploaded + bytes > UPLOAD_BUDGET_BYTES) return false
    this.uploaded += bytes
    return true
  }

  get size(): number {
    return this.jobs.length
  }
}
