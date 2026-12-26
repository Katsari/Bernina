/**
 * What the eye sees from under a lake's or river's surface: which water it
 * is in, how deep, how far it sees, the colour the view fades to, the churn
 * of a dive, and the drops on the view after coming out. No three.js scene,
 * so `npm run test:underwater` runs dives in Node. Allocates nothing per
 * `update` or `tick`.
 */
import { palette } from '../palette'
import type { WaterKind } from '../water/bathymetry'
import { ATLAS_METRES, type DepthAtlas } from '../water/depth-atlas'
import { riverDepthAt, type RiverRibbon } from '../water/rivers'

/** Near plane distance over the eye's clearance from the water surface, so the near plane never reaches it. */
const NEAR_SHARE = 0.5
export const NEAR_MIN = 0.1
export const NEAR_AIR = 2

/**
 * Metres. The camera's near plane for an eye `clearance` metres from the
 * nearest water surface, above or below. Kept under the clearance, so the
 * surface is never cut open and the view never shows the water's two sides at once.
 */
export function nearPlaneFor(clearance: number): number {
  return Math.min(NEAR_AIR, Math.max(NEAR_MIN, NEAR_SHARE * Math.abs(clearance)))
}

/** Metres of sight in a river, which is shallow and carries silt. */
const RIVER_SIGHT = 12
/** Metres below the eye a river is asked about, deeper than any flight over it. */
const RIVER_PROBE = 200
/** Metres above a lake at which the lake under the camera is known. */
const PREFETCH_HEIGHT = 20
/** Seconds of travel the lake list covers, so a dive at top speed never enters a lake the list has not got yet. */
const PREFETCH_SECONDS = 0.6
const MAX_PREFETCH_SPEED = 250
/** Milliseconds the churn of a dive takes to clear. */
const CHURN_MS = 250
const WATER_INDEX = 1.333
/** Seconds the view takes to clear after coming out, and the waterline takes to pass over it. */
export const LENS_DRY = 1.6
export const LENS_SWEEP = 0.18
export const BUBBLE_LIFE = 1.6
/**
 * The frame uniforms carry the sun about 3.4 times and the sky 1.8 times the
 * daylight keyframes' values (`systems/weather`); the look below was tuned in
 * keyframe units.
 */
const SUN_UNITS = 3.4
const SKY_UNITS = 1.8
/** The water colour and the light in it, as lit, times this read as bright as lit ground under the same sun. */
const WATER_GLOW = 2

/**
 * Per kind of water: metres over which the light fades with depth, and over
 * which the colour turns from its shallow to its deep shade; how strong the
 * caustics are and how deep they reach; how strong and long the light shafts are.
 */
export const UNDER_LOOK: Record<WaterKind, { darken: number; deepen: number; caustic: number; causticDepth: number; shafts: number; shaftLength: number }> = {
  clear: { darken: 40, deepen: 18, caustic: 1, causticDepth: 7, shafts: 1, shaftLength: 20 },
  milky: { darken: 22, deepen: 14, caustic: 0.3, causticDepth: 2, shafts: 0.3, shaftLength: 5 },
  moor: { darken: 12, deepen: 6, caustic: 0.35, causticDepth: 2.5, shafts: 0.45, shaftLength: 7 },
}

export type Rgb = [number, number, number]

/** A palette colour, sRGB hex, as linear rgb. */
export function linearRgb(hex: number, scale = 1): Rgb {
  const channel = (c: number) => {
    const v = c / 255
    return (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)) * scale
  }
  return [channel((hex >> 16) & 255), channel((hex >> 8) & 255), channel(hex & 255)]
}

function mix(a: Rgb, b: Rgb, t: number, out: Rgb): Rgb {
  out[0] = a[0] + (b[0] - a[0]) * t
  out[1] = a[1] + (b[1] - a[1]) * t
  out[2] = a[2] + (b[2] - a[2]) * t
  return out
}

const KIND_COLOURS: Record<WaterKind, [Rgb, Rgb]> = {
  clear: [linearRgb(palette.waterUnderShallow), linearRgb(palette.waterUnderDeep)],
  milky: [linearRgb(palette.waterUnderMilky), linearRgb(palette.waterUnderMilky, 0.82)],
  moor: [linearRgb(palette.waterUnderMoor), linearRgb(palette.waterUnderMoor, 0.7)],
}
const FOAM = linearRgb(palette.waterFoam)

/** World Y of the highest lake surface over (x, z), -Infinity where there is none. For the flyer's swimming. */
export function lakeSurfaceAt(atlas: DepthAtlas): (x: number, z: number) => number {
  return (x, z) => {
    let y = -Infinity
    const rects = atlas.rects
    for (let k = 0; k < rects.length; k++) {
      const r = rects[k]!
      if (x < r.x0 || z < r.z0 || x > r.x0 + (r.w - 1) * ATLAS_METRES || z > r.z0 + (r.h - 1) * ATLAS_METRES) continue
      if (r.surface > y && atlas.shoreIn(k, x, z) > 0) y = r.surface
    }
    return y
  }
}

