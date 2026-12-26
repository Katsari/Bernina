/**
 * The two concrete dams that hold Lago Bianco (1910 to 1911, raised in
 * 1941 to 1942): the north dam, 280 m long and 15 m high, and the south dam,
 * 190 m long and 26 m high. Crest outlines from OpenStreetMap
 * (`lago-bianco-dams.json`); the faces lean out as a gravity dam's do and
 * reach down to the ground on both sides, so from under the water the wall
 * closes the lake.
 */
import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, ShapeUtils, Vector2 } from 'three'
import { createToonMaterial } from '../materials'
import { toWorld } from '../../engine/geo'
import { palette } from '../../engine/palette'
import outlines from './lago-bianco-dams.json'

/** Metres the crest stands over the full reservoir. */
const FREEBOARD = 1.2
/** Horizontal metres each face leans out per metre of drop. */
const BATTER = 0.3
/** Metres the foot goes into the ground, so no gap shows on a slope. */
const FOOTING = 1.5

export interface DamOutline {
  osm: string
  height: number
  length: number
  outline: [number, number][]
}

export const DAMS = outlines as DamOutline[]

/** World x and z of each crest corner, wound counter-clockwise seen from above. */
export function damRing(dam: DamOutline): Vector2[] {
  const ring = dam.outline.map(([lat, lon]) => {
    const w = toWorld(lat, lon, 0)
    return new Vector2(w.x, w.z)
  })
  if (ShapeUtils.isClockWise(ring)) ring.reverse()
  return ring
}

/**
 * @param surface World Y of the reservoir's surface.
 * @param ground World Y of the drawn ground at (x, z).
 */
export function damGeometry(dam: DamOutline, surface: number, ground: (x: number, z: number) => number): BufferGeometry {
  const ring = damRing(dam)
  const n = ring.length
  const crest = surface + FREEBOARD
  const concrete = new Color(palette.wallPaleGrey)
  const cap = concrete.clone().multiplyScalar(1.04)
  const wet = concrete.clone().multiplyScalar(0.62).lerp(new Color(palette.lakeAlgae), 0.35)
  const positions: number[] = []
  const colours: number[] = []
  const push = (x: number, y: number, z: number, c: Color) => {
    positions.push(x, y, z)
    colours.push(c.r, c.g, c.b)
  }
  // The crest, one flat face.
  for (const [a, b, c] of ShapeUtils.triangulateShape(ring, [])) {
    for (const k of [a!, c!, b!]) push(ring[k]!.x, crest, ring[k]!.y, cap)
  }
  // Outward normal of each corner, from its two edges; the ring runs counter-clockwise in x, z.
  const foot: { x: number; y: number; z: number }[] = []
  for (let k = 0; k < n; k++) {
    const prev = ring[(k + n - 1) % n]!
    const here = ring[k]!
    const next = ring[(k + 1) % n]!
    let nx = next.y - prev.y
    let nz = -(next.x - prev.x)
    const len = Math.hypot(nx, nz) || 1
    nx /= len
    nz /= len
    const drop = Math.max(crest - ground(here.x, here.y), 1)
    const x = here.x + nx * BATTER * drop
    const z = here.y + nz * BATTER * drop
    foot.push({ x, y: Math.min(ground(x, z), ground(here.x, here.y)) - FOOTING, z })
  }
  const shade = (y: number) => (y < surface - 0.3 ? wet : concrete)
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n
    const a = ring[k]!
    const b = ring[j]!
    const fa = foot[k]!
    const fb = foot[j]!
    // The waterline: faces above it are dry concrete, under it darker with a film of algae.
    push(a.x, crest, a.y, concrete)
    push(fa.x, fa.y, fa.z, shade(fa.y))
    push(b.x, crest, b.y, concrete)
    push(b.x, crest, b.y, concrete)
    push(fa.x, fa.y, fa.z, shade(fa.y))
    push(fb.x, fb.y, fb.z, shade(fb.y))
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colours), 3))
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

export class LakeDams {
  readonly mesh: Mesh

  constructor(
    private readonly surface: number,
    private readonly ground: (x: number, z: number) => number,
  ) {
    this.mesh = new Mesh(new BufferGeometry(), createToonMaterial({ vertexColors: true, noise: 0.03, side: DoubleSide, name: 'dams' }))
    this.mesh.name = 'dams'
    this.rebuild()
  }

  /** After the ground under the dams changed, as tiles stream in. */
  rebuild(): void {
    const parts = DAMS.map((dam) => damGeometry(dam, this.surface, this.ground))
    let count = 0
    for (const p of parts) count += p.getAttribute('position').count
    const positions = new Float32Array(count * 3)
    const colours = new Float32Array(count * 3)
    const normals = new Float32Array(count * 3)
    let o = 0
    for (const p of parts) {
      positions.set(p.getAttribute('position').array as Float32Array, o)
      colours.set(p.getAttribute('color').array as Float32Array, o)
      normals.set(p.getAttribute('normal').array as Float32Array, o)
      o += p.getAttribute('position').count * 3
      p.dispose()
    }
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(positions, 3))
    geometry.setAttribute('color', new BufferAttribute(colours, 3))
    geometry.setAttribute('normal', new BufferAttribute(normals, 3))
    geometry.computeBoundingSphere()
    this.mesh.geometry.dispose()
    this.mesh.geometry = geometry
  }

  dispose(): void {
    this.mesh.geometry.dispose()
    ;(this.mesh.material as { dispose(): void }).dispose()
  }
}
