/**
 * The noise the volumetric clouds are carved from: a cube of
 * `CLOUD_NOISE_SIZE` texels that tiles on every axis, read with repeat and
 * trilinear filtering. No three.js, so `npm run test:clouds` checks it in Node.
 *
 * Channels, each 0 to 255:
 * - r: billowy gradient noise, its low values eaten away by cells: the heaped shape of a cumulus.
 * - g: cells at 4, 8 and 16 to a side: the lumps of the shape.
 * - b: cells at 8 and 16: the finer lumps.
 * - a: cells at 16: the frayed edge, read at a much smaller scale than the shape.
 * "Cells" is inverted distance to the nearest random point of a grid: 1 at a point, falling to 0 between them.
 */

export const CLOUD_NOISE_SIZE = 32

function hash(i: number, j: number, k: number, seed: number): number {
  let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(k | 0, 1440662683) ^ Math.imul(seed | 0, 2246822519)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

const wrap = (n: number, cells: number) => ((n % cells) + cells) % cells

/**
 * A grid of `cells` cubed random points, one per cell, each as an offset 0 to
 * 1 inside its cell, padded by one cell on every side with the wrapped
 * neighbours so a lookup needs no wrapping.
 */
function featurePoints(cells: number, seed: number): Float32Array {
  const side = cells + 2
  const points = new Float32Array(side * side * side * 3)
  for (let k = 0; k < side; k++) {
    for (let j = 0; j < side; j++) {
      for (let i = 0; i < side; i++) {
        const o = ((k * side + j) * side + i) * 3
        const a = wrap(i - 1, cells)
        const b = wrap(j - 1, cells)
        const c = wrap(k - 1, cells)
        points[o] = hash(a, b, c, seed)
        points[o + 1] = hash(a, b, c, seed + 1)
        points[o + 2] = hash(a, b, c, seed + 2)
      }
    }
  }
  return points
}

/** 1 at a feature point to 0 a cell away, tiling over the unit cube. */
function cellNoise(points: Float32Array, cells: number, u: number, v: number, w: number): number {
  const side = cells + 2
  const x = u * cells
  const y = v * cells
  const z = w * cells
  const ci = Math.floor(x)
  const cj = Math.floor(y)
  const ck = Math.floor(z)
  let nearest = Infinity
  for (let dk = -1; dk <= 1; dk++) {
    for (let dj = -1; dj <= 1; dj++) {
      let o = (((ck + dk + 1) * side + cj + dj + 1) * side + ci) * 3
      for (let di = -1; di <= 1; di++, o += 3) {
        const px = ci + di + points[o]! - x
        const py = cj + dj + points[o + 1]! - y
        const pz = ck + dk + points[o + 2]! - z
        const d = px * px + py * py + pz * pz
        if (d < nearest) nearest = d
      }
    }
  }
  return Math.max(0, 1 - Math.sqrt(nearest))
}

const GRADIENTS = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0], [1, 0, 1], [-1, 0, 1],
  [1, 0, -1], [-1, 0, -1], [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
] as const

/** One of the 12 edge gradients per lattice corner, padded by one so a lookup needs no wrapping. */
function gradientLattice(cells: number, seed: number): Uint8Array {
  const side = cells + 1
  const lattice = new Uint8Array(side * side * side)
  for (let k = 0; k < side; k++) {
    for (let j = 0; j < side; j++) {
      for (let i = 0; i < side; i++) lattice[(k * side + j) * side + i] = Math.floor(hash(wrap(i, cells), wrap(j, cells), wrap(k, cells), seed) * 12)
    }
  }
  return lattice
}

function cornerDot(lattice: Uint8Array, index: number, x: number, y: number, z: number): number {
  const g = GRADIENTS[lattice[index]!]!
  return g[0] * x + g[1] * y + g[2] * z
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** Gradient noise tiling over the unit cube, about -1 to 1. */
function gradientNoise(lattice: Uint8Array, cells: number, u: number, v: number, w: number): number {
  const side = cells + 1
  const x = u * cells
  const y = v * cells
  const z = w * cells
  const i = Math.floor(x)
  const j = Math.floor(y)
  const k = Math.floor(z)
  const fx = x - i
  const fy = y - j
  const fz = z - k
  const o = (k * side + j) * side + i
  const up = side * side
  const sx = fade(fx)
  const sy = fade(fy)
  const sz = fade(fz)
  const near = lerp(
    lerp(cornerDot(lattice, o, fx, fy, fz), cornerDot(lattice, o + 1, fx - 1, fy, fz), sx),
    lerp(cornerDot(lattice, o + side, fx, fy - 1, fz), cornerDot(lattice, o + side + 1, fx - 1, fy - 1, fz), sx),
    sy,
  )
  const far = lerp(
    lerp(cornerDot(lattice, o + up, fx, fy, fz - 1), cornerDot(lattice, o + up + 1, fx - 1, fy, fz - 1), sx),
    lerp(cornerDot(lattice, o + up + side, fx, fy - 1, fz - 1), cornerDot(lattice, o + up + side + 1, fx - 1, fy - 1, fz - 1), sx),
    sy,
  )
  return lerp(near, far, sz)
}

function remap(x: number, fromLow: number, fromHigh: number, toLow: number, toHigh: number): number {
  return toLow + ((x - fromLow) / (fromHigh - fromLow)) * (toHigh - toLow)
}

const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1)

/** RGBA bytes, x fastest, then y, then z. */
export function cloudNoiseTexels(size = CLOUD_NOISE_SIZE): Uint8Array {
  const cells4 = featurePoints(4, 11)
  const cells8 = featurePoints(8, 23)
  const cells16 = featurePoints(16, 37)
  const lattice4 = gradientLattice(4, 5)
  const lattice8 = gradientLattice(8, 6)
  const lattice16 = gradientLattice(16, 7)
  const data = new Uint8Array(size * size * size * 4)
  for (let z = 0; z < size; z++) {
    const w = (z + 0.5) / size
    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size
        const c4 = cellNoise(cells4, 4, u, v, w)
        const c8 = cellNoise(cells8, 8, u, v, w)
        const c16 = cellNoise(cells16, 16, u, v, w)
        const lumps = c4 * 0.625 + c8 * 0.25 + c16 * 0.125
        const gradient = gradientNoise(lattice4, 4, u, v, w) * 0.6 + gradientNoise(lattice8, 8, u, v, w) * 0.3 + gradientNoise(lattice16, 16, u, v, w) * 0.1
        // Billowy: the absolute value folds troughs into rounded crests.
        const billow = clamp01(1 - Math.abs(gradient) * 1.6)
        const shape = clamp01(remap(billow * 0.55 + lumps * 0.45, 0.2, 0.85, 0, 1))
        const o = ((z * size + y) * size + x) * 4
        data[o] = Math.round(shape * 255)
        data[o + 1] = Math.round(lumps * 255)
        data[o + 2] = Math.round((c8 * 0.66 + c16 * 0.34) * 255)
        data[o + 3] = Math.round(c16 * 255)
      }
    }
  }
  return data
}
