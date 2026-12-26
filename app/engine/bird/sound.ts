// The eagle's sound as rules, with no Web Audio, so they are tested in Node:
// when the next wingbeats fall, how loud the wind is at a speed, and when the
// eagle calls. Golden eagles are quiet birds; their calls are high, weak and
// whistled (kee-kee, seeir: All About Birds, seen only as a search summary;
// nine call types in Ellis 1979, via the San Diego Zoo fact sheet). How often
// they call in flight is not published (Unknown), so the gaps are chosen.
import { curveAt, type Knots } from './curve'

/** What the audio reads of the eagle each tick. */
export interface EagleSoundState {
  /** True while the player flies the eagle and it is drawn. */
  on: boolean
  /** World metres of the eagle's body. */
  x: number
  y: number
  z: number
  /** Speed through the air, m/s. */
  airspeed: number
  /** 0 wings open to 1 folded in a full stoop. */
  dive: number
  /** Wingbeat amplitude 0 to 1, phase 0 the top of the stroke, and beats a second. */
  flap: number
  flapPhase: number
  beatRate: number
  /** 0 to 1, how far into the landing flare. */
  flare: number
  /** Counts up at each touchdown and each push off the ground; the audio plays one sound per step. */
  touchdowns: number
  pushes: number
  /** What the feet touched last. */
  surface: 'ground' | 'rock' | 'metal' | 'wood'
  /** Counts up at each call, with the call's seed for `callShape` and seconds since it started. */
  calls: number
  callSeed: number
  callTime: number
  /** Metres to the nearest surface, Infinity when not known (free flight). */
  nearest: number
  /** Counts up at each close pass of a mast, pillar or coach, and at each burst from a roof, rock face or tree line, with the speed it was passed at, m/s. */
  passes: number
  passSpeed: number
  /** Counts up as the eagle passes a train's cab close by, and which train, for its horn. */
  cabPasses: number
  cabTrain: number
  /** Rising air at the eagle, m/s (thermals and ridge lift). */
  rising: number
}

export function newEagleSoundState(): EagleSoundState {
  return { on: false, x: 0, y: 0, z: 0, airspeed: 0, dive: 0, flap: 0, flapPhase: 0, beatRate: 2.2, flare: 0, touchdowns: 0, pushes: 0, surface: 'ground', calls: 0, callSeed: 0, callTime: 0, nearest: Infinity, passes: 0, passSpeed: 0, cabPasses: 0, cabTrain: -1, rising: 0 }
}

/** Phase of the stroke where the downstroke's whoosh is heard: early in it, as the wing pushes the most air. */
export const BEAT_SOUND_PHASE = 0.08

/**
 * Seconds from now to each downstroke whoosh in the next `window` seconds,
 * at beat `phase` (0 to 1) and `rate` beats a second, written into `out`;
 * returns how many.
 */
export function beatTimes(phase: number, rate: number, window: number, out: number[]): number {
  out.length = 0
  if (rate <= 0) return 0
  let until = (((BEAT_SOUND_PHASE - phase) % 1) + 1) % 1 / rate
  while (until < window) {
    out.push(until)
    until += 1 / rate
  }
  return out.length
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Wind loudness by airspeed (m/s): audible already at a glide so speed changes read by ear. */
export const WIND_GAIN: Knots = [[4, 0], [10, 0.15], [13.5, 0.3], [19, 0.45], [40, 0.7], [75, 1]]

/** The rush of air past the eagle, 0 to 1, at `airspeed` m/s, and its band's middle in hertz: brighter as it speeds up. */
export function windLevel(airspeed: number): { gain: number; hertz: number } {
  const share = smoothstep(5, 76, airspeed)
  return { gain: curveAt(WIND_GAIN, airspeed), hertz: 260 + 1500 * share }
}

/** Metres from a surface within which the air rumbles low, loudest at the surface. */
export const RUMBLE_REACH = 14

/** The low rumble of air close over a surface, 0 to 1, at `nearest` metres flying at `airspeed` m/s: it keeps growing past a glide, so a fast skim roars. */
export function rumbleLevel(nearest: number, airspeed: number): number {
  return (1 - smoothstep(1, RUMBLE_REACH, nearest)) * (0.7 * smoothstep(8, 25, airspeed) + 0.3 * smoothstep(25, 40, airspeed))
}

/** Loose feathers fluttering in a fast tuck, 0 to 1: above 35 m/s with the wings folded. */
export function flutterLevel(airspeed: number, dive: number): number {
  return smoothstep(35, 55, airspeed) * smoothstep(0.4, 0.8, dive)
}

/** Rising air, m/s, that triggers the soft lift chime on entry. */
export const LIFT_ENTER = 0.8

/** The gentle buoyancy cue in rising air: 0 below 0.5 m/s to 1 at 2.5 m/s, with a rising tone in hertz. */
export function liftLevel(rising: number): { gain: number; hertz: number } {
  const gain = smoothstep(0.5, 2.5, rising)
  return { gain, hertz: 520 + 260 * gain }
}

/** The whoosh's pitch spreads this share either way at random, so passes in a row do not sound alike. */
export const PASS_SPREAD = 0.06

/** The middle of a pass whoosh's band, hertz, for a pass at `speed` m/s and a random number in [0, 1). */
export function passHertz(speed: number, random: number): number {
  return (280 + 14 * speed) * (1 + (random * 2 - 1) * PASS_SPREAD)
}

/** Seconds of silence after switching to the eagle before its first call, and between calls, least and most. */
export const CALL_FIRST = 20
export const CALL_EVERY = [45, 150] as const

/** Seconds to the next call after one, from a random number in [0, 1). */
export function nextCallGap(random: number): number {
  return CALL_EVERY[0] + random * (CALL_EVERY[1] - CALL_EVERY[0])
}

/** One call: how many notes, and each note's length and the gap after it, seconds; its pitch from `high` to `low` hertz. */
export interface CallShape {
  notes: number
  length: number
  gap: number
  high: number
  low: number
}

/** A call from a random number in [0, 1): two to five short whistled notes falling from about 2.5 to 1.9 kHz. */
export function callShape(random: number): CallShape {
  return { notes: 2 + Math.floor(random * 4), length: 0.13 + random * 0.04, gap: 0.09 + random * 0.05, high: 2350 + random * 300, low: 1800 + random * 200 }
}
