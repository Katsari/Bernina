/**
 * Auto exposure metered from the light falling on the scene rather than read
 * back from the picture: no GPU cost and no lag, and a lightning flash does
 * not change it. The exposure follows only part of each change in light, so
 * noon stays brighter than dusk and the night stays dark. No three.js.
 */

/** Illuminance at which the exposure is 1, in the colour script's units. About a moonlit night. */
const METER_REFERENCE = 0.34
/** Share of a change in light, in stops, that the exposure takes back. */
const METER_COMPENSATION = 0.3
/** A low sun still lights the slopes that face it, so it is metered as if at least this high (sine of the elevation). */
const METER_MIN_SINE = 0.35
/** Exposure limits, so a pitch-dark sky cannot lift the picture into noise. */
const EXPOSURE_MIN = 0.1
const EXPOSURE_MAX = 4

/**
 * The exposure for a key light of luminance `keyLight` at `keySine` (the
 * sine of its elevation) and a sky fill of luminance `skyFill`, with `bias`
 * stops on top.
 */
export function meteredExposure(keyLight: number, keySine: number, skyFill: number, bias: number): number {
  const metered = Math.max(keyLight * Math.max(keySine, METER_MIN_SINE) + skyFill, 1e-4)
  const exposure = Math.pow(METER_REFERENCE / metered, METER_COMPENSATION) * Math.pow(2, bias)
  return Math.min(Math.max(exposure, EXPOSURE_MIN), EXPOSURE_MAX)
}
