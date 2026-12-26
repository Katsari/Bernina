/** Low precision almanac series, good to about half a degree. World frame: +x east, -z north, +y up. */

/** Observer latitude and longitude, degrees: Ospizio Bernina. */
export const SKY_LAT = 46.41
export const SKY_LON = 10.02

const RAD = Math.PI / 180

/** Equatorial (J2000) to galactic rotation, row-major. */
export const GALACTIC: readonly number[] = [
  -0.0548755604, -0.8734370902, -0.4838350155,
  0.4941094279, -0.44482963, 0.7469822445,
  -0.867666149, -0.1980763734, 0.4559837762,
]

export interface NightSkyState {
  moonDir: [number, number, number]
  sunDir: [number, number, number]
  moonLit: number
  waxing: boolean
  /** World to equatorial rotation, column-major like `Matrix3.elements`. */
  stars: number[]
}

export function createNightSkyState(): NightSkyState {
  return { moonDir: [0, 1, 0], sunDir: [0, -1, 0], moonLit: 0, waxing: true, stars: [1, 0, 0, 0, 1, 0, 0, 0, 1] }
}

/** Days since J2000.0 (2000-01-01 12:00 UTC). */
function daysJ2000(ms: number): number {
  return ms / 86400000 + 2440587.5 - 2451545
}

function wrap360(deg: number): number {
  return ((deg % 360) + 360) % 360
}

function sunLongitude(d: number): number {
  const g = (357.529 + 0.98560028 * d) * RAD
  return wrap360(280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g))
}

/** Ecliptic longitude and latitude in degrees, from days since J2000. */
function moonEcliptic(d: number): [number, number] {
  const lp = 218.316 + 13.176396 * d
  const mp = (134.963 + 13.064993 * d) * RAD
  const f = (93.272 + 13.22935 * d) * RAD
  const dd = (297.85 + 12.190749 * d) * RAD
  const ms = (357.529 + 0.98560028 * d) * RAD
  const lon =
    lp +
    6.289 * Math.sin(mp) +
    1.274 * Math.sin(2 * dd - mp) +
    0.658 * Math.sin(2 * dd) +
    0.214 * Math.sin(2 * mp) -
    0.186 * Math.sin(ms) -
    0.114 * Math.sin(2 * f)
  const lat = 5.128 * Math.sin(f) + 0.281 * Math.sin(mp + f) + 0.278 * Math.sin(mp - f) + 0.173 * Math.sin(2 * dd - f)
  return [wrap360(lon), lat]
}

/** `lst` is the local sidereal time in degrees. */
function eclipticToWorld(lon: number, lat: number, obliquity: number, lst: number, out: [number, number, number]): void {
  const l = lon * RAD
  const b = lat * RAD
  const e = obliquity * RAD
  const x = Math.cos(b) * Math.cos(l)
  const y = Math.cos(b) * Math.sin(l) * Math.cos(e) - Math.sin(b) * Math.sin(e)
  const z = Math.cos(b) * Math.sin(l) * Math.sin(e) + Math.sin(b) * Math.cos(e)
  equatorialToWorld(x, y, z, lst, out)
}

function equatorialToWorld(x: number, y: number, z: number, lst: number, out: [number, number, number]): void {
  const t = lst * RAD
  const mx = x * Math.cos(t) + y * Math.sin(t)
  const my = -x * Math.sin(t) + y * Math.cos(t)
  // mx points at the meridian and my east, since a later right ascension has not yet transited.
  const phi = SKY_LAT * RAD
  const south = mx * Math.sin(phi) - z * Math.cos(phi)
  const up = mx * Math.cos(phi) + z * Math.sin(phi)
  out[0] = my
  out[1] = up
  out[2] = south
}

const scratch: [number, number, number] = [0, 0, 0]

export function nightSkyAt(ms: number, out: NightSkyState): NightSkyState {
  const d = daysJ2000(ms)
  const obliquity = 23.439 - 0.00000036 * d
  const lst = wrap360(280.46061837 + 360.98564736629 * d + SKY_LON)

  const sunLon = sunLongitude(d)
  const [moonLon, moonLat] = moonEcliptic(d)
  eclipticToWorld(sunLon, 0, obliquity, lst, out.sunDir)
  eclipticToWorld(moonLon, moonLat, obliquity, lst, out.moonDir)

  // Phase angle taken as the supplement of the elongation.
  const cosElong = Math.cos(moonLat * RAD) * Math.cos((moonLon - sunLon) * RAD)
  out.moonLit = (1 - cosElong) / 2
  out.waxing = Math.sin((moonLon - sunLon) * RAD) > 0

  // Rows of world to equatorial are the world images of the equatorial axes.
  const m = out.stars
  equatorialToWorld(1, 0, 0, lst, scratch)
  m[0] = scratch[0]; m[3] = scratch[1]; m[6] = scratch[2]
  equatorialToWorld(0, 1, 0, lst, scratch)
  m[1] = scratch[0]; m[4] = scratch[1]; m[7] = scratch[2]
  equatorialToWorld(0, 0, 1, lst, scratch)
  m[2] = scratch[0]; m[5] = scratch[1]; m[8] = scratch[2]
  return out
}

/** Unix milliseconds of game day `day` at `hour` Zurich time, counted from the UTC date `startDayUtc`. */
export function gameMoment(startDayUtc: number, day: number, hour: number, zurichOffset: number): number {
  return startDayUtc + day * 86400000 + (hour - zurichOffset) * 3600000
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/** 0 to 1. `night` is the daylight's (0.5 at dusk), `cover` the painted cloud cover, `fogFactor` 1 clear to 2.8 storm. */
export function starVisibility(night: number, cover: number, fogFactor: number): number {
  const dark = smoothstep(0.25, 0.95, night)
  const clear = 1 - smoothstep(0.45, 0.78, cover)
  const air = 1 - smoothstep(1.05, 1.8, fogFactor)
  return dark * clear * air
}

export function moonVisibility(night: number, cover: number, fogFactor: number): number {
  return smoothstep(0.1, 0.6, night) * (1 - smoothstep(0.55, 0.85, cover)) * (1 - smoothstep(1.3, 2.4, fogFactor))
}
