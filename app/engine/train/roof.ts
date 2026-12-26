/**
 * The equipment covers on each car's roof, as the car models build them,
 * and the roof's height with them: one table, so the drawn roof and what
 * stands on it agree.
 */
import { HALF_WIDTH, NOSE, ROOF_TOP } from './car-kit'
import { CAR_LENGTHS, PANTOGRAPH_ALONG, type CarModel } from './layout'

export interface RoofCover {
  /** Metres along the car from its middle, z0 below z1. */
  z0: number
  z1: number
  halfWidth: number
  /** Metres over `ROOF_TOP`. */
  height: number
  /** Louvred sides where it vents. */
  grille: boolean
}

/** Metres a cover slopes down at each end. */
export const COVER_SLOPE = 0.35
/** How far the curved roof falls from its ridge to the eaves, metres. */
const ROOF_FALL = 0.3

function cover(a: number, b: number, halfWidth: number, height: number, grille = true): RoofCover {
  return { z0: Math.min(a, b), z1: Math.max(a, b), halfWidth, height, grille }
}

const ALLEGRA_END_HALF = CAR_LENGTHS['allegra-end'] / 2
const ALLEGRA_PANTOGRAPH = PANTOGRAPH_ALONG['allegra-end']!
const MIDDLE_HALF = CAR_LENGTHS['allegra-middle'] / 2

export const ROOF_COVERS: Record<CarModel, readonly RoofCover[]> = {
  'allegra-end': [
    cover(-ALLEGRA_END_HALF + 1.2, ALLEGRA_PANTOGRAPH - 1.1, 0.7, 0.2),
    cover(ALLEGRA_PANTOGRAPH + 1.2, ALLEGRA_END_HALF - NOSE + 0.2, 0.85, 0.26),
  ],
  'allegra-middle': [cover(-MIDDLE_HALF + 1, -1.2, 0.85, 0.3), cover(1.2, MIDDLE_HALF - 1, 0.85, 0.3)],
  // The two air-conditioning units over the vestibules.
  coach: [cover(-6.8, -4.6, 0.62, 0.22), cover(4.6, 6.8, 0.62, 0.22)],
  // Over the vestibules, clear of the glazing.
  panorama: [cover(-8, -7.05, 0.55, 0.18, false), cover(7.05, 8, 0.55, 0.18, false)],
  abe44: [cover(-3.4, 3.3, 0.82, 0.32), cover(-6.95, -5.45, 0.62, 0.2, false), cover(5.45, 6.95, 0.62, 0.2, false)],
}

/** Height of `model`'s roof over its body frame at (x across, z along), metres: the curved roof and any cover on it. */
export function roofHeightAt(model: CarModel, x: number, z: number): number {
  let top = ROOF_TOP - ROOF_FALL * (x / HALF_WIDTH) ** 2
  for (const c of ROOF_COVERS[model]) {
    if (z < c.z0 || z > c.z1 || Math.abs(x) > c.halfWidth) continue
    const end = Math.min(z - c.z0, c.z1 - z)
    const share = end >= COVER_SLOPE ? 1 : 0.5 + (0.5 * end) / COVER_SLOPE
    top = Math.max(top, ROOF_TOP + c.height * share)
  }
  return top
}

/** True when (x, z) lies on a cover or within `margin` metres of one. */
export function onCover(model: CarModel, x: number, z: number, margin = 0): boolean {
  return ROOF_COVERS[model].some((c) => z > c.z0 - margin && z < c.z1 + margin && Math.abs(x) < c.halfWidth + margin)
}
