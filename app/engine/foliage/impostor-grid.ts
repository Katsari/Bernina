/**
 * The layout of the far trees' impostor atlases: each species' atlas holds
 * `IMPOSTOR_CELLS` variants side by side, and each variant a grid of
 * `IMPOSTOR_FRAMES` by `IMPOSTOR_FRAMES` views of the tree from over the
 * upper hemisphere, laid out by hemi-octahedral mapping so neighbouring
 * frames are neighbouring view directions. No three.js; the shader twin is
 * `materials/nodes/lib/octahedral.ts`.
 */

/** Views per side of a variant's grid. */
export const IMPOSTOR_FRAMES = 8
/** Pixels per side of one view. */
export const IMPOSTOR_FRAME_PX = 96
/** Variant cells across and down an atlas. */
export const IMPOSTOR_CELLS = [4, 2] as const
export const IMPOSTOR_VARIANTS = IMPOSTOR_CELLS[0] * IMPOSTOR_CELLS[1]
export const IMPOSTOR_ATLAS = [IMPOSTOR_CELLS[0] * IMPOSTOR_FRAMES * IMPOSTOR_FRAME_PX, IMPOSTOR_CELLS[1] * IMPOSTOR_FRAMES * IMPOSTOR_FRAME_PX] as const

/**
 * Variants a species' atlas holds, taken from the placement's variants by
 * `variant % count`, so every broadleaf kind (`variant % 5`) and every
 * bent pine (`variant % 4 === 3`) keeps its own look.
 */
export function impostorVariants(species: string): number {
  return species === 'broadleaf' ? 5 : IMPOSTOR_VARIANTS
}

/** A unit direction with y at or above 0 to grid coordinates, each -1 to 1. */
export function hemiOctEncode(x: number, y: number, z: number): [number, number] {
  const up = Math.max(y, 0)
  const sum = Math.abs(x) + up + Math.abs(z) || 1
  const px = x / sum
  const pz = z / sum
  return [px + pz, px - pz]
}

/** Grid coordinates, each -1 to 1, to a unit direction over the upper hemisphere. */
export function hemiOctDecode(u: number, v: number): [number, number, number] {
  const px = (u + v) / 2
  const pz = (u - v) / 2
  const y = 1 - Math.abs(px) - Math.abs(pz)
  const l = Math.hypot(px, y, pz) || 1
  return [px / l, y / l, pz / l]
}

/** The view direction of frame (i, j) of the grid. */
export function frameDirection(i: number, j: number): [number, number, number] {
  return hemiOctDecode(((i + 0.5) / IMPOSTOR_FRAMES) * 2 - 1, ((j + 0.5) / IMPOSTOR_FRAMES) * 2 - 1)
}

/** The frame whose view is nearest a direction. */
export function nearestFrame(x: number, y: number, z: number): [number, number] {
  const [u, v] = hemiOctEncode(x, y, z)
  const cell = (t: number) => Math.min(IMPOSTOR_FRAMES - 1, Math.max(0, Math.floor(((t + 1) / 2) * IMPOSTOR_FRAMES)))
  return [cell(u), cell(v)]
}
