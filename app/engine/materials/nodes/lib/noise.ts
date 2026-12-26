/**
 * The shared look noise: a 64 texel square of smooth value noise that tiles,
 * one lattice per channel (4, 8, 16 and 16 cells), read with repeat and
 * bilinear filtering. Materials read it for colour breakup and the wind
 * reads its g and b channels for the gust field (`weather/wind.ts`).
 */
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, UnsignedByteType } from 'three/webgpu'

export const NOISE_SIZE = 64
/** No finer than 16 cells: at 2 texels a cell, bilinear filtering draws the lattice as squares. */
const NOISE_CELLS = [4, 8, 16, 16] as const

function hash(i: number, j: number, k: number): number {
  let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(k | 0, 2147483647)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

function tiledNoise(u: number, v: number, cells: number, seed: number): number {
  const x = u * cells
  const y = v * cells
  const i = Math.floor(x)
  const j = Math.floor(y)
  const fx = x - i
  const fy = y - j
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const w = (n: number) => ((n % cells) + cells) % cells
  const a = hash(w(i), w(j), seed)
  const b = hash(w(i + 1), w(j), seed)
  const c = hash(w(i), w(j + 1), seed)
  const d = hash(w(i + 1), w(j + 1), seed)
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

/** RGBA bytes, row by row, `NOISE_SIZE` square. */
export function noiseTexels(): Uint8Array {
  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4)
  for (let y = 0; y < NOISE_SIZE; y++) {
    for (let x = 0; x < NOISE_SIZE; x++) {
      for (let c = 0; c < 4; c++) {
        const n = tiledNoise((x + 0.5) / NOISE_SIZE, (y + 0.5) / NOISE_SIZE, NOISE_CELLS[c]!, 71 + c)
        data[(y * NOISE_SIZE + x) * 4 + c] = Math.round(n * 255)
      }
    }
  }
  return data
}

/** The caller disposes it. */
export function createNoiseTexture(): DataTexture {
  const map = new DataTexture(noiseTexels(), NOISE_SIZE, NOISE_SIZE, RGBAFormat, UnsignedByteType)
  map.wrapS = RepeatWrapping
  map.wrapT = RepeatWrapping
  map.magFilter = LinearFilter
  map.minFilter = LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  return map
}
