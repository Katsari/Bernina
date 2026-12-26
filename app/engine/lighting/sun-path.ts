/**
 * The physical sun over Ospizio Bernina: where it stands at a clock hour on
 * a summer day, and what colour and share of its light reach 2,000 m after
 * the air above has scattered it. No three.js, so `npm run test:render`
 * checks it in Node.
 */

/** Ospizio Bernina, degrees. */
const LATITUDE = 46.41
const LONGITUDE = 10.02
/** Central European Summer Time, hours ahead of UTC. */
const UTC_OFFSET = 2
/** 15 July. The clock and the colour script's hours are summer hours. */
const DAY_OF_YEAR = 196
/** Air pressure at about 2,100 m over sea level pressure: the air above is thinner. */
const PRESSURE = 0.78

/**
 * Optical depth straight up at red, green and blue (680, 550 and 440 nm) at
 * sea level: Rayleigh scattering by the air, aerosols of clean alpine air
 * (Angstrom turbidity 0.04, exponent 1.3), and ozone's Chappuis band.
 */
const RAYLEIGH_DEPTH = [0.0435, 0.0975, 0.2388] as const
const AEROSOL_DEPTH = [0.066, 0.087, 0.116] as const
const OZONE_DEPTH = [0.02, 0.03, 0.004] as const

const DEG = Math.PI / 180

export interface SunPosition {
  /** Unit vector toward the sun, world space: +x east, -z north, +y up. */
  x: number
  y: number
  z: number
  /** Radians above the horizon, negative below. */
  elevation: number
}

export function newSunPosition(): SunPosition {
  return { x: 0, y: 1, z: 0, elevation: Math.PI / 2 }
}

const angles = { declination: 0, hourAngle: 0 }

/** The sun's declination and hour angle at clock `hour`, radians, written into one shared object. */
function solarAngles(hour: number): typeof angles {
  const gamma = ((2 * Math.PI) / 365) * (DAY_OF_YEAR - 1 + (hour - UTC_OFFSET - 12) / 24)
  const declination = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma) - 0.006758 * Math.cos(2 * gamma)
    + 0.000907 * Math.sin(2 * gamma) - 0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma)
  const equationMinutes = 229.18 * (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma)
    - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma))
  const solarHour = hour - UTC_OFFSET + LONGITUDE / 15 + equationMinutes / 60
  angles.declination = declination
  angles.hourAngle = (solarHour - 12) * 15 * DEG
  return angles
}

/** A body at `declination` and `hourAngle` (radians) as a world direction over Ospizio Bernina. */
function toHorizon(declination: number, hourAngle: number, out: SunPosition): SunPosition {
  const lat = LATITUDE * DEG
  const sinElevation = Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(hourAngle)
  // East and north parts of the direction, in the horizon frame.
  const east = -Math.cos(declination) * Math.sin(hourAngle)
  const north = Math.cos(lat) * Math.sin(declination) - Math.sin(lat) * Math.cos(declination) * Math.cos(hourAngle)
  out.x = east
  out.y = sinElevation
  out.z = -north
  const length = Math.hypot(out.x, out.y, out.z) || 1
  out.x /= length
  out.y /= length
  out.z /= length
  out.elevation = Math.asin(Math.min(Math.max(sinElevation, -1), 1))
  return out
}

/** The sun at clock `hour` (summer time), from the declination and the equation of time. Allocates nothing. */
export function sunPosition(hour: number, out: SunPosition): SunPosition {
  const { declination, hourAngle } = solarAngles(hour)
  return toHorizon(declination, hourAngle, out)
}

/** The sun's highest elevation on the summer day, radians, found once. */
const SUMMER_HIGHEST = (() => {
  const probe = newSunPosition()
  let highest = 0
  for (let hour = 11; hour <= 16; hour += 0.02) highest = Math.max(highest, sunPosition(hour, probe).elevation)
  return highest
})()

/**
 * Lowers the sun in `out` toward a winter path whose highest point is
 * `highest` radians, by `share` (0 summer, 1 full winter). Elevations over
 * the horizon are scaled and the azimuth is kept, so sunrise, sunset and the
 * colour script's hours stay as in summer while the light rakes all day.
 * Invented: a real winter sun also rises later and sets earlier.
 */
