import type { Material, Node } from 'three/webgpu'
import { mrt } from 'three/tsl'
import { NORMAL_FLAG, sceneNormalOutput } from './soft-foliage'

/**
 * Flags a see-through stroke of light in the scene's normal target so AO
 * skips it. The scene pass writes the normal target without blending, so
 * a thin stroke replaces the ground's normal under it, and AO would read
 * the stroke as a solid wall and draw it as a dark line.
 */
export function skipOcclusion(material: Material & { mrtNode: Node | null }): void {
  material.mrtNode = mrt({ normal: sceneNormalOutput(NORMAL_FLAG.nearLayer) })
}
