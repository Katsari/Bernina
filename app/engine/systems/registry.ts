/**
 * Runs the world systems in the one fixed order they were registered in:
 * `init` one after another, `update` every frame, `tick` at 5 Hz, `resize`
 * when the canvas changes, and `dispose` in reverse order. No three.js, so
 * the order is tested in Node, with contexts of the test's own.
 */

/** What the registry runs. `System` in `system.ts` is this with the engine's contexts. */
export interface Registered<Context, Frame> {
  readonly name: string
  /** Awaited in registry order before the first frame; may load and build. */
  init(context: Context): Promise<void>
  update(frame: Frame): void
  /** 5 Hz, for LOD, culling cells, AI and label fades. */
  tick?(frame: Frame): void
  resize?(width: number, height: number): void
  /** True once nothing the system knows of is still loading or building. */
  settled?(): boolean
  /** Names of the parts still loading or building, when the system tells them apart. */
  unsettled?(): string[]
  /**
   * True once what the camera sees from where it is now is drawn at its
   * final level, though farther parts of the world may still load. The
   * loading screen waits for it. Without it, `settled` answers.
   */
  readyInView?(): boolean
  dispose(): void
}

import type { CpuProfile } from './cpu-profile'

/** Seconds between two `tick` calls. */
export const TICK_SECONDS = 0.2

export class SystemRegistry<Context, Frame> {
  private readonly systems: Registered<Context, Frame>[] = []
  /** Seconds since each system's last `tick`, by registry order; negative while its turn is still to come. */
  private sinceTick: number[] = []
  /** `tick` calls so far per system, by registry order. */
  private readonly tickCount: number[] = []
  private initialised = false
  private updateSlots: number[] = []
  private tickSlots: number[] = []
  /** Wall ms each system's `init` took, in registry order. */
  readonly initMs = new Map<string, number>()

  /** With a profile, each system's `update` and `tick` is timed into its own slot. */
  constructor(private readonly profile: CpuProfile | null = null) {}

  register(system: Registered<Context, Frame>): this {
    if (this.initialised) throw new Error(`${system.name}: systems are registered before init`)
    if (this.systems.some((s) => s.name === system.name)) throw new Error(`${system.name} is registered twice`)
    this.systems.push(system)
    return this
  }

  get names(): string[] {
    return this.systems.map((s) => s.name)
  }

  async init(context: Context): Promise<void> {
    this.initialised = true
    if (this.profile) {
      const profile = this.profile
      this.updateSlots = this.systems.map((s) => profile.slot(s.name))
      this.tickSlots = this.systems.map((s) => profile.slot(`${s.name} tick`))
    }
    for (const system of this.systems) {
      const began = performance.now()
      await system.init(context)
      this.initMs.set(system.name, Math.round(performance.now() - began))
    }
  }

  /**
   * Every system's `update`, then the `tick` of each system whose fifth of
   * a second of wall time has passed. Every system ticks in the first
   * frame; after it their turns are spread over the period, so the ticks
   * do not all fall in one frame. `wallDt` is seconds and keeps counting
   * while the game is paused, so LOD and streaming follow a paused camera.
   */
  frame(frame: Frame, wallDt: number): void {
    const profile = this.profile
    if (profile && this.updateSlots.length === this.systems.length) {
      for (let k = 0; k < this.systems.length; k++) {
        const start = profile.clock()
        this.systems[k]!.update(frame)
        profile.add(this.updateSlots[k]!, profile.clock() - start)
      }
    } else {
      for (const system of this.systems) system.update(frame)
    }
    const first = this.sinceTick.length === 0
    if (first) {
      const ticking = this.systems.filter((s) => s.tick).length
      let turn = 0
      this.sinceTick = this.systems.map((s) => (s.tick ? -(turn++ / Math.max(ticking, 1)) * TICK_SECONDS : 0))
      this.tick(frame)
      return
    }
    this.tick(frame, wallDt)
  }

  /** Ticks the systems whose turn has come after `wallDt` more seconds; every system when `wallDt` is left out. */
  tick(frame: Frame, wallDt?: number): void {
    const profile = this.profile
    for (let k = 0; k < this.systems.length; k++) {
      const system = this.systems[k]!
      if (!system.tick) continue
      if (wallDt !== undefined) {
        const since = (this.sinceTick[k] ?? 0) + wallDt
        if (since < TICK_SECONDS) {
          this.sinceTick[k] = since
          continue
        }
        // The turn keeps its place in the period; after a long stall it starts again.
        this.sinceTick[k] = since < 2 * TICK_SECONDS ? since - TICK_SECONDS : 0
      }
      this.tickCount[k] = (this.tickCount[k] ?? 0) + 1
      if (!profile || this.tickSlots.length !== this.systems.length) {
        system.tick(frame)
        continue
      }
      const start = profile.clock()
      system.tick(frame)
      profile.add(this.tickSlots[k]!, profile.clock() - start)
    }
  }

  resize(width: number, height: number): void {
    for (const system of this.systems) system.resize?.(width, height)
  }

  /** `tick` calls so far of each system that ticks, in registry order. */
  ticks(): number[] {
    return this.systems.flatMap((s, k) => (s.tick ? [this.tickCount[k] ?? 0] : []))
  }

  /** Names of the systems still loading or building, each with its unsettled parts in brackets when it names them. */
  unsettled(): string[] {
    return this.systems
      .filter((s) => s.settled && !s.settled())
      .map((s) => {
        const parts = s.unsettled?.() ?? []
        return parts.length > 0 ? `${s.name} (${parts.join(', ')})` : s.name
      })
  }

  /** Names of the systems whose view is not yet final, by `readyInView` or else `settled`. */
  unreadyInView(): string[] {
    return this.systems.filter((s) => (s.readyInView ? !s.readyInView() : s.settled && !s.settled())).map((s) => s.name)
  }

  dispose(): void {
    for (let k = this.systems.length - 1; k >= 0; k--) this.systems[k]!.dispose()
    this.systems.length = 0
  }
}
