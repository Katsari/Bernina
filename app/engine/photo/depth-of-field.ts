/**
 * Photo mode's lens for the depth of field, as plain numbers: no three.js,
 * so the HUD and the tests read the same rules.
 */

/** A 35 mm camera's frame is 24 mm high, in metres. */
const FRAME_HEIGHT = 0.024
/**
 * The blur is this many times a 35 mm camera's, so it reads at landscape
 * distances, where a real lens of this field of view barely blurs.
 */
const DOF_GAIN = 2.5
/** Largest blur diameter, as a share of the frame height. */
export const DOF_MAX = 0.03

/** Full stops, widest first. */
export const APERTURES = [1.4, 2, 2.8, 4, 5.6, 8, 11, 16, 22] as const
export const DEFAULT_APERTURE = 2.8

/** The focus slider's range in metres; past the far end it focuses at infinity. */
export const FOCUS_NEAR = 1
export const FOCUS_FAR = 3000
/** Steps of the focus slider; the last is infinity. */
export const FOCUS_STEPS = 100

export function clampAperture(f: number): number {
  return Math.min(Math.max(f, APERTURES[0]), APERTURES[APERTURES.length - 1]!)
}

/** Focal length in metres of a lens with this vertical field of view, in degrees, on a 35 mm frame. */
export function focalLength(fovDegrees: number): number {
  return FRAME_HEIGHT / 2 / Math.tan((fovDegrees * Math.PI) / 360)
}

/**
 * Blur diameter as a share of the frame height, per unit of
 * |1 / focus - 1 / depth| in 1/m: the thin-lens circle of confusion
 * f² / N · |1/s - 1/z| (with s much larger than f), over the frame height.
 */
export function dofScale(fovDegrees: number, aperture: number): number {
  const f = focalLength(fovDegrees)
  return (DOF_GAIN * f * f) / (clampAperture(aperture) * FRAME_HEIGHT)
}

/** Slider step to metres: even steps on a log scale, the last step infinity. */
export function focusAtStep(step: number): number {
  if (step >= FOCUS_STEPS) return Infinity
  return FOCUS_NEAR * Math.pow(FOCUS_FAR / FOCUS_NEAR, Math.max(0, step) / (FOCUS_STEPS - 1))
}

export function stepOfFocus(metres: number): number {
  if (!Number.isFinite(metres) || metres > FOCUS_FAR) return FOCUS_STEPS
  return Math.round((Math.log(Math.max(metres, FOCUS_NEAR) / FOCUS_NEAR) / Math.log(FOCUS_FAR / FOCUS_NEAR)) * (FOCUS_STEPS - 1))
}

/** "0.8 m", "12 m", "1.2 km" or "∞". */
export function focusLabel(metres: number): string {
  if (!Number.isFinite(metres)) return '∞'
  if (metres < 10) return `${metres.toFixed(1)} m`
  if (metres < 1000) return `${Math.round(metres)} m`
  return `${(metres / 1000).toFixed(1)} km`
}

/** "f/2.8". */
export function apertureLabel(f: number): string {
  return `f/${f < 10 ? f.toFixed(1).replace(/\.0$/, '') : Math.round(f)}`
}
