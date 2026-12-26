/**
 * How the engine reaches one world system. A system knows nothing of the
 * HUD or of `EngineCommand`; its binding in `api/bindings/` maps the
 * system's readout to `state`, routes the commands it owns, and adds its
 * numbers to `window.__sceneStats`. A new system is one binding file and
 * one line in `api/bindings/index.ts`.
 */
import type { PerspectiveCamera, Texture } from 'three/webgpu'
import type { FetchBytes } from '../terrain/heightfield'
import type { System } from '../systems/system'
import type { EngineCommand, EngineStart } from './commands'
import type { StartOptions } from './options'

export interface SystemBinding<S extends System = System> {
  readonly system: S
  /** Carries out `command` and returns true when it is this system's; returns false for any other. */
  command?(command: EngineCommand): boolean
  /** Copies the system's readout into `state`; called at 5 Hz. */
  writeState?(): void
  /** Keys added to `window.__sceneStats()`. */
  stats?(): Record<string, number | string>
  /**
   * Moves the system to a pinned shot's URL options, as a fresh page would
   * start it. Bindings run it in update order, so `view.camera` already
   * stands where the bindings before this one put it.
   */
  shot?(next: StartOptions, view: ShotView): void
  /** True while the world's clock should stand still, as in photo mode; frames keep drawing. */
  holdsWorld?(): boolean
  /** Removes what the binding put on `window`; called after the systems are disposed. */
  dispose?(): void
}

export interface ShotView {
  camera: PerspectiveCamera
  /** Height of the drawn ground at world (x, z), metres. */
  heightAt(x: number, z: number): number
}

/** What every binding may read when it makes its system. */
export interface BindingInputs {
  options: StartOptions
  start: EngineStart
  fetchBytes: FetchBytes
  /** Runs `read` once, right after the next frame is drawn, while the canvas still holds it. */
  readFrame(read: (canvas: HTMLCanvasElement) => void): void
  /** The scene depth of the frame just drawn, at scene scale; null before the render graph is built. */
  sceneDepth(): Texture | null
}
