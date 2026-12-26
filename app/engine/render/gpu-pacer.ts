/**
 * Keeps at most `MAX_FRAMES_IN_FLIGHT` frames of GPU work queued. Chrome
 * paced frames by the display, not by the GPU, for a moment after the
 * loading screen lifted: frames came every 17 ms while the GPU needed 33,
 * the queue grew, and the GPU process then held one submit for 0.6 to 1 s
 * while it drained. A frame that would queue a third is skipped instead.
 */

/** The part of `GPUQueue` read here; the project has no WebGPU type package. */
export interface PacedQueue {
  onSubmittedWorkDone(): Promise<void>
}

export const MAX_FRAMES_IN_FLIGHT = 2

export class GpuPacer {
  private inFlight = 0
  /** Frames skipped so far because the GPU was behind. */
  skipped = 0
  private readonly done = (): void => {
    this.inFlight--
  }

  /** `queue` is null on WebGL2, which paces itself. */
  constructor(private readonly queue: PacedQueue | null) {}

  /** True when the GPU still has `MAX_FRAMES_IN_FLIGHT` frames to do: skip this one. */
  behind(): boolean {
    if (this.inFlight < MAX_FRAMES_IN_FLIGHT) return false
    this.skipped++
    return true
  }

  /** Call after a frame's work is submitted. */
  submitted(): void {
    if (!this.queue) return
    this.inFlight++
    this.queue.onSubmittedWorkDone().then(this.done, this.done)
  }
}
