import { BufferAttribute, BufferGeometry } from 'three/webgpu'
import type { HouseMesh } from '../../buildings/house-mesh'
import { HOUSE_ATTRIBUTE, SURF_ATTRIBUTE } from '../../materials/nodes/houses'

/** A geometry for the house material from a finished house mesh; null when it drew nothing. Positions stay relative to the mesh's origin. */
export function houseGeometry(mesh: HouseMesh): BufferGeometry | null {
  const data = mesh.finish()
  if (data.indices.length === 0) return null
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(data.positions, 3))
  geometry.setAttribute('normal', new BufferAttribute(data.normals, 3))
  geometry.setAttribute('color', new BufferAttribute(data.colors, 3))
  geometry.setAttribute(SURF_ATTRIBUTE, new BufferAttribute(data.surf, 4))
  geometry.setAttribute(HOUSE_ATTRIBUTE, new BufferAttribute(data.house, 4))
  geometry.setIndex(new BufferAttribute(data.indices, 1))
  geometry.computeBoundingSphere()
  geometry.computeBoundingBox()
  return geometry
}
