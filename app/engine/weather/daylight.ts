/**
 * The light as one dial, `dayTime`, 0 (dawn) to 1 (night): six keyframes and
 * a seventh at 1.1 that repeats dawn, so the living clock can carry the night
 * back into dawn. The dawn and golden hour colours are invented.
 */
import { Color, Vector3 } from 'three'
import { palette } from '../palette'

export type TimeOfDay = 'dawn' | 'morning' | 'noon' | 'golden' | 'dusk' | 'night'
export const TIMES_OF_DAY: readonly TimeOfDay[] = ['dawn', 'morning', 'noon', 'golden', 'dusk', 'night']

export function isTimeOfDay(name: string | null): name is TimeOfDay {
  return (TIMES_OF_DAY as readonly (string | null)[]).includes(name)
}

export interface Daylight {
  /** Unit vector toward the sun (or the moon at night). */
  sun: Vector3
  sunColor: number
  sunIntensity: number
  hemisphereSky: number
  hemisphereGround: number
  hemisphereIntensity: number
  skyZenith: number
  skyHorizon: number
  fog: number
  night: number
}

interface Key {
  name: TimeOfDay
  at: number
  sun: [number, number, number]
  sunColor: number
  sunIntensity: number
  hemisphereIntensity: number
  skyZenith: number
  skyHorizon: number
  fog: number
  night: number
}

// +x is east, -z is north.
const KEYS: Key[] = [
  {
    name: 'dawn',
    at: 0,
    sun: [0.9, 0.16, 0.25],
    sunColor: 0xffc49a,
    sunIntensity: 1.35,
    hemisphereIntensity: 0.5,
    skyZenith: palette.skyZenithDawn,
    skyHorizon: palette.skyHorizonDawn,
    fog: palette.fogDawn,
    night: 0,
  },
  {
    name: 'morning',
    at: 0.2,
    sun: [0.55, 0.55, 0.45],
    sunColor: 0xffe8cc,
    sunIntensity: 1.6,
    hemisphereIntensity: 0.55,
    skyZenith: palette.skyZenithNoon,
    skyHorizon: palette.skyHorizonNoon,
    fog: palette.fogNoon,
    night: 0,
  },
  {
    name: 'noon',
    at: 0.4,
    sun: [-0.45, 0.8, 0.35],
    sunColor: 0xfff4e0,
    sunIntensity: 1.7,
    hemisphereIntensity: 0.55,
    skyZenith: palette.skyZenithNoon,
    skyHorizon: palette.skyHorizonNoon,
    fog: palette.fogNoon,
    night: 0,
  },
  {
    name: 'golden',
    at: 0.65,
    sun: [-0.88, 0.2, 0.3],
    sunColor: 0xffc47a,
    sunIntensity: 1.5,
    hemisphereIntensity: 0.5,
    skyZenith: palette.skyZenithGolden,
    skyHorizon: palette.skyHorizonGolden,
    fog: palette.fogGolden,
    night: 0,
  },
  {
    name: 'dusk',
    at: 0.82,
    sun: [-0.9, 0.08, 0.2],
    sunColor: 0xe89a7a,
    sunIntensity: 0.9,
    hemisphereIntensity: 0.45,
    skyZenith: palette.skyZenithNight,
    skyHorizon: palette.skyHorizonGolden,
    fog: palette.fogDusk,
    night: 0.5,
  },
  {
    // Moonlight: a cool blue light high in the south-east, dim but never black,
    // so every shape stays readable at night.
    name: 'night',
    at: 1,
    sun: [0.35, 0.7, 0.45],
    sunColor: 0x7393dc,
    sunIntensity: 0.5,
    hemisphereIntensity: 0.9,
    skyZenith: palette.skyZenithNight,
    skyHorizon: palette.skyHorizonNight,
    fog: palette.fogNight,
    night: 1,
  },
  {
    // Dawn again, for the living clock: from 1 to here the night turns back
    // into dawn, so the light has no jump when the clock passes 05:45 and
    // the dial restarts at 0. Must match `DIAL_WRAP` in `clock.ts`.
    name: 'dawn',
    at: 1.1,
    sun: [0.9, 0.16, 0.25],
    sunColor: 0xffc49a,
    sunIntensity: 1.35,
    hemisphereIntensity: 0.5,
    skyZenith: palette.skyZenithDawn,
    skyHorizon: palette.skyHorizonDawn,
    fog: palette.fogDawn,
    night: 0,
  },
]

export function dayTimeOf(name: TimeOfDay): number {
  return KEYS.find((key) => key.name === name)!.at
}

export function timeNameOf(dayTime: number): TimeOfDay {
  let best = KEYS[0]!
  for (const key of KEYS) if (Math.abs(key.at - dayTime) < Math.abs(best.at - dayTime)) best = key
  return best.name
}

/** Rewritten in place by `sampleDaylight`; the `Color` fields keep full precision for the blend. */
export class DaylightSample implements Daylight {
  readonly sun = new Vector3()
  readonly sunLinear = new Color()
  readonly zenithLinear = new Color()
  readonly horizonLinear = new Color()
  readonly fogLinear = new Color()
  sunIntensity = 1
  hemisphereIntensity = 0.5
  night = 0

  get sunColor(): number {
    return this.sunLinear.getHex()
  }
  get skyZenith(): number {
    return this.zenithLinear.getHex()
  }
  get skyHorizon(): number {
    return this.horizonLinear.getHex()
  }
  get fog(): number {
    return this.fogLinear.getHex()
  }
  get hemisphereSky(): number {
    return this.horizonLinear.getHex()
  }
  get hemisphereGround(): number {
    return this.night > 0.5 ? palette.fogNight : palette.meadow
  }
}

const scratchA = new Color()
const scratchB = new Color()

function mixHex(out: Color, a: number, b: number, t: number): void {
  // Blended in linear light, so a half-way sky is not darker than both ends.
  out.copy(scratchA.setHex(a)).lerp(scratchB.setHex(b), t)
}

/** `dayTime` is clamped to 0 to 1.1. Allocates nothing. */
export function sampleDaylight(dayTime: number, out: DaylightSample): DaylightSample {
  const t = Math.min(Math.max(dayTime, 0), KEYS[KEYS.length - 1]!.at)
  let k = 0
  while (k < KEYS.length - 2 && t > KEYS[k + 1]!.at) k++
  const a = KEYS[k]!
  const b = KEYS[k + 1]!
  const f = Math.min(Math.max((t - a.at) / (b.at - a.at), 0), 1)
  out.sun
    .set(a.sun[0] + (b.sun[0] - a.sun[0]) * f, a.sun[1] + (b.sun[1] - a.sun[1]) * f, a.sun[2] + (b.sun[2] - a.sun[2]) * f)
    .normalize()
  mixHex(out.sunLinear, a.sunColor, b.sunColor, f)
  mixHex(out.zenithLinear, a.skyZenith, b.skyZenith, f)
  mixHex(out.horizonLinear, a.skyHorizon, b.skyHorizon, f)
  mixHex(out.fogLinear, a.fog, b.fog, f)
  out.sunIntensity = a.sunIntensity + (b.sunIntensity - a.sunIntensity) * f
  out.hemisphereIntensity = a.hemisphereIntensity + (b.hemisphereIntensity - a.hemisphereIntensity) * f
  out.night = a.night + (b.night - a.night) * f
  return out
}

/** Allocates; call once at start-up, not per frame. */
export function daylight(time: TimeOfDay): DaylightSample {
  return sampleDaylight(dayTimeOf(time), new DaylightSample())
}
