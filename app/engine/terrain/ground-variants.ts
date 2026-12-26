/**
 * Which painted rock and meadow a point of open ground takes, from its
 * landform: how squarely it faces south, its steepness, ridge or gully, the
 * dry grass of the land cover and two sizes of the look noise. Each kind has
 * three variants, in the order their kit layers sit in `PAINTED_GROUND`:
 * rock shaded, middle and sunny (rock-b, rock-a, rock-c), meadow lush,
 * middle and dry (meadow-b, meadow, meadow-c). The terrain material builds
 * the same sums in TSL from these numbers; the Node checks call them here.
 *
 * Pure data and arithmetic, no three.js.
 */

/** The landform at a point, as the terrain material reads it. */
export interface GroundShape {
  /** -1 a slope facing due north to 1 due south, scaled down toward 0 as the ground flattens. */
  south: number
  /** 0 flat to 1 a cliff. */
  steep: number
  /** The curvature channel minus 0.5: -0.5 a deep gully, 0 flat, 0.5 a sharp ridge. */
  ridge: number
  /** Dry grass share from the land cover, 0 to 1. */
  dry: number
  /** The look noise in patches about 400 m across, 0 to 1. */
  broad: number
  /** The look noise in patches about 20 m across, 0 to 1, breaking the edges. */
  fine: number
}

/** Weights of a variant field: the field is their sum over the shape, centred on 0. */
export interface VariantField {
  south: number
  steep: number
  ridge: number
  dry: number
  broad: number
  fine: number
  /** Below this the first variant shows, above `high` the third. */
  low: number
  high: number
}

/** Rock: dark slate on shaded faces and in gullies, pale stone on sunny faces and ridges. */
export const ROCK_FIELD: VariantField = { south: 0.55, steep: -0.1, ridge: 0.5, dry: 0, broad: 1.1, fine: 0.16, low: -0.18, high: 0.2 }
/** Meadow: lush on flat and shaded ground and in hollows, dry on sunny steep slopes and dry land cover. */
export const MEADOW_FIELD: VariantField = { south: 0.45, steep: 0.6, ridge: 0.45, dry: 0.5, broad: 1, fine: 0.14, low: -0.17, high: 0.2 }

/** Steepness from the normal's y: 0 at 0.97 and flatter, 1 at 0.6 and steeper. */
export const STEEP_FROM_UP = [0.97, 0.6] as const
/** The south share fades in as the horizontal part of the normal grows between these. */
export const SOUTH_FROM_ACROSS = [0.05, 0.35] as const

/** The field value at `shape`: negative toward the first variant, positive toward the third. */
export function variantField(field: VariantField, shape: GroundShape): number {
  return (
    field.south * shape.south +
    field.steep * shape.steep +
    field.ridge * shape.ridge +
    field.dry * (shape.dry - 0.3) +
    field.broad * (shape.broad - 0.5) +
    field.fine * (shape.fine - 0.5)
  )
}

/** The variant (0, 1 or 2) a field value falls in. */
export function variantAt(field: VariantField, value: number): 0 | 1 | 2 {
  return value < field.low ? 0 : value > field.high ? 2 : 1
}

/** `GroundShape` south and steep from a unit normal (world axes, y up, north -z). */
export function shapeFromNormal(nx: number, ny: number, nz: number): { south: number; steep: number } {
  const across = Math.max(Math.hypot(nx, nz), 1e-3)
  const t = Math.min(Math.max((across - SOUTH_FROM_ACROSS[0]) / (SOUTH_FROM_ACROSS[1] - SOUTH_FROM_ACROSS[0]), 0), 1)
  const fade = t * t * (3 - 2 * t)
  const s = Math.min(Math.max((STEEP_FROM_UP[0] - ny) / (STEEP_FROM_UP[0] - STEEP_FROM_UP[1]), 0), 1)
  return { south: (nz / across) * fade, steep: s * s * (3 - 2 * s) }
}

/**
 * Linear colour multipliers over the palette's rock for the shaded and sunny
 * rock, so each variant's flat far colour matches its painted kit's tone:
 * slate darker and cooler, the pale stone lighter and warmer. Kept inside the
 * palette's rock rule (checked by `scripts/tests/ground-variants.test.ts`).
 */
export const ROCK_TINTS = [
  [0.74, 0.77, 0.83],
  [1, 1, 1],
  [1.31, 1.27, 1.18],
] as const

/** Lightness and dryness shift of the lush, middle and dry meadow, over the meadow colour the land cover gives. */
export const MEADOW_TINTS = [
  { value: 0.84, dry: -0.35 },
  { value: 1, dry: 0 },
  { value: 1.07, dry: 0.5 },
] as const
