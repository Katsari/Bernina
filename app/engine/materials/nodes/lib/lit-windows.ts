/**
 * Lit windows follow `FrameUniforms.windowLight`. Under a dark day sky only
 * some households turn a light on, so the share of lit windows grows with
 * the glow and every window is lit by full night.
 */
import { min, mix, step } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { FrameUniforms } from '../../../lighting/frame-uniforms'
import { WINDOW_DAY_GAIN } from '../../../weather/window-light'

/** Glow strength of one window from the far plan, 0 to 1 at night, up to `WINDOW_DAY_GAIN` times that by day. @param seed The window's own random number, 0 to 1. */
export function litWindowGlow(frame: FrameUniforms, seed: Node<'float'>): Node<'float'> {
  return frame.windowLight.mul(step(seed, min(frame.windowLight.mul(1.6), 1))).mul(mix(WINDOW_DAY_GAIN, 1, frame.night))
}
