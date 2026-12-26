/**
 * Polygons are filled into the heightmap grid once and blurred, so a lookup
 * is cheap and a jittered threshold gives an irregular edge instead of 20 m
 * pixel steps.
 */
import type { Packed, PolygonHeader } from '../data/unpack'
import type { Heightfield } from './heightfield'

/** Box blur radius in pixels, applied twice, so the soft edge is about 100 m wide. */
const BLUR_RADIUS = 2

export class Mask {
  constructor(
    readonly size: number,
    readonly metresPerPixel: number,
    /** Coverage per pixel, 0 to 255, row 0 at the north edge. */
    readonly data: Uint8Array,
  ) {}

  static empty(size: number, metresPerPixel: number): Mask {
    return new Mask(size, metresPerPixel, new Uint8Array(size * size))
  }

  coverage(x: number, z: number): number {
    const size = this.size
    const half = (size * this.metresPerPixel) / 2
    const last = size - 1
    let px = (x + half) / this.metresPerPixel - 0.5
    let pz = (z + half) / this.metresPerPixel - 0.5
    px = px < 0 ? 0 : px > last ? last : px
    pz = pz < 0 ? 0 : pz > last ? last : pz
    const i = Math.min(Math.floor(px), last - 1)
    const j = Math.min(Math.floor(pz), last - 1)
    const fx = px - i
    const fz = pz - j
    const d = this.data
    const row = j * size
    const top = d[row + i]! * (1 - fx) + d[row + i + 1]! * fx
    const bottom = d[row + size + i]! * (1 - fx) + d[row + size + i + 1]! * fx
    return (top * (1 - fz) + bottom * fz) / 255
  }
}

function blur(data: Uint8Array, size: number, radius: number): void {
  const line = new Float32Array(size)
  const width = radius * 2 + 1
  for (let pass = 0; pass < 2; pass++) {
    for (const horizontal of [true, false]) {
      for (let a = 0; a < size; a++) {
        const at = (b: number) => (horizontal ? a * size + b : b * size + a)
        let sum = 0
        for (let b = -radius; b <= radius; b++) sum += data[at(Math.min(Math.max(b, 0), size - 1))]!
        for (let b = 0; b < size; b++) {
          line[b] = sum / width
          sum += data[at(Math.min(b + radius + 1, size - 1))]! - data[at(Math.max(b - radius, 0))]!
        }
        for (let b = 0; b < size; b++) data[at(b)] = Math.round(line[b]!)
      }
    }
  }
}

export function polygonMask(packed: Packed<PolygonHeader>, field: Heightfield): Mask {
  const hard = rasterisePolygons(packed, field)
  for (let k = 0; k < hard.length; k++) hard[k] = hard[k]! * 255
  blur(hard, field.size, BLUR_RADIUS)
  return new Mask(field.size, field.metresPerPixel, hard)
}

/** Even-odd fill at pixel centres: 1 inside any polygon, 0 outside. */
export function rasterisePolygons(packed: Packed<PolygonHeader>, field: Heightfield): Uint8Array {
  const size = field.size
  const mask = new Uint8Array(size * size)
  const coords = packed.metres('coords')
  const offsets = packed.raw.offsets as Int32Array
  const crossings: number[] = []

  for (let p = 0; p + 1 < offsets.length; p++) {
    const start = offsets[p]!
    const end = offsets[p + 1]!
    if (end - start < 3) continue
    let minZ = Infinity
    let maxZ = -Infinity
    for (let v = start; v < end; v++) {
      const z = coords[v * 2 + 1]!
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    const j0 = Math.max(0, Math.ceil(field.pixelZ(minZ)))
    const j1 = Math.min(size - 1, Math.floor(field.pixelZ(maxZ)))
    for (let j = j0; j <= j1; j++) {
      const z = field.worldZ(j)
      crossings.length = 0
      for (let v = start; v < end; v++) {
        const w = v + 1 < end ? v + 1 : start
        const za = coords[v * 2 + 1]!
        const zb = coords[w * 2 + 1]!
        // Half-open test so a vertex exactly on the scan line counts once.
        if ((za <= z && zb > z) || (zb <= z && za > z)) {
          const xa = coords[v * 2]!
          const xb = coords[w * 2]!
          crossings.push(xa + ((z - za) / (zb - za)) * (xb - xa))
        }
      }
      crossings.sort((a, b) => a - b)
      for (let c = 0; c + 1 < crossings.length; c += 2) {
        const i0 = Math.max(0, Math.ceil(field.pixelX(crossings[c]!)))
        const i1 = Math.min(size - 1, Math.floor(field.pixelX(crossings[c + 1]!)))
        for (let i = i0; i <= i1; i++) mask[j * size + i] = 1
      }
    }
  }
  return mask
}
