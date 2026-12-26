/** The sRGB transfer curve in TSL, for passes that work on encoded display values. */
import { mix, pow, step, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'

export function toSrgb(c: Node<'vec3'>): Node<'vec3'> {
  return mix(pow(c, vec3(1 / 2.4)).mul(1.055).sub(0.055), c.mul(12.92), step(c, vec3(0.0031308)))
}

export function fromSrgb(c: Node<'vec3'>): Node<'vec3'> {
  return mix(pow(c.add(0.055).div(1.055), vec3(2.4)), c.div(12.92), step(c, vec3(0.04045)))
}
