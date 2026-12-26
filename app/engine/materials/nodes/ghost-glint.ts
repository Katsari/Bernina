/**
 * Soft luminous glint for a distant personal-best ghost eagle (> 60 m away),
 * so the player can read where the ghost is against dark mountain slopes
 * without noisy arcade UI. Additive cool sky-white core with a gentle wing
 * flare that breathes softly over time.
 */
import { AdditiveBlending, DoubleSide, MeshBasicNodeMaterial, type UniformNode } from 'three/webgpu'
import { abs, float, length, pow, sin, smoothstep, uniform, uv, vec3 } from 'three/tsl'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from './handle'
import { skipOcclusion } from './lib/skip-occlusion'

export interface GhostGlintHandle extends MaterialHandle<MeshBasicNodeMaterial> {
  /** 0 when close, rising smoothly with distance, 0 to 1. */
  opacity: UniformNode<'float', number>
}

export function createGhostGlintMaterial(frame: FrameUniforms): GhostGlintHandle {
  const material = new MeshBasicNodeMaterial()
  material.name = 'ghost-glint'
  material.transparent = true
  material.depthWrite = false
  material.blending = AdditiveBlending
  material.side = DoubleSide
  material.fog = false
  const opacity = uniform(0)
  const p = uv().mul(2).sub(1)
  const r = length(p)
  const core = pow(float(1).sub(smoothstep(0, 0.85, r)), 2.4)
  const wing = float(1).sub(smoothstep(0.02, 0.2, abs(p.y))).mul(float(1).sub(smoothstep(0.05, 0.95, abs(p.x)))).mul(0.55)
  const pulse = sin(frame.time.mul(2.4)).mul(0.1).add(0.9)
  material.colorNode = vec3(0.84, 0.93, 1).mul(frame.skyLight.mul(0.5).add(0.75))
  skipOcclusion(material)
  material.opacityNode = core.add(wing).mul(pulse).mul(opacity).mul(0.75)
  return { material, opacity, dispose: () => material.dispose() }
}
