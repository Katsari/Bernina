/**
 * Two rules of the terrain material read on the CPU, so the stones and
 * flowers placed as geometry stand where the terrain draws loose stone and
 * flowering pasture: the loose stone weight (scree, gravel and moraine
 * together) and the summer flower band. Both read the shared look noise
 * (`materials/nodes/lib/noise.ts`) as the GPU does at mip level 0.
 *
 * Pure arithmetic, no three.js.
 */
import type { LandCoverSample } from '../terrain/land-cover'

/** The look noise texels, RGBA bytes row by row, `size` square. */
export interface LookNoise {
  data: ArrayLike<number>
  size: number
}

/** The look noise at world (x, z), repeating every `metres`, one channel (0 r to 3 a), 0 to 1. */
export function lookNoise(noise: LookNoise, x: number, z: number, metres: number, channel: number): number {
  const size = noise.size
  const u = (x / metres) * size - 0.5
  const v = (z / metres) * size - 0.5
  const i = Math.floor(u)
  const j = Math.floor(v)
  const fu = u - i
  const fv = v - j
  const i0 = ((i % size) + size) % size
  const j0 = ((j % size) + size) % size
  const i1 = (i0 + 1) % size
  const j1 = (j0 + 1) % size
  const d = noise.data
  const at = (a: number, b: number) => d[(b * size + a) * 4 + channel]! / 255
  return (at(i0, j0) * (1 - fu) + at(i1, j0) * fu) * (1 - fv) + (at(i0, j1) * (1 - fu) + at(i1, j1) * fu) * fv
}

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * Loose stone's share of the ground at (x, z), 0 to 1, as the terrain
 * weighs it near the eye before snow: land cover thresholds broken by the
 * look noise at 331 m and 97 m, under the bare rock share, which also
 * takes every face steeper than about 50 degrees.
 * @param up The y of the ground's unit normal.
 */
export function looseWeight(noise: LookNoise, cover: LandCoverSample, up: number, x: number, z: number): number {
  const edge = lookNoise(noise, x, z, 331, 1) * 0.6 + lookNoise(noise, x, z, 97, 2) * 0.4 - 0.5
  const edge2 = lookNoise(noise, x, z, 331, 0) * 0.5 + lookNoise(noise, x, z, 97, 3) * 0.5 - 0.5
  const rock = Math.max(smoothstep(0.42, 0.58, cover.rock + edge * 0.55), smoothstep(0.74, 0.64, up))
  return smoothstep(0.34, 0.52, cover.loose + edge2 * 0.45) * (1 - rock)
}

/** Cover share of loose stone under which `looseWeight` is 0 whatever the noise, for a cheap early test. */
export const LOOSE_FLOOR = 0.34 - 0.45 * 0.5

/** The summer flower band, metres above sea level, and the share of it in flower. */
export const FLOWER_BAND = {
  from: 1600,
  to: 2700,
  /** Metres over which the band fades in and out at each end. */
  edge: 150,
  share: 0.45,
} as const

/** 0 to 1: how far into the flower band an elevation lies. */
export function flowerBand(elevation: number): number {
  const b = FLOWER_BAND
  return smoothstep(b.from, b.from + b.edge, elevation) * (1 - smoothstep(b.to - b.edge, b.to, elevation))
}

/**
 * True where the meadow at (x, z) is pasture in flower: a broad patchwork
 * from the noise at 1520 m, the band, and its ragged edges from the noise at
 * 331 m. `summer` is 1 in full summer, 0 out of season.
 */
export function inFlowerPasture(noise: LookNoise, x: number, z: number, elevation: number, summer = 1): boolean {
  if (FLOWER_BAND.share - lookNoise(noise, x, z, 1520, 3) <= 0) return false
  return summer * flowerBand(elevation) > lookNoise(noise, x, z, 331, 2) * 0.6 + 0.2
}
