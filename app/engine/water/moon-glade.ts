/**
 * The moon glade: the moon's light on rippled water, a narrow column of
 * broken sparkles from under the moon toward the eye. A ripple facet sends
 * the moon to the eye when its normal is the half vector between the two,
 * so the glade's share is the chance of that tilt among the ripples' slopes.
 * Seen at a low angle a small tilt moves the reflection far up or down the
 * water but hardly sideways, which is what makes the glade a column.
 * `materials/nodes/water.ts` runs the same sums on the GPU. No three.js.
 */

/**
 * Spread of the ripples' slopes (tangent of the tilt): `calm` on still
 * water, plus `perWave` for each step of the weather's waves over 1, plus
 * `perWind` at full wind and `perGust` inside a gust patch.
 */
export const MOON_GLADE = {
  calm: 0.008,
  perWave: 0.025,
  perWind: 0.05,
  perGust: 0.025,
  /** Share of the sun glitter's strength the glade takes: sparse sparkles, not a sheet of light. */
  gain: 0.45,
} as const

/** Tangent spread of the ripples' slopes. @param waves The weather's waves, 1 calm to 3 storm. @param wind 0 calm to 1. @param gust 0 outside a gust patch to 1 inside. */
export function gladeSlope(waves: number, wind: number, gust: number): number {
  return MOON_GLADE.calm + MOON_GLADE.perWave * Math.max(waves - 1, 0) + MOON_GLADE.perWind * wind + MOON_GLADE.perGust * gust
}

/**
 * Share of the glade's light where a facet must tilt by `tiltTangent2`
 * (squared tangent of the half vector off the vertical) to send the moon to
 * the eye, 0 to 1.
 */
export function gladeShare(tiltTangent2: number, slope: number): number {
  return Math.exp(-tiltTangent2 / (slope * slope))
}

/** Radians off the moon's mirror point, along the view, at which the glade falls to half. */
export function gladeHalfAngle(slope: number): number {
  // A facet tilted by a turns the reflected ray by 2a.
  return 2 * Math.atan(slope * Math.sqrt(Math.LN2))
}
