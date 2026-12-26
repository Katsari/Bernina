/**
 * The colour script: eight authored keys of the day, each placed at a clock
 * hour in summer time. The physical base (the sun's path and its colour
 * through the air, in `sun-path.ts`) sets where the light comes from and how
 * it reddens; each key then sets the look on top of it. Colours are sRGB hex
 * as a painter picks them; `sampleColorScript` turns them linear and blends
 * neighbouring keys in linear light. No three.js, so `npm run test:render`
 * checks it in Node.
 */

export type ColorKeyName = 'dawn' | 'morning' | 'noon' | 'afternoon' | 'golden' | 'sunset' | 'blue' | 'night'

export interface ColorKey {
  name: ColorKeyName
  /** 1 to 8, the key's place in the day. */
  order: number
  /** Clock hour, summer time at Ospizio Bernina. */
  hour: number
  /** Hue pushed onto the physical sun colour; its brightness is taken out. */
  sunTint: number
  /** Multiplies the physical sun's illuminance. */
  sunStrength: number
  /** Moonlight illuminance, in the units where the noon sun is `SUN_ILLUMINANCE`. */
  moon: number
  /** Sky colour straight up and at the horizon. */
  skyZenith: number
  skyHorizon: number
  /** Multiplies the drawn sky, and so the sky's fill light. */
  skyStrength: number
  /** Power of the horizon-to-zenith blend: under 1 widens the horizon band. */
  skyCurve: number
  /** Colour and strength of the band of twilight glow on the horizon under the sun, which stays after the sun has set. */
  glow: number
  glowStrength: number
  /** Tint of the air in the middle distance. Far off the air takes the sky's colour. */
  haze: number
  /** Metres of clear air before the haze starts. */
  hazeStart: number
  /** Metres past `hazeStart` over which the air takes half the contrast, at world Y 0. */
  hazeHalf: number
  /** Metres of height over which the air thins by half. */
  hazeHalfHeight: number
  /** 0 grey haze to 1 air that takes blue light out of distant ground about three times as fast as red. */
  hazeBlue: number
  /** Hue of the shade: tints the sky's fill light; its brightness is taken out. */
  shadowTint: number
  /** Stops on top of the metered exposure. */
  exposureBias: number
  /** The gouache grade's chroma gain and the spread of OKLab lightness about its middle; 1 leaves the picture as it is. Never past the chroma ceiling. */
  saturation: number
  contrast: number
  /** Multiplies the grade's green chroma gain and the lightness of greens; 1 for none. */
  greenSaturation: number
  greenValue: number
  /** The grade's lift in the shadows, linear display, per channel, a few hundredths either side of 0. */
  gradeShadows: [number, number, number]
  /** The grade's gain on linear display colour, per channel, near 1. */
  gradeHighlights: [number, number, number]
  /** 0 by day to 1 at full night: lit windows, lamps and headlights. */
  night: number
}

/**
 * The noon sun's illuminance on a surface facing it, before the key's
 * strength. Every light, the sky and exposure are in these units.
 */
export const SUN_ILLUMINANCE = 10
/** Linear sky radiance of a colour at full value with `skyStrength` 1. */
export const SKY_RADIANCE = 2.8

