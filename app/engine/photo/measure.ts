/** Reads a canvas's palette; needs the DOM, so it stays apart from the pure `palette.ts`. */
import { extractPalette, type Rgb } from './palette'

const PALETTE_SIZE = 7
const SAMPLE_WIDTH = 96

/** Darkest first. */
export function measurePalette(source: HTMLCanvasElement): Rgb[] {
  const sample = document.createElement('canvas')
  sample.width = SAMPLE_WIDTH
  sample.height = Math.max(1, Math.round((SAMPLE_WIDTH * source.height) / Math.max(1, source.width)))
  const ctx = sample.getContext('2d', { willReadFrequently: true })
  if (!ctx) return []
  ctx.drawImage(source, 0, 0, sample.width, sample.height)
  return extractPalette(ctx.getImageData(0, 0, sample.width, sample.height).data, PALETTE_SIZE)
}
