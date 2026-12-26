/**
 * The Kuwahara's sector weights as plain functions. `passes/kuwahara.ts`
 * runs the same formulas in TSL; this copy is what
 * `scripts/tests/painterly-frame.test.ts` checks in Node, so change both
 * together. Colours and luminance are linear display values from 0 to 1.
 *
 * Colour variance falls with the square of brightness, so on a night frame
 * every sector would look calm and the filter would blur. Below
 * `varianceLuma` the variance is scaled back up by the square of the
 * darkening, so a dark picture keeps noon's edges. Brighter pixels are
 * left as they are.
 */

/** Sector variances of display colours are small; this puts the look's hardness 8 in the middle of its useful range. */
export const VARIANCE_SCALE = 1000
/** Darkest luminance the variance is lifted for; below it, near black, the lift stops growing. */
export const DARKEST_LUMA = 0.005

/** Factor on the variance of a pixel whose surroundings have luminance `luma`: 1 at and above `varianceLuma`. */
export function varianceGain(luma: number, varianceLuma: number): number {
  const lift = Math.max(varianceLuma / Math.max(luma, DARKEST_LUMA), 1)
  return lift * lift
}

/** How much a sector counts, from 1 for a flat sector toward 0 for a busy one. `variance` is the sum over the three channels. */
export function sectorCalm(variance: number, gain: number, hardness: number, sharpness: number): number {
  return 1 / ((hardness * VARIANCE_SCALE * variance * gain) ** (sharpness / 2) + 1)
}
