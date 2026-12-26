import { BufferAttribute, BufferGeometry, ShapeUtils, Vector2 } from 'three'
import type { Packed, PolygonHeader } from '../data/unpack'
import { WORLD } from '../geo'
import { lakeFacts, type BedGrid } from './bathymetry'
import { ATLAS_METRES, type AtlasOptions, type DepthAtlas } from './depth-atlas'

/**
 * Height of the surface over the recorded elevation, in metres. The DEM reads
 * the water surface too, so a plane exactly at it would z-fight with the terrain.
 */
export const LIFT = 0.4

/** Glacier-fed lakes such as Lago Bianco, named for its water. */
export function isMilky(name: string): boolean {
  return lakeFacts(name).water === 'milky'
}

export function atlasOptions(packed: Packed<PolygonHeader>, beds: readonly BedGrid[] = []): AtlasOptions {
  return { names: packed.header.names, beds }
}

export function lakeSurfaces(packed: Packed<PolygonHeader>): number[] {
  const surfaces = packed.header.surfaceElevation ?? []
  const count = (packed.raw.offsets as Int32Array).length - 1
  return Array.from({ length: count }, (_, p) => (surfaces[p] ?? 0) - WORLD.elevationOffset + LIFT)
}

/** @param atlas Built from the same rings; every ring with three points has a rect. */
export function buildLakeGeometry(packed: Packed<PolygonHeader>, atlas: DepthAtlas): BufferGeometry {
  const coords = packed.metres('coords')
  const offsets = packed.raw.offsets as Int32Array
  const names = packed.header.names
  const surfaces = lakeSurfaces(packed)
  const positions: number[] = []
  const uvs: number[] = []
  const water: number[] = []

  for (const rect of atlas.rects) {
    const p = rect.lake
    const start = offsets[p]!
    const end = offsets[p + 1]!
    const y = surfaces[p]!
    const milky = isMilky(names[p] ?? '') ? 1 : 0
    const contour: Vector2[] = []
    for (let v = start; v < end; v++) contour.push(new Vector2(coords[v * 2]!, coords[v * 2 + 1]!))
    // A closed ring repeats its first point; earcut wants it once.
    const first = contour[0]!
    const lastPoint = contour[contour.length - 1]!
    if (contour.length > 3 && first.distanceTo(lastPoint) < 0.01) contour.pop()
    const triangles = ShapeUtils.triangulateShape(contour, [])
    for (const triangle of triangles) {
      const pa = contour[triangle[0]!]!
      const pb = contour[triangle[1]!]!
      const pc = contour[triangle[2]!]!
      // Wind every triangle to face up (+y), whatever the ring direction was.
      const cross = (pb.x - pa.x) * (pc.y - pa.y) - (pb.y - pa.y) * (pc.x - pa.x)
      const order = cross < 0 ? [pa, pb, pc] : [pa, pc, pb]
      for (const q of order) {
        positions.push(q.x, y, q.y)
        // Texel centres sit at whole texel coordinates, hence the half texel.
        uvs.push(
          (rect.u + (q.x - rect.x0) / ATLAS_METRES + 0.5) / atlas.width,
          (rect.v + (q.y - rect.z0) / ATLAS_METRES + 0.5) / atlas.height,
        )
        water.push(milky, 0, 0)
      }
    }
  }

  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2))
  geometry.setAttribute('aWater', new BufferAttribute(new Float32Array(water), 3))
  geometry.computeBoundingSphere()
  return geometry
}
