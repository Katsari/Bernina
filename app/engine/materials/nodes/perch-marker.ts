/**
 * The outline of the landing spot the eagle would take: a soft pale ring
 * lying on the surface with a faint fill, breathing slowly while offered and
 * drawn tight and bright once the landing is committed. Unlit and blended,
 * on a unit square whose UV runs 0 to 1 across the ring.
 */
import { AdditiveBlending, Color, DoubleSide, MeshBasicNodeMaterial, type UniformNode } from 'three/webgpu'
import { abs, float, length, sin, smoothstep, uniform, uv, vec2 } from 'three/tsl'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from './handle'

export interface PerchMarkerHandle extends MaterialHandle<MeshBasicNodeMaterial> {
  /** 0 hidden to 1 shown, eased by the owner. */
  opacity: UniformNode<'float', number>
  /** 0 offered to 1 committed. */
  committed: UniformNode<'float', number>
}

export function createPerchMarkerMaterial(uniforms: FrameUniforms): PerchMarkerHandle {
  const material = new MeshBasicNodeMaterial()
  material.name = 'perch-marker'
  material.transparent = true
  material.depthWrite = false
  material.blending = AdditiveBlending
  material.side = DoubleSide
  material.fog = false
  const opacity = uniform(0)
  const committed = uniform(0)
  const r = length(uv().sub(vec2(0.5))).mul(2)
  // Offered, the ring breathes outward; committed, it holds tight.
  const breath = sin(uniforms.time.mul(3.2)).mul(0.5).add(0.5).mul(float(1).sub(committed))
  const radius = breath.mul(0.06).add(0.8).sub(committed.mul(0.12))
  const width = committed.mul(0.03).add(0.05)
  const ring = float(1).sub(smoothstep(width.mul(0.4), width, abs(r.sub(radius))))
  const fill = float(1).sub(smoothstep(0, radius, r)).mul(committed.mul(0.18).add(0.08))
  material.colorNode = uniform(new Color(1, 0.93, 0.78)).mul(committed.mul(0.6).add(0.9))
  material.opacityNode = ring.add(fill).mul(opacity).mul(float(1).sub(smoothstep(0.96, 1, r)))
  return { material, opacity, committed, dispose: () => material.dispose() }
}

