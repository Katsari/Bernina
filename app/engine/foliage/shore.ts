import {
  BOULDER_MAX_BURIAL,
  BOULDER_TRACK_CLEARANCE,
  fallStep,
  GLACIER_LIMIT,
  GridClasses,
  hash01,
  placeRock,
  MILD_STRETCHES,
  ROCK_STRETCHES,
  ROCK_TILT_STEP,
  ROCK_TILT_STEPS,
  ROCK_YAW_STEPS,
  rockHeight,
  smoothNoise,
  smoothstep,
  terrainShape,
  type LayerSpec,
} from './placement'
import { BOULDER_MODELS, FIRST_WHALEBACK, rockShapes, WHALEBACK_MODELS } from './rock-shapes'

/**
 * Shore stones lie between these shore distances, in metres, negative on
 * land. The drawn waterline is 2.5 m out on the land side (`terrain/shore.ts`).
 */
export const SHORE_STONE_LAND = -8
export const SHORE_STONE_WATER = 5
const WATERLINE = -2.5

/** Riprap lies between these distances from the track centreline, in metres: ballast shoulder to embankment foot. */
export const RIPRAP_INNER = 3.4
export const RIPRAP_OUTER = 12
/** Riprap keeps this far plus its footprint from the track centreline, in metres. */
export const RIPRAP_TRACK_CLEARANCE = 3.2
/** Riprap only where the ground is this close to a shore lake, in metres. */
export const RIPRAP_LAKE_REACH = 30
/** How far under the rail level riprap must lie, in metres, so it stays on the embankment slope. */
export const RIPRAP_DROP = 0.4
/** How far under the rail level the top of a riprap stone stays, in metres. */
export const RIPRAP_TOP_DROP = 0.1

/** Whalebacks stand between these shore distances, in metres. */
export const WHALEBACK_LAND = -70
export const WHALEBACK_WATER = 26
/** Least height of a whaleback top over the water when it stands on the water side, in metres. */
export const ISLAND_FREEBOARD = 0.4
export const WHALEBACK_MAX_BURIAL = 0.85

/**
 * The old ice flow down the Lago Bianco valley, north-west to south-east, as
 * world x and z. Whalebacks lie along it, either way round.
 */
const ICE_FLOW = [0.56, 0.83] as const
const FLOW_STEP = Math.round((Math.atan2(-ICE_FLOW[1], ICE_FLOW[0]) / (Math.PI * 2)) * ROCK_YAW_STEPS + ROCK_YAW_STEPS) % ROCK_YAW_STEPS

function scaleFor(model: number, stretch: number, size: number): number {
  const shape = rockShapes()[model]!
  const s = ROCK_STRETCHES[stretch]!
  return size / (2 * Math.max(shape.halfX * s[0], shape.halfZ * s[2]))
}

/** 0 on a meadow stretch of shore to 1 on a rocky one; stretches are a few hundred metres long. */
export function shoreRockiness(x: number, z: number): number {
  const n = smoothNoise(x / 110 + 5.3, z / 110 - 1.9, 61) * 0.75 + smoothNoise(x / 30 - 2.2, z / 30 + 4.4, 62) * 0.25
  return smoothstep(0.28, 0.52, n)
}

const WHALEBACK_STEP = 128 / Math.round(128 / 12)
const WHALEBACK_SHAPES = new GridClasses(WHALEBACK_MODELS)

export const WHALEBACKS: LayerSpec = {
  name: 'whalebacks',
  cellSize: 128,
  spacing: WHALEBACK_STEP,
  seed: 600,
  evaluate(site, x, z, h, out) {
    const shore = site.shore
    if (!shore?.at(x, z)) return false
    const d = shore.distance
    if (d < WHALEBACK_LAND || d > WHALEBACK_WATER) return false
    const near = d < 0 ? 1 - smoothstep(10, -WHALEBACK_LAND, -d) : 1 - smoothstep(4, WHALEBACK_WATER, d)
    if (h > shoreRockiness(x, z) * (0.08 + 0.6 * near)) return false
    if (site.glacier.coverage(x, z) > GLACIER_LIMIT) return false
    if (site.forest.coverage(x, z) > 0.4) return false
    const surface = shore.surface
    const i = Math.round(x * 8)
    const j = Math.round(z * 8)
    const size = 3 + Math.pow(hash01(i, j, 65), 1.6) * (6 + 16 * near)
    const model = FIRST_WHALEBACK + WHALEBACK_SHAPES.of(Math.floor((x + site.field.half) / WHALEBACK_STEP), Math.floor((z + site.field.half) / WHALEBACK_STEP))
    const turn = hash01(i, j, 67) < 0.5 ? 0 : ROCK_YAW_STEPS / 2
    const yawStep = (FLOW_STEP + turn + Math.floor(hash01(i, j, 68) * 3) - 1 + ROCK_YAW_STEPS) % ROCK_YAW_STEPS
    const stretch = Math.floor(hash01(i, j, 69) * MILD_STRETCHES)
    if (!placeRock(site, x, z, model, yawStep, 0, stretch, scaleFor(model, stretch, size), BOULDER_TRACK_CLEARANCE, WHALEBACK_MAX_BURIAL, out, true) &&
      !placeRock(site, x, z, model, yawStep, 0, stretch, scaleFor(model, stretch, Math.max(3, size * 0.45)), BOULDER_TRACK_CLEARANCE, WHALEBACK_MAX_BURIAL, out, true)) return false
    // On the water side only as an island or a point, never a hidden reef.
    return d <= 0 || out.y + rockHeight(model, out.scale, stretch) >= surface + ISLAND_FREEBOARD
  },
}

