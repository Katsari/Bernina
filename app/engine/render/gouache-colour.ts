/**
 * The gouache grade's colour maths as plain functions: OKLab, the soft value
 * bands, the coloured shadows and lights, and the chroma curve with the
 * train's red kept. `passes/gouache-grade.ts` runs the same formulas in TSL;
 * this copy is what `scripts/tests/painterly-frame.test.ts` checks in Node.
 * Colours are linear sRGB display values from 0 to 1; OKLab hue is degrees.
 */
import { CHROMA_CEILING, TRAIN_RED } from '../painterly/look/palette'

export interface Lab {
  L: number
  a: number
  b: number
}

export function linearToOklab(r: number, g: number, b: number): Lab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  }
}

export function oklabToLinear({ L, a, b }: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

export function smoothstep(from: number, to: number, x: number): number {
  const t = Math.min(Math.max((x - from) / (to - from), 0), 1)
  return t * t * (3 - 2 * t)
}

/**
 * Lightness pulled toward `bands` flat values: inside each band it eases
 * from one band's value to the next over `softness` of the band, so it never
 * jumps, and only `mix` of that is kept.
 */
export function valueBands(L: number, bands: number, softness: number, mix: number): number {
  const x = L * bands
  const k = Math.floor(x)
  const half = Math.max(softness, 1e-3) / 2
  const stepped = (k + smoothstep(0.5 - half, 0.5 + half, x - k)) / bands
  return L + (stepped - L) * mix
}

export interface TintLook {
  shadowHue: number
  shadowChroma: number
  shadowEnd: number
  lightHue: number
  lightChroma: number
  lightStart: number
}

/** The chroma, as OKLab (a, b), added at lightness `L`: cool in the darks, warm in the lights. */
export function tintAt(L: number, look: TintLook): [number, number] {
  const dark = (1 - smoothstep(0.1, look.shadowEnd, L)) * look.shadowChroma
  const light = smoothstep(look.lightStart, 1, L) * look.lightChroma
  const toRad = Math.PI / 180
  return [Math.cos(look.shadowHue * toRad) * dark + Math.cos(look.lightHue * toRad) * light, Math.sin(look.shadowHue * toRad) * dark + Math.sin(look.lightHue * toRad) * light]
}

/**
 * Chroma times `gain`, then eased under `CHROMA_CEILING` from `knee` of it
 * on: it rises without end toward the ceiling and never reaches it.
 */
export function chromaCurve(C: number, gain: number, knee: number): number {
  const raised = C * gain
  const start = knee * CHROMA_CEILING
  if (raised <= start) return raised
  const room = CHROMA_CEILING - start
  return start + room * (1 - Math.exp(-(raised - start) / room))
}

/** Degrees beyond the train's hue, chroma and lightness ranges over which the protection fades out. */
export const TRAIN_FEATHER = { hue: 6, chroma: 0.03, lightness: 0.08 } as const

/** 1 for a colour in the train's red band, which keeps its chroma; 0 well outside it. */
export function trainShare(L: number, C: number, hue: number): number {
  const [h0, h1] = TRAIN_RED.h
  const h = ((hue % 360) + 360) % 360
  const inHue = smoothstep(h0 - TRAIN_FEATHER.hue, h0, h) * (1 - smoothstep(h1, h1 + TRAIN_FEATHER.hue, h))
  const inChroma = smoothstep(TRAIN_RED.C[0] - TRAIN_FEATHER.chroma, TRAIN_RED.C[0], C)
  const inLightness = smoothstep(TRAIN_RED.L[0] - TRAIN_FEATHER.lightness, TRAIN_RED.L[0], L) * (1 - smoothstep(TRAIN_RED.L[1], TRAIN_RED.L[1] + TRAIN_FEATHER.lightness, L))
  return inHue * inChroma * inLightness
}

/** Degrees over which the green gain fades in and out at the ends of its hue range. */
export const GREEN_FEATHER = 15

/** 1 for a hue inside the green range, fading to 0 over `GREEN_FEATHER` degrees beyond it. */
export function greenShare(hue: number, look: { greenFrom: number; greenTo: number }): number {
  const h = ((hue % 360) + 360) % 360
  return smoothstep(look.greenFrom - GREEN_FEATHER, look.greenFrom, h) * (1 - smoothstep(look.greenTo, look.greenTo + GREEN_FEATHER, h))
}

export interface GradeLook extends TintLook {
  lightness: number
  greenGain: number
  greenFrom: number
  greenTo: number
  bands: number
  bandSoftness: number
  bandMix: number
  saturation: number
  chromaKnee: number
}

/** The colour script key's own grade, 1 and 0 for none (`ColorKey` in `lighting/color-script.ts`). */
export interface KeyGrade {
  saturation: number
  /** Spreads OKLab lightness about its middle, 0.5. */
  contrast: number
  /** Multiplies the green chroma gain. */
  greenSaturation: number
  /** Multiplies the lightness of greens. */
  greenValue: number
  /** Lift, added to linear display colour in proportion to its darkness, per channel. */
  shadows: readonly [number, number, number]
  /** Gain on linear display colour, per channel. */
  highlights: readonly [number, number, number]
}

export const NEUTRAL_KEY_GRADE: KeyGrade = { saturation: 1, contrast: 1, greenSaturation: 1, greenValue: 1, shadows: [0, 0, 0], highlights: [1, 1, 1] }

/** The whole grade before the lookup table, on one linear display colour. */
export function gouacheGrade(r: number, g: number, b: number, look: GradeLook, key: KeyGrade = NEUTRAL_KEY_GRADE): [number, number, number] {
  const [lr, lg, lb] = [r, g, b].map((c, i) => Math.max(c * key.highlights[i]! + key.shadows[i]! * (1 - c), 0)) as [number, number, number]
  const lab = linearToOklab(lr, lg, lb)
  const C = Math.hypot(lab.a, lab.b)
  const hue = (Math.atan2(lab.b, lab.a) * 180) / Math.PI
  const green = greenShare(hue, look)
  const spread = 0.5 + (Math.max(lab.L, 0) ** look.lightness - 0.5) * key.contrast
  const toned = Math.min(Math.max(spread * (1 + (key.greenValue - 1) * green), 0), 1)
  const L = valueBands(toned, look.bands, look.bandSoftness, look.bandMix)
  const [ta, tb] = tintAt(L, look)
  const a = lab.a + ta
  const bb = lab.b + tb
  const tinted = Math.hypot(a, bb)
  const curved = chromaCurve(tinted, look.saturation * key.saturation * (1 + (look.greenGain * key.greenSaturation - 1) * green), look.chromaKnee)
  const keep = trainShare(lab.L, C, hue)
  const target = curved + (Math.min(C, TRAIN_RED.C[1]) - curved) * keep
  const scale = tinted > 1e-6 ? target / tinted : 0
  return oklabToLinear({ L, a: a * scale, b: bb * scale }).map((v) => Math.min(Math.max(v, 0), 1)) as [number, number, number]
}
