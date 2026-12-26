import { toWorld } from '../geo'
import { BROADLEAF_KINDS, type BroadleafKind } from './plants'

/** Highest broadleaf of each kind, metres above sea level, before the per-tree jitter. */
export const BROADLEAF_TOP: Record<BroadleafKind, number> = { chestnut: 1000, birch: 1300, ash: 1200, hazel: 1200, walnut: 1000 }
/** Spread of those limits per tree, in metres, so the bands do not follow a contour. */
export const BROADLEAF_JITTER = 60

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * Share of broadleaves among the trees at an elevation, 0 to 1: none from
 * about 1320 m, half at 1000 m, where the conifers start to thin out, and
 * nine in ten below 650 m.
 */
export function broadleafShare(elevation: number): number {
  return smoothstep(1320, 1000, elevation) * 0.5 + smoothstep(1000, 650, elevation) * 0.4
}

export interface BroadleafSpot {
  /** Metres above sea level, with the tree's jitter already added. */
  elevation: number
  /** Built share around the spot (`village.ts`), 0 to 1. */
  village: number
  /** How much the slope faces the sun, -1 north to 1 south. */
  sun: number
  /** Height over the surroundings, in metres: negative in a gully. */
  convex: number
}

const weights = new Float64Array(BROADLEAF_KINDS.length)

/**
 * Index into `BROADLEAF_KINDS`, or -1 when none may grow there.
 *
 * @param u A random number in [0, 1) that picks between the kinds allowed.
 */
export function broadleafKindAt(spot: BroadleafSpot, u: number): number {
  const e = spot.elevation
  const nearVillage = smoothstep(0.01, 0.08, spot.village)
  weights[0] = e < BROADLEAF_TOP.chestnut ? 1.2 + 0.8 * Math.max(0, spot.sun) : 0
  weights[1] = e < BROADLEAF_TOP.birch ? 0.7 + smoothstep(1000, 1250, e) * 0.9 : 0
  weights[2] = e < BROADLEAF_TOP.ash ? 0.35 + smoothstep(0.5, 4, -spot.convex) * 0.8 : 0
  weights[3] = e < BROADLEAF_TOP.hazel ? 0.12 + nearVillage * 0.8 : 0
  weights[4] = e < BROADLEAF_TOP.walnut ? nearVillage * 0.9 : 0
  let total = 0
  for (let k = 0; k < weights.length; k++) total += weights[k]!
  if (total <= 0) return -1
  let pick = u * total
  for (let k = 0; k < weights.length; k++) {
    pick -= weights[k]!
    if (pick < 0) return k
  }
  return weights.length - 1
}

export const VINEYARD_CENTRE = toWorld(46.2157, 10.1686)
/** Vineyards within this distance of Tirano, fading out over the second number, in metres. */
export const VINEYARD_REACH: [number, number] = [6500, 8500]
/** Highest vine, metres above sea level: full below the first number, none above the second. */
export const VINEYARD_TOP: [number, number] = [640, 700]
/** Slope limits as the up component of the ground normal: steeper than about 8 degrees, gentler than about 38, both eased in. */
export const VINEYARD_FLAT = 0.99
export const VINEYARD_STEEP = 0.79
/** Sunny side: the horizontal part of the normal must point this far toward south (+z). */
export const VINEYARD_SUN: [number, number] = [0.3, 0.6]

/** 0 to 1, before forest, buildings and water take it back. @param n The ground's unit normal. */
export function vineyardAt(x: number, z: number, elevation: number, nx: number, ny: number, nz: number): number {
  const reach = 1 - smoothstep(VINEYARD_REACH[0], VINEYARD_REACH[1], Math.hypot(x - VINEYARD_CENTRE.x, z - VINEYARD_CENTRE.z))
  if (reach <= 0) return 0
  const low = 1 - smoothstep(VINEYARD_TOP[0], VINEYARD_TOP[1], elevation)
  const flat = Math.hypot(nx, nz)
  const sun = flat > 1e-4 ? nz / flat : 0
  return reach * low * smoothstep(VINEYARD_FLAT, VINEYARD_FLAT - 0.015, ny) * smoothstep(VINEYARD_STEEP, VINEYARD_STEEP + 0.03, ny) *
    smoothstep(VINEYARD_SUN[0], VINEYARD_SUN[1], sun)
}