export const COLOR_KEYS: readonly ColorKey[] = [
  {
    // Sun 4 degrees up behind the Val Bernina ridges: peaks catch pink light, the valleys are still in lilac shade.
    name: 'dawn', order: 1, hour: 6.25,
    sunTint: 0xffd8e4, sunStrength: 1.4, moon: 0,
    skyZenith: 0x4660b0, skyHorizon: 0xe8c6bc, skyStrength: 0.45, skyCurve: 0.3,
    glow: 0xffb48c, glowStrength: 0.6,
    haze: 0xb4b0cf, hazeStart: 500, hazeHalf: 6000, hazeHalfHeight: 1300, hazeBlue: 0.5,
    shadowTint: 0xa1a5e1,
    exposureBias: 0.1, saturation: 1, contrast: 1, greenSaturation: 1, greenValue: 1,
    gradeShadows: [0, 0, 0], gradeHighlights: [1, 1, 1], night: 0.1,
  },
  {
    // Clean air after the night: crisp light, deep blue sky, the far ridges clearly blue.
    name: 'morning', order: 2, hour: 8.5,
    sunTint: 0xfff0dc, sunStrength: 1.05, moon: 0,
    skyZenith: 0x2058b4, skyHorizon: 0xa8c8ea, skyStrength: 1, skyCurve: 0.26,
    glow: 0xfff0dc, glowStrength: 0.1,
    haze: 0x94b6d6, hazeStart: 900, hazeHalf: 8000, hazeHalfHeight: 1600, hazeBlue: 0.85,
    shadowTint: 0xa4b6e5,
    exposureBias: -0.1, saturation: 1, contrast: 1.03, greenSaturation: 1, greenValue: 1,
    gradeShadows: [0, 0, 0], gradeHighlights: [1, 1, 1], night: 0,
  },
  {
    // The high sun: strong key and short cool shadows, a cerulean zenith, greens kept rich, haze pushed out and pale blue.
    name: 'noon', order: 3, hour: 13.4,
    sunTint: 0xfff8f0, sunStrength: 1.3, moon: 0,
    skyZenith: 0x1848b0, skyHorizon: 0xa8cae8, skyStrength: 1, skyCurve: 0.22,
    glow: 0xffffff, glowStrength: 0,
    haze: 0x94b4d4, hazeStart: 1200, hazeHalf: 8000, hazeHalfHeight: 1300, hazeBlue: 1,
    shadowTint: 0x95a8e4,
    exposureBias: -0.15, saturation: 1.03, contrast: 1.06, greenSaturation: 1.08, greenValue: 1,
    gradeShadows: [0, 0, 0.004], gradeHighlights: [1.03, 1.03, 1.02], night: 0,
  },
  {
    // A little warmer and hazier than the morning, as the valleys warm up.
    name: 'afternoon', order: 4, hour: 16,
    sunTint: 0xfff0dc, sunStrength: 1.1, moon: 0,
    skyZenith: 0x2254b0, skyHorizon: 0x9cbce0, skyStrength: 1, skyCurve: 0.27,
    glow: 0xfff0d8, glowStrength: 0.1,
    haze: 0x98b4d0, hazeStart: 700, hazeHalf: 6500, hazeHalfHeight: 1800, hazeBlue: 0.8,
    shadowTint: 0x97a8e4,
    exposureBias: -0.15, saturation: 1.02, contrast: 1, greenSaturation: 1, greenValue: 1,
    gradeShadows: [0, 0, 0], gradeHighlights: [1, 1, 1], night: 0,
  },
  {
    // The showpiece: amber sun 16 degrees up raking the slopes, ridges and treetops outlined in it, long teal shadows; the sky warm round the sun and clear blue-green away from it.
    name: 'golden', order: 5, hour: 19.4,
    sunTint: 0xffd0a0, sunStrength: 1.75, moon: 0,
    skyZenith: 0x3a7cc4, skyHorizon: 0xbcd4d4, skyStrength: 0.52, skyCurve: 0.35,
    glow: 0xffa45c, glowStrength: 1.8,
    haze: 0x8aa8cc, hazeStart: 800, hazeHalf: 12000, hazeHalfHeight: 1500, hazeBlue: 0.75,
    shadowTint: 0x6ca6d0,
    exposureBias: -0.5, saturation: 1.06, contrast: 1.08, greenSaturation: 1, greenValue: 1,
    gradeShadows: [0, 0.002, 0.004], gradeHighlights: [1.02, 1, 0.98], night: 0,
  },
  {
    // The sun on the horizon: alpenglow rose and orange on the snow peaks only, the valleys already in blue shade.
    name: 'sunset', order: 6, hour: 21,
    sunTint: 0xffc8b0, sunStrength: 2.6, moon: 0,
    skyZenith: 0x34509c, skyHorizon: 0xf0ab90, skyStrength: 0.3, skyCurve: 0.3,
    glow: 0xff9060, glowStrength: 0.9,
    haze: 0x8494c4, hazeStart: 600, hazeHalf: 5000, hazeHalfHeight: 1400, hazeBlue: 0.55,
    shadowTint: 0x7890d4,
    exposureBias: -0.35, saturation: 1.03, contrast: 1.06, greenSaturation: 1, greenValue: 1,
    gradeShadows: [0, 0, 0.004], gradeHighlights: [1, 1, 1], night: 0.25,
  },
  {
    // The sun gone: deep blue everywhere, an orange band left in the north-west, the first lit windows.
    name: 'blue', order: 7, hour: 21.67,
    sunTint: 0xffffff, sunStrength: 1, moon: 0.04,
    skyZenith: 0x1c306e, skyHorizon: 0x6878b0, skyStrength: 0.6, skyCurve: 0.45,
    glow: 0xf08c5c, glowStrength: 0.5,
    haze: 0x4a5270, hazeStart: 500, hazeHalf: 4000, hazeHalfHeight: 1400, hazeBlue: 0.4,
    shadowTint: 0x6474b8,
    exposureBias: -1, saturation: 1, contrast: 1, greenSaturation: 1, greenValue: 1,
    gradeShadows: [0, 0, 0], gradeHighlights: [1, 1, 1], night: 0.7,
  },
  {
    // Moonlight under a dark indigo sky that turns deep blue toward the horizon, never black; warm windows the only warm colour.
    name: 'night', order: 8, hour: 22.25,
    sunTint: 0xffffff, sunStrength: 1, moon: 0.2,
    skyZenith: 0x070918, skyHorizon: 0x1c2648, skyStrength: 1, skyCurve: 0.5,
    glow: 0x1c2648, glowStrength: 0,
    haze: 0x1e2230, hazeStart: 700, hazeHalf: 5500, hazeHalfHeight: 1500, hazeBlue: 0.3,
    shadowTint: 0x4a5c98,
    exposureBias: -0.85, saturation: 1, contrast: 1, greenSaturation: 1, greenValue: 1,
    gradeShadows: [0, 0, 0], gradeHighlights: [1, 1, 1], night: 1,
  },
]

