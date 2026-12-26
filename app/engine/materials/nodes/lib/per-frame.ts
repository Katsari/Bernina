import { frameGroup } from 'three/tsl'
import type { UniformGroupNode } from 'three/webgpu'

/**
 * Moves a uniform the CPU writes at most once a frame into three's frame
 * group. A plain `uniform()` sits in the per-object group, which packs and
 * uploads it again for every draw in every pass, shadow cascades included.
 * Not for values that differ per object or per pass.
 */
export function perFrame<N extends { setGroup(group: UniformGroupNode): N }>(node: N): N {
  return node.setGroup(frameGroup)
}
