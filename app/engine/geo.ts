// World X is UTM 32N easting minus the origin easting, world Z is origin northing
// minus UTM northing (north is -Z), world Y is elevation minus the offset. The
// projection is the Kruger series to third order, within a millimetre of pyproj.
import heightmapMeta from '../../public/data/heightmap.json'

export const WORLD = {
  originEasting: heightmapMeta.world.originEasting,
  originNorthing: heightmapMeta.world.originNorthing,
  size: heightmapMeta.world.sizeMetres,
  elevationOffset: heightmapMeta.world.elevationOffset,
} as const

const A_AXIS = 6378137
const FLATTENING = 1 / 298.257223563
const K0 = 0.9996
const FALSE_EASTING = 500000
/** UTM zone 32 is centred on 9 degrees east. */
const CENTRAL_MERIDIAN = (9 * Math.PI) / 180

const N = FLATTENING / (2 - FLATTENING)
const N2 = N * N
const N3 = N2 * N
const RECTIFYING = (A_AXIS / (1 + N)) * (1 + N2 / 4 + (N2 * N2) / 64)
const ALPHA = [N / 2 - (2 / 3) * N2 + (5 / 16) * N3, (13 / 48) * N2 - (3 / 5) * N3, (61 / 240) * N3]
const BETA = [N / 2 - (2 / 3) * N2 + (37 / 96) * N3, (1 / 48) * N2 + (1 / 15) * N3, (17 / 480) * N3]
const DELTA = [2 * N - (2 / 3) * N2 - 2 * N3, (7 / 3) * N2 - (8 / 5) * N3, (56 / 15) * N3]
const E_FACTOR = (2 * Math.sqrt(N)) / (1 + N)

export interface WorldPoint {
  x: number
  y: number
  z: number
}

export interface GeoPoint {
  lat: number
  lon: number
  elev: number
}

export function toWorld(lat: number, lon: number, elev = 0, out?: WorldPoint): WorldPoint {
  const phi = (lat * Math.PI) / 180
  const dLambda = (lon * Math.PI) / 180 - CENTRAL_MERIDIAN
  const sinPhi = Math.sin(phi)
  const t = Math.sinh(Math.atanh(sinPhi) - E_FACTOR * Math.atanh(E_FACTOR * sinPhi))
  const xiP = Math.atan2(t, Math.cos(dLambda))
  const etaP = Math.atanh(Math.sin(dLambda) / Math.sqrt(1 + t * t))
  let xi = xiP
  let eta = etaP
  for (let j = 1; j <= 3; j++) {
    const a = ALPHA[j - 1]!
    xi += a * Math.sin(2 * j * xiP) * Math.cosh(2 * j * etaP)
    eta += a * Math.cos(2 * j * xiP) * Math.sinh(2 * j * etaP)
  }
  const easting = FALSE_EASTING + K0 * RECTIFYING * eta
  const northing = K0 * RECTIFYING * xi
  const target = out ?? { x: 0, y: 0, z: 0 }
  target.x = easting - WORLD.originEasting
  target.y = elev - WORLD.elevationOffset
  target.z = WORLD.originNorthing - northing
  return target
}

export function fromWorld(x: number, y: number, z: number, out?: GeoPoint): GeoPoint {
  const xi = (WORLD.originNorthing - z) / (K0 * RECTIFYING)
  const eta = (x + WORLD.originEasting - FALSE_EASTING) / (K0 * RECTIFYING)
  let xiP = xi
  let etaP = eta
  for (let j = 1; j <= 3; j++) {
    const b = BETA[j - 1]!
    xiP -= b * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta)
    etaP -= b * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta)
  }
  const chi = Math.asin(Math.sin(xiP) / Math.cosh(etaP))
  let phi = chi
  for (let j = 1; j <= 3; j++) phi += DELTA[j - 1]! * Math.sin(2 * j * chi)
  const lambda = CENTRAL_MERIDIAN + Math.atan2(Math.sinh(etaP), Math.cos(xiP))
  const target = out ?? { lat: 0, lon: 0, elev: 0 }
  target.lat = (phi * 180) / Math.PI
  target.lon = (lambda * 180) / Math.PI
  target.elev = y + WORLD.elevationOffset
  return target
}
