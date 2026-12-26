/**
 * Motion vectors for materials that move their vertices in the shader.
 * three.js takes a vertex's position last frame from the geometry itself,
 * so a mesh placed from a buffer in the vertex shader (houses, plants,
 * roads) would report a jump from its model position to where it is drawn,
 * and the temporal resolve would throw away its history every frame.
 */
import { Fn, positionLocal, positionPrevious, vec3 } from 'three/tsl'
import type { Node, NodeMaterial } from 'three/webgpu'

/**
 * Wraps `material.positionNode` so the position last frame gets the same
 * shader offset as now. The camera's and the object's own movement stay in
 * the motion vector; movement made in the shader alone does not. Call after
 * setting `positionNode`.
 */
export function keepMotion(material: NodeMaterial): void {
  const moved = material.positionNode as Node<'vec3'> | null
  if (!moved) return
  material.positionNode = Fn(() => {
    const at = vec3(moved).toVar()
    positionPrevious.assign(positionPrevious.add(at.sub(positionLocal)))
    return at
  })()
}
