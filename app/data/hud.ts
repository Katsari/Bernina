/** Shared through `provide`; neither value gives a component the engine or the scene. */
import type { InjectionKey, Ref } from 'vue'
import type { EngineCommand } from '~/engine/api/commands'

export type SendCommand = (command: EngineCommand) => void

export interface HudUi {
  hudVisible: Ref<boolean>
  pilotView: Ref<boolean>
  menuOpen: Ref<boolean>
  sheetOpen: Ref<boolean>
  /** False after `IDLE_MS` without a key, pointer move, tap or wheel: the panel fades, and on a touch screen the buttons too. */
  awake: Ref<boolean>
  journalOpen: Ref<boolean>
  mapOpen: Ref<boolean>
  hintOpen: Ref<boolean>
  /** Grows by one every time the controls are asked for, so each opening starts on the current mode's tab. */
  hintSerial: Ref<number>
  tipsOn: Ref<boolean>
  captionsOn: Ref<boolean>
  peaksOn: Ref<boolean>
  mouseCapture: Ref<boolean>
  /** True while a ride caption is on screen; the tip card, which shares its place, waits. */
  captionOn: Ref<boolean>
  discoveries: Ref<readonly string[]>
  rideGlow: Ref<boolean>
  prompts: Ref<boolean>
  /** Grows by one when the menu replays the first flight, which restarts the prompts from the first. */
  promptsRestart: Ref<number>
}

export const ENGINE_COMMAND: InjectionKey<SendCommand> = Symbol('engine-command')
export const HUD_UI: InjectionKey<HudUi> = Symbol('hud-ui')

/** Must match `FLIGHT_PRESETS`. */
export const PLACES = ['Lago Bianco', 'Alp Grüm loop', 'Poschiavo valley', 'Brusio spiral', 'Morteratsch glacier'] as const

/** The flyer's throttle range, as a multiple of cruise speed; 0 hovers. Must match `FEEL.minThrottle` and `FEEL.maxThrottle`. */
export const THROTTLE_MIN = 0
export const THROTTLE_MAX = 2

export const IDLE_MS = 4000

export const CAMERA_STEPS = ['Flight', 'Follow', 'Ride'] as const
export type CameraStep = (typeof CAMERA_STEPS)[number]

/** The train and cinematic cameras show as Flight, the step the tile leads back to. */
export function cameraStep(camera: string, following: boolean): CameraStep {
  if (camera === 'ride') return 'Ride'
  return camera === 'fly' && following ? 'Follow' : 'Flight'
}

export function nextCameraCommand(step: CameraStep): 'follow' | 'ride' {
  return step === 'Flight' ? 'follow' : 'ride'
}

export const CAMERA_LABELS: Record<string, string> = {
  fly: 'Flight',
  drive: 'Car',
  train: 'Train',
  ride: 'Ride',
  cinematic: 'Cinematic',
}
