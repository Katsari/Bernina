/**
 * The one wind: its direction and strength of the moment (`WindField`), the
 * gust field that runs across grass and trees, the drift of the clouds and
 * the wind that carries rain, snow, pollen and leaves, so all of them move
 * together. The eagle's dive currents are a gameplay effect of their own.
 *
 * The gust field on the CPU: its constants, the drift of the gusts with the
 * wind, and the gust at a point. `materials/nodes/lib/wind.ts` is the same
 * field in TSL. Two reads of the look noise (`materials/nodes/lib/noise.ts`)
 * make it: cheaper per vertex than hashing, and the second, at a scale that
 * does not divide the first, hides the tiling. No three.js.
 */
import { AIR_LOOK } from '../painterly/look/air'
import { windStrength, type WeatherParams } from './director'

/** Lattice cells per noise tile in the look noise's g channel. */
const NOISE_G_CELLS = 8
/** Gust size along and across the prevailing wind, in metres: one g cell. */
export const GUST_CELL_ALONG = 24
export const GUST_CELL_ACROSS = 64
export const GUST_TILE_ALONG = GUST_CELL_ALONG * NOISE_G_CELLS
export const GUST_TILE_ACROSS = GUST_CELL_ACROSS * NOISE_G_CELLS
export const GUST_GROUP_SCALE = 0.29
/** The prevailing south-west wind, unit x and z. The wind of the moment only moves the drift, not the pattern. */
export const GUST_AXIS = [0.8, 0.6] as const

/** Drift speed of the gusts, metres per second, at strength 0 and 1. */
export const GUST_SPEED_CALM = 2
export const GUST_SPEED_STORM = 9

/**
 * How far a gust of strength s moves grass and trees: s to this power, so a
 * light wind (about 0.1) still shows a third of a storm's motion.
 */
export const WIND_SHOW_POWER = 0.6
export function windShow(strength: number): number {
  return Math.pow(Math.max(strength, 0), WIND_SHOW_POWER)
}
/** Peak lean of a tree top in a gust, in metres per metre of the material's sway, at `windShow` 1. */
export const TREE_GUST_LEAN = 2.6

/** Past this distance from the camera, in metres, gusts are too small to see and are not computed. */
export const GUST_REACH = 1800

/** Drift of the gusts (x along, y across the wind) and of the groups (z, w), in noise tiles, each wrapped at 1. */
export interface GustDrift {
  x: number
  y: number
  z: number
  w: number
}

/**
 * Moves the gusts downwind for `dt` seconds.
 * @param strength 0 calm to 1 storm.
 * @param dirX, dirZ Unit direction the wind blows toward.
 */
export function advanceGust(drift: GustDrift, dt: number, strength: number, dirX: number, dirZ: number): void {
  const speed = GUST_SPEED_CALM + (GUST_SPEED_STORM - GUST_SPEED_CALM) * strength
  const along = ((dirX * GUST_AXIS[0] + dirZ * GUST_AXIS[1]) * speed * dt) / GUST_TILE_ALONG
  const across = ((dirZ * GUST_AXIS[0] - dirX * GUST_AXIS[1]) * speed * dt) / GUST_TILE_ACROSS
  drift.x = (drift.x + along) % 1
  drift.y = (drift.y + across) % 1
  drift.z = (drift.z + along * GUST_GROUP_SCALE) % 1
  drift.w = (drift.w + across * GUST_GROUP_SCALE) % 1
}

/** The g and b channels of the look noise, RGBA bytes, `size` texels square. */
export interface WindNoise {
  data: ArrayLike<number>
  size: number
}

/** The shader's noise read on the CPU: bilinear and repeating, like the GPU at mip level 0. */
function windTexel(noise: WindNoise, s: number, t: number, fine: number): number {
  const size = noise.size
  const x = s * size - 0.5
  const y = t * size - 0.5
  const i = Math.floor(x)
  const j = Math.floor(y)
  const fx = x - i
  const fy = y - j
  const i0 = ((i % size) + size) % size
  const j0 = ((j % size) + size) % size
  const i1 = (i0 + 1) % size
  const j1 = (j0 + 1) % size
  const d = noise.data
  const at = (a: number, b: number, c: number) => d[(b * size + a) * 4 + c]! / 255
  const read = (c: number) => {
    const top = at(i0, j0, c) + (at(i1, j0, c) - at(i0, j0, c)) * fx
    const bottom = at(i0, j1, c) + (at(i1, j1, c) - at(i0, j1, c)) * fx
    return top + (bottom - top) * fy
  }
  const g = read(1)
  return fine > 0 ? g + (g * 0.7 + read(2) * 0.3 - g) * fine : g
}