export function lowerSun(out: SunPosition, highest: number, share: number): SunPosition {
  if (share <= 0 || out.elevation <= 0) return out
  const elevation = out.elevation * (1 + (highest / SUMMER_HIGHEST - 1) * share)
  const flat = Math.hypot(out.x, out.z) || 1
  const across = Math.cos(elevation)
  out.x = (out.x / flat) * across
  out.z = (out.z / flat) * across
  out.y = Math.sin(elevation)
  out.elevation = elevation
  return out
}

/** Obliquity of the ecliptic, radians. The moon's 5 degree tilt to it is left out. */
const OBLIQUITY = 23.44 * DEG
/** Days from one new moon to the next. */
export const SYNODIC_DAYS = 29.53

/**
 * The moon at clock `hour` when it is `phase` of the way from new moon (0)
 * through full (0.5) and back. It stands `phase` of a full turn east of the
 * sun along the ecliptic, so it rises that much later. Allocates nothing.
 */
export function moonPosition(hour: number, phase: number, out: SunPosition): SunPosition {
  const { declination, hourAngle } = solarAngles(hour)
  const elongation = phase * 2 * Math.PI
  const sunLongitude = Math.asin(Math.min(Math.max(Math.sin(declination) / Math.sin(OBLIQUITY), -1), 1))
  // Mid summer: the sun's ecliptic longitude is past 90 degrees, on the far side of the solstice.
  const moonLongitude = Math.PI - sunLongitude + elongation
  const moonDeclination = Math.asin(Math.sin(OBLIQUITY) * Math.sin(moonLongitude))
  return toHorizon(moonDeclination, hourAngle - elongation, out)
}

/** Lit share of the moon's disc as seen from here, 0 at new moon to 1 at full. */
export function moonLitShare(phase: number): number {
  return (1 - Math.cos(phase * 2 * Math.PI)) / 2
}

/** Relative air mass along the sun's path (Kasten and Young 1989); large but finite at the horizon. */
export function airMass(elevation: number): number {
  const degrees = Math.max(elevation / DEG, -0.5)
  return 1 / (Math.sin(Math.max(degrees, 0) * DEG) + 0.50572 * Math.pow(degrees + 6.07995, -1.6364))
}

/**
 * Share of the sun's light at red, green and blue that reaches the ground
 * at `elevation`, relative to a sun straight overhead, so the high sun is
 * about 1 and the setting sun is dim and red. Fades to 0 as the disc sinks
 * below the horizon. Writes `out` and returns it.
 */
export function sunTransmittance(elevation: number, out: [number, number, number]): [number, number, number] {
  const mass = airMass(elevation)
  const set = Math.min(Math.max((elevation / DEG + 0.8) / 1.3, 0), 1)
  for (let i = 0; i < 3; i++) {
    const depth = RAYLEIGH_DEPTH[i]! * PRESSURE + AEROSOL_DEPTH[i]! + OZONE_DEPTH[i]!
    out[i] = Math.exp(-depth * (mass - 1)) * set
  }
  return out
}

/** 15 July 2026 at 0 h UT, as days after the J2000 epoch (1 January 2000, 12 h UT). */
const DAY_ZERO_J2000 = (Date.UTC(2026, 6, 15) - Date.UTC(2000, 0, 1, 12)) / 86_400_000

/**
 * Local sidereal time at Ospizio Bernina at clock `hour` (summer time) on
 * game day `day` (0 is 15 July 2026), in radians: the right ascension on the
 * meridian, which turns the stars. From the IAU 1982 Greenwich mean sidereal
 * time, good to a second of time for this century.
 */
export function localSiderealTime(hour: number, day = 0): number {
  const days = DAY_ZERO_J2000 + day + (hour - UTC_OFFSET) / 24
  const greenwich = 18.697374558 + 24.06570982441908 * days
  const local = (((greenwich + LONGITUDE / 15) % 24) + 24) % 24
  return (local / 24) * 2 * Math.PI
}
