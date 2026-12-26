import { Box3, Sphere, type BufferAttribute, type BufferGeometry } from 'three'

/**
 * Sets a geometry's bounding box and sphere from one pass over its plain,
 * three-component position array, for geometry built while the game runs.
 * The sphere holds the box, so it can be wider than three's tight sphere,
 * which costs two passes through per-vertex objects.
 */
export function fitBounds(geometry: BufferGeometry): void {
  const array = (geometry.getAttribute('position') as BufferAttribute).array
  let x0 = Infinity
  let y0 = Infinity
  let z0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  let z1 = -Infinity
  for (let k = 0; k < array.length; k += 3) {
    const x = array[k]!
    const y = array[k + 1]!
    const z = array[k + 2]!
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
    if (z < z0) z0 = z
    if (z > z1) z1 = z
  }
  const box = (geometry.boundingBox ??= new Box3())
  const sphere = (geometry.boundingSphere ??= new Sphere())
  if (x0 > x1) {
    box.makeEmpty()
    sphere.makeEmpty()
    return
  }
  box.min.set(x0, y0, z0)
  box.max.set(x1, y1, z1)
  box.getCenter(sphere.center)
  sphere.radius = Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2
}