/** The gust at world (x, z), 0 to `strength`; too slow for per-frame loops over many points. */
export function gustAt(noise: WindNoise, drift: GustDrift, strength: number, x: number, z: number): number {
  const s = (x * GUST_AXIS[0] + z * GUST_AXIS[1]) / GUST_TILE_ALONG
  const t = (z * GUST_AXIS[0] - x * GUST_AXIS[1]) / GUST_TILE_ACROSS
  const gust = windTexel(noise, s - drift.x, t - drift.y, 1)
  const group = windTexel(noise, s * GUST_GROUP_SCALE - drift.z, t * GUST_GROUP_SCALE - drift.w, 0)
  const v = gust * (0.45 + 1.1 * group)
  const u = Math.min(Math.max((v - 0.42) / (0.8 - 0.42), 0), 1)
  return strength * u * u * (3 - 2 * u)
}

/**
 * Metres after which the cloud drift wraps round. Every noise the clouds
 * read tiles on a divisor of it (`CLOUD_TILES` in `sky/cloud-layer.ts`), so
 * the wrap never shows.
 */
export const DRIFT_WRAP = 20_480
/** Cloud speed in m/s, calm and in a full storm wind. Invented. */
const DRIFT_CALM = 4
const DRIFT_STORM = 22
/** Metres a second the shape noise rises through the clouds, so each cloud slowly grows, changes and dissolves. */
const EVOLVE_SPEED = 1.5

/** Where the cloud field has drifted to: world metres along x and z, and the metres its shape noise has risen. */
export class CloudDrift {
  x = 0
  z = 0
  evolve = 0

  /**
   * @param windX, windZ Unit direction the wind blows toward.
   * @param wind 0 calm to 1 storm.
   */
  advance(dt: number, windX: number, windZ: number, wind: number): void {
    const speed = DRIFT_CALM + (DRIFT_STORM - DRIFT_CALM) * wind
    this.x = (this.x + windX * speed * dt) % DRIFT_WRAP
    this.z = (this.z + windZ * speed * dt) % DRIFT_WRAP
    this.evolve = (this.evolve + EVOLVE_SPEED * dt) % DRIFT_WRAP
  }
}

/** Seconds after which the gust clock wraps; its waves have no common period, so the jump is a lull to a lull at most. */
const CLOCK_WRAP = 10_000

/**
 * The wind of the moment, advanced once a frame, and everything it moves:
 * the gust field, the clouds' drift and the wind on the particles. All take
 * the same direction and the same strength, gusts included.
 */
export class WindField {
  /** Unit direction the wind blows toward, world x and z. */
  dirX = Math.cos(0.8)
  dirZ = Math.sin(0.8)
  /** 0 calm to 1 storm, with the gusts of the moment. */
  strength = 0
  /** The gust envelope, 0 lull to 1 peak: two slow waves, squared so peaks are short and lulls long. */
  gust = 0
  /** Drift of the gust field (`advanceGust`). */
  readonly gusts: GustDrift = { x: 0, y: 0, z: 0, w: 0 }
  readonly clouds = new CloudDrift()
  /** Wind carrying rain, snow, pollen and leaves, m/s, world x and z. */
  airX = 0
  airZ = 0
  private clock = 0

  /** @param hour Clock hour, for the valley wind's daily rise and fall. */
  advance(dt: number, weather: Readonly<WeatherParams>, hour: number): void {
    this.clock = (this.clock + dt) % CLOCK_WRAP
    const t = this.clock
    const wave = 0.5 + 0.5 * (0.6 * Math.sin(t * 0.37) + 0.4 * Math.sin(t * 1.13 + 2))
    this.gust = wave * wave
    const turn = 0.8 + 0.25 * Math.sin(t * 0.05)
    this.dirX = Math.cos(turn)
    this.dirZ = Math.sin(turn)
    this.strength = windStrength(weather, hour, this.gust)
    advanceGust(this.gusts, dt, this.strength, this.dirX, this.dirZ)
    this.clouds.advance(dt, this.dirX, this.dirZ, this.strength)
    const speed = AIR_LOOK.wind.particleSpeed * Math.pow(this.strength, AIR_LOOK.wind.particlePower)
    this.airX = this.dirX * speed
    this.airZ = this.dirZ * speed
  }
}
