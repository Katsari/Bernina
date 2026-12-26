/**
 * Every fall's sheet, the wet rock of its notch and its plunge pool as one
 * mesh, and the spray at each foot as one instanced quad per puff, moved by
 * the vertex shader. Where the ground is cut for a fall (`ChannelPlan`) the
 * sheet lies in its notch and the pool is level; past the detail patches
 * both are draped over the ground.
 */
import { BufferAttribute, BufferGeometry, InstancedBufferAttribute, InstancedBufferGeometry } from 'three/webgpu'
import { FALL_ATTRIBUTES } from '../../materials/nodes/waterfalls'
import { FALL_SPACING, fallHalfWidth, fallLine, fallPool, type FallSite } from '../../waterfalls/sites'

/** Metres the mesh lies over the ground where the fall's cut is not drawn. */
export const LIFT = 0.35
/** Across the sheet, -1 to 1; past that the wet rock of the notch's walls, out to the last value. */
const ACROSS = [-1.9, -1.4, -1, -0.5, 0, 0.5, 1, 1.4, 1.9]
/** Metres the sheet flows over its bed, and the wet rock band over the walls. */
const SHEET_OVER = 0.03
const BAND_OVER = 0.03
const POOL_RINGS = 4
const POOL_SEGMENTS = 24
const PUFFS_PER_METRE = 1.6
const MIN_PUFFS = 6

/** How each vertex finds its height: the drawn ground, and where the fall is cut, its sheet, walls and pool. */
export interface FallGround {
  height(x: number, z: number): number
  /** 0 to 1: how much the cut counts at (x, z), as the detail patch there is drawn. */
  weight(x: number, z: number): number
  /** Fall `f` at point `i` of its line and `across`, world Y, or NaN where it is not cut. */
  sheet(f: number, i: number, across: number): number
  /** Fall `f`'s pool surface, world Y, or NaN. */
  pool(f: number): number
}

export interface FallGeometry {
  ribbon: BufferGeometry
  spray: InstancedBufferGeometry
  feet: Float32Array
  /** Per vertex: its fall, its point on the fall's line (-1 in a pool) and its place across. */
  fallOf: Uint16Array
  pointOf: Int32Array
  acrossOf: Float32Array
  /** Per puff instance, its fall. */
  puffFall: Uint16Array
}

export function buildFallGeometry(sites: readonly FallSite[], ground: FallGround): FallGeometry {
  const positions: number[] = []
  const falls: number[] = []
  const fallOf: number[] = []
  const pointOf: number[] = []
  const acrossOf: number[] = []
  const index: number[] = []
  const feet = new Float32Array(sites.length * 2)

  const vertex = (x: number, z: number, f: number, point: number, across: number, attr: [number, number, number, number]) => {
    positions.push(x, 0, z)
    falls.push(...attr)
    fallOf.push(f)
    pointOf.push(point)
    acrossOf.push(across)
  }

  sites.forEach((site, f) => {
    const line = fallLine(site)
    const count = line.length / 2
    const length = (count - 1) * FALL_SPACING
    for (let i = 0; i < count; i++) {
      const a = Math.max(0, i - 1)
      const b = Math.min(count - 1, i + 1)
      let dx = line[b * 2]! - line[a * 2]!
      let dz = line[b * 2 + 1]! - line[a * 2 + 1]!
      const n = Math.hypot(dx, dz) || 1
      dx /= n
      dz /= n
      const x = line[i * 2]!
      const z = line[i * 2 + 1]!
      const half = fallHalfWidth(site, i / (count - 1))
      for (const side of ACROSS) vertex(x - dz * half * side, z + dx * half * side, f, i, side, [i * FALL_SPACING, side, 0, length])
      if (i > 0) {
        const row = ACROSS.length
        const base = positions.length / 3 - 2 * row
        for (let k = 0; k + 1 < row; k++) {
          const p = base + k
          index.push(p, p + row, p + 1, p + 1, p + row, p + row + 1)
        }
      }
      if (i === count - 1) {
        feet[f * 2] = x
        feet[f * 2 + 1] = z
      }
    }
    const pool = fallPool(site)
    const centre = positions.length / 3
    vertex(pool.x, pool.z, f, -1, 0, [0, 0, 1, pool.radius])
    for (let ring = 1; ring <= POOL_RINGS; ring++) {
      const r = ring / POOL_RINGS
      for (let s = 0; s < POOL_SEGMENTS; s++) {
        const turn = s / POOL_SEGMENTS
        const angle = turn * Math.PI * 2
        vertex(pool.x + Math.cos(angle) * r * pool.radius, pool.z + Math.sin(angle) * r * pool.radius, f, -1, r, [r, turn, 1, pool.radius])
      }
    }
    const at = (ring: number, s: number) => centre + 1 + (ring - 1) * POOL_SEGMENTS + (s % POOL_SEGMENTS)
    for (let s = 0; s < POOL_SEGMENTS; s++) index.push(centre, at(1, s + 1), at(1, s))
    for (let ring = 1; ring < POOL_RINGS; ring++) {
      for (let s = 0; s < POOL_SEGMENTS; s++) {
        index.push(at(ring, s), at(ring, s + 1), at(ring + 1, s), at(ring, s + 1), at(ring + 1, s + 1), at(ring + 1, s))
      }
    }
  })

  const ribbon = new BufferGeometry()
  ribbon.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  ribbon.setAttribute(FALL_ATTRIBUTES.fall, new BufferAttribute(new Float32Array(falls), 4))
  ribbon.setIndex(index)

  const puffs: number[] = []
  const sprays: number[] = []
  const puffFall: number[] = []
  sites.forEach((site, f) => {
    const pool = fallPool(site)
    const radius = site.width * 0.9 + 2
    const count = Math.max(MIN_PUFFS, Math.round(site.width * PUFFS_PER_METRE))
    for (let k = 0; k < count; k++) {
      // Spray rises where the sheet lands, at the pool's upstream edge.
      puffs.push(feet[f * 2]! + pool.dx, 0, feet[f * 2 + 1]! + pool.dz, radius)
      sprays.push((k + 0.5) / count + ((f * 0.618) % 1) / count, pool.dx, pool.dz, 0)
      puffFall.push(f)
    }
  })
  const spray = new InstancedBufferGeometry()
  spray.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3))
  spray.setIndex([0, 1, 2, 0, 2, 3])
  spray.setAttribute(FALL_ATTRIBUTES.puff, new InstancedBufferAttribute(new Float32Array(puffs), 4))
  spray.setAttribute(FALL_ATTRIBUTES.spray, new InstancedBufferAttribute(new Float32Array(sprays), 4))
  spray.instanceCount = puffs.length / 4

  const geometry: FallGeometry = {
    ribbon,
    spray,
    feet,
    fallOf: Uint16Array.from(fallOf),
    pointOf: Int32Array.from(pointOf),
    acrossOf: Float32Array.from(acrossOf),
    puffFall: Uint16Array.from(puffFall),
  }
  placeFalls(geometry, ground, -Infinity, -Infinity, Infinity, Infinity)
  return geometry
}

