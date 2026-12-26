/**
 * How far up the sky's gradient has turned from the horizon colour to the
 * zenith colour. A plain power curve rises with infinite slope at the
 * horizon, and far ground takes the sky colour through the haze, so it
 * would draw a hard pale line at eye height. Under
 * `AIR_LOOK.sky.horizonSoft` the curve is a cubic that leaves the horizon
 * flat and meets the power curve with its value and slope. No three.js;
 * `lighting/sky.ts` draws the same curve in TSL.
 */
import { AIR_LOOK } from '../painterly/look/air'

/**
 * Share of the way from the horizon colour to the zenith colour, 0 to 1.
 * @param up The view direction's height, the sine of its elevation; below 0 counts as 0.
 * @param curve The colour script's `skyCurve`, the power under 1 that sets how fast the sky deepens.
 */
export function skyRise(up: number, curve: number): number {
  const soft = AIR_LOOK.sky.horizonSoft
  const y = Math.max(up, 0)
  if (y >= soft) return y ** curve
  const x = y / soft
  return soft ** curve * x * x * (3 - curve + (curve - 2) * x)
}
