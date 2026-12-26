/**
 * The light of one clock hour in clear weather: the physical sun (or the
 * moon once the sun is down) as the key light, the sky's fill light, and
 * the colour script's look for the sky, the air and the grade. No three.js;
 * the weather system greys it and writes it into the frame uniforms.
 */
import { luminance, newColorSample, sampleColorScript, SUN_ILLUMINANCE, hexToLinear, type ColorSample, type Rgb } from './color-script'
import { AIR_LOOK } from '../painterly/look/air'
import { SURFACES_LOOK } from '../painterly/look/surfaces'
import { lowerSun, moonLitShare, moonPosition, newSunPosition, sunPosition, sunTransmittance, SYNODIC_DAYS, type SunPosition } from './sun-path'

/**
 * The moon's phase on the first day, 0 new to 0.5 full: a waxing gibbous
 * moon, 30 degrees up in the south at the night key. Invented, so the first
 * night is moonlit; each game day moves it on by a day of the real cycle.
 */
export const MOON_PHASE_START = 0.36
/**
 * Moonlight of the first night's moon over the colour script's `moon`. The
 * eye adapts to a moonlit night far more than exposure metering follows, so
 * the moon is drawn brighter than its share of sunlight.
 */
const MOONLIGHT_GAIN = 2.2
/** Degrees over the horizon over which moonlight rises from nothing to full, through the thick air low down. */
const MOON_RISE_DEGREES = 6
/** Lowest height the moon's light direction is given, as a sine, so a set moon never shades from below. */
const KEY_MIN_SINE = 0.05
/** Moonlight is drawn cool, as the eye sees it at night. */
const MOON_COLOR = 0xa2b8dc
/** Degrees below the horizon at which the key light passes from the sun to the moon; both are near 0 there. */
const MOON_TAKES_OVER = -1.5
/**
 * Share of the open sky's light that reaches a flat patch of ground. The sky
 * dome is weighted toward the zenith, as the cosine of a flat surface sees
 * it, and the ridges hide part of it.
 */
const SKY_FILL_SHARE = 0.7
const SKY_FILL_ZENITH = 0.65
/**
 * Share of the authored shade hue the sky fill takes; the rest is neutral.
 * The full hue lifts blue about four times over red, which turns a red
 * train grey in the shade.
 */
const SHADE_TINT_SHARE = 0.4
/** The night's sky fill over what its dark dome gives, so valleys and ridges in shade still read by night. */
const NIGHT_FILL_GAIN = 1.4

export interface HourLight {
  /** Toward the key light: the sun, or the moon at night. */
  readonly key: SunPosition
  /** Toward the sun, also when it is below the horizon; the twilight glow follows it. */
  readonly solar: SunPosition
  /** Toward the moon, also by day and when it is below the horizon. */
  readonly moon: SunPosition
  /** 0 new moon to 0.5 full and back. */
  moonPhase: number
  /** 0 by day to 1 once the sky is dark enough for the stars: from 4 to 12 degrees of sun below the horizon. */
  starlight: number
  /** Linear illuminance of the key light, facing it. */
  readonly keyLight: Rgb
  /** Linear illuminance of the sky on flat ground, in the shade's colour. */
  readonly skyFill: Rgb
  /** Linear illuminance of the alpenglow on high ground facing the low sun, set or not. */
  readonly alpenglow: Rgb
  /** Unit vector the land is modelled by: the key light leaning toward the horizon by `SURFACES_LOOK.light.sideLight`. */
  readonly model: Rgb
  /** Unit vector the alpenglow comes from: toward the sun, never below a little over the horizon. */
  readonly glowFrom: Rgb
  readonly look: ColorSample
}

export function newHourLight(): HourLight {
  return {
    key: newSunPosition(), solar: newSunPosition(), moon: newSunPosition(), moonPhase: MOON_PHASE_START, starlight: 0,
    keyLight: [0, 0, 0], skyFill: [0, 0, 0], alpenglow: [0, 0, 0], model: [0, 1, 0], glowFrom: [0, 1, 0], look: newColorSample(),
  }
}

