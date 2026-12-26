/** Frame-to-frame change of a held view, from screenshots of the same size. */
import type { PNG } from 'pngjs'

/** A pixel shimmers when its luma, 0 to 255, spans more than this across the frames. */
export const SHIMMER_THRESHOLD = 10

export interface Flicker {
  /** Per cent of pixels whose luma span passes `SHIMMER_THRESHOLD`. */
  shimmerPercent: number
  /** Mean luma change between consecutive frames, 0 to 255. */
  meanChange: number
  /** Largest luma span of any pixel. */
  worst: number
}

export function flickerOf(frames: readonly PNG[]): Flicker {
  const first = frames[0]!
  const pixels = first.width * first.height
  const low = new Float32Array(pixels).fill(Infinity)
  const high = new Float32Array(pixels).fill(-Infinity)
  let change = 0
  let prev: Float32Array | null = null
  for (const frame of frames) {
    const luma = new Float32Array(pixels)
    for (let k = 0; k < pixels; k++) {
      const y = 0.2126 * frame.data[k * 4]! + 0.7152 * frame.data[k * 4 + 1]! + 0.0722 * frame.data[k * 4 + 2]!
      luma[k] = y
      if (y < low[k]!) low[k] = y
      if (y > high[k]!) high[k] = y
      if (prev) change += Math.abs(y - prev[k]!)
    }
    prev = luma
  }
  let shimmer = 0
  let worst = 0
  for (let k = 0; k < pixels; k++) {
    const span = high[k]! - low[k]!
    if (span > SHIMMER_THRESHOLD) shimmer++
    if (span > worst) worst = span
  }
  return {
    shimmerPercent: (100 * shimmer) / pixels,
    meanChange: change / (pixels * Math.max(1, frames.length - 1)),
    worst: Math.round(worst),
  }
}

/** Mean absolute Laplacian of the luma, 0 to 255, inside `box` (x, y, width, height): higher is sharper. */
export function sharpnessOf(frame: PNG, box: [number, number, number, number]): number {
  const [x0, y0, w, h] = box
  const luma = (x: number, y: number) => {
    const k = (y * frame.width + x) * 4
    return 0.2126 * frame.data[k]! + 0.7152 * frame.data[k + 1]! + 0.0722 * frame.data[k + 2]!
  }
  let sum = 0
  let count = 0
  for (let y = y0 + 1; y < y0 + h - 1; y++) {
    for (let x = x0 + 1; x < x0 + w - 1; x++) {
      sum += Math.abs(4 * luma(x, y) - luma(x - 1, y) - luma(x + 1, y) - luma(x, y - 1) - luma(x, y + 1))
      count++
    }
  }
  return sum / Math.max(count, 1)
}

/**
 * Per cent of pixels in rows `top` to `bottom` (shares of the height) whose
 * mean second difference in luma across the frames passes `threshold`. A
 * steady drift has none, so it counts flicker in a world left running.
 */
export function jitterOf(frames: readonly PNG[], top: number, bottom: number, threshold = 3): number {
  const { width, height } = frames[0]!
  const lumaAt = (frame: PNG, k: number) => 0.2126 * frame.data[k * 4]! + 0.7152 * frame.data[k * 4 + 1]! + 0.0722 * frame.data[k * 4 + 2]!
  let over = 0
  let pixels = 0
  for (let y = Math.floor(height * top); y < Math.floor(height * bottom); y++) {
    for (let x = 0; x < width; x++) {
      const k = y * width + x
      let sum = 0
      for (let i = 1; i + 1 < frames.length; i++) sum += Math.abs(2 * lumaAt(frames[i]!, k) - lumaAt(frames[i - 1]!, k) - lumaAt(frames[i + 1]!, k)) / 2
      if (sum / Math.max(1, frames.length - 2) > threshold) over++
      pixels++
    }
  }
  return (100 * over) / Math.max(pixels, 1)
}

/** `flickerOf`'s shimmer share, in rows `top` to `bottom` only. */
export function shimmerIn(frames: readonly PNG[], top: number, bottom: number): number {
  const { width, height } = frames[0]!
  const y0 = Math.floor(height * top)
  const y1 = Math.floor(height * bottom)
  const band = frames.map((frame) => ({ width, height: y1 - y0, data: frame.data.subarray(y0 * width * 4, y1 * width * 4) }) as unknown as PNG)
  return flickerOf(band).shimmerPercent
}
