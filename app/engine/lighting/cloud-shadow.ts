/**
 * Shadows of the volumetric clouds on the ground and in the air: the clouds
 * pass draws how much sun a column through the cloud layer takes away into a
 * map round the eye, and each point looks it up where the line toward the
 * sun meets the clouds' base. Multiplied into the sun's shadow
 * (`cascades.ts`), so every lit material gets it with no change of its own.
 */
import { abs, float, max, positionWorld, smoothstep } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { FrameUniforms } from './frame-uniforms'


/** 1 in the sun, down to `1 - frame.cloudShadowDepth` under the densest cloud, at world point `point`. */
export function cloudShadowAt(frame: FrameUniforms, point: Node<'vec3'>): Node<'float'> {
  const sun = frame.sunDirection
  const rise = max(sun.y, 0.08)
  const onLayer = point.xz.add(sun.xz.mul(max(frame.cloudShadowY.sub(point.y), 0).div(rise)))
  const uv = onLayer.sub(frame.cloudShadowOrigin).mul(frame.cloudShadowScale).add(0.5)
  // An explicit level, so the vertex stage can read it too; the map has no mipmaps.
  const shade = frame.cloudShadow.sample(uv).level(float(0)).r
  // Past the map the clouds are too far to matter; its edge fades so no line shows.
  const edge = abs(uv.sub(0.5))
  const inside = float(1).sub(smoothstep(0.42, 0.5, max(edge.x, edge.y)))
  // Gone once the sun is low: the shadow would stretch for kilometres.
  const day = smoothstep(0.03, 0.15, sun.y)
  return float(1).sub(shade.mul(inside).mul(frame.cloudShadowDepth).mul(day))
}

/** `cloudShadowAt` for the surface being shaded. */
export function cloudShadowLight(frame: FrameUniforms): Node<'float'> {
  return cloudShadowAt(frame, positionWorld)
}
