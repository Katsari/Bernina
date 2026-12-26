/** Kept free of three.js so the chunk worker can import it. */

export const TERRAIN_ATTRIBUTE = 'aTerrain'
/** The shade channel of `aTerrain` is stored divided by this, so shades above 1 fit a normalised integer. */
export const TERRAIN_SHADE_RANGE = 1.5
/** The elevation channel of `aTerrain` is metres above sea level divided by this. */
export const TERRAIN_ELEVATION_RANGE = 5000
/** Components of `aTerrain`: shade, snow flag, snow elevation, curvature. */
export const TERRAIN_ITEM_SIZE = 4
/** Curvature in metres at which the curvature channel is about three quarters of the way to its end. */
export const TERRAIN_CURVATURE_SCALE = 5

/** Curvature in metres to the fourth channel of `aTerrain`: 0.5 flat, toward 1 on ridges, toward 0 in gullies. */
export function encodeCurvature(metres: number): number {
  return Math.round((0.5 + 0.5 * Math.tanh(metres / TERRAIN_CURVATURE_SCALE)) * 65535)
}
