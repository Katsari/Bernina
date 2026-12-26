/**
 * Turbulence for the eagle: bumps and a little sinking air where real wind
 * breaks up, low over ridges and crests, over and downwind of buildings
 * and decks, and in the lee of slopes. Open ground, gullies and forest
 * crowns stay smooth. The gusts are a fixed pattern in space, so the same
 * patch bumps the same way on every try. Pure, no three.js.
 *
 * Units: metres, seconds, m/s. World axes: Y up.
 */
import { LIFT, type AirWorld } from './lift'

/** What turbulence reads from the world. */
export interface RoughWorld extends AirWorld {
  /** Highest solid surface at (x, z), with the eagle's height `y` leaving out a deck it is under. */
  floorAt(x: number, z: number, y?: number): number
}

export const TURBULENCE = {
  /** Spread of the vertical gusts as a share of the wind, at full strength (over rough ground about 1.25 times a friction velocity of a tenth of the wind; Panofsky and Dutton 1984). */
  gustShare: 0.16,
  /** Least wind the gusts are reckoned from, m/s: mixing over warm rough ground keeps a little bump in calm air. */
  calmWind: 2.5,
  /** Mean sinking air as a share of the gust spread. */
  sinkShare: 0.3,
  /** Metres of the gust pattern's two wavelengths. */
  wavelength: 34,
  fine: 13,
  /** Rough air reaches this many times the height of what stands on the ground. */
  depth: 3,
  /** Terrain read over this step, metres, and how far a crest stands over the ground round it to count as rough as a 15 m house. */
  reliefStep: 12,
  reliefFull: 6,
  /** Metres a floor stands over the terrain to count as a roof, deck or wall. */
  builtAbove: 1,
  /** Metres upwind read for a building whose wake reaches the eagle. */
  leeReach: [0, 12, 25, 40] as readonly number[],
  /** Strongest gust, m/s, either way. */
  most: 2.5,
} as const

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

function lattice(i: number, j: number): number {
  let h = Math.imul(i | 0, 1597334677) ^ Math.imul(j | 0, 3812015801)
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  return (((h ^ (h >>> 13)) >>> 0) / 4294967296) * 2 - 1
}

/** Smooth value noise at (x, z) with cells of `size` metres, -1 to 1. */
function noise(x: number, z: number, size: number): number {
  const u = x / size
  const v = z / size
  const i = Math.floor(u)
  const j = Math.floor(v)
  const fu = u - i
  const fv = v - j
  const su = fu * fu * (3 - 2 * fu)
  const sv = fv * fv * (3 - 2 * fv)
  const a = lattice(i, j) + (lattice(i + 1, j) - lattice(i, j)) * su
  const b = lattice(i, j + 1) + (lattice(i + 1, j + 1) - lattice(i, j + 1)) * su
  return a + (b - a) * sv
}

/** Height, metres, of what breaks the wind at (x, z): a building or deck there or upwind, or a crest. */
export function roughHeight(world: RoughWorld, x: number, z: number): number {
  const t = TURBULENCE
  const ground = world.heightAt(x, z)
  let built = 0
  for (const d of t.leeReach) {
    const ux = x - world.windDirection.x * d
    const uz = z - world.windDirection.z * d
    const h = world.floorAt(ux, uz) - world.heightAt(ux, uz)
    if (h > t.builtAbove) built = Math.max(built, h)
  }
  // How far the point stands over the ground round it: ridges and crests, not gullies.
  const s = t.reliefStep
  const crest = Math.max(0, 4 * ground - world.heightAt(x + s, z) - world.heightAt(x - s, z) - world.heightAt(x, z + s) - world.heightAt(x, z - s)) / 4
  return Math.max(built, crest * (15 / t.reliefFull))
}

/** Turbulence at a point: the vertical gust now, m/s (up +), and its strength, 0 to 1. */
export interface Gust {
  w: number
  strength: number
}

/**
 * The gust at (x, y, z), written into `out`: strong low over a crest or a
 * building's wake, fading by `depth` times its height, and in the lee
 * of a slope where `ridge`, the ridge air there (m/s, negative sinking),
 * sinks.
 */
export function gustAt(world: RoughWorld, x: number, y: number, z: number, ridge: number, out: Gust): Gust {
  const t = TURBULENCE
  const h = roughHeight(world, x, z)
  const above = y - world.floorAt(x, z, y)
  const rough = h > 0.5 ? 1 - smoothstep(0.3 * t.depth * h, t.depth * h, above) : 0
  const lee = smoothstep(0, LIFT.maxSink, -ridge)
  const strength = Math.max(rough * smoothstep(0.5, 8, h), lee)
  out.strength = strength
  if (strength <= 0) {
    out.w = 0
    return out
  }
  const spread = t.gustShare * Math.max(world.windSpeed, t.calmWind) * strength
  const pattern = 0.7 * noise(x, z, t.wavelength) + 0.3 * noise(x + 517, z - 311, t.fine)
  out.w = Math.max(-t.most, Math.min(t.most, spread * (1.4 * pattern - t.sinkShare)))
  return out
}
