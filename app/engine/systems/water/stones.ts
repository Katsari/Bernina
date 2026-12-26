/**
 * River stones: four water-worn shapes for the banks and the channel. The
 * channel boulders come from the same hash cells the river material draws
 * their foam round (`channelBoulder` in `water/surface.ts`), so stone and
 * foam meet.
 */
import { BufferAttribute, BufferGeometry, Color, IcosahedronGeometry } from 'three'
import { palette } from '../../palette'

/** 0 cobble and 1 slab carry moss on their crowns and lie on the banks; 2 egg and 3 worn block are wet channel stones. */
export const STONE_SHAPES = 4
export const MOSSY_SHAPES = 2

function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x1b873593)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h ^= h >>> 13
  return ((h >>> 0) % 100000) / 100000
}

/** One vertex per distinct corner, so the normals come out smooth. */
function joinCorners(source: BufferGeometry): BufferGeometry {
  const from = source.getAttribute('position')
  const seen = new Map<string, number>()
  const positions: number[] = []
  const index: number[] = []
  for (let v = 0; v < from.count; v++) {
    const key = `${from.getX(v).toFixed(4)},${from.getY(v).toFixed(4)},${from.getZ(v).toFixed(4)}`
    let k = seen.get(key)
    if (k === undefined) {
      k = positions.length / 3
      seen.set(key, k)
      positions.push(from.getX(v), from.getY(v), from.getZ(v))
    }
    index.push(k)
  }
  source.dispose()
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setIndex(index)
  return geometry
}

/**
 * A washed stone about 1 m across, its base near y = 0. Shared corners and
 * smooth normals keep it rounded; each lump is a function of the corner, so
 * faces sharing it stay joined. Moss is in the vertex colours, over granite.
 */
export function riverStoneGeometry(shape: number): BufferGeometry {
  const geometry = joinCorners(new IcosahedronGeometry(0.5, 1))
  const position = geometry.getAttribute('position')
  const lumps = new Float32Array(position.count)
  for (let v = 0; v < position.count; v++) {
    let x = position.getX(v) * 2
    let y = position.getY(v) * 2
    let z = position.getZ(v) * 2
    const lump = hash(Math.round(x * 97), Math.round(y * 89), Math.round(z * 83) + shape * 7)
    lumps[v] = lump
    if (shape === 0) {
      y *= 0.7
    } else if (shape === 1) {
      x *= 1.15
      y = Math.min(y * 0.5, 0.3 + y * 0.12)
    } else if (shape === 2) {
      const swell = 1 + 0.2 * z
      x *= 0.78 * swell
      y *= 0.68 * swell
      z *= 1.25
    } else {
      // Toward a cube with rounded edges: a block worn by the water.
      const n = Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
      const k = 0.55
      x = x * (1 - k) + (x / n) * k * 0.82
      y = (y * (1 - k) + (y / n) * k * 0.82) * 0.78
      z = z * (1 - k) + (z / n) * k * 0.82
    }
    const r = 0.94 + 0.12 * lump
    // A flatter underside, so the stone sits on the bed instead of balancing on it.
    position.setXYZ(v, x * 0.5 * r, (y < 0 ? y * 0.55 : y) * 0.5 * r, z * 0.5 * r)
  }
  geometry.computeBoundingBox()
  const lift = -geometry.boundingBox!.min.y
  geometry.translate(0, lift - 0.04, 0)
  geometry.computeVertexNormals()
  const normal = geometry.getAttribute('normal')
  const colour = new Float32Array(position.count * 3)
  const granite = new Color(palette.granite)
  const moss = new Color(palette.rockMoss)
  for (let v = 0; v < position.count; v++) {
    const cap = shape < MOSSY_SHAPES ? Math.min(1, Math.max(0, (normal.getY(v) + (lumps[v]! - 0.5) * 0.5 - 0.55) / 0.3)) : 0
    // Vertex colour multiplies the instance's granite, so moss is stored as its ratio to granite.
    colour[v * 3] = 1 + cap * (moss.r / granite.r - 1)
    colour[v * 3 + 1] = 1 + cap * (moss.g / granite.g - 1)
    colour[v * 3 + 2] = 1 + cap * (moss.b / granite.b - 1)
  }
  geometry.setAttribute('color', new BufferAttribute(colour, 3))
  return geometry
}
