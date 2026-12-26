// Ultra is not a governor level: it is desktop High plus a sun shadow map, ambient
// occlusion and a tone curve. Only the player turns it on, and the level stays on High.
import type { QualityLevel } from './api/state'

export interface UltraParts {
  shadows: boolean
  ao: boolean
  tone: boolean
}

export const ULTRA_PART_NAMES = ['shadows', 'ao', 'tone'] as const

export function allUltraParts(): UltraParts {
  return { shadows: true, ao: true, tone: true }
}

/**
 * `direct`: the scene straight to the screen, grade baked into the materials
 * (low, medium, phones). `finish`: desktop High, the scene into an 8-bit sRGB
 * target and the finishing pass. `ultra`: a half-float target with depth,
 * the ambient occlusion pass, and the finishing pass with occlusion and the
 * tone curve.
 */
export type RenderPath = 'direct' | 'finish' | 'ultra'

export interface RenderPlan {
  path: RenderPath
  shadows: boolean
  ao: boolean
  tone: boolean
}

/** `out` is written and returned, so the frame loop allocates nothing. */
export function renderPlan(
  mobile: boolean,
  quality: QualityLevel,
  ultra: boolean,
  parts: Readonly<UltraParts>,
  out: RenderPlan = { path: 'direct', shadows: false, ao: false, tone: false },
): RenderPlan {
  const finishing = !mobile && quality === 'high'
  const on = finishing && ultra
  out.ao = on && parts.ao
  out.tone = on && parts.tone
  out.shadows = on && parts.shadows
  out.path = !finishing ? 'direct' : out.ao || out.tone ? 'ultra' : 'finish'
  return out
}

/** `?ultra=shadows,ao` as parts; `none` turns all three off. Null when the URL has no `ultra=`. */
export function parseUltraParts(value: string | null): UltraParts | null {
  if (value === null) return null
  const names = value.split(',')
  return { shadows: names.includes('shadows'), ao: names.includes('ao'), tone: names.includes('tone') }
}

export function formatUltraParts(parts: UltraParts): string {
  const on = ULTRA_PART_NAMES.filter((name) => parts[name])
  return on.length > 0 ? on.join(',') : 'none'
}

/** Linear light below which the tone curve is the identity, so the palette and the night keep their values. */
export const TONE_KNEE = 0.6

/**
 * Identity up to `TONE_KNEE`, then an exponential shoulder toward 1, so lit
 * snow rolls off instead of clipping. Not ACES or AgX: their toe halves the shade band.
 */
export function toneCurve(x: number): number {
  if (x <= TONE_KNEE) return x
  const room = 1 - TONE_KNEE
  return TONE_KNEE + room * (1 - Math.exp(-(x - TONE_KNEE) / room))
}

export interface ShaftLight {
  /** Height of the unit vector toward the sun: 0 on the horizon, 1 overhead. */
  sunY: number
  night: number
  /** The weather's sun factor, 1 clear to 0.12 storm. */
  sun: number
  /** How wet the ground is, 0 dry to 1 soaked, so 1 under a clearing sky means rain has just passed. */
  wet: number
}

/** Ultra's shafts over High's, since it has the frame time to spare. */
export const ULTRA_SHAFT_GAIN = 1.6

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1)
  return t * t * (3 - 2 * t)
}

/** Shafts need a low sun hiding behind ridges and clouds: dawn, golden hour, dusk, or just after rain. */
export function shaftStrength(path: RenderPath, light: Readonly<ShaftLight>): number {
  if (path === 'direct') return 0
  const risen = smoothstep(-0.03, 0.03, light.sunY)
  const low = 1 - smoothstep(0.24, 0.4, light.sunY)
  const afterRain = light.wet * (1 - smoothstep(0.5, 0.72, light.sunY))
  const sunlit = smoothstep(0.35, 0.85, light.sun)
  const s = Math.max(low, afterRain) * risen * sunlit * (1 - light.night)
  return path === 'ultra' ? s * ULTRA_SHAFT_GAIN : s
}
