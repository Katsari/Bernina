import { BufferAttribute, type BufferGeometry } from 'three'

export const OUTLINE_NORMAL = 'aOutlineNormal'

const WELD_TOLERANCE = 1e-4

const MIN_CORNER_COSINE = 0.25

/** `MeshToonMaterial` has no `flatShading` flag, so facets live in the geometry. Replaces an indexed geometry. */
export function makeFlatShaded(geometry: BufferGeometry): BufferGeometry {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry
  if (flat !== geometry) geometry.dispose()
  flat.computeVertexNormals()
  return flat
}

// All vertices at one corner move along the mean face normal, or the hull tears. The
// mean is shorter along each face normal by their cosine, so dividing by it puts every
// face plane exactly `thickness` out.
export function computeOutlineNormals(geometry: BufferGeometry): BufferGeometry {
  if (geometry.getAttribute(OUTLINE_NORMAL)) return geometry
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  if (!position || !normal) return geometry

  const count = position.count
  const averaged = new Float32Array(count * 3)
  const buckets = new Map<string, number[]>()
  const quantum = 1 / WELD_TOLERANCE

  for (let i = 0; i < count; i++) {
    const key =
      `${Math.round(position.getX(i) * quantum)},` +
      `${Math.round(position.getY(i) * quantum)},` +
      `${Math.round(position.getZ(i) * quantum)}`
    const bucket = buckets.get(key)
    if (bucket) bucket.push(i)
    else buckets.set(key, [i])
  }

  for (const bucket of buckets.values()) {
    let x = 0
    let y = 0
    let z = 0
    for (const i of bucket) {
      x += normal.getX(i)
      y += normal.getY(i)
      z += normal.getZ(i)
    }
    const length = Math.hypot(x, y, z) || 1
    x /= length
    y /= length
    z /= length
    for (const i of bucket) {
      const cosine = x * normal.getX(i) + y * normal.getY(i) + z * normal.getZ(i)
      // A fold sharper than about 157 degrees would send the corner off to
      // infinity, so the stretch is capped there instead.
      const stretch = 1 / Math.max(cosine, MIN_CORNER_COSINE)
      averaged[i * 3] = x * stretch
      averaged[i * 3 + 1] = y * stretch
      averaged[i * 3 + 2] = z * stretch
    }
  }

  geometry.setAttribute(OUTLINE_NORMAL, new BufferAttribute(averaged, 3))
  return geometry
}
