/** 30 fps: every other refresh of a 60 Hz phone screen. */
export const PHONE_FRAME_MS = 1000 / 30

/**
 * Draws at most one frame per `interval` ms, on an even beat of display
 * refreshes. A refresh that is skipped draws nothing, so the screen keeps
 * showing the last frame.
 */
export class FrameCap {
  private next = -Infinity

  constructor(readonly interval: number) {}

  /** `now` is the animation frame time in ms. True when this refresh should be drawn. */
  due(now: number): boolean {
    // Frame times jitter by a millisecond or two. The early slack is under one refresh
    // of a 120 Hz screen, so only the refresh meant for the frame falls inside it.
    if (now < this.next - this.interval / 8) return false
    // A frame late by a refresh or more restarts the beat, so the next still waits a whole interval.
    this.next = now - this.next > this.interval / 4 ? now + this.interval : this.next + this.interval
    return true
  }
}
