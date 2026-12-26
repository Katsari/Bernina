// From `THROTTLE_KNEE` up, one unit of position doubles the throttle. Under the knee
// the scale runs straight to 0 with the same slope, so slowing to a hover has no jolt.

export const THROTTLE_MAX = 2
export const THROTTLE_KNEE = 0.25

/** Position of the hover, 0: about 1.44 units under the knee. */
export const POSITION_MIN = -1 / Math.LN2
export const POSITION_MAX = Math.log2(THROTTLE_MAX / THROTTLE_KNEE)

export function throttlePosition(throttle: number): number {
  if (throttle >= THROTTLE_KNEE) return Math.min(Math.log2(throttle / THROTTLE_KNEE), POSITION_MAX)
  return Math.max(throttle, 0) / (THROTTLE_KNEE * Math.LN2) + POSITION_MIN
}

export function throttleAt(position: number): number {
  const p = Math.min(Math.max(position, POSITION_MIN), POSITION_MAX)
  if (p >= 0) return THROTTLE_KNEE * Math.pow(2, p)
  // Snapped, so a slide down ends at an exact hover and not 1e-17.
  const t = (p - POSITION_MIN) * THROTTLE_KNEE * Math.LN2
  return t < 1e-6 ? 0 : t
}

export function stepThrottle(throttle: number, steps: number): number {
  return steps === 0 ? throttle : throttleAt(throttlePosition(throttle) + steps)
}

export function throttleLevel(throttle: number): number {
  return (throttlePosition(throttle) - POSITION_MIN) / (POSITION_MAX - POSITION_MIN)
}

export function throttleAtLevel(level: number): number {
  return throttleAt(POSITION_MIN + level * (POSITION_MAX - POSITION_MIN))
}
