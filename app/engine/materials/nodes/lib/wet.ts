/**
 * Rain on a surface: porous ground and roofs darken where they face up
 * (`FrameUniforms.wetness`). Snow is laid on after, over it.
 */
import { float, mix, smoothstep } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { FrameUniforms } from '../../../lighting/frame-uniforms'

type Float = Node<'float'>

/** 0 dry to 1 soaked, on a face whose world normal has `up` as its y. */
export function wetShare(frame: FrameUniforms, up: Float): Float {
  return frame.wetness.mul(smoothstep(0.2, 0.7, up))
}

/** The colour as it looks wet: about half as bright, as damp soil and slate are. */
export function wetColour<T extends Node<'vec3'>>(colour: T, wet: Float): Node<'vec3'> {
  return colour.mul(mix(float(1), float(0.55), wet))
}
