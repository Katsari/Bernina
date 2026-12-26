/**
 * The thin ribbons of wind streaming back from the wingtips, in the game's
 * painterly style, a soft white: brightest at the
 * tip, tapering and fading along its length to nothing, soft at its edges,
 * with gentle brush bands along it so it reads as a brush stroke.
 * Each vertex carries its share along the ribbon (0 at the tip, 1 at its end) in `uv.x` and its side
 * across it in `uv.y`; the CPU writes the ribbon facing the eye.
 */
import { AdditiveBlending, Color, DoubleSide, MeshBasicNodeMaterial, type UniformNode } from 'three/webgpu'
import { abs, attribute, float, pow, sin, smoothstep, uniform, uv } from 'three/tsl'
import type { MaterialHandle } from './handle'
import { skipOcclusion } from './lib/skip-occlusion'

/** Per vertex, metres from the eye; written by the trail with its positions. */
export const EYE_DISTANCE_ATTRIBUTE = 'aEyeDistance'

export interface WingTrailHandle extends MaterialHandle<MeshBasicNodeMaterial> {
  /** 0 to 1, how strongly the ribbons show now. */
  strength: UniformNode<'float', number>
  /** The sky's light, so the ribbons are as bright as the wisps under it. */
  color: UniformNode<'color', Color>
}

export function createWingTrailMaterial(): WingTrailHandle {
  const material = new MeshBasicNodeMaterial()
  material.name = 'wing-trail'
  material.transparent = true
  material.depthWrite = false
  // Additive, so the wind only ever lightens what lies behind it, as the eye reads moving air.
  material.blending = AdditiveBlending
  material.side = DoubleSide
  material.fog = false
  const strength = uniform(0)
  const color = uniform(new Color(1, 1, 1))
  const age = uv().x
  const across = abs(uv().y.mul(2).sub(1))
  // Full at the tip itself and fading smoothly to nothing behind; it also fades within 4.5 m of the eye, so it never ends in a hard cut at the camera.
  const fade = pow(float(1).sub(age), 2.5)
  const nearEye = smoothstep(2, 4.5, attribute<'float'>(EYE_DISTANCE_ATTRIBUTE, 'float'))
  const edge = float(1).sub(smoothstep(0.1, 1, across))
  // Brush bands drift along the stroke, a little apart on each ribbon.
  const bands = sin(age.mul(23).add(across.mul(3))).mul(0.18).add(sin(age.mul(57)).mul(0.08)).add(0.86)
  material.colorNode = color
  skipOcclusion(material)
  material.opacityNode = fade.mul(nearEye).mul(edge).mul(bands).mul(strength).mul(0.6)
  return { material, strength, color, dispose: () => material.dispose() }
}
