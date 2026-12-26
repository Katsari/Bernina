// Where a sound sits in the stereo field and how loud it is from afar. No Web Audio, so the rules are tested in Node.

/** The widest pan, so a sound hard to one side still reaches the other ear a little. */
const PAN_WIDTH = 0.8

/**
 * Stereo pan, -1 left to 1 right, of a source `dx`, `dz` metres away on
 * the level, for a camera whose right is (`rightX`, `rightZ`). Within
 * `near` metres it narrows toward the middle, since a source that close
 * surrounds the listener.
 */
export function panToward(dx: number, dz: number, rightX: number, rightZ: number, near = 15): number {
  const flat = Math.hypot(dx, dz)
  if (flat < 1e-3) return 0
  return ((dx * rightX + dz * rightZ) / flat) * PAN_WIDTH * Math.min(1, flat / near)
}

/** 1 within `full` metres, falling as one over the distance and eased to 0 at `silent`. */
export function falloff(distance: number, full: number, silent: number): number {
  if (!(distance < silent)) return 0
  const edge = 1 - distance / silent
  return (full / Math.max(distance, full)) * edge * edge
}
