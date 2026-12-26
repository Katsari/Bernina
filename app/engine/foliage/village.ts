/** A lone barn or hamlet stays well under the paving threshold, so it stays in meadow. */
import { Mask } from '../terrain/masks'

/** Built share that the mask stores as 255. A village core is rarely denser. */
export const VILLAGE_FULL_SHARE = 0.5
/** Map pixels per heightmap pixel side: the share is soft over 100 m, so 40 m pixels hold it. */
const COARSEN = 2
/** Blur radius in map pixels, two box passes, so the share is taken over about 120 m. */
const BLUR_RADIUS = 1

/**
 * @param heightmapMetres Heightmap pixel size; the map has half as many pixels, each twice as wide.
 * @returns Coverage is the built share over `VILLAGE_FULL_SHARE`, 0 to 1.
 */
export function villageMask(centres: Float32Array, sizes: Float32Array, heightmapSize: number, heightmapMetres: number): Mask {
  const size = Math.ceil(heightmapSize / COARSEN)
  const metresPerPixel = heightmapMetres * COARSEN
  const area = new Float32Array(size * size)
  const half = (heightmapSize * heightmapMetres) / 2
  const pixelArea = metresPerPixel * metresPerPixel
  const last = size - 1
  for (let b = 0; b < centres.length / 2; b++) {
    // Split between the four nearest pixel centres, so a house on a pixel edge counts on both sides.
    const px = (centres[b * 2]! + half) / metresPerPixel - 0.5
    const pz = (centres[b * 2 + 1]! + half) / metresPerPixel - 0.5
    const i = Math.floor(px)
    const j = Math.floor(pz)
    if (i < 0 || j < 0 || i >= last || j >= last) continue
    const fx = px - i
    const fz = pz - j
    const share = (sizes[b * 2]! * sizes[b * 2 + 1]!) / pixelArea
    area[j * size + i] = area[j * size + i]! + share * (1 - fx) * (1 - fz)
    area[j * size + i + 1] = area[j * size + i + 1]! + share * fx * (1 - fz)
    area[(j + 1) * size + i] = area[(j + 1) * size + i]! + share * (1 - fx) * fz
    area[(j + 1) * size + i + 1] = area[(j + 1) * size + i + 1]! + share * fx * fz
  }
  blur(area, size, BLUR_RADIUS)
  const data = new Uint8Array(size * size)
  const scale = 255 / VILLAGE_FULL_SHARE
  for (let k = 0; k < data.length; k++) {
    const v = area[k]! * scale + 0.5
    data[k] = v > 255 ? 255 : v
  }
  return new Mask(size, metresPerPixel, data)
}

/** Two box blur passes on floats, so small shares survive. */
function blur(data: Float32Array, size: number, radius: number): void {
  const line = new Float32Array(size)
  const sums = new Float32Array(size)
  const out = new Float32Array(size * size)
  const width = radius * 2 + 1
  const row = (r: number) => (r < 0 ? 0 : r >= size ? size - 1 : r) * size
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < size; a++) {
      const start = a * size
      let any = false
      for (let b = 0; b < size && !any; b++) any = data[start + b]! > 0
      if (!any) continue
      let sum = data[start]! * radius
      for (let b = 0; b <= radius; b++) sum += data[start + b]!
      for (let b = 0; b < size; b++) {
        line[b] = sum / width
        sum += data[start + (b + radius + 1 < size ? b + radius + 1 : size - 1)]! - data[start + (b - radius > 0 ? b - radius : 0)]!
      }
      data.set(line, start)
    }
    sums.fill(0)
    for (let r = -radius; r <= radius; r++) {
      const from = row(r)
      for (let c = 0; c < size; c++) sums[c] = sums[c]! + data[from + c]!
    }
    for (let r = 0; r < size; r++) {
      const at = r * size
      for (let c = 0; c < size; c++) out[at + c] = sums[c]! / width
      const add = row(r + radius + 1)
      const drop = row(r - radius)
      for (let c = 0; c < size; c++) sums[c] = sums[c]! + data[add + c]! - data[drop + c]!
    }
    data.set(out)
  }
}
