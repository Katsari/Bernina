/**
 * Rising air for the eagle: ridge lift where the wind meets a slope, and
 * thermals over slopes that face the sun. Pure functions of the ground, the
 * sun and the wind, so the flight model is tested in Node.
 *
 * Units: metres, seconds, m/s. World axes: Y up.
 */

/** What the air depends on. */
export interface AirWorld {
  /** Height of the ground at world (x, z), metres. */
  heightAt(x: number, z: number): number
  /** Unit vector toward the sun, world space; y under 0 at night. */
  sun: { x: number; y: number; z: number }
  /** Direction the wind blows toward, world XZ, unit length. */
  windDirection: { x: number; z: number }
  /** Wind speed, m/s. */
  windSpeed: number
  /** Game seconds; thermals rise and fade over minutes. */
  time: number
}

export const LIFT = {
  /** Spacing of thermal sources, metres: about one thermal a quarter square kilometre. */
  cell: 480,
  /** Core radius of a thermal, metres. Golden eagles circle 30 to 40 m wide in them (Garstang et al. 2022). */
  radius: 55,
  /** Strongest core updraft, m/s, so a circling eagle climbs about 1.7 to 1.8 m/s as measured (Garstang et al. 2022). */
  strength: 3.6,
  /** Height above ground where thermals fade out, metres. */
  top: 1400,
  /** Seconds a thermal takes to rise, live and fade. */
  life: 540,
  /** Ridge lift fades by half over this height above the slope, metres. */
  ridgeHalfHeight: 90,
  /** Ground slope sampled over this step, metres. */
  slopeStep: 24,
  /** Strongest rising or sinking air either field gives, m/s. */
  maxRate: 6,
  /** Strongest sinking air in the lee of a slope, m/s. */
  maxSink: 2.5,
} as const

/**
 * The wind near the ground: a log profile, weak just over the surface and
 * stronger with height. The wind's speed is the speed at `reference`
 * metres over the surface.
 */
export const WIND_PROFILE = {
  reference: 40,
  /** Roughness lengths, metres (Wieringa 1993): open water, open mountain grass, built-up ground, forest from its crowns. */
  water: 0.0005,
  ground: 0.05,
  built: 0.5,
  crowns: 1,
  /** Largest share of the reference wind, high over the valley. */
  most: 1.3,
} as const

/** Share of the reference wind at `above` metres over a surface of roughness length `roughness`, 0 at the surface. */
export function windShare(above: number, roughness: number): number {
  const z0 = Math.max(roughness, 1e-5)
  const share = Math.log((Math.max(above, 0) + z0) / z0) / Math.log((WIND_PROFILE.reference + z0) / z0)
  return Math.min(share, WIND_PROFILE.most)
}

