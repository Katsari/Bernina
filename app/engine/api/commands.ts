/**
 * The typed boundary between Vue and whichever engine is mounted: the
 * commands the HUD sends, the options a page starts an engine with, and the
 * handle it gets back.
 */
import type { UltraParts } from '../render-plan'
import type { PhotoFilter, PhotoFrame } from '../photo/look'
import type { CameraName, QualityLevel, Season, Weather } from './state'

export type EngineCommand =
  | { name: 'cycle' | 'follow' | 'ride' | 'sit' | 'stand' }
  | { name: 'camera'; camera: CameraName }
  | { name: 'preset'; index: number }
  /** A level pins it; `auto` hands it back to the frame-time governor; `ultra` pins high with Ultra's effects. */
  | { name: 'quality'; level: QualityLevel | 'auto' | 'ultra' }
  | { name: 'ultraParts'; shadows?: boolean; ao?: boolean; tone?: boolean }
  /** The time slider, 0 dawn to 1 night. */
  | { name: 'time'; value: number }
  | { name: 'weather'; weather: Weather }
  | { name: 'timeFlow' | 'weatherChange' | 'live'; on: boolean }
  | { name: 'pause'; on: boolean }
  /** The settings menu, where the player may change the tier, is open: the other tier builds while it stays open. */
  | { name: 'settingsOpen'; on: boolean }
  | { name: 'mapLive'; on: boolean }
  | { name: 'flyTo'; x: number; z: number }
  | { name: 'throttle'; value: number }
  | { name: 'photo' | 'closePhoto' }
  | { name: 'photoMode'; on: boolean }
  /**
   * Photo mode's toolbar: frame, filter, filter intensity 0 to 1, field of view in degrees, the caption's title,
   * the lens's f-number and metres to the plane in focus (Infinity for infinity). A missing field keeps its value.
   */
  | { name: 'photoLook'; frame?: PhotoFrame; filter?: PhotoFilter; intensity?: number; fov?: number; title?: string; aperture?: number; focus?: number }
  | { name: 'photoStar'; id: string; on: boolean }
  | { name: 'photoDelete'; id: string }
  | { name: 'sound'; volume?: number; muted?: boolean; musicVolume?: number; music?: boolean }
  | { name: 'intro'; on: boolean }
  | { name: 'introPlay' }
  | { name: 'season'; season: Season }
  | { name: 'peakLabels'; on: boolean }
  | { name: 'windFx'; on: boolean }
  | { name: 'mouseCapture'; on: boolean }
  /** Flies the golden eagle instead of the drone, or the drone again; without `on` it switches. */
  | { name: 'eagle'; on?: boolean }
  /** The eagle's camera: behind it, or on its back over its head; without `view` it switches. */
  | { name: 'eagleView'; view?: 'follow' | 'back' }
  /** The eagle calls. */
  | { name: 'eagleCall' }
  /** The racing eagle's tailwind, when its flow meter is full. */
  | { name: 'eagleTailwind' }
  /** As E: lands on the outlined spot, or calls off an approach. */
  | { name: 'eagleLand' }
  /** A touch button held (`on`) or let go: flap, brake and dive in flight; hop (held, take off) and run standing. */
  | { name: 'eagleHold'; control: EagleHold; on: boolean }
  /** Race-mode flight on or off; without `on` it switches. */
  | { name: 'eagleRace'; on?: boolean }
  /** Car driving mode on or off; without `on` it switches. */
  | { name: 'drive'; on?: boolean }
  /** Cycles or selects the Drive Mode camera view. */
  | { name: 'driveCamera'; view?: 'chase' | 'hood' | 'bumper' }
  /** Resets the car onto the nearest open road lane with a short fade. */
  | { name: 'driveReset' }
  /** On a start perch, gets ready for the leg; later, retries it with the same train and air; or leaves it for free flight. From the results, Continue races the next leg with the same train. */
  | { name: 'raceReady' | 'raceRetry' | 'raceLeave' | 'raceContinue' }
  /** Flying the eagle: stands it on the start perch of open leg `leg` (its id), the one jump eagle mode allows. */
  | { name: 'raceJump'; leg: string }
  /** Runs once, right after the next frame is drawn, while the canvas still holds it. */
  | { name: 'readFrame'; read: (canvas: HTMLCanvasElement) => void }
  /** Builds the render graphs again, so look values the passes read only when built take their new values. */
  | { name: 'rebuildLook' }

export type EagleHold = 'flap' | 'brake' | 'dive' | 'hop' | 'run'

export interface EngineStart {
  intro?: boolean
  season?: Season
  ultra?: { on: boolean; parts: UltraParts }
  peakLabels?: boolean
  /** The menu's wind curls and speed lines switch as this browser stored it; on when absent. */
  windFx?: boolean
  mouseCapture?: boolean
}

export interface Engine {
  command(command: EngineCommand): void
  dispose(): void
}

/** Mounts an engine on a canvas; the page calls `dispose()` before the canvas goes. */
export type StartEngine = (canvas: HTMLCanvasElement, start?: EngineStart) => Engine
