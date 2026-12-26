/**
 * The engine-wide HUD fields: what the render loop itself knows (frame
 * rate, draw calls, tier) and the map's live marker. Each system's own
 * fields are written by its binding in `api/bindings/`.
 */
import type { Vector3 } from 'three/webgpu'
import type { RenderSettings } from '../render/settings'
import { mapLive, state } from './state'

/** Averages the frame time between two HUD writes. */
export class FrameMeter {
  private frames = 0
  private msSum = 0

  add(ms: number): void {
    this.frames++
    this.msSum += ms
  }

  /** Writes fps, frame time, draw calls and triangles, then starts a new average. */
  write(render: { drawCalls: number; triangles: number }): void {
    state.drawCalls = render.drawCalls
    state.triangles = render.triangles
    if (this.frames > 0) {
      const mean = this.msSum / this.frames
      state.frameTime = Math.round(mean * 10) / 10
      state.fps = Math.round(1000 / Math.max(mean, 1))
    }
    this.frames = 0
    this.msSum = 0
  }
}

export function writeStartState(settings: RenderSettings): void {
  state.quality = 'high'
  state.qualityAuto = true
  state.ultraAvailable = true
  state.startHeld = true
  state.startProgress = 0
  writeTierState(settings)
}

export function writeTierState(settings: RenderSettings): void {
  state.ultra = settings.tier === 'ultra'
  state.tier = settings.tier
  state.renderScale = settings.sceneScale
}

export function writeReadyState(): void {
  state.ready = true
  state.startProgress = 1
}

/** Leaves nothing of this engine on the HUD, for the next one mounted. */
export function clearEngineState(): void {
  state.ready = false
  state.turningBack = false
  state.tier = ''
}

/** `headingDegrees` is a compass heading, 0 north. */
export function writeMapLive(position: Vector3, headingDegrees: number): void {
  mapLive.player[0] = position.x
  mapLive.player[1] = position.z
  mapLive.player[2] = (headingDegrees * Math.PI) / 180
  mapLive.serial++
}