function hash(x: number, z: number, salt: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(salt, 2246822519)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/** The ground's slope at (x, z) as rise per metre along x and z. */
export function slopeAt(world: AirWorld, x: number, z: number, step: number = LIFT.slopeStep): { dx: number; dz: number } {
  return {
    dx: (world.heightAt(x + step, z) - world.heightAt(x - step, z)) / (2 * step),
    dz: (world.heightAt(x, z + step) - world.heightAt(x, z - step)) / (2 * step),
  }
}

/**
 * Air pushed up a slope by the wind: the wind along the slope's rise, fading
 * with height over the ground. Negative in the lee, where the air sinks,
 * weaker and capped at `LIFT.maxSink`.
 */
export function ridgeLift(world: AirWorld, x: number, y: number, z: number): number {
  if (world.windSpeed <= 0) return 0
  const ground = world.heightAt(x, z)
  const above = Math.max(y - ground, 0)
  // Upwind of the eagle the slope that turns the wind up is a little ahead of it.
  const s = slopeAt(world, x - world.windDirection.x * 20, z - world.windDirection.z * 20)
  const along = world.windSpeed * (world.windDirection.x * s.dx + world.windDirection.z * s.dz)
  const fade = Math.pow(0.5, above / LIFT.ridgeHalfHeight)
  const rate = along > 0 ? along * fade : along * fade * 0.4
  return Math.max(-LIFT.maxSink, Math.min(LIFT.maxRate, rate))
}

/** Sun heating of the ground at (x, z): 0 at night or on a shaded slope, 1 on a slope square to a high sun. */
export function sunHeating(world: AirWorld, x: number, z: number): number {
  const sun = world.sun
  if (sun.y <= 0.05) return 0
  const s = slopeAt(world, x, z, 40)
  // The ground normal is (-dx, 1, -dz), normalised.
  const n = 1 / Math.hypot(s.dx, 1, s.dz)
  const facing = Math.max(0, (-s.dx * sun.x + sun.y - s.dz * sun.z) * n)
  return smoothstep(0.05, 0.45, sun.y) * (0.35 + 0.65 * facing)
}

/** One thermal: where its foot is, how strong it is now and how high it reaches. */
export interface Thermal {
  x: number
  z: number
  /** Core updraft, m/s. */
  strength: number
}

/** The thermal rooted in source cell (i, j) at `world.time`, or null when it is not alive. */
export function thermalInCell(world: AirWorld, i: number, j: number): Thermal | null {
  const x = (i + 0.2 + 0.6 * hash(i, j, 1)) * LIFT.cell
  const z = (j + 0.2 + 0.6 * hash(i, j, 2)) * LIFT.cell
  // Each source rises, lives and fades on its own clock, about two thirds of the time alive.
  const phase = (world.time / LIFT.life + hash(i, j, 3)) % 1
  const alive = Math.sin(Math.PI * Math.min(phase / 0.66, 1)) ** 0.5
  if (phase > 0.66 || alive <= 0) return null
  const heating = sunHeating(world, x, z)
  const strength = LIFT.strength * (0.6 + 0.4 * hash(i, j, 4)) * heating * alive
  return strength > 0.05 ? { x, z, strength } : null
}

/**
 * Vertical air speed in thermals at (x, y, z): a Gaussian core with a ring
 * of gentle sink round it. Columns lean downwind as they rise, since the air
 * drifts while it climbs.
 */
export function thermalLift(world: AirWorld, x: number, y: number, z: number): number {
  const ground = world.heightAt(x, z)
  const above = y - ground
  if (above < 0 || above > LIFT.top) return 0
  // Strong wind tears thermals apart, and eagles move to slope lift (Lanzone et al. 2012).
  const torn = 1 - smoothstep(6, 13, world.windSpeed)
  if (torn <= 0) return 0
  const height = smoothstep(0, 60, above) * (1 - smoothstep(LIFT.top * 0.7, LIFT.top, above))
  // The column rises about 2 m/s, so at `above` metres its air has drifted for above / 2 seconds.
  const lean = above / 2
  const sx = x - world.windDirection.x * world.windSpeed * lean
  const sz = z - world.windDirection.z * world.windSpeed * lean
  const ci = Math.floor(sx / LIFT.cell)
  const cj = Math.floor(sz / LIFT.cell)
  let rate = 0
  for (let i = ci - 1; i <= ci + 1; i++) {
    for (let j = cj - 1; j <= cj + 1; j++) {
      const t = thermalInCell(world, i, j)
      if (!t) continue
      const r2 = ((sx - t.x) ** 2 + (sz - t.z) ** 2) / (LIFT.radius * LIFT.radius)
      if (r2 > 9) continue
      // The core, less a ring of sinking air about twice the core's radius out.
      rate += t.strength * (Math.exp(-r2) - 0.22 * Math.exp(-((Math.sqrt(r2) - 2) ** 2)))
    }
  }
  return Math.max(-LIFT.maxRate, Math.min(LIFT.maxRate, rate * height * torn))
}

/** All rising air at (x, y, z), m/s; negative where it sinks. */
export function risingAir(world: AirWorld, x: number, y: number, z: number): number {
  return ridgeLift(world, x, y, z) + thermalLift(world, x, y, z)
}

/** The nearest live thermal to (x, z) within `range` metres, for review and for the eagle's gaze; null when none. */
export function nearestThermal(world: AirWorld, x: number, z: number, range: number): Thermal | null {
  const reach = Math.ceil(range / LIFT.cell)
  const ci = Math.floor(x / LIFT.cell)
  const cj = Math.floor(z / LIFT.cell)
  let best: Thermal | null = null
  let bestD = range
  for (let i = ci - reach; i <= ci + reach; i++) {
    for (let j = cj - reach; j <= cj + reach; j++) {
      const t = thermalInCell(world, i, j)
      if (!t) continue
      const d = Math.hypot(t.x - x, t.z - z)
      if (d < bestD) {
        bestD = d
        best = t
      }
    }
  }
  return best
}
