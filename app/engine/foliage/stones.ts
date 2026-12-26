/**
 * Scree stones, 0.1 to 0.8 m, lying wherever the terrain draws loose stone
 * (scree, gravel and moraine) near the eye, most thickly at the foot of the
 * fans under cliffs, where the big ones come to rest. The terrain's colour
 * carries the scree far off; the stones give it form close by.
 * No three.js, so `npm run test:foliage` runs it in Node.
 */
import { LOOSE_FLOOR, looseWeight } from './ground-rules'
import {
  cliffAbove,
  fallStep,
  GLACIER_LIMIT,
  hash01,
  placeRock,
  ROCK_EXTRA_SINK,
  rockHeight,
  ROCK_STRETCHES,
  ROCK_TILT_STEP,
  ROCK_TILT_STEPS,
  ROCK_YAW_STEPS,
  SCATTER_TRACK_CLEARANCE,
  smoothNoise,
  smoothstep,
  terrainShape,
  uphillSlope,
  type LayerSpec,
} from './placement'
import { FIRST_CASTING_STONE, FIRST_STONE, PEBBLE_MODELS, rockShapes, STONE_MODELS } from './rock-shapes'
import type { Heightfield } from '../terrain/heightfield'
import type { LandCoverSample } from '../terrain/land-cover'

/** Metres across the smallest and largest stone. */
export const STONE_SIZE = [0.1, 0.8] as const
/** Stones under this many metres across are pebbles, which cast no shadow. */
export const PEBBLE_SIZE = 0.3
/** Scales every stone's chance to stand (`stoneChance`). */
const STONE_RATE = 2.4
/** Metres between candidates, one in each square of this side. */
export const STONE_SPACING = 0.8
export const STONE_CELL = 32
/** How deep a stone's uphill side may go, as a share of its height: a flat slab may dip under the scree there, as stones settle in it. */
const STONE_MAX_BURIAL = 1.5
/** Every stone sinks this share of its height under its lowest foot point, so it lies in the scree, not on it. */
const STONE_SINK = 0.08
/** Height samples across a stone's footprint each way, less one: 9 in all, enough under a metre. */
const STONE_SEAT_STEPS = 2
/** Metres either side for the ground's slope, close to what the terrain mesh shows near the eye. */
const SLOPE_REACH = 10

/** The stretches that leave a stone lying low; the tall ones stand small stones up like tents. */
const LYING_STRETCHES = ROCK_STRETCHES.flatMap((s, k) => (s[1] <= 1 ? [k] : []))

const cover: LandCoverSample = { rock: 0, loose: 0, moraine: 0, dry: 0 }

/** 0 to 1: how much a point lies where scree comes to rest, under a cliff or where a fan eases out. */
function fanFoot(field: Heightfield, x: number, z: number, sx: number, sz: number, slope: number): number {
  const easing = Math.min(1, Math.max(0, (uphillSlope(field, x, z, sx, sz, slope) - slope - 0.04) / 0.21))
  return Math.max(cliffAbove(field, x, z, sx, sz, slope), easing)
}

/** The scale that makes `model` with `stretch` `size` metres across at its widest. */
function scaleFor(model: number, stretch: number, size: number): number {
  const shape = rockShapes()[model]!
  const s = ROCK_STRETCHES[stretch]!
  return size / (2 * Math.max(shape.halfX * s[0], shape.halfZ * s[2]))
}

/**
 * The chance a candidate stone stands, 0 to 1, from the loose stone weight,
 * the fan's foot, and `patch`, the rubble patches 0 to 1: stones gather in
 * patches a few metres across with near bare scree between, and the foot of
 * a fan is one heap.
 */
export function stoneChance(weight: number, foot: number, patch: number): number {
  const heap = Math.max(patch, foot * 0.8)
  return Math.min(1, weight * (0.3 + 0.7 * foot) * (0.06 + 1.6 * heap) * STONE_RATE)
}

/** 0 to 1: the rubble patches at (x, z), two sizes of noise cut to clear edges. */
export function rubblePatch(x: number, z: number): number {
  const n = smoothNoise(x / 7 + 2.9, z / 7 - 4.1, 81) * 0.7 + smoothNoise(x / 2.5 - 1.3, z / 2.5 + 6.2, 82) * 0.3
  return smoothstep(0.42, 0.62, n)
}

export const STONES: LayerSpec = {
  name: 'stones',
  cellSize: STONE_CELL,
  spacing: STONE_SPACING,
  seed: 800,
  evaluate(site, x, z, h, out) {
    const noise = site.noise
    const land = site.landCover?.sample(x, z, cover)
    if (!noise || !land || land.loose < LOOSE_FLOOR) return false
    if (site.glacier.coverage(x, z) > GLACIER_LIMIT) return false
    const field = site.field
    const y = field.sampleHeight(x, z)
    const t = terrainShape(field, x, z, y, SLOPE_REACH)
    const up = 1 / Math.hypot(1, t.slope)
    const weight = looseWeight(noise, land, up, x, z)
    if (weight <= 0 || h >= stoneChance(weight, 1, 1)) return false
    const foot = fanFoot(field, x, z, t.sx, t.sz, t.slope)
    if (h >= stoneChance(weight, foot, rubblePatch(x, z))) return false
    const i = Math.round(x * 16)
    const j = Math.round(z * 16)
    // Mostly small; the big ones gather at the foot of the fan.
    const size = STONE_SIZE[0] + (STONE_SIZE[1] - STONE_SIZE[0]) * Math.pow(hash01(i, j, 83), 2.2 - 1.1 * foot)
    const pebble = size < PEBBLE_SIZE
    const model = pebble ? FIRST_STONE + Math.floor(hash01(i, j, 84) * PEBBLE_MODELS) : FIRST_CASTING_STONE + Math.floor(hash01(i, j, 84) * (STONE_MODELS - PEBBLE_MODELS))
    const stretch = LYING_STRETCHES[Math.floor(hash01(i, j, 85) * LYING_STRETCHES.length)]!
    // Lying with the slope, each turned its own way within a sixteenth of a turn of the fall line.
    const turn = Math.floor(hash01(i, j, 86) * 5) - 2
    const yawStep = t.slope > 0.1 ? (fallStep(t.sx, t.sz) + turn + ROCK_YAW_STEPS) % ROCK_YAW_STEPS : Math.floor(hash01(i, j, 86) * ROCK_YAW_STEPS)
    const tiltStep = Math.min(ROCK_TILT_STEPS - 1, Math.round((Math.atan(t.slope) * (0.85 + 0.15 * hash01(i, j, 87))) / ROCK_TILT_STEP))
    const scale = scaleFor(model, stretch, size)
    // Every rock sinks a few centimetres more, which alone would bury a pebble past the limit.
    const maxBurial = STONE_MAX_BURIAL + ROCK_EXTRA_SINK / rockHeight(model, scale, stretch)
    return placeRock(site, x, z, model, yawStep, tiltStep, stretch, scale, SCATTER_TRACK_CLEARANCE, maxBurial, out, false, STONE_SINK, STONE_SEAT_STEPS)
  },
}
