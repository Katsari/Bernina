/**
 * The unit models the village instances are drawn with. Each is scaled and
 * turned by its instance's `aSize` and `aPlace`, so every size here is a
 * share of the instance's own size.
 */
import { BoxGeometry, BufferAttribute, BufferGeometry, PlaneGeometry } from 'three/webgpu'
import { ROOF_END_ATTRIBUTE } from '../../materials/nodes/buildings'

const FASCIA = 0.06

function merge(parts: BufferGeometry[]): BufferGeometry {
  const arrays = parts.map((p) => p.getAttribute('position').array as Float32Array)
  const positions = new Float32Array(arrays.reduce((n, a) => n + a.length, 0))
  let o = 0
  for (const a of arrays) {
    positions.set(a, o)
    o += a.length
  }
  for (const p of parts) p.dispose()
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.computeVertexNormals()
  return geometry
}

/**
 * Ridge along x at y 1, eaves at y 0, fascia and soffit below. The end
 * triangles carry `aRoofEnd` 1: the material draws them only under a hipped
 * roof; on a gable roof the gables belong to the walls.
 */
export function roofPrism(): BufferGeometry {
  const a = [-0.5, 0, -0.5]
  const b = [0.5, 0, -0.5]
  const c = [0.5, 0, 0.5]
  const d = [-0.5, 0, 0.5]
  const e = [-0.5, 1, 0]
  const f = [0.5, 1, 0]
  const la = [-0.5, -FASCIA, -0.5]
  const lb = [0.5, -FASCIA, -0.5]
  const lc = [0.5, -FASCIA, 0.5]
  const ld = [-0.5, -FASCIA, 0.5]
  // Triangles wound counter-clockwise from outside.
  const faces = [
    [a, e, f], [a, f, b], // north slope
    [d, c, f], [d, f, e], // south slope
    [la, a, b], [la, b, lb], // north fascia
    [lb, b, c], [lb, c, lc], // east fascia
    [lc, c, d], [lc, d, ld], // south fascia
    [ld, d, a], [ld, a, la], // west fascia
    [la, lb, lc], [la, lc, ld], // soffit
    [a, d, e], [b, f, c], // hip ends
  ]
  const positions = new Float32Array(faces.flat(2))
  const ends = new Float32Array(positions.length / 3)
  ends.fill(1, ends.length - 6)
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setAttribute(ROOF_END_ATTRIBUTE, new BufferAttribute(ends, 1))
  geometry.computeVertexNormals()
  return geometry
}

/** A box on its base, with gable triangles whose apexes carry y 2 as a marker; the wall material lifts them to the ridge. */
export function houseBox(): BufferGeometry {
  const box = new BoxGeometry(1, 1, 1).toNonIndexed()
  box.translate(0, 0.5, 0)
  const walls = box.getAttribute('position').array as Float32Array
  const gables = [
    [-0.5, 1, 0.5], [-0.5, 2, 0], [-0.5, 1, -0.5],
    [0.5, 1, -0.5], [0.5, 2, 0], [0.5, 1, 0.5],
  ]
  const positions = new Float32Array(walls.length + gables.length * 3)
  positions.set(walls)
  positions.set(gables.flat(), walls.length)
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.computeVertexNormals()
  box.dispose()
  return geometry
}

/** A shaft and a wider cap, 0 to 1 in y. */
export function chimneyGeometry(): BufferGeometry {
  const shaft = new BoxGeometry(0.8, 0.9, 0.8).toNonIndexed()
  shaft.translate(0, 0.45, 0)
  const cap = new BoxGeometry(1, 0.1, 1).toNonIndexed()
  cap.translate(0, 0.95, 0)
  return merge([shaft, cap])
}

/** A slab reaching out along +z from the wall, and a railing round its three open sides. */
export function balconyGeometry(): BufferGeometry {
  const slab = new BoxGeometry(1, 0.12, 1).toNonIndexed()
  slab.translate(0, 0.06, 0.5)
  const front = new BoxGeometry(1, 0.9, 0.05).toNonIndexed()
  front.translate(0, 0.57, 0.975)
  const left = new BoxGeometry(0.02, 0.9, 1).toNonIndexed()
  left.translate(-0.49, 0.57, 0.5)
  const right = new BoxGeometry(0.02, 0.9, 1).toNonIndexed()
  right.translate(0.49, 0.57, 0.5)
  return merge([slab, front, left, right])
}

/** A unit quad facing +z, centred on the origin. */
export function windowQuad(): BufferGeometry {
  return new PlaneGeometry(1, 1)
}

/** A flag's cloth, hanging from the pole at x 0 to x 1, and from y 0 down to -1. */
export function flagCloth(): BufferGeometry {
  const cloth = new PlaneGeometry(1, 1, 8, 4)
  cloth.translate(0.5, -0.5, 0)
  return cloth
}
