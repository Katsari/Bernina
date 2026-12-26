/**
 * The gouache light and shadow tints (`paintLightTint`, `paintShadowTint`):
 * lit sides lean warm, shadows lean cool blue-violet, both stronger at golden
 * hour and softer under grey weather. No three.js, so Node tests check it.
 */
import { AIR_LOOK } from '../painterly/look/air'
import { hexToLinear, luminance, type Rgb } from './color-script'

const look = AIR_LOOK.light

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/** A colour scaled to luminance `value`. */
function toValue(rgb: Rgb, value: number): Rgb {
  const lum = Math.max(luminance(rgb), 1e-4)
  for (let i = 0; i < 3; i++) rgb[i] = (rgb[i]! / lum) * value
  return rgb
}

const scratch: Rgb = [0, 0, 0]

/** 0 under a high sun to 1 at golden hour, for a sun `elevation` radians up; 0 once it has set. */
export function goldenShare(elevation: number): number {
  const degrees = (elevation * 180) / Math.PI
  return smoothstep(look.goldenHigh, look.goldenLow, degrees) * smoothstep(-4, 0, degrees)
}

export interface PaintTints {
  /** Linear colour of lit sides, luminance 1; white leaves them as lit. */
  light: Rgb
  /** Linear colour shadows and ambient turn toward, luminance `AIR_LOOK.light.shadeValue`. */
  shadow: Rgb
  /** Share of a shaded surface's own hue turned to grey before the shadow tint, 0 to 1. */
  veil: number
  /** Share of the shadow tint's hue that dark surfaces take, 0 to 1. */
  dark: number
  /** Share of each painted mood's lookup table in the grade: noon, golden, grey, and none (night); they add up to 1. */
  mood: [number, number, number, number]
  /** Share of each painted cloud set: noon, golden, overcast; they add up to 1. Night keeps the noon set, lit by the moon. */
  clouds: [number, number, number]
  /** Strength of the low sun's warm outline on ridges and treetops, 0 to `AIR_LOOK.light.rim`. */
  rim: number
}

export function newPaintTints(): PaintTints {
  return { light: [1, 1, 1], shadow: [0.62, 0.66, 0.86], veil: look.shadeVeil, dark: 1, mood: [1, 0, 0, 0], clouds: [1, 0, 0], rim: 0 }
}

/**
 * The tints for one moment. Allocates nothing.
 * @param elevation Sun elevation, radians, negative below the horizon.
 * @param shadeHue The colour script's shade hue, linear, luminance 1.
 * @param night 0 by day to 1 at full night.
 * @param grey 0 clear to 1 the greyest weather.
 */
export function paintTints(elevation: number, shadeHue: Readonly<Rgb>, night: number, grey: number, out: PaintTints): PaintTints {
  const golden = goldenShare(elevation)
  const soft = 1 - look.greySoften * Math.min(Math.max(grey, 0), 1)

  const lit = out.light
  hexToLinear(look.litNoon, 1, lit)
  hexToLinear(look.litGolden, 1, scratch)
  for (let i = 0; i < 3; i++) lit[i] = lit[i]! + (scratch[i]! - lit[i]!) * golden
  hexToLinear(look.litNight, 1, scratch)
  for (let i = 0; i < 3; i++) lit[i] = lit[i]! + (scratch[i]! - lit[i]!) * night
  toValue(lit, 1)
  const litShare = look.litStrength * soft
  for (let i = 0; i < 3; i++) lit[i] = 1 + (lit[i]! - 1) * litShare

  const shade = out.shadow
  hexToLinear(look.shadeGolden, 1, scratch)
  toValue(scratch, 1)
  const lavender = look.shadeGoldenShare * golden
  for (let i = 0; i < 3; i++) shade[i] = shadeHue[i]! + (scratch[i]! - shadeHue[i]!) * lavender
  toValue(shade, 1)
  const stray = Math.max(Math.abs(shade[0] - 1), Math.abs(shade[1] - 1), Math.abs(shade[2] - 1), 1e-4)
  const shadeShare = Math.min(1, (look.shadeStrength + look.shadeGoldenExtra * golden) * soft, look.shadeMostStray / stray)
  for (let i = 0; i < 3; i++) shade[i] = (1 + (shade[i]! - 1) * shadeShare) * look.shadeValue

  out.veil = (look.shadeVeil + (look.shadeVeilGolden - look.shadeVeil) * golden) * soft
  out.dark = 1 + (look.shadeDarkGolden - 1) * golden

  const day = 1 - Math.min(Math.max(night, 0), 1)
  const greyMood = smoothstep(look.greyMoodFrom, look.greyMoodTo, grey)
  out.mood[0] = day * (1 - greyMood) * (1 - golden)
  out.mood[1] = day * (1 - greyMood) * golden
  out.mood[2] = day * greyMood
  out.mood[3] = 1 - day
  out.clouds[1] = (1 - greyMood) * golden
  out.clouds[2] = greyMood
  out.clouds[0] = 1 - out.clouds[1] - out.clouds[2]
  const degrees = (elevation * 180) / Math.PI
  out.rim = look.rim * smoothstep(look.rimFrom, look.rimFull, degrees) * smoothstep(-1, 1, degrees) * (1 - greyMood)
  return out
}
