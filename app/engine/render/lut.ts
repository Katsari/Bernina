/**
 * 3D colour lookup tables as RGBA bytes, red fastest then green then blue,
 * over sRGB-encoded display colour. A table is stored as RGB bytes, each
 * the change from the point before it along red, then deflated (raw
 * deflate, no header): smooth tables shrink to about a third. No three.js,
 * so Node checks and the fitting script share it.
 */

/** Points on each side of the painted moods' tables. */
export const LUT_SIZE = 32

/** The moods a table exists for, in the order the grade blends them. */
export const LUT_MOODS = ['noon', 'golden', 'grey'] as const
export type LutMood = (typeof LUT_MOODS)[number]

/** Where a mood's table is served from. */
export function lutPath(mood: LutMood): string {
  return `/textures/painterly/luts/${mood}.lut`
}

/** RGBA table bytes to the stored form, before deflating. */
export function packLut(lut: Uint8Array, size: number): Uint8Array {
  const points = size * size * size
  const out = new Uint8Array(points * 3)
  for (let i = 0; i < points; i++) {
    for (let c = 0; c < 3; c++) out[i * 3 + c] = (lut[i * 4 + c]! - (i % size ? lut[(i - 1) * 4 + c]! : 0)) & 255
  }
  return out
}

/**
 * The stored form, inflated, back to RGBA table bytes.
 * @throws If the bytes do not hold a table of `size` points a side.
 */
export function unpackLut(packed: Uint8Array, size: number): Uint8Array<ArrayBuffer> {
  const points = size * size * size
  if (packed.length !== points * 3) throw new Error(`a ${size} point table has ${points * 3} bytes, not ${packed.length}`)
  const out = new Uint8Array(points * 4)
  for (let i = 0; i < points; i++) {
    for (let c = 0; c < 3; c++) out[i * 4 + c] = (packed[i * 3 + c]! + (i % size ? out[(i - 1) * 4 + c]! : 0)) & 255
    out[i * 4 + 3] = 255
  }
  return out
}

export function identityLut(size: number): Uint8Array {
  const data = new Uint8Array(size * size * size * 4)
  const step = 255 / (size - 1)
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const i = (r + g * size + b * size * size) * 4
        data[i] = Math.round(r * step)
        data[i + 1] = Math.round(g * step)
        data[i + 2] = Math.round(b * step)
        data[i + 3] = 255
      }
    }
  }
  return data
}

/**
 * One colour through a table, with trilinear filtering as the GPU does it.
 * Colours are sRGB-encoded, 0 to 1.
 */
export function applyLut(lut: Uint8Array, size: number, r: number, g: number, b: number): [number, number, number] {
  const at = (v: number): [number, number, number] => {
    const x = Math.min(Math.max(v, 0), 1) * (size - 1)
    const i = Math.min(Math.floor(x), size - 2)
    return [i, i + 1, x - i]
  }
  const [r0, r1, fr] = at(r)
  const [g0, g1, fg] = at(g)
  const [b0, b1, fb] = at(b)
  const out: [number, number, number] = [0, 0, 0]
  for (let c = 0; c < 3; c++) {
    const v = (ri: number, gi: number, bi: number): number => lut[(ri + gi * size + bi * size * size) * 4 + c]! / 255
    const lo = (v(r0, g0, b0) * (1 - fr) + v(r1, g0, b0) * fr) * (1 - fg) + (v(r0, g1, b0) * (1 - fr) + v(r1, g1, b0) * fr) * fg
    const hi = (v(r0, g0, b1) * (1 - fr) + v(r1, g0, b1) * fr) * (1 - fg) + (v(r0, g1, b1) * (1 - fr) + v(r1, g1, b1) * fr) * fg
    out[c] = lo * (1 - fb) + hi * fb
  }
  return out
}
