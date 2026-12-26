/**
 * Instances placed by two per-instance attributes instead of a matrix, so a
 * material can read the model's own coordinates and the instance's size:
 *
 * - `aPlace`: world x, y and z of the model's origin, then its turn about Y
 *   in radians, from +x toward +z.
 * - `aSize`: the scale along the model's x, y and z, then a lean, metres of
 *   rise per metre along the scaled x (a rail between two posts on a slope).
 *
 * The mesh stays at the world origin. A zero size folds the instance to one
 * point, which draws nothing.
 */
import { attribute, cos, float, max, mix, normalize, sin, step, vec2, vec3 } from 'three/tsl'
import type { Node, UniformNode, Vector3 } from 'three/webgpu'

export const PLACE_ATTRIBUTE = 'aPlace'
export const SIZE_ATTRIBUTE = 'aSize'

type Vec3 = Node<'vec3'>
type Float = Node<'float'>

export interface PlacedInstance {
  place: Node<'vec4'>
  size: Node<'vec4'>
  /** World position of a point in model space. */
  world(local: Vec3): Vec3
  /** World normal of a model-space normal, for a model scaled by `size`. */
  normal(local: Vec3): Vec3
  /** 1 when the origin lies within `reach` metres of `eye` across the ground, else 0. */
  within(eye: UniformNode<'vec3', Vector3>, reach: Float | number): Float
}

export function placedInstance(): PlacedInstance {
  const place = attribute<'vec4'>(PLACE_ATTRIBUTE, 'vec4')
  const size = attribute<'vec4'>(SIZE_ATTRIBUTE, 'vec4')
  const c = cos(place.w)
  const s = sin(place.w)
  return {
    place,
    size,
    world(local) {
      const x = local.x.mul(size.x)
      const z = local.z.mul(size.z)
      return place.xyz.add(vec3(c.mul(x).sub(s.mul(z)), local.y.mul(size.y).add(x.mul(size.w)), s.mul(x).add(c.mul(z))))
    },
    normal(local) {
      const n = local.div(max(size.xyz, vec3(1e-4)))
      return normalize(vec3(c.mul(n.x).sub(s.mul(n.z)), n.y, s.mul(n.x).add(c.mul(n.z))))
    },
    within(eye, reach) {
      const d = vec2(place.x, place.z).sub(eye.xz)
      const r = typeof reach === 'number' ? float(reach) : reach
      return step(d.dot(d), r.mul(r))
    },
  }
}

/** `world` where `shown` is 1, else the instance's origin, so a hidden instance draws nothing. */
export function foldHidden(instance: PlacedInstance, world: Vec3, shown: Float): Vec3 {
  return mix(instance.place.xyz, world, shown)
}