/** Blocky shapes for the riprap: block, slab, wedge, table, cracked and round. */
const RIPRAP_MODELS = [1, 3, 5, 6, 9, 0]
/** Grid step of the shore stones, which `generateCell` rounds their spacing to. */
const SHORE_STEP = 64 / Math.round(64 / 2.3)
/** Shape and stretch by grid point, as for the boulders (`BOULDER_SHAPES`). */
export const SHORE_SHAPES = new GridClasses(BOULDER_MODELS * MILD_STRETCHES, BOULDER_MODELS)
const RIPRAP_SHAPES = new GridClasses(RIPRAP_MODELS.length * MILD_STRETCHES, RIPRAP_MODELS.length)

export const SHORE_STONES: LayerSpec = {
  name: 'shore',
  cellSize: 64,
  spacing: SHORE_STEP,
  seed: 700,
  evaluate(site, x, z, h, out) {
    const shore = site.shore
    if (!shore?.at(x, z)) return false
    const d = shore.distance
    if (d < -RIPRAP_LAKE_REACH || d > SHORE_STONE_WATER) return false
    const field = site.field
    const i = Math.round(x * 8)
    const j = Math.round(z * 8)
    const u = hash01(i, j, 71)
    const gi = Math.floor((x + field.half) / SHORE_STEP)
    const gj = Math.floor((z + field.half) / SHORE_STEP)
    const track = site.track.nearest(x, z, RIPRAP_OUTER)
    if (track < RIPRAP_OUTER) {
      if (track < RIPRAP_INNER || h > 0.8) return false
      const y = field.sampleHeight(x, z)
      if (y > site.track.nearestY - RIPRAP_DROP) return false
      const t = terrainShape(field, x, z, y, 2)
      const tiltStep = Math.min(ROCK_TILT_STEPS - 1, Math.round((Math.atan(t.slope) * 0.8) / ROCK_TILT_STEP))
      const yawStep = t.slope > 0.1 ? fallStep(t.sx, t.sz) : Math.floor(hash01(i, j, 74) * ROCK_YAW_STEPS)
      const shape = RIPRAP_SHAPES.of(gi, gj)
      const model = RIPRAP_MODELS[shape % RIPRAP_MODELS.length]!
      const stretch = Math.floor(shape / RIPRAP_MODELS.length)
      const size = 0.45 + Math.pow(u, 1.5) * 0.9
      const rail = site.track.nearestY
      if (!placeRock(site, x, z, model, yawStep, tiltStep, stretch, scaleFor(model, stretch, size), RIPRAP_TRACK_CLEARANCE, BOULDER_MAX_BURIAL, out, true)) return false
      return out.y + rockHeight(model, out.scale, stretch) < rail - RIPRAP_TOP_DROP
    }
    if (d < SHORE_STONE_LAND) return false
    const rocky = shoreRockiness(x, z)
    const waterline = 1 - smoothstep(1, 6, Math.abs(d - WATERLINE))
    // Meadow stretches keep a sparse line of stones at the water too, so the
    // gravel never runs bare for long.
    if (h > waterline * (0.35 + 0.6 * rocky) + (1 - waterline) * 0.25 * rocky) return false
    const shape = SHORE_SHAPES.of(gi, gj)
    const model = shape % BOULDER_MODELS
    const stretch = Math.floor(shape / BOULDER_MODELS)
    // Sizes 0.5 to 2.9 m, so the line reads from 50 m.
    const size = 0.5 + Math.pow(u, 1.6) * 2.4
    const yawStep = Math.floor(hash01(i, j, 74) * ROCK_YAW_STEPS)
    const tiltStep = hash01(i, j, 75) < 0.35 ? 1 : 0
    return placeRock(site, x, z, model, yawStep, tiltStep, stretch, scaleFor(model, stretch, size), BOULDER_TRACK_CLEARANCE, BOULDER_MAX_BURIAL, out, true)
  },
}
