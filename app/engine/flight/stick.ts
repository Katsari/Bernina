export const DRAG_RADIUS = 150
/** A drag offset under this, in CSS pixels, reads as zero, so the wobble of a press does not steer. */
export const DRAG_DEAD = 7
/**
 * Above 1, the response grows slowly near the centre and fast near the
 * rim: fine corrections with a short throw, the full rate with a long one.
 */
export const STICK_CURVE = 1.6

/** Each axis has its own dead zone, so a sideways drag turns without creeping the nose. */
export function dragAxis(offset: number): number {
  const a = Math.abs(offset)
  if (a <= DRAG_DEAD) return 0
  const u = Math.min((a - DRAG_DEAD) / (DRAG_RADIUS - DRAG_DEAD), 1)
  return Math.sign(offset) * Math.pow(u, STICK_CURVE)
}
