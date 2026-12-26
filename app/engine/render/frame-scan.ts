/**
 * Checks of a frame's pixels for values a temporal resolve must never take
 * in: NaN, infinity and negative colour. Pure, so the same code reads a GPU
 * target in the page and a test's buffer in Node.
 */

export interface BadPixel {
  x: number
  y: number
  rgba: [number, number, number, number]
}

export interface FrameScan {
  width: number
  height: number
  /** Pixels with a NaN or infinite channel. */
  nonFinite: number
  /** Pixels with a finite colour channel under zero (alpha is not checked). */
  negative: number
  /** The first few bad pixels in row order, for finding what drew them. */
  first: BadPixel[]
}

const FIRST_KEPT = 8

/** A 16-bit float's value; three's HalfFloat targets read back as `Uint16Array`. */
export function halfToFloat(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1
  const exponent = (bits >> 10) & 0x1f
  const fraction = bits & 0x3ff
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024)
  if (exponent === 31) return fraction ? NaN : sign * Infinity
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024)
}

/** Counts the bad pixels of an RGBA buffer, row by row; `Uint16Array` holds half floats. */
export function scanPixels(pixels: Float32Array | Uint16Array, width: number, height: number): FrameScan {
  const half = pixels instanceof Uint16Array
  const read = (i: number) => (half ? halfToFloat(pixels[i]!) : pixels[i]!)
  const scan: FrameScan = { width, height, nonFinite: 0, negative: 0, first: [] }
  for (let p = 0; p < width * height; p++) {
    const r = read(p * 4)
    const g = read(p * 4 + 1)
    const b = read(p * 4 + 2)
    const a = read(p * 4 + 3)
    const finite = Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)
    const negative = finite && (r < 0 || g < 0 || b < 0)
    if (!finite) scan.nonFinite++
    if (negative) scan.negative++
    if ((!finite || negative) && scan.first.length < FIRST_KEPT) scan.first.push({ x: p % width, y: Math.floor(p / width), rgba: [r, g, b, a] })
  }
  return scan
}

/**
 * Squares of `size` pixels, on a grid of that size, whose every pixel is
 * exactly black in an 8-bit RGBA image. A lit view has none; a NaN that a
 * temporal resolve spread shows as such squares.
 */
export function blackBlocks(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, size = 8): number {
  let blocks = 0
  for (let by = 0; by + size <= height; by += size) {
    for (let bx = 0; bx + size <= width; bx += size) {
      let black = true
      for (let y = by; y < by + size && black; y++) {
        for (let x = bx; x < bx + size; x++) {
          const i = (y * width + x) * 4
          if (rgba[i] !== 0 || rgba[i + 1] !== 0 || rgba[i + 2] !== 0) {
            black = false
            break
          }
        }
      }
      if (black) blocks++
    }
  }
  return blocks
}