/** Clock hour until which the night key holds before it turns toward dawn. */
export const NIGHT_HOLD_UNTIL = 4.5

export type Rgb = [number, number, number]

/** The blended look of one hour, linear; rewritten in place by `sampleColorScript`. */
export interface ColorSample {
  sunTint: Rgb
  sunStrength: number
  moon: number
  skyZenith: Rgb
  skyHorizon: Rgb
  skyCurve: number
  glow: Rgb
  haze: Rgb
  hazeStart: number
  hazeHalf: number
  hazeHalfHeight: number
  hazeBlue: number
  shadowTint: Rgb
  exposureBias: number
  saturation: number
  contrast: number
  greenSaturation: number
  greenValue: number
  gradeShadows: Rgb
  gradeHighlights: Rgb
  night: number
}

export function newColorSample(): ColorSample {
  const rgb = (): Rgb => [0, 0, 0]
  return {
    sunTint: rgb(), sunStrength: 1, moon: 0, skyZenith: rgb(), skyHorizon: rgb(), skyCurve: 0.5, glow: rgb(), haze: rgb(),
    hazeStart: 0, hazeHalf: 1, hazeHalfHeight: 1, hazeBlue: 0, shadowTint: rgb(), exposureBias: 0, saturation: 1, contrast: 1, greenSaturation: 1, greenValue: 1,
    gradeShadows: rgb(), gradeHighlights: [1, 1, 1], night: 0,
  }
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

/** Linear RGB of an sRGB colour, a hex number or a '#rrggbb' string, times `scale`. */
export function hexToLinear(colour: number | string, scale = 1, out: Rgb = [0, 0, 0]): Rgb {
  const hex = typeof colour === 'number' ? colour : Number.parseInt(colour.replace('#', ''), 16)
  out[0] = srgbToLinear(((hex >> 16) & 255) / 255) * scale
  out[1] = srgbToLinear(((hex >> 8) & 255) / 255) * scale
  out[2] = srgbToLinear((hex & 255) / 255) * scale
  return out
}

/** Rec. 709 luminance of linear RGB. */
export function luminance(rgb: Readonly<Rgb>): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
}

/** A hue of luminance 1, for the tints whose brightness is set elsewhere. */
function hueOf(hex: number, out: Rgb): Rgb {
  hexToLinear(hex, 1, out)
  const lum = Math.max(luminance(out), 1e-4)
  out[0] /= lum
  out[1] /= lum
  out[2] /= lum
  return out
}

const scratchA: Rgb = [0, 0, 0]
const scratchB: Rgb = [0, 0, 0]

