import type { Packed, PolygonHeader } from '../data/unpack'

export const WATERWAY = { river: 0, stream: 1 } as const

/** Filled by `buildRivers`. Objects keep out of these by the drawn bank, and out of other waterways by the centre line. */
export const DRAWN_RIVER_NAMES = new Set<string>()

/** Width range of the elevation curve, used where OSM maps no water area and no width for a river. */
export const MIN_WIDTH = 4
export const CURVE_MAX_WIDTH = 12
/** Widest river drawn, in metres: `PROFILE_MAX` in `scripts/vectors.py`. */
export const MAX_WIDTH = 36
/**
 * Elevations in metres where the width starts to grow from `MIN_WIDTH` and
 * where it reaches `CURVE_MAX_WIDTH`. The rivers rise near the passes and
 * gather water on the way down, so elevation stands in for the catchment.
 */
const SOURCE_ELEVATION = 2250
const MOUTH_ELEVATION = 450

/**
 * Narrowest and widest stream, in metres, from the high pastures to the
 * valley floor. Objects keep 1.5 m from a stream's centre line
 * (`foliage/placement.ts`), so a stream is never drawn wider than that allows.
 */
export const STREAM_MIN_WIDTH = 0.9
export const STREAM_MAX_WIDTH = 1.2

function downstream(elevation: number): number {
  const t = Math.min(1, Math.max(0, (elevation - SOURCE_ELEVATION) / (MOUTH_ELEVATION - SOURCE_ELEVATION)))
  return t * t * (3 - 2 * t)
}

export function riverHalfWidth(elevation: number): number {
  return (MIN_WIDTH + (CURVE_MAX_WIDTH - MIN_WIDTH) * downstream(elevation)) / 2
}

/**
 * @param width For a river, its real width in metres from `riverProfiles`,
 *   or 0 for the elevation curve. For a stream, the OSM width tag or 0,
 *   held within the stream range.
 */
export function waterwayHalfWidth(kind: number, elevation: number, width: number): number {
  if (kind === WATERWAY.river) return width > 0 ? Math.min(width, MAX_WIDTH) / 2 : riverHalfWidth(elevation)
  const half = (STREAM_MIN_WIDTH + (STREAM_MAX_WIDTH - STREAM_MIN_WIDTH) * downstream(elevation)) / 2
  return width > 0 ? Math.min(STREAM_MAX_WIDTH / 2, Math.max(STREAM_MIN_WIDTH / 2, width / 2)) : half
}

/**
 * Waterways narrower than this, in metres, are slim streams. They lie in the
 * meadow instead of in a cut channel: shallow, clear water a few centimetres
 * under the grass, a bank that dips gently to it, no tall grass fringe, and
 * white water only where the stream drops. Every OSM stream here is drawn 0.9
 * to 1.2 m wide and every river at least 3 m, so the width alone decides.
 */
export const SLIM_WIDTH = 2.5

export function isSlim(half: number): boolean {
  return 2 * half < SLIM_WIDTH
}

/**
 * Slim stream shape, each as `[a, b]` for `a + b * width`, in metres: water
 * depth at the centre (also its height over the channel ground, so the bed
 * lies as deep as the water), lip of grass over the water, run from the
 * water's edge up to the lip, and the shortest fall from the lip down to
 * the meadow. A 1 m stream: 18 cm deep, a lip of 6 cm reached in half a
 * metre, then at least 2 m of meadow easing down to the ground around.
 */
export const SLIM = {
  depth: [0.08, 0.1],
  lip: [0.03, 0.03],
  run: [0.25, 0.25],
  fall: [1, 1],
} as const

/** Grade (rise over run) where a slim stream starts to break white and where it is all white water: a real drop, not a hillside. */
export const SLIM_STEEP = [0.2, 0.4] as const

/** A `SLIM` measure for a stream `half` metres wide either side of its centre line. */
export function slimShape(pair: readonly [number, number], half: number): number {
  return pair[0] + pair[1] * 2 * half
}

/** Steepest a slim stream's bank falls from its lip to the meadow, as rise over run, unless that takes over `SLIM_FALL_MAX` metres. */
export const SLIM_FALL_SLOPE = 0.15
export const SLIM_FALL_MAX = 5
/** Deepest the meadow beside a slim stream is met under the water, in metres; lower ground ends the bank at this height. */
const SLIM_UNDER_MAX = 1.2

/**
 * How far under the water, in metres, a slim stream's bank has to fall to
 * meet the meadow, from the ground height `slimBankReach(half)` metres out.
 */
export function slimUnder(half: number, water: number, ground: number): number {
  return Math.min(SLIM_UNDER_MAX, Math.max(slimShape(SLIM.depth, half), water - ground))
}

