/**
 * How strongly lit windows glow. People turn the lights on when it is dark
 * out, so the glow follows the light on the ground as well as the hour: full
 * at night, and a gentle share by day under a dark sky. No three.js, so
 * `npm run test:weather` checks it in Node.
 */

/** Daylight on flat ground over a clear sky's at the same hour, at which windows start and finish lighting by day. */
export const WINDOW_DAY_DARK: readonly [number, number] = [0.5, 0.1]
/** The most window glow daylight alone gives, against 1 at full night. */
export const WINDOW_DAY_MOST = 0.5
/** A lamp by day must outshine a wall lit by the day, at a far lower exposure than at night: its glow times this, falling to 1 at full night. */
export const WINDOW_DAY_GAIN = 3

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/**
 * Daylight on flat ground now over what a clear sky gives at the same hour,
 * 0 to 1. Luminances are linear, in the colour script's units.
 * @param key Key light luminance before the weather. @param keySine Sine of its elevation.
 * @param sunNow Share of the key light the weather lets through, after the cloud shadow.
 * @param fillNow Sky fill luminance after the weather. @param fillClear Sky fill luminance of a clear sky.
 */
export function daylightShare(key: number, keySine: number, sunNow: number, fillNow: number, fillClear: number): number {
  const flat = key * Math.max(keySine, 0)
  const clear = flat + fillClear
  if (clear <= 0) return 1
  return Math.min(Math.max((flat * sunNow + fillNow) / clear, 0), 1)
}

/** Window glow, 0 to 1. @param night 0 by day to 1 at full night. @param daylight From `daylightShare`. */
export function windowLight(night: number, daylight: number): number {
  return Math.max(night, WINDOW_DAY_MOST * smoothstep(WINDOW_DAY_DARK[0], WINDOW_DAY_DARK[1], daylight))
}