const moonHue = hexToLinear(MOON_COLOR)
{
  const lum = luminance(moonHue)
  for (let i = 0; i < 3; i++) moonHue[i]! /= lum
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

const alpen = AIR_LOOK.alpenglow
const alpenHue = hexToLinear(alpen.colour)
{
  const lum = luminance(alpenHue)
  for (let i = 0; i < 3; i++) alpenHue[i]! /= lum
}

function setUnit(out: Rgb, x: number, y: number, z: number): void {
  const length = Math.hypot(x, y, z) || 1
  out[0] = x / length
  out[1] = y / length
  out[2] = z / length
}

/**
 * 0 to 1: how much alpenglow the sun's light carries at `elevation` radians,
 * rising to full just over the horizon. `winter` (0 to 1) ends it lower.
 */
export function alpenglowShare(elevation: number, winter = 0): number {
  const degrees = (elevation * 180) / Math.PI
  const to = alpen.to + (AIR_LOOK.winter.alpenglowTo - alpen.to) * winter
  return smoothstep(alpen.from, alpen.full, degrees) * (1 - smoothstep(alpen.full, to, degrees))
}

const afterglowHue = hexToLinear(alpen.afterglowColour)
{
  const lum = luminance(afterglowHue)
  for (let i = 0; i < 3; i++) afterglowHue[i]! /= lum
}

/**
 * 0 to 1: the glow on high ground at a sun `elevation` radians up. It
 * rises through golden hour, is full just after the valleys lose the sun,
 * and fades as the twilight deepens.
 */
export function afterglowShare(elevation: number): number {
  const degrees = (elevation * 180) / Math.PI
  return degrees >= alpen.afterglowFull
    ? smoothstep(alpen.afterglowFrom, alpen.afterglowFull, degrees)
    : smoothstep(alpen.afterglowTo, alpen.afterglowFull, degrees)
}

/** Turns the low sun's light pink and orange and lifts it a little; its brightness otherwise kept. */
function pushAlpenglow(light: Rgb, share: number): void {
  if (share <= 0) return
  const lum = luminance(light)
  if (lum <= 0) return
  const push = alpen.push * share
  const gain = 1 + (alpen.gain - 1) * share
  for (let i = 0; i < 3; i++) light[i] = (light[i]! / lum + (alpenHue[i]! - light[i]! / lum) * push) * lum * gain
}

const WINTER_HIGHEST = (AIR_LOOK.winter.sunHighest * Math.PI) / 180

/**
 * The light at clock `hour` on game day `day` (0 the first), which sets the
 * moon's phase. The colour script's `moon` is the moonlight of the first
 * night's moon; other phases scale it by their lit share. `winter` (0 to 1)
 * lowers the sun toward its winter path. Allocates nothing.
 */
export function lightOfHour(hour: number, out: HourLight, day = 0, winter = 0): HourLight {
  const look = sampleColorScript(hour, out.look)
  lowerSun(sunPosition(hour, out.solar), WINTER_HIGHEST, winter)
  out.moonPhase = (MOON_PHASE_START + day / SYNODIC_DAYS) % 1
  moonPosition(hour, out.moonPhase, out.moon)
  const sunDown = -out.solar.elevation * (180 / Math.PI)
  out.starlight = smoothstep(4, 12, sunDown)
  const key = out.key
  if (out.solar.elevation >= (MOON_TAKES_OVER * Math.PI) / 180) {
    Object.assign(key, out.solar)
    sunTransmittance(out.solar.elevation, out.keyLight)
    const strength = SUN_ILLUMINANCE * look.sunStrength
    for (let i = 0; i < 3; i++) out.keyLight[i] = out.keyLight[i]! * look.sunTint[i]! * strength
    pushAlpenglow(out.keyLight, alpenglowShare(out.solar.elevation, winter))
  } else {
    Object.assign(key, out.moon)
    const up = smoothstep(0, MOON_RISE_DEGREES, out.moon.elevation * (180 / Math.PI))
    const moonlight = look.moon * MOONLIGHT_GAIN * up * (moonLitShare(out.moonPhase) / moonLitShare(MOON_PHASE_START))
    for (let i = 0; i < 3; i++) out.keyLight[i] = moonHue[i]! * moonlight
    if (key.y < KEY_MIN_SINE) {
      const flat = Math.hypot(key.x, key.z) || 1
      const across = Math.sqrt(1 - KEY_MIN_SINE * KEY_MIN_SINE)
      key.x = (key.x / flat) * across
      key.z = (key.z / flat) * across
      key.y = KEY_MIN_SINE
    }
  }
  const flat = Math.hypot(key.x, key.z) || 1
  const side = SURFACES_LOOK.light.sideLight
  setUnit(out.model, key.x + (key.x / flat - key.x) * side, key.y * (1 - side), key.z + (key.z / flat - key.z) * side)
  setUnit(out.glowFrom, out.solar.x, Math.max(out.solar.y, 0) + 0.35, out.solar.z)
  const glow = afterglowShare(out.solar.elevation) * alpen.afterglow * SUN_ILLUMINANCE
  for (let i = 0; i < 3; i++) out.alpenglow[i] = afterglowHue[i]! * glow
  // The shade's colour is authored; its brightness is the sky's.
  for (let i = 0; i < 3; i++) out.skyFill[i] = look.skyHorizon[i]! + (look.skyZenith[i]! - look.skyHorizon[i]!) * SKY_FILL_ZENITH
  const fill = luminance(out.skyFill) * Math.PI * SKY_FILL_SHARE * (1 + (NIGHT_FILL_GAIN - 1) * look.night)
  for (let i = 0; i < 3; i++) out.skyFill[i] = (1 + (look.shadowTint[i]! - 1) * SHADE_TINT_SHARE) * fill
  return out
}

/**
 * Linear albedo of the ground round a wall: meadow with some rock and path.
 * It sets the light the lit ground throws back up into shade.
 */
export const GROUND_ALBEDO: Rgb = [0.16, 0.19, 0.11]
/**
 * The least ground light: what the old fixed fill gave, so dawn, dusk and
 * night keep the look the colour script's anchors were set with.
 */
export const GROUND_BOUNCE_FLOOR: Rgb = [0.16, 0.18, 0.1]

/**
 * Linear illuminance the ground throws onto a surface facing straight down:
 * the sun and the sky on the ground, times its albedo, never under
 * `GROUND_BOUNCE_FLOOR`. A wall in shade takes half its light from here, so
 * with a fixed fill it fell to near black under a strong sun.
 *
 * @param sun Linear sun illuminance facing it, after the weather.
 * @param sunUp Sine of the sun's height; under 0 adds no sun.
 * @param sky Linear sky illuminance on flat ground, after the weather.
 */
export function groundBounce(sun: Rgb, sunUp: number, sky: Rgb, out: Rgb): Rgb {
  const up = Math.max(sunUp, 0)
  for (let i = 0; i < 3; i++) out[i] = Math.max(GROUND_ALBEDO[i]! * (sun[i]! * up + sky[i]!), GROUND_BOUNCE_FLOOR[i]!)
  return out
}