/**
 * Sets the height of every vertex and spray foot inside the world box: in
 * the fall's notch and on its level pool where the cut is drawn, draped over
 * the ground where not, blended across a patch's edge. Returns true when
 * anything moved.
 */
export function placeFalls(geometry: FallGeometry, ground: FallGround, x0: number, z0: number, x1: number, z1: number): boolean {
  const position = geometry.ribbon.getAttribute('position') as BufferAttribute
  const p = position.array as Float32Array
  let moved = false
  for (let v = 0; v < position.count; v++) {
    const x = p[v * 3]!
    const z = p[v * 3 + 2]!
    if (x < x0 || x > x1 || z < z0 || z > z1) continue
    const f = geometry.fallOf[v]!
    const point = geometry.pointOf[v]!
    const across = geometry.acrossOf[v]!
    const drawn = ground.height(x, z)
    const band = point >= 0 && Math.abs(across) > 1
    const draped = drawn + (band ? BAND_OVER : LIFT)
    const cut = point >= 0 ? ground.sheet(f, point, across) + (band ? BAND_OVER : SHEET_OVER) : ground.pool(f)
    const weight = Number.isNaN(cut) ? 0 : ground.weight(x, z)
    let y = draped + ((Number.isNaN(cut) ? draped : cut) - draped) * weight
    // The wet rock never sinks under the rock it wets.
    if (band) y = Math.max(y, drawn + BAND_OVER)
    p[v * 3 + 1] = y
    moved = true
  }
  if (moved) {
    position.needsUpdate = true
    geometry.ribbon.computeVertexNormals()
    geometry.ribbon.computeBoundingSphere()
    const sphere = geometry.ribbon.boundingSphere!
    geometry.spray.boundingSphere = sphere.clone()
    geometry.spray.boundingSphere.radius += 50
  }
  const puff = geometry.spray.getAttribute(FALL_ATTRIBUTES.puff) as InstancedBufferAttribute
  const q = puff.array as Float32Array
  let lifted = false
  for (let k = 0; k < puff.count; k++) {
    const x = q[k * 4]!
    const z = q[k * 4 + 2]!
    if (x < x0 || x > x1 || z < z0 || z > z1) continue
    const drawn = ground.height(x, z)
    const pool = ground.pool(geometry.puffFall[k]!)
    q[k * 4 + 1] = Number.isNaN(pool) ? drawn : drawn + (Math.max(pool, drawn) - drawn) * ground.weight(x, z)
    lifted = true
  }
  if (lifted) puff.needsUpdate = true
  return moved || lifted
}
