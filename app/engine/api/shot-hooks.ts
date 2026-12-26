/**
 * The window hooks the shots, the evidence runs and the canvas inspector
 * use to move and time a loaded world: `__measureFrames` always, and on a
 * pinned shot (`?shot=`) `__setShot`, `__flyAcross` and the named test
 * states (`api/test-hooks.ts`). `__readyResources` lists what the first
 * frame fetched. They ship in every build, because the shots run against
 * the built site.
 */
import { installTestHooks, removeTestHooks } from './test-hooks'

/** What a frame probe reports, ms. `longestTaskMs` is the longest main-thread task the browser saw. */
export interface FrameProbe {
  frames: number
  longestFrameMs: number
  longestWorkMs: number
  longestRenderMs: number
  longestTaskMs?: number
}

declare global {
  interface Window {
    /** Moves the loaded world to the shot `search` (a URL query) asks for, as a fresh page would start it. */
    __setShot?: (search: string) => void
    /** Times every frame over `seconds`. */
    __measureFrames?: (seconds: number) => Promise<FrameProbe>
    /** Flies the camera from the first station to the last over `seconds`, 300 m over the ground, timing every frame. */
    __flyAcross?: (seconds: number) => Promise<FrameProbe>
    /** The page and every resource fetched before the first frame. */
    __readyResources?: string[]
  }
}

/** What the hooks read from and do to the engine. */
export interface ShotSource {
  /** Moves the loaded world to the shot `search` asks for. */
  moveToShot(search: string): void
  /** Holds every moving thing still while frames keep drawing, for a screenshot. */
  pause(on: boolean): void
  /** Renderer counts for the canvas inspector's budget table. */
  counts(): { calls: number; triangles: number; geometries: number; textures: number }
  stats(): Record<string, number | string>
  /** World x, z of the first and the last station, null before the world loads. */
  lineEnds(): [number, number, number, number] | null
  heightAt(x: number, z: number): number
}

interface Probe {
  flies: boolean
  started: number
  durationMs: number
  result: Required<FrameProbe>
  done(): void
}

/** Metres over the ground `__flyAcross` flies at, and how far below the eye it looks. */
const FLY_ACROSS_ABOVE = 300
const FLY_ACROSS_DIP = 150
/** 5 Hz ticks after a moved shot before `__sceneSettled` may turn true: those ticks replan the terrain levels and foliage cells. */
const SHOT_SETTLE_TICKS = 2

export class ShotHooks {
  private probe: Probe | null = null
  private readyPending = false
  private settleHold = 0

  constructor(private readonly source: ShotSource, shot: boolean) {
    window.__measureFrames = (seconds) => this.startProbe(seconds, false)
    if (!shot) return
    window.__setShot = (search) => {
      source.moveToShot(search)
      window.__sceneReady = false
      window.__sceneSettled = false
      this.readyPending = true
      this.settleHold = SHOT_SETTLE_TICKS
    }
    window.__flyAcross = (seconds) => this.startProbe(seconds, true)
    installTestHooks({
      setShot: window.__setShot,
      pause: (on) => source.pause(on),
      counts: () => source.counts(),
      stats: () => source.stats(),
    })
  }

  /** Once, on the first drawn frame. */
  markReady(): void {
    window.__readyResources = [location.href, ...performance.getEntriesByType('resource').map((entry) => entry.name)]
  }

  /**
   * Once a frame after it is drawn: `ms` is the frame's wall time, `workMs`
   * the CPU time of its update and render, `renderMs` of the render alone.
   */
  frame(ms: number, workMs: number, renderMs: number): void {
    if (this.probe) this.stepProbe(ms, workMs, renderMs)
    if (this.readyPending) {
      this.readyPending = false
      window.__sceneReady = true
    }
  }

  /** At the HUD rate, before the settled check; false while a moved shot waits for its replanning ticks. */
  maySettle(): boolean {
    if (this.settleHold <= 0) return true
    this.settleHold--
    return false
  }

  private startProbe(seconds: number, flies: boolean): Promise<FrameProbe> {
    this.probe?.done()
    return new Promise((resolve) => {
      const result: Required<FrameProbe> = { frames: 0, longestFrameMs: 0, longestWorkMs: 0, longestRenderMs: 0, longestTaskMs: 0 }
      // Long tasks are the main thread's own measure of a blocked frame.
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) result.longestTaskMs = Math.max(result.longestTaskMs, entry.duration)
      })
      observer.observe({ type: 'longtask', buffered: false })
      this.probe = {
        flies,
        started: -1,
        durationMs: seconds * 1000,
        result,
        done: () => {
          observer.disconnect()
          this.probe = null
          resolve(result)
        },
      }
    })
  }

  private stepProbe(ms: number, workMs: number, renderMs: number): void {
    const probe = this.probe!
    const now = performance.now()
    const r = probe.result
    if (probe.started < 0) probe.started = now
    else {
      r.frames++
      r.longestFrameMs = Math.max(r.longestFrameMs, ms)
      r.longestWorkMs = Math.max(r.longestWorkMs, workMs)
      r.longestRenderMs = Math.max(r.longestRenderMs, renderMs)
    }
    const t = Math.min((now - probe.started) / probe.durationMs, 1)
    const ends = probe.flies ? this.source.lineEnds() : null
    if (ends) {
      const [x0, z0, x1, z1] = ends
      const x = x0 + (x1 - x0) * t
      const z = z0 + (z1 - z0) * t
      const y = this.source.heightAt(x, z) + FLY_ACROSS_ABOVE
      const ahead = Math.min(t + 0.05, 1)
      const dx = x0 + (x1 - x0) * ahead - x
      const dz = z0 + (z1 - z0) * ahead - z
      window.__flyer?.teleport(x, y, z, Math.atan2(-dx, -dz), Math.atan2(-FLY_ACROSS_DIP, Math.hypot(dx, dz)))
      window.__flyer?.hold()
    }
    if (t >= 1) probe.done()
  }

  dispose(): void {
    this.probe?.done()
    removeTestHooks()
    delete window.__setShot
    delete window.__measureFrames
    delete window.__flyAcross
    delete window.__readyResources
  }
}