/** The light of the moment, as the frame uniforms hold it. */
export interface UnderwaterLight {
  /** Linear sun colour times intensity. */
  sun: Rgb
  /** Linear sky colour straight up. */
  zenith: Rgb
  /** Unit vector toward the sun. */
  sunDirection: [number, number, number]
  /** 0 by day to 1 at night. */
  night: number
  /** True while the lakes are frozen. */
  frozen: boolean
}

export class UnderwaterView {
  /** 1 while the eye is under a lake's or river's surface, else 0. */
  underwater = 0
  /** Metres the eye is under the surface; negative above, -Infinity away from water. */
  depth = -Infinity
  /** Index into `atlas.rects` of the lake the eye is in, or -1. */
  lake = -1
  kind: WaterKind = 'clear'
  /** World Y of the surface over the eye; -Infinity when there is none. */
  surfaceY = -Infinity
  /** Metres from the eye to the water surface over or under it, positive above; Infinity away from water. */
  clearance = Infinity
  /** Metres of sight as drawn now, churn included. */
  sight = 30
  /** Linear colour the view fades to, as lit. */
  readonly colour: Rgb = [0, 0, 0]
  /** True for the one update the eye went under a lake's surface, and the one it came out. */
  entered = false
  surfaced = false
  /** True while the eye is under a lake's surface: a swimmer, not a view fogged by a river below. */
  diving = false
  dives = 0
  surfacings = 0
  /** Milliseconds of the last dive in and out, for the bubbles and the drops on the view. */
  enteredAt = -Infinity
  surfacedAt = -Infinity
  /** Caustic and shaft strength, 0 to 1, and the shafts' length in metres. */
  caustic = 0
  shafts = 0
  shaftLength = 0
  /** The sun's direction bent down into the water by Snell's law, pointing down. */
  readonly refracted: [number, number, number] = [0, -1, 0]
  /** Light that reaches into the water, linear. */
  readonly light: Rgb = [0, 0, 0]
  /** Drops on the view after coming out, 0 to 1, and the waterline passing over it, 0 to 1, 0 when none. */
  wet = 0
  sweep = 0
  /** True while the waterline climbs the view (going in), false while it falls. */
  goingIn = true

  private readonly candidates = new Int32Array(8)
  private candidateCount = 0
  private lastEyeX = 0
  private lastEyeY = 0
  private lastEyeZ = 0
  private lastTick = -1
  private readonly shallow: Rgb = [0, 0, 0]
  private readonly deep: Rgb = [0, 0, 0]

  constructor(
    private readonly atlas: DepthAtlas,
    private readonly rivers: readonly RiverRibbon[],
  ) {}

  /** The lakes the eye may reach before the next tick. Call at 5 Hz. @param now Milliseconds. */
  tick(now: number, x: number, y: number, z: number): void {
    const dt = this.lastTick < 0 ? 0 : (now - this.lastTick) / 1000
    const moved = Math.hypot(x - this.lastEyeX, y - this.lastEyeY, z - this.lastEyeZ)
    // A teleport is not a speed; capped so a jump does not list every lake.
    const speed = dt > 0 && dt < 1 ? Math.min(moved / dt, MAX_PREFETCH_SPEED) : 0
    this.lastTick = now
    this.lastEyeX = x
    this.lastEyeY = y
    this.lastEyeZ = z
    const reach = speed * PREFETCH_SECONDS
    let count = 0
    const rects = this.atlas.rects
    for (let k = 0; k < rects.length && count < this.candidates.length; k++) {
      const r = rects[k]!
      if (y > r.surface + PREFETCH_HEIGHT + reach) continue
      const x1 = r.x0 + (r.w - 1) * ATLAS_METRES
      const z1 = r.z0 + (r.h - 1) * ATLAS_METRES
      if (x < r.x0 - reach || x > x1 + reach || z < r.z0 - reach || z > z1 + reach) continue
      this.candidates[count++] = k
    }
    this.candidateCount = count
  }

