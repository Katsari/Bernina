/**
 * The numbers the water material is built from, with the same sums in plain
 * TypeScript so `npm run test:water` checks them in Node. No three.js.
 */

/** Metres over which each channel falls to 1/e toward the deep colour; red goes first (Beer-Lambert absorption per channel). */
export const WATER_ABSORPTION: readonly [number, number, number] = [3.2, 5.5, 8.5]
/** Schlick's reflectance straight down for water, ((1.33 - 1) / (1.33 + 1)) squared. */
export const WATER_F0 = 0.02
export const WATER_IOR = 1.333

/** @param facing Cosine between the surface normal and the view direction. */
export function waterFresnel(facing: number): number {
  const c = Math.min(Math.max(facing, 0), 1)
  return WATER_F0 + (1 - WATER_F0) * Math.pow(1 - c, 5)
}

/** Share of the way from the shallow to the deep colour at `depth` metres, for one channel's `scale`. */
export function waterAbsorb(depth: number, scale: number): number {
  return 1 - Math.exp(-Math.max(depth, 0) / scale)
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/**
 * Opacity over a river's last half metre to its edge, and over a slim
 * stream's last hand's width, so a narrow stream keeps its colour and still
 * fades out. `toEdge` and `pix` are metres, `slim` is 0 or 1.
 */
export function riverEdgeAlpha(toEdge: number, slim: number, pix: number): number {
  return smoothstep(0, 0.5 + (0.12 - 0.5) * slim + 1.5 * pix, toEdge)
}

/** Lake ripple drift in m/s; `wind` is 0 to 1. */
export const LAKE_DRIFT_BASE = 0.15
export const LAKE_DRIFT_WIND = 1.0
export const LAKE_FINE_DRIFT = 1.3
export function lakeRippleSpeed(wind: number): number {
  return LAKE_DRIFT_BASE + LAKE_DRIFT_WIND * wind * wind
}
/** Gust patches ("cat's paws") crossing a lake, m/s. */
export const PAW_DRIFT_BASE = 0.3
export const PAW_DRIFT_WIND = 1.5
export function pawSpeed(wind: number): number {
  return PAW_DRIFT_BASE + PAW_DRIFT_WIND * wind * wind
}
/** Sideways creep of the fine ripples across the wind, m/s. */
export const LAKE_FINE_CREEP = 0.04
/** The weather's mean wind. Turning the noise with the live wind would swing the pattern round the far world origin. */
export const WAVE_AXIS: readonly [number, number] = [Math.cos(0.8), Math.sin(0.8)]

/**
 * Metres the long ripples (0, 1), fine ripples (2, 3) and gust patches (4, 5)
 * have drifted in world x and z. Summed step by step: a wind-dependent speed
 * times the running clock would jump the pattern when the wind changes.
 */
export type LakeDrift = Float32Array

export function createLakeDrift(): LakeDrift {
  return new Float32Array(6)
}

/** Allocates nothing. `dirX`, `dirZ` is the unit wind direction, `wind` 0 to 1, `dt` seconds. */
export function advanceLakeDrift(drift: LakeDrift, dirX: number, dirZ: number, wind: number, dt: number): void {
  const ripple = lakeRippleSpeed(wind) * dt
  const fine = ripple * LAKE_FINE_DRIFT
  const paw = pawSpeed(wind) * dt
  const creep = LAKE_FINE_CREEP * dt
  drift[0]! += dirX * ripple
  drift[1]! += dirZ * ripple
  drift[2]! += dirX * fine + WAVE_AXIS[1] * creep
  drift[3]! += dirZ * fine - WAVE_AXIS[0] * creep
  drift[4]! += dirX * paw
  drift[5]! += dirZ * paw
}

/** Metres of ripple slope scale on a lake; the power keeps a calm lake nearly flat and gives a storm its chop. */
export const LAKE_RIPPLE = 0.12
export const LAKE_RIPPLE_POWER = 1.4
/** @param waves 1 calm to 3 in a storm. */
export function lakeRippleSize(waves: number): number {
  return LAKE_RIPPLE * Math.pow(waves, LAKE_RIPPLE_POWER)
}

/**
 * Lake ripples show near the eye and fade to a calm mirror between `near`
 * and `far` metres, keeping `farShare` of their strength beyond. An even
 * field of ripples to the far shore reads as a texture laid over the lake.
 */
export const LAKE_RIPPLE_FADE = { near: 40, far: 300, farShare: 0.08 } as const

/** Share of the near ripple strength left at `dist` metres from the eye. */
export function lakeRippleFade(dist: number): number {
  const { near, far, farShare } = LAKE_RIPPLE_FADE
  return 1 - (1 - farShare) * smoothstep(near, far, dist)
}

/**
 * Gust patches ("cat's paws"): value noise of `scale` metres drifting with
 * the wind, rough water where it passes `from` (lower in a stronger wind).
 * The narrow `width` gives each patch a clear edge, a flat painted shape.
 */
export const LAKE_GUST = { scale: 90, from: 0.52, fromWind: 0.15, width: 0.24 } as const

/** Gust share at a gust-noise value `paws` (0 to 1) and `wind` (0 to 1): 0 calm water to 1 the heart of a patch. */
export function lakeGust(paws: number, wind: number): number {
  const from = LAKE_GUST.from - LAKE_GUST.fromWind * wind
  return smoothstep(from, from + LAKE_GUST.width, paws)
}

/**
 * Boulders in a river channel sit one to a cell of `along` by `across` metres
 * of the channel's own frame, where a hash beats `1 - chance * whiteWater`.
 * The river material draws the foam round them from the same cells.
 */
export const CHANNEL_BOULDER = {
  along: 6,
  across: 2.5,
  chance: 0.5,
  /** Metres: `radius[0] + radius[1] * h * h` for the cell's radius hash h. */
  radius: [0.2, 0.6] as const,
  /** Share of the half-width, from the centre line, boulders keep inside. */
  reach: 0.72,
}

const f = Math.fround

function fract(v: number): number {
  return f(v - Math.floor(v))
}

/** The material's `waterHash` in single precision, so both pick the same cells. */
export function waterHash(x: number, y: number): number {
  let p0 = fract(f(f(x) * f(0.1031)))
  let p1 = fract(f(f(y) * f(0.1031)))
  let p2 = fract(f(f(x) * f(0.1031)))
  const d = f(f(f(p0 * f(p1 + f(33.33))) + f(p1 * f(p2 + f(33.33)))) + f(p2 * f(p0 + f(33.33))))
  p0 = f(p0 + d)
  p1 = f(p1 + d)
  p2 = f(p2 + d)
  return fract(f(f(p0 + p1) * p2))
}

/** Radius in metres of the channel boulder in cell (i, j), or 0 for none. */
export function channelBoulder(i: number, j: number, whiteWater: number): number {
  if (waterHash(f(i + f(9.1)), f(j + f(9.1))) < 1 - CHANNEL_BOULDER.chance * whiteWater) return 0
  const h = waterHash(f(i + f(4.7)), f(j + f(4.7)))
  return CHANNEL_BOULDER.radius[0] + CHANNEL_BOULDER.radius[1] * h * h
}

/** The river banks sink into the ground between these distances from the camera, in metres. */
export const BANK_FADE_FROM = 480
export const BANK_FADE_TO = 620
