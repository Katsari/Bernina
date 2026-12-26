/**
 * The contract every world system keeps with the engine. A system owns its
 * meshes, reads the world through `SystemContext`, and never imports another
 * system; it talks to others through `EngineEvents`.
 */
import type { Object3D, PerspectiveCamera, Scene, WebGPURenderer } from 'three/webgpu'
import type { FrameUniforms } from '../lighting/frame-uniforms'
import type { TierSettings } from '../render/settings'
import type { OverlayScene } from '../render/overlay'
import type { WorldData } from '../world-data'
import type { EngineEvents } from './events'
import type { GroundCover } from './ground'
import type { Streamer } from './streaming'
import type { Registered } from './registry'

export interface FrameContext {
  /** Seconds since the last frame, 0 while paused, at most 0.1. */
  dt: number
  /** Game seconds, frozen while paused. */
  time: number
  /** `performance.now()` of this frame, ms. */
  now: number
  camera: PerspectiveCamera
  settings: TierSettings
}

export interface SystemContext {
  renderer: WebGPURenderer
  scene: Scene
  camera: PerspectiveCamera
  /** The element input listens on. Systems never read its size; `resize` gives it. */
  canvas: HTMLCanvasElement
  uniforms: FrameUniforms
  events: EngineEvents
  data: WorldData
  /** Budgeted work across frames; its `hurry` is true while the loading screen covers the game. */
  streaming: Streamer
  /** Height of the drawn ground at world (x, z), metres. */
  heightAt(x: number, z: number): number
  /**
   * The drawn ground or anything built on it (roofs, bridge decks), whichever
   * is higher, at world (x, z), metres: what the flyer and anything set down
   * keep above. With `y`, the asker's eye height, a deck the eye is under is
   * left out, so the flyer passes beneath arches and bridges.
   */
  floorAt(x: number, z: number, y?: number): number
  /**
   * The drawn ground or the highest surface drawn on it (roof slopes and
   * chimneys, bridge decks) at world (x, z), metres: where feet stand. Lower
   * and narrower than `floorAt`, which keeps a camera clear of a building.
   */
  surfaceAt(x: number, z: number): number
  /** True where a house, street or road stands at world (x, z); `coverChanged` says when this changes. */
  covered(x: number, z: number): boolean
  /** Where the systems that build on the ground add their floors and footprints. */
  ground: GroundCover
  /** What is drawn after the temporal resolve (`render/overlay.ts`); absent where nothing is rendered, as in the Node tests. */
  overlay?: OverlayScene
  /**
   * Builds the shaders and pipelines `root` will draw with, in the tier the
   * game starts on, for the scene pass and the shadow maps, so its first
   * frame in view does not stall. `root` may be outside the scene. Every
   * mesh under it is drawn, hidden ones too, so set a model's variants and
   * an empty instance count to what should build first. Only during
   * `init`: later it builds nothing. Keep `root`'s geometry and materials
   * alive, since three.js drops a build no object uses any more. An
   * `InstancedMesh` builds for itself alone, since three.js keys its build
   * by the object, so a stand-in copy of one builds nothing for the others.
   */
  precompile(root: Object3D): Promise<void>
}

export type System = Registered<SystemContext, FrameContext>
