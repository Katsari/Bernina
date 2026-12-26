/**
 * Scenes for the offline music renders: flights along the line and rides on
 * a train, turned into timed music inputs from the real track, its
 * elevations, stations and tunnels. Shared by the excerpts and the tests.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Vector3 } from 'three'
import { unpack, type TrackHeader } from '../../app/engine/data/unpack'
import { buildTrackLine, type TrackLine } from '../../app/engine/track/line'
import type { Inputs, Spec } from './music-render'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')

export function loadLine(): TrackLine {
  const bytes = readFileSync(resolve(ROOT, 'public/data/track.bin'))
  return buildTrackLine(unpack<TrackHeader>(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer))
}

/** Chainages in metres: Alp Grüm station and the Brusio spiral viaduct. */
const ALP_GRUM = 27242
const SPIRAL = 55000
const STEP = 0.5
/** Braking and pulling away, in m/s². */
const BRAKE = 0.45

export interface Motion {
  /** Metres from St. Moritz, and speed along the line in m/s, at a time. */
  at(t: number): { chainage: number; speed: number }
  /** Metres above the rails: 3 in a coach. */
  above: number
  ride: boolean
}

/** Flying along the line at `speed` m/s, `above` metres over the rails. */
export function flight(from: number, speed: number, above = 300): Motion {
  return { at: (t) => ({ chainage: from + speed * t, speed }), above, ride: false }
}

/** A train at `speed` m/s that stops at `stop` for `dwell` seconds when one is given, then pulls away. */
export function ride(from: number, speed: number, stop?: number, dwell = 40): Motion {
  const track: { chainage: number; speed: number }[] = []
  let c = from
  let v = speed
  let waited = 0
  for (let t = 0; t < 600; t += 0.1) {
    track.push({ chainage: c, speed: v })
    const left = stop === undefined ? Infinity : stop - c
    if (left > 0 && left < (v * v) / (2 * BRAKE) + 1) v = Math.max(0, v - BRAKE * 0.1)
    else if (v === 0 && waited < dwell) waited += 0.1
    else v = Math.min(speed, v + BRAKE * 0.1)
    if (v < 0.3 && left > 0 && left < 3) v = 0
    c += v * 0.1
  }
  return { at: (t) => track[Math.min(track.length - 1, Math.round(t / 0.1))]!, above: 3, ride: true }
}

/**
 * Timed inputs for a motion over `seconds`, with `extra` inputs over all of
 * them and `during` for spans of time.
 */
export function scene(line: TrackLine, motion: Motion, seconds: number, extra: Inputs = {}, during: { from: number; to: number; inputs: Inputs }[] = []): Spec {
  const keys: Spec['keys'] = []
  const p = new Vector3()
  let enclosed = 0
  for (let t = 0; t < seconds; t += STEP) {
    const { chainage, speed } = motion.at(t)
    line.pointAtChainage(chainage, p)
    let station = Infinity
    for (const s of line.stations) station = Math.min(station, Math.hypot(s.chainage - chainage, motion.above))
    const tunnel = motion.ride && line.kindAt(chainage) === 'tunnel' ? 1 : 0
    enclosed += (tunnel - enclosed) * (1 - Math.exp(-STEP / 0.35))
    const inputs: Inputs = {
      chainage,
      elevation: p.y + 400 + motion.above,
      height: motion.above,
      stationDistance: station,
      ride: motion.ride,
      trainSpeed: motion.ride ? speed : 0,
      speed,
      enclosed: motion.ride ? enclosed : 0,
      palu: Math.hypot(chainage - ALP_GRUM, motion.above),
      spiral: Math.hypot(chainage - SPIRAL, motion.above),
      ...extra,
    }
    for (const d of during) if (t >= d.from && t < d.to) Object.assign(inputs, d.inputs)
    keys.push({ at: t, inputs })
  }
  return { seconds, keys }
}

export const DAY = { dayTime: 0.35, clockHour: 10 }
export const GOLDEN = { dayTime: 0.68, clockHour: 18.5 }
export const NIGHT = { dayTime: 0.95, clockHour: 23 }

/** Every scene the excerpts render, 150 s each, by file name. */
export function excerptScenes(line: TrackLine): Record<string, Spec> {
  const far = { palu: 1e9, spiral: 1e9 }
  const s = (motion: Motion, extra: Inputs = {}, during: { from: number; to: number; inputs: Inputs }[] = []) => scene(line, motion, 150, extra, during)
  return {
    'engadin-day': s(flight(3000, 15), { ...DAY, ...far }),
    'engadin-golden': s(flight(3000, 15), { ...GOLDEN, ...far }),
    'engadin-night': s(flight(3000, 15), { ...NIGHT, ...far }),
    'engadin-rain': s(flight(3000, 15), { ...DAY, ...far, rain: 1, fair: false }),
    'pass-day': s(flight(17500, 20), { ...DAY, ...far }),
    'pass-snow': s(flight(17500, 20), { ...DAY, ...far, snow: 1, fair: false }),
    'pass-storm': s(flight(17500, 20), { ...DAY, ...far, storm: 1, rain: 1.5, fair: false }),
    'pass-key-change': s(flight(21000, 25), { ...DAY, ...far }),
    'descent-day': s(flight(28500, 55), { ...DAY, ...far }),
    'poschiavo-day': s(flight(45500, 15), { ...DAY, ...far }),
    'poschiavo-golden': s(flight(45500, 15), { ...GOLDEN, ...far }),
    'tirano-day': s(flight(57500, 15), { ...DAY, ...far }),
    'riding-engadin': s(ride(6200, 15), { ...DAY, ...far }),
    'riding-poschiavo': s(ride(46000, 14), { ...DAY, ...far }),
    'riding-tunnel': s(ride(25000, 10), { ...DAY, ...far }),
    'riding-station': s(ride(42600, 14, 43759, 45), { ...DAY, ...far }),
    underwater: s(flight(3000, 0, 20), { ...DAY, ...far }, [{ from: 30, to: 110, inputs: { underwater: true } }]),
    'cue-palu': s(flight(ALP_GRUM - 900, 30, 150), { ...DAY, spiral: 1e9 }),
    'cue-spiral': s(flight(SPIRAL - 800, 25, 150), { ...DAY, palu: 1e9 }),
    'taiswald-waltz': s(flight(5000, 0, 60), { dayTime: 0.3, clockHour: 11.1, ...far, taiswald: 600 }),
    'poschiavo-chorale': s(flight(43700, 0, 80), { dayTime: 0.3, clockHour: 10, ...far, sunday: true, piazza: 500 }),
  }
}
