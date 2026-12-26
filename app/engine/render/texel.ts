import { int, vec2 } from 'three/tsl'
import type { Node, TextureNode } from 'three/webgpu'

/** The size of `texture`'s top level in texels, as floats. */
export function sizeOf(texture: TextureNode): Node<'vec2'> {
  return vec2(texture.size(int(0)) as Node<'ivec2'>)
}
