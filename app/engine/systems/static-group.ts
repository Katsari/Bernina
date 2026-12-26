import { Group } from 'three/webgpu'

/**
 * A group that never moves. A group that composes its matrix every frame
 * marks its whole subtree for a world matrix product in every render, so
 * containers of placed meshes keep the identity matrix fixed instead.
 */
export function staticGroup(): Group {
  const group = new Group()
  group.matrixAutoUpdate = false
  return group
}
