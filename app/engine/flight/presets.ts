// Each pose was chosen by checking the line of sight over the real heightfield.
import { toWorld } from '../geo'

export interface FlightPreset {
  key: string
  label: string
  lat: number
  lon: number
  /** Metres above the floor at the position. */
  above: number
  lookLat: number
  lookLon: number
  /** Metres above the ground at the look point. */
  lookAbove: number
  station: string
  /** Arc in metres from St. Moritz where the first train of the timetable is placed at the start, and its direction. */
  train?: { arc: number; direction: 1 | -1 }
  /** Share of cruise speed the flight starts at; full cruise when left out. */
  throttle?: number
}

export const FLIGHT_PRESETS: readonly FlightPreset[] = [
  {
    // 1.2 km north of the station, over Lej Nair, looking down the length of
    // Lago Bianco with the station on its west shore.
    key: 'lagobianco',
    label: 'Lago Bianco',
    lat: 46.4178,
    lon: 10.0169,
    above: 240,
    lookLat: 46.39884,
    lookLon: 10.02419,
    lookAbove: 0,
    station: 'Ospizio Bernina',
  },
  {
    // Low over Cavaglia, looking up the slope at Alp Grüm and the loop below it.
    key: 'alpgrum',
    label: 'Alp Grüm loop',
    lat: 46.35898,
    lon: 10.05204,
    above: 380,
    lookLat: 46.37312,
    lookLon: 10.03216,
    lookAbove: 0,
    station: 'Alp Grüm',
  },
  {
    // North of Poschiavo, looking south down the valley to Lago di Poschiavo.
    key: 'poschiavo',
    label: 'Poschiavo valley',
    lat: 46.34641,
    lon: 10.0492,
    above: 320,
    lookLat: 46.30667,
    lookLon: 10.06403,
    lookAbove: 0,
    station: 'Poschiavo',
  },
  {
    // 1.4 km north of the Brusio circular viaduct, looking down onto it.
    key: 'brusio',
    label: 'Brusio spiral',
    lat: 46.26696,
    lon: 10.12295,
    above: 260,
    lookLat: 46.2542175,
    lookLon: 10.1278742,
    lookAbove: 0,
    station: 'Brusio',
  },
  {
    // 500 m south of Morteratsch station, over the middle of the valley,
    // looking up it at the tongue of the Vadret da Morteratsch 3.5 km away.
    // Placed where under a tenth of the view is ground nearer than 700 m, so
    // the valley sides frame the glacier instead of filling the picture.
    key: 'morteratsch',
    label: 'Morteratsch glacier',
    lat: 46.44639,
    lon: 9.93655,
    above: 350,
    lookLat: 46.41491,
    lookLon: 9.93406,
    lookAbove: 0,
    station: 'Morteratsch',
  },
]

/**
 * The returning player's start: 45 m up, 850 m east-north-east of Bernina
 * Diavolezza station (2,082 m), looking south-west across the line and the
 * station to Piz Bernina and Bellavista at the head of the Morteratsch
 * valley, with the Diavolezza cable car climbing from the station and a
 * northbound train crossing the view into the station. From here Piz
 * Bernina stands clear of Munt Pers and no slope near the camera fills the
 * frame; nearer the station it hides behind Munt Pers. It starts at a
 * quarter of cruise, a slow drift. Kept out of the numbered places.
 *
 * The train starts on the viaduct over the Ova da Bernina, 20 s before the
 * platform: the Follow camera beside it then stands between the line and
 * the pass road, which runs 8 to 14 m from the track on either side of the
 * station and 50 m off it only here.
 */
const DIAVOLEZZA_START: FlightPreset = {
  key: 'diavolezza',
  label: 'Bernina Diavolezza',
  lat: 46.44434,
  lon: 9.99289,
  above: 45,
  lookLat: 46.43864,
  lookLon: 9.98281,
  lookAbove: 244,
  station: 'Bernina Diavolezza',
  train: { arc: 17_050, direction: -1 },
  throttle: 0.25,
}

/**
 * Legacy opening view above Cadera looking down Val Poschiavo.
 * Kept for look comparisons.
 */
const CADERA_START: FlightPreset = {
  key: 'cadera',
  label: 'Cadera',
  lat: 46.34822,
  lon: 10.05194,
  above: 45,
  lookLat: 46.32048,
  lookLon: 10.05826,
  lookAbove: 356,
  station: 'Cadera',
  train: { arc: 38_500, direction: -1 },
  throttle: 0.25,
}

export const START_PRESET = DIAVOLEZZA_START.key

const ALL_PRESETS: readonly FlightPreset[] = [...FLIGHT_PRESETS, DIAVOLEZZA_START, CADERA_START]

export function isFlightPreset(name: string): boolean {
  return ALL_PRESETS.some((preset) => preset.key === name)
}

export function flightPreset(name: string): FlightPreset {
  return ALL_PRESETS.find((preset) => preset.key === name) ?? FLIGHT_PRESETS[0]!
}

export interface FlightStart {
  x: number
  y: number
  z: number
  heading: number
  pitch: number
  lookX: number
  lookY: number
  lookZ: number
}

export function flightStart(preset: FlightPreset, groundAt: (x: number, z: number) => number): FlightStart {
  const at = toWorld(preset.lat, preset.lon)
  const look = toWorld(preset.lookLat, preset.lookLon)
  const y = groundAt(at.x, at.z) + preset.above
  const lookY = groundAt(look.x, look.z) + preset.lookAbove
  const dx = look.x - at.x
  const dz = look.z - at.z
  return {
    x: at.x,
    y,
    z: at.z,
    heading: Math.atan2(-dx, -dz),
    pitch: Math.atan2(lookY - y, Math.hypot(dx, dz)),
    lookX: look.x,
    lookY,
    lookZ: look.z,
  }
}