function slimFall(half: number, under: number): number {
  const drop = slimShape(SLIM.lip, half) + under
  return Math.min(SLIM_FALL_MAX, Math.max(slimShape(SLIM.fall, half), drop / SLIM_FALL_SLOPE))
}

/** Metres from the water's edge to where a slim stream's bank meets the meadow `under` metres below the water (by default its depth). */
export function slimBankReach(half: number, under = slimShape(SLIM.depth, half)): number {
  return slimShape(SLIM.run, half) + slimFall(half, under)
}

/**
 * Height of a slim stream's bank over its water surface, in metres, at
 * `past` metres out from the water's edge: up to the grass lip, then easing
 * down to the meadow `under` metres below the surface (`slimUnder`).
 */
export function slimBankRise(past: number, half: number, under: number): number {
  const lip = slimShape(SLIM.lip, half)
  const run = slimShape(SLIM.run, half)
  if (past <= run) {
    const t = Math.min(1, Math.max(0, past / run))
    return lip * t * (2 - t)
  }
  const t = Math.min(1, (past - run) / slimFall(half, under))
  return lip - (lip + under) * t * t * (3 - 2 * t)
}

/** Metres the water lies over the highest ground across its channel: a slim stream its own depth, anything wider `river`. */
export function waterwayLift(half: number, river: number): number {
  return isSlim(half) ? slimShape(SLIM.depth, half) : river
}

/**
 * Mean water depth in metres. Rivers follow the hydraulic geometry of gravel
 * rivers (depth grows about as the square root of the width): about 0.6 m
 * for a 5 m river, 1.2 m for 20 m, 1.4 m for 30 m. Slim streams hold under
 * a quarter metre (`SLIM`). The water shader darkens and hides the bed by it.
 */
export function waterwayDepth(kind: number, half: number): number {
  if (isSlim(half)) return slimShape(SLIM.depth, half)
  if (kind === WATERWAY.river) return 0.28 * Math.pow(2 * half, 0.47)
  return 0.2 + 0.2 * half
}

/**
 * Height of the banks over the water, in metres: the ground the terrain
 * raises beside a river, and the lip the bank mesh draws at the waterline.
 */
export function waterwayBank(kind: number, half: number): number {
  if (isSlim(half)) return slimShape(SLIM.lip, half)
  if (kind === WATERWAY.river) return 0.7 + 0.05 * half
  return 0.25 + 0.1 * half
}

/**
 * Rise of the ground per metre out of the water: gravel river banks stand at
 * about 1 in 3.
 */
export const BANK_SLOPE = 0.35

/**
 * The river channel the terrain is shaped to, in metres over the water
 * surface (negative under it), at `past` metres out from the drawn bank: a
 * V down to `depth` at the centre line and a bank slope up to `bank`.
 */
export function channelHeight(past: number, half: number, depth: number, bank: number): number {
  if (past >= 0) return Math.min(bank, BANK_SLOPE * past)
  return Math.max(-depth, (depth * past) / Math.max(half, 0.5))
}

export interface RiverProfiles {
  step: number
  offsets: Int32Array | null
  widths: Float32Array | null
}

/** The measured widths of `rivers.bin`, or none for a file that predates them. */
export function riverProfiles(packed: Packed<PolygonHeader>): RiverProfiles {
  const offsets = (packed.raw.profileOffsets as Int32Array | undefined) ?? null
  return {
    step: packed.header.profileStep ?? 20,
    offsets,
    widths: offsets ? packed.metres('profile') : null,
  }
}

/** Width in metres at `along` metres from the start of line `p`, interpolated; 0 where unknown. */
export function profileWidth(profiles: RiverProfiles, p: number, along: number): number {
  const { offsets, widths } = profiles
  if (!offsets || !widths) return 0
  const a = offsets[p]!
  const n = offsets[p + 1]! - a
  if (n <= 0) return 0
  const f = Math.min(Math.max(along / profiles.step, 0), n - 1)
  const i = Math.min(Math.floor(f), n - 2)
  if (i < 0) return widths[a]!
  const w0 = widths[a + i]!
  const w1 = widths[a + i + 1]!
  if (w0 <= 0 || w1 <= 0) return Math.max(w0, w1)
  return w0 + (w1 - w0) * (f - i)
}

/** Widest profile width in metres between `from` and `to` metres along line `p`; 0 where unknown. */
export function profileMax(profiles: RiverProfiles, p: number, from: number, to: number): number {
  const { offsets, widths } = profiles
  if (!offsets || !widths) return 0
  const a = offsets[p]!
  const n = offsets[p + 1]! - a
  let best = 0
  const i0 = Math.max(0, Math.floor(Math.min(from, to) / profiles.step))
  const i1 = Math.min(n - 1, Math.ceil(Math.max(from, to) / profiles.step))
  for (let i = i0; i <= i1; i++) best = Math.max(best, widths[a + i]!)
  return best
}