  /** Every frame, after `tick` has run at least once near water. @param now Milliseconds. */
  update(now: number, x: number, y: number, z: number, light: UnderwaterLight): void {
    let depth = -Infinity
    let lake = -1
    for (let c = 0; c < this.candidateCount; c++) {
      const k = this.candidates[c]!
      if (this.atlas.shoreIn(k, x, z) <= 0) continue
      const d = this.atlas.rects[k]!.surface - y
      if (lake < 0 || d > depth) {
        depth = d
        lake = k
      }
    }
    let kind: WaterKind = lake >= 0 ? this.atlas.rects[lake]!.water : 'clear'
    let sight = lake >= 0 ? this.atlas.rects[lake]!.visibility : RIVER_SIGHT
    let surface = lake >= 0 ? this.atlas.rects[lake]!.surface : -Infinity
    for (let k = 0; k < this.rivers.length; k++) {
      // Asked from well below, so a ribbon the eye is over answers with a positive number and any other with -1.
      const under = riverDepthAt(this.rivers[k]!, x, y - RIVER_PROBE, z)
      if (under <= 0) continue
      const d = under - RIVER_PROBE
      if (d > depth) {
        depth = d
        lake = -1
        kind = 'clear'
        sight = RIVER_SIGHT
        surface = y + d
      }
    }
    this.depth = depth
    this.lake = lake
    this.clearance = Number.isFinite(depth) ? -depth : Infinity
    this.underwater = depth > 0 ? 1 : 0
    // A dive is the eye going through a lake's surface; no river here is deep enough to swim in.
    const diving = lake >= 0 && y < this.atlas.rects[lake]!.surface
    this.entered = !this.diving && diving
    this.surfaced = this.diving && !diving
    this.diving = diving
    if (this.entered) {
      this.enteredAt = now
      this.dives++
    }
    if (this.surfaced) {
      this.surfacedAt = now
      this.surfacings++
    }
    this.lens(now)
    if (this.underwater <= 0) {
      this.caustic = 0
      this.shafts = 0
      return
    }
    this.kind = kind
    this.surfaceY = surface
    const look = UNDER_LOOK[kind]
    const [shallow, deep] = KIND_COLOURS[kind]
    const below = Math.max(depth, 0)
    this.shallow[0] = shallow[0]
    this.shallow[1] = shallow[1]
    this.shallow[2] = shallow[2]
    mix(shallow, deep, 1 - Math.exp(-below / look.deepen), this.deep)
    const dark = Math.max(Math.exp(-below / look.darken), 0.3)
    // A dive's churn: the water is white with bubbles for a moment, then clears.
    const churn = Math.exp(-Math.max(now - this.enteredAt, 0) / CHURN_MS)
    const sun = light.sun
    const zenith = light.zenith
    const lit = 1 - 0.85 * light.night
    const c = this.colour
    mix(this.deep, FOAM, 0.15 * churn, c)
    // Lit by the light of the hour: its strength with some sky, and only a trace at night. The cap applies to the
    // brightness alone, so a strong low sun does not clip red before blue and turn the water yellow-green.
    const sunLuminance = Math.max(0.2126 * sun[0] + 0.7152 * sun[1] + 0.0722 * sun[2], 1e-4)
    const skyLuminance = 0.2126 * zenith[0] + 0.7152 * zenith[1] + 0.0722 * zenith[2]
    const strength = Math.min((sunLuminance / SUN_UNITS) * 0.75 + (skyLuminance / SKY_UNITS) * 0.35, 1.2) * lit
    for (let i = 0; i < 3; i++) {
      // The water takes half of the light's hue.
      const hue = 0.5 + 0.5 * (sun[i]! / sunLuminance)
      c[i] = c[i]! * dark * strength * hue * WATER_GLOW
      this.light[i] = Math.min(sunLuminance / SUN_UNITS, 1.5) * hue * 0.9 * WATER_GLOW
    }
    this.sight = sight / (1 + 1.5 * churn)
    const d = light.sunDirection
    const level = Math.min((0.2126 * sun[0] + 0.7152 * sun[1] + 0.0722 * sun[2]) / SUN_UNITS, 1)
    const day = level * (1 - light.night) * Math.min(Math.max(d[1] * 4, 0), 1) * (light.frozen ? 0 : 1)
    this.caustic = look.caustic * day
    this.shafts = look.shafts * day
    this.shaftLength = look.shaftLength
    const eta = 1 / WATER_INDEX
    const cosi = Math.max(d[1], 0.05)
    const k = 1 - eta * eta * (1 - cosi * cosi)
    const rx = -d[0] * eta
    const ry = -d[1] * eta + (eta * cosi - Math.sqrt(k))
    const rz = -d[2] * eta
    const l = Math.hypot(rx, ry, rz) || 1
    this.refracted[0] = rx / l
    this.refracted[1] = ry / l
    this.refracted[2] = rz / l
  }

  /** Shafts end over the bed: a quad through the ground would cut a hard line in it. @param bedBelow Metres from the surface down to the bed under the eye. */
  shaftReach(bedBelow: number): number {
    return Math.min(this.shaftLength, Math.max(1.5, bedBelow * 0.8))
  }

  private lens(now: number): void {
    const sinceIn = (now - this.enteredAt) / 1000
    const sinceOut = (now - this.surfacedAt) / 1000
    const dry = Math.min(Math.max(sinceOut / LENS_DRY, 0), 1)
    this.wet = this.underwater > 0.5 || sinceOut < 0 ? 0 : 1 - dry * dry * (3 - 2 * dry)
    this.goingIn = sinceIn <= sinceOut
    const since = this.goingIn ? sinceIn : sinceOut
    this.sweep = since >= 0 && since < LENS_SWEEP ? since / LENS_SWEEP : 0
  }
}
