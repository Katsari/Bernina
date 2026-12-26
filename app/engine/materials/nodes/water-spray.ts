/**
 * Subtle water-skim spray wake ribbons drawn just above a lake surface when
 * the eagle skims low over water (0.5 to 2.5 m). Brightest right behind the
 * bird, expanding and softening into fine mist along the wake.
 */
import { AdditiveBlending, Color, DoubleSide, MeshBasicNodeMaterial, type UniformNode } from 'three/webgpu'
import { abs, attribute, float, pow, sin, smoothstep, uniform, uv } from 'three/tsl'
import type { MaterialHandle } from './handle'
import { skipOcclusion } from './lib/skip-occlusion'
import { EYE_DISTANCE_ATTRIBUTE } from './wing-trail'

export interface WaterSprayHandle extends MaterialHandle<MeshBasicNodeMaterial> {
  /** 0 to 1, how strongly the spray shows now. */
  strength: UniformNode<'float', number>
  /** Sky light colour, so the spray matches the day's light. */
  color: UniformNode<'color', Color>
}

export function createWaterSprayMaterial(): WaterSprayHandle {
  const material = new MeshBasicNodeMaterial()
  material.name = 'water-spray'
  material.transparent = true
  material.depthWrite = false
  material.blending = AdditiveBlending
  material.side = DoubleSide
  material.fog = false
  const strength = uniform(0)
  const color = uniform(new Color(1, 1, 1))
  const age = uv().x
  const across = abs(uv().y.mul(2).sub(1))
  const lead = smoothstep(0, 0.08, age)
  const fade = pow(float(1).sub(age), 1.8).mul(lead)
  const nearEye = smoothstep(1.5, 4, attribute<'float'>(EYE_DISTANCE_ATTRIBUTE, 'float'))
  const edge = float(1).sub(smoothstep(0.15, 1, across))
  const mist = sin(age.mul(37).add(across.mul(9))).mul(0.22).add(sin(age.mul(83).sub(across.mul(5))).mul(0.12)).add(0.82)
  material.colorNode = color
  skipOcclusion(material)
  material.opacityNode = fade.mul(nearEye).mul(edge).mul(mist).mul(strength).mul(0.55)
  return { material, strength, color, dispose: () => material.dispose() }
}