function mixRgb(out: Rgb, a: Readonly<Rgb>, b: Readonly<Rgb>, t: number): void {
  for (let i = 0; i < 3; i++) out[i] = a[i]! + (b[i]! - a[i]!) * t
}

function mixHex(out: Rgb, a: number, aScale: number, b: number, bScale: number, t: number): void {
  mixRgb(out, hexToLinear(a, aScale, scratchA), hexToLinear(b, bScale, scratchB), t)
}

function mixHue(out: Rgb, a: number, b: number, t: number): void {
  mixRgb(out, hueOf(a, scratchA), hueOf(b, scratchB), t)
}

/**
 * The two keys around `hour` and how far from the first to the second, 0 to 1.
 * The night holds until `NIGHT_HOLD_UNTIL`, then turns into the next dawn.
 */
export function keysAround(hour: number): { a: ColorKey; b: ColorKey; t: number } {
  const first = COLOR_KEYS[0]!
  const last = COLOR_KEYS[COLOR_KEYS.length - 1]!
  // Wrapped only when out of range: the wrap turns 13.4 into 13.399999, which falls before the noon key.
  const h = hour >= 0 && hour < 24 ? hour : ((hour % 24) + 24) % 24
  if (h >= last.hour || h < first.hour) {
    const since = h >= last.hour ? h - 24 : h
    const t = since <= NIGHT_HOLD_UNTIL ? 0 : (since - NIGHT_HOLD_UNTIL) / (first.hour - NIGHT_HOLD_UNTIL)
    return { a: last, b: first, t: Math.min(Math.max(t, 0), 1) }
  }
  let k = 0
  while (k < COLOR_KEYS.length - 2 && h >= COLOR_KEYS[k + 1]!.hour) k++
  const a = COLOR_KEYS[k]!
  const b = COLOR_KEYS[k + 1]!
  return { a, b, t: (h - a.hour) / (b.hour - a.hour) }
}

/** The look at clock `hour`, blended in linear light. Allocates nothing. */
export function sampleColorScript(hour: number, out: ColorSample): ColorSample {
  const { a, b, t } = keysAround(hour)
  const lerp = (x: number, y: number): number => x + (y - x) * t
  mixHue(out.sunTint, a.sunTint, b.sunTint, t)
  out.sunStrength = lerp(a.sunStrength, b.sunStrength)
  out.moon = lerp(a.moon, b.moon)
  mixHex(out.skyZenith, a.skyZenith, a.skyStrength * SKY_RADIANCE, b.skyZenith, b.skyStrength * SKY_RADIANCE, t)
  mixHex(out.skyHorizon, a.skyHorizon, a.skyStrength * SKY_RADIANCE, b.skyHorizon, b.skyStrength * SKY_RADIANCE, t)
  out.skyCurve = lerp(a.skyCurve, b.skyCurve)
  mixHex(out.glow, a.glow, a.glowStrength * a.skyStrength * SKY_RADIANCE, b.glow, b.glowStrength * b.skyStrength * SKY_RADIANCE, t)
  mixHex(out.haze, a.haze, a.skyStrength * SKY_RADIANCE, b.haze, b.skyStrength * SKY_RADIANCE, t)
  out.hazeStart = lerp(a.hazeStart, b.hazeStart)
  out.hazeHalf = lerp(a.hazeHalf, b.hazeHalf)
  out.hazeHalfHeight = lerp(a.hazeHalfHeight, b.hazeHalfHeight)
  out.hazeBlue = lerp(a.hazeBlue, b.hazeBlue)
  mixHue(out.shadowTint, a.shadowTint, b.shadowTint, t)
  out.exposureBias = lerp(a.exposureBias, b.exposureBias)
  out.saturation = lerp(a.saturation, b.saturation)
  out.contrast = lerp(a.contrast, b.contrast)
  out.greenSaturation = lerp(a.greenSaturation, b.greenSaturation)
  out.greenValue = lerp(a.greenValue, b.greenValue)
  mixRgb(out.gradeShadows, a.gradeShadows, b.gradeShadows, t)
  mixRgb(out.gradeHighlights, a.gradeHighlights, b.gradeHighlights, t)
  out.night = lerp(a.night, b.night)
  return out
}
