/** The HUD's nearest station, from plain numbers. No three.js, so it is tested in Node. */

/** Metres within which a station is named. */
export const STATION_RANGE = 3000

export interface StationFix {
  name: string | null
  /** Metres, Infinity when none is in range. */
  distance: number
  /** Compass degrees from the point to the nearest station, 0 north; NaN with no stations. */
  bearing: number
  /** World Y of the station's track, metres; NaN when none is in range. */
  y: number
}

/** `world` is x, y, z in world metres; east is +X and north is -Z. */
export function nearestStation(stations: readonly { name: string; world: ArrayLike<number> }[], x: number, z: number, out: StationFix): StationFix {
  let best: string | null = null
  let bestD = Infinity
  let bearing = NaN
  let y = NaN
  for (const station of stations) {
    const dx = station.world[0]! - x
    const dz = station.world[2]! - z
    const d = Math.hypot(dx, dz)
    if (d < bestD) {
      bestD = d
      best = station.name
      bearing = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360
      y = station.world[1]!
    }
  }
  out.name = bestD <= STATION_RANGE ? best : null
  out.distance = bestD <= STATION_RANGE ? bestD : Infinity
  out.bearing = bearing
  out.y = bestD <= STATION_RANGE ? y : NaN
  return out
}
