/**
 * What the cable car models write for the cable car materials, per vertex:
 * `aGlass` whether it is a pane, `aCableFinish` how the surface takes light,
 * and on a cabin `aCablePart` whether it hangs or tilts with the rope. The
 * system turns the part into `aCabinBone`, the matrix a vertex moves by.
 */

export const CABLE_GLASS_ATTRIBUTE = 'aGlass'
export const CABLE_FINISH_ATTRIBUTE = 'aCableFinish'
export const CABLE_PART_ATTRIBUTE = 'aCablePart'
export const CABLE_BONE_ATTRIBUTE = 'aCabinBone'

export const GLASS = {
  solid: 0,
  pane: 1,
  /** A pane lit from inside at night. */
  lit: 2,
} as const

export const FINISH = {
  /** Painted aluminium: the cabin bodies. */
  paint: 0,
  /** Galvanised or painted steel: pylons, hangers, carriages, railings. */
  steel: 1,
  /** Board-marked concrete and stone: halls, plinths and footings. */
  concrete: 2,
  /** Roofing sheet. */
  roof: 3,
  /** Rubber and dark plastic: the cabin's skirt, wheels, frames. */
  rubber: 4,
} as const

export const PART = {
  /** Hangs from the carriage pivot and swings. */
  body: 0,
  /** Rolls on the track rope and tilts with it. */
  carriage: 1,
} as const
