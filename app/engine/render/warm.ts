import type { BufferGeometry, InstancedBufferGeometry, InstancedMesh, Light, Mesh, Object3D } from 'three/webgpu'

/**
 * Whether a mesh has vertices to draw. three.js keeps a mesh's pipeline for
 * its material, and one first built on an empty placeholder geometry has no
 * vertex inputs and draws nothing after its real geometry arrives, so a
 * warming draw must leave such a mesh out.
 */
export function hasVertices(object: Object3D): boolean {
  const geometry = (object as Mesh).geometry as BufferGeometry | undefined
  if (!geometry?.isBufferGeometry) return true
  const position = geometry.getAttribute('position')
  if (!position || position.count === 0) return false
  return !geometry.index || geometry.index.count > 0
}

/**
 * Runs `draw` with every object under `root` shown and unculled, then puts
 * them back, all but meshes with no vertices yet. One such frame builds the pipelines of everything the scene
 * holds, hidden and out of view too, for the scene pass and each shadow
 * map, and sends every mesh's buffers to the GPU, so none of it waits on
 * the driver in the frame that first shows it. Lights keep their state,
 * since another light set would need other pipelines.
 * @returns the objects shown for the frame.
 */
export function drawEverything(root: Object3D, draw: () => void): number {
  const shown: Object3D[] = []
  const unculled: Object3D[] = []
  // An empty instanced mesh draws nothing, which a driver may skip, so it gets one copy.
  const emptied: InstancedMesh[] = []
  const emptiedGeo: InstancedBufferGeometry[] = []
  const hidden: Object3D[] = []
  root.traverse((object) => {
    if ((object as Light).isLight) return
    if (!hasVertices(object)) {
      if (object.visible) {
        object.visible = false
        hidden.push(object)
      }
      return
    }
    if (!object.visible) {
      object.visible = true
      shown.push(object)
    }
    if (object.frustumCulled) {
      object.frustumCulled = false
      unculled.push(object)
    }
    const instanced = object as InstancedMesh
    if (instanced.isInstancedMesh && instanced.count === 0) {
      instanced.count = 1
      emptied.push(instanced)
    }
    const geo = (object as Mesh).geometry as InstancedBufferGeometry | undefined
    if (geo?.isInstancedBufferGeometry && geo.instanceCount === 0) {
      geo.instanceCount = 1
      emptiedGeo.push(geo)
    }
  })
  try {
    draw()
  } finally {
    for (const object of shown) object.visible = false
    for (const object of unculled) object.frustumCulled = true
    for (const mesh of emptied) mesh.count = 0
    for (const geo of emptiedGeo) geo.instanceCount = 0
    for (const object of hidden) object.visible = true
  }
  return shown.length
}
