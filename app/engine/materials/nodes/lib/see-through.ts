/**
 * A clear pane draws no depth, so the depth target holds the scenery behind
 * it, but the pane's own motion is not the scenery's: the windows of the car
 * or cabin a rider sits in move with the camera, a passing coach's with the
 * coach. Instead of its motion a pane writes `SEE_THROUGH_VELOCITY_Z` into
 * the z of the scene's velocity target, where every other surface writes 0,
 * and the temporal resolve reprojects what lies behind it with the camera's
 * own motion. Without this, seen from a seat, the resolve holds the
 * scenery's history still while the scenery runs past, and smears it.
 */
import type { Material, MRTNode } from 'three/webgpu'
import { mrt, vec4 } from 'three/tsl'

export const SEE_THROUGH_VELOCITY_Z = 1

/** Flags `material` as a see-through pane; it keeps whatever else its own MRT writes. Call after any other MRT mark. */
export function markSeeThrough(material: Material & { mrtNode: MRTNode | null }): void {
  const flag = mrt({ velocity: vec4(0, 0, SEE_THROUGH_VELOCITY_Z, 1) })
  material.mrtNode = material.mrtNode ? material.mrtNode.merge(flag) : flag
}
