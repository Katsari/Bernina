// A node joined to nothing that reaches the speakers is not computed, so a layer cut
// off this way costs its filters and oscillators nothing while it is silent.

/** Seconds of silence before the cut: longer than five of any layer's fade time constants. */
export const GATE_SETTLE = 4

/** An audio node as far as a gate needs one, named here so Node compiles it without the DOM types. */
export interface Joinable<T> {
  connect(to: T): unknown
  disconnect(to: T): void
}

export class Gate<T = unknown> {
  private open = true
  private quietSince = -1

  /** Joins `from` to `to`. With `sleepy` false the join is never cut. */
  constructor(
    private readonly from: Joinable<T>,
    private readonly to: T,
    private readonly sleepy: boolean,
  ) {
    from.connect(to)
  }

  get awake(): boolean {
    return this.open
  }

  /**
   * `level` is what the layer's gain is heading for. Returns false while the
   * layer is cut off; its parameters should then be left alone, since a node
   * that is not computed may keep every scheduled change queued.
   */
  set(now: number, level: number): boolean {
    if (!this.sleepy) return true
    if (level > 0) {
      this.quietSince = -1
      if (!this.open) {
        this.from.connect(this.to)
        this.open = true
      }
      return true
    }
    if (!this.open) return false
    if (this.quietSince < 0) this.quietSince = now
    else if (now - this.quietSince >= GATE_SETTLE) {
      this.from.disconnect(this.to)
      this.open = false
      return false
    }
    return true
  }
}
