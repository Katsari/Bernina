/** 1 in 12. A bend inside the ramp's span moves the drawn waterline off the polygon, so the ramp is straight and low. */
export const SHORE_SLOPE = 0.08
/** Metres outside the polygon where the stamped ground crosses the water surface. */
export const SHORE_OFFSET = 2.5
/** Metres from the shore over which the ramp gives way to the lake's own bed. */
const BOWL_FROM = 20
const BOWL_FULL = 40

/**
 * Height of the lake bed relative to the surface, in metres (negative under it).
 * @param d Metres from the shore, positive on the water.
 * @param bed The lake's own depth there, in metres.
 */
export function lakeBedHeight(d: number, bed: number): number {
  const ramp = -SHORE_SLOPE * (d + SHORE_OFFSET)
  const t = Math.min(1, Math.max(0, (d - BOWL_FROM) / (BOWL_FULL - BOWL_FROM)))
  // Past the ramp's reach a shallow lake's bed rises back to its own depth, but never above where the ramp got to.
  const floor = -SHORE_SLOPE * (Math.min(d, BOWL_FROM) + SHORE_OFFSET)
  return Math.min(ramp + (-bed - ramp) * t * t * (3 - 2 * t), floor)
}
