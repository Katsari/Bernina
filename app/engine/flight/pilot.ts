import type { PerspectiveCamera } from 'three'
import type { FlightControls } from './flyer'

/** Flies in the drone's place while set: reads the same controls and moves the camera itself. */
export interface FlightPilot {
  /** `dt` is 0 while the flight is held. */
  update(dt: number, controls: FlightControls, camera: PerspectiveCamera): void
  /** Where the pilot is, for the flyer to follow; ground velocity in m/s. */
  readonly position: { x: number; y: number; z: number }
  readonly velocity: { x: number; y: number; z: number }
  /** The flyer stands at (x, y, z) facing three.js `yaw`; a pilot far from there was moved by something else and goes there. */
  followFlyer(x: number, y: number, z: number, yaw: number): void
  /** Vertical field of view the pilot's camera wants, degrees; absent lets the flyer's speed set it. */
  readonly fov?: number
}
