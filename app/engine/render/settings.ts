/**
 * What the WebGPU render graph draws, as plain data. No three.js, so the
 * tier tables and the URL contract are checked in Node
 * (`npm run test:render`). A tier change disposes the render graph and
 * builds a new one from the new settings.
 */

export type Tier = 'high' | 'ultra'
export type AntiAliasing = 'none' | 'traa' | 'taau'
export type Backend = 'webgpu' | 'webgl2'
/** `auto` takes WebGPU or refuses to start; WebGL2 cannot draw the GPU-driven foliage, so it runs only when named. */
export type BackendChoice = 'auto' | 'webgl2'
/**
 * Paint stages a measuring run can leave out, to read each one's GPU cost by
 * difference: the glow, the structure tensor (the Kuwahara then paints
 * round), the Kuwahara (a plain read of its source instead), the half-size
 * paint's upsample (a bilinear read instead), the gouache grade, or the
 * whole paint with its source copy.
 */
export const PAINT_STAGES = ['glow', 'tensor', 'kuwahara', 'upsample', 'grade', 'paint'] as const
export type PaintStage = (typeof PAINT_STAGES)[number]
/** Scene passes a measuring run can leave out, read by difference as the paint stages are. */
export const SCENE_STAGES = ['atmosphere', 'clouds', 'lakeReflection'] as const
export type SceneStage = (typeof SCENE_STAGES)[number]

export interface TierSettings {
  tier: Tier
  /** The scene pass's share of the output size per axis. TAAU restores full size; otherwise the output is stretched. */
  sceneScale: number
  antiAliasing: AntiAliasing
  /** Cascaded sun shadows: cascade count, 0 for none. */
  shadowCascades: number
  shadowMapSize: number
  /** Metres from the eye the last cascade reaches. Past it the mountain shadow map shades alone. */
  shadowDistance: number
  /** Cascades past the first redraw on alternate frames, taking turns, so a frame draws at most two maps. */
  shadowStaggered: boolean
  ambientOcclusion: boolean
  /** AO buffer size as a share of the scene pass per axis. */
  aoScale: number
  /** CPU ms a frame all streaming jobs share once the first frame is drawn. */
  streamingMs: number
  /** Samples along each of the Kuwahara's 8 sectors, from the centre out, 5 across each: the paint's cost, about 40 reads a pixel per step. */
  paintSteps: number
  /** The Kuwahara at half size with an upsample that keeps depth edges, instead of at output size: the cheaper paint. */
  paintHalfSize: boolean
  /** Most device pixels per CSS pixel the output is drawn at; at the device's own ratio every output pixel is one screen pixel. */
  maxPixelRatio: number
  /** The volumetric clouds' buffer as a share of the output size per axis; a quarter of its pixels is marched each frame. */
  cloudScale: number
  /** Steps along each view ray through the cloud layer, and toward the sun from each step. */
  cloudSteps: number
  cloudLightSteps: number
  /** Texels on a side of the cloud shadow map, and steps through the layer for each. */
  cloudShadowSize: number
  cloudShadowSteps: number
  /** Taps per pixel of the god rays toward the sun, 0 for none. */
  godRayTaps: number
  /** Paint stages left out for a measuring run; absent in play. */
  paintOff?: readonly PaintStage[]
  /** Scene passes left out for a measuring run; absent in play. */
  sceneOff?: readonly SceneStage[]
}

export function paintLeftOut(settings: TierSettings, stage: PaintStage): boolean {
  return settings.paintOff?.includes(stage) ?? false
}

export function sceneLeftOut(settings: TierSettings, stage: SceneStage): boolean {
  return settings.sceneOff?.includes(stage) ?? false
}

export interface RenderSettings extends TierSettings {
  /** Not part of a tier: the backend is chosen once, when the renderer is made. */
  backend: BackendChoice
}

export const TIERS: Readonly<Record<Tier, Readonly<TierSettings>>> = {
  high: {
    tier: 'high',
    // Sharper than the realistic look's 0.67: the painting needs crisp edges, and the cheaper terrain and cloud shading pays for it.
    sceneScale: 0.8,
    antiAliasing: 'taau',
    shadowCascades: 3,
    shadowMapSize: 2048,
    shadowDistance: 3000,
    shadowStaggered: true,
    ambientOcclusion: true,
    aoScale: 0.5,
    streamingMs: 2.5,
    // Measured on the integrated GPU at 1080p: the output-size paint cost 21 ms; half size with 2 steps, 3.6 ms.
    paintSteps: 2,
    paintHalfSize: true,
    maxPixelRatio: 1,
    cloudScale: 0.25,
    cloudSteps: 28,
    cloudLightSteps: 3,
    cloudShadowSize: 256,
    cloudShadowSteps: 5,
    godRayTaps: 12,
  },
  ultra: {
    tier: 'ultra',
    sceneScale: 1,
    antiAliasing: 'traa',
    shadowCascades: 4,
    shadowMapSize: 2048,
    shadowDistance: 5000,
    shadowStaggered: false,
    ambientOcclusion: true,
    aoScale: 0.5,
    streamingMs: 6,
    paintSteps: 4,
    paintHalfSize: false,
    maxPixelRatio: 4,
    cloudScale: 0.5,
    cloudSteps: 64,
    cloudLightSteps: 5,
    cloudShadowSize: 512,
    cloudShadowSteps: 8,
    godRayTaps: 24,
  },
}

/** Guardrails per tier; GPU ms per pass is the limit that decides. */
export interface TierLimits {
  /** Triangles in the scene pass. */
  sceneTriangles: number
  /** Draw calls in the scene pass. */
  drawCalls: number
  /** Triangles drawn into all shadow cascades together. */
  shadowTriangles: number
}

/** High is tuned for integrated GPUs; Ultra targets mid-range discrete GPUs (RTX 3060 class). */
export const TIER_LIMITS: Readonly<Record<Tier, Readonly<TierLimits>>> = {
  high: { sceneTriangles: 3_000_000, drawCalls: 300, shadowTriangles: 1_500_000 },
  ultra: { sceneTriangles: 12_000_000, drawCalls: 1000, shadowTriangles: 5_000_000 },
}

const SCALE_MIN = 0.5
const SCALE_MAX = 1

/** Single values the URL sets on top of whichever tier is drawn. */
export type RenderOverrides = Partial<Pick<TierSettings, 'antiAliasing' | 'sceneScale' | 'shadowCascades' | 'ambientOcclusion' | 'paintSteps' | 'paintHalfSize' | 'paintOff' | 'sceneOff'>>

/** `aa`, `scale`, `shadows` (cascade count), `ao`, `paint` (sector steps, 1 to 6), `paintHalf` (0 or 1) `paintOff` (comma-separated `PAINT_STAGES`) and `sceneOff` (comma-separated `SCENE_STAGES`). Unknown or out of range values are left out. */
export function readRenderOverrides(search: string): RenderOverrides {
  const params = new URLSearchParams(search)
  const overrides: RenderOverrides = {}
  const aa = params.get('aa')
  if (aa === 'none' || aa === 'traa' || aa === 'taau') overrides.antiAliasing = aa
  const scale = Number.parseFloat(params.get('scale') ?? '')
  if (Number.isFinite(scale) && scale >= SCALE_MIN && scale <= SCALE_MAX) overrides.sceneScale = scale
  const cascades = Number.parseInt(params.get('shadows') ?? '', 10)
  if (Number.isInteger(cascades) && cascades >= 0 && cascades <= 4) overrides.shadowCascades = cascades
  if (params.get('ao') === '0') overrides.ambientOcclusion = false
  if (params.get('ao') === '1') overrides.ambientOcclusion = true
  const steps = Number.parseInt(params.get('paint') ?? '', 10)
  if (Number.isInteger(steps) && steps >= 1 && steps <= 6) overrides.paintSteps = steps
  if (params.get('paintHalf') === '0') overrides.paintHalfSize = false
  if (params.get('paintHalf') === '1') overrides.paintHalfSize = true
  const off = (params.get('paintOff') ?? '').split(',').filter((stage): stage is PaintStage => (PAINT_STAGES as readonly string[]).includes(stage))
  if (off.length > 0) overrides.paintOff = off
  const sceneOff = (params.get('sceneOff') ?? '').split(',').filter((stage): stage is SceneStage => (SCENE_STAGES as readonly string[]).includes(stage))
  if (sceneOff.length > 0) overrides.sceneOff = sceneOff
  return overrides
}

/**
 * `?tier=high|ultra` picks the table, `backend=webgl` picks the WebGL2 path,
 * and `readRenderOverrides` changes single values.
 */
export function readRenderSettings(search: string): RenderSettings {
  const params = new URLSearchParams(search)
  const tier: Tier = params.get('tier') === 'ultra' ? 'ultra' : 'high'
  return settingsForTier(tier, params.get('backend') === 'webgl' ? 'webgl2' : 'auto', readRenderOverrides(search))
}

/** The HUD's quality choice to a tier: `ultra` is the Ultra tier, every other level and `auto` draw High. */
export function tierForQuality(level: 'low' | 'medium' | 'high' | 'auto' | 'ultra'): Tier {
  switch (level) {
    case 'ultra':
      return 'ultra'
    case 'low':
    case 'medium':
    case 'high':
    case 'auto':
      return 'high'
  }
}

/** The tier's table with the backend and `overrides` applied. */
export function settingsForTier(tier: Tier, backend: BackendChoice, overrides: RenderOverrides = {}): RenderSettings {
  const settings: RenderSettings = { ...TIERS[tier], ...overrides, backend }
  // TRAA copies the scene depth at output size, so a scaled scene pass needs TAAU.
  if (settings.antiAliasing === 'traa' && settings.sceneScale < 1) settings.antiAliasing = 'taau'
  return settings
}

export interface DrawingSize {
  width: number
  height: number
}

/**
 * The drawing buffer size for a canvas of `width` by `height` pixels: the
 * smallest size at least that large where the scene pass (floored to
 * `sceneScale`, as three.js sizes it) splits into whole AO pixels. GTAO
 * gathers depth in 2 by 2 blocks and assumes exactly two scene pixels per AO
 * pixel; any other ratio shifts the block partway across the screen, which
 * shows as a grid of dots or as darker quarters of the screen. The canvas
 * may overhang its box by up to 3 pixels on the right and bottom edges.
 */
export function alignedDrawingSize(width: number, height: number, sceneScale: number, aoScale: number): DrawingSize {
  const step = Math.max(1, Math.round(1 / aoScale))
  const align = (size: number): number => {
    let drawn = Math.max(step, Math.ceil(size))
    while (Math.floor(drawn * sceneScale) % step !== 0) drawn++
    return drawn
  }
  return { width: align(width), height: align(height) }
}

/** The canvas's box: CSS pixels, the device's pixel ratio, and the box in device pixels as the browser reports it (0 when it does not). */
export interface CanvasBox {
  width: number
  height: number
  pixelRatio: number
  deviceWidth: number
  deviceHeight: number
}

export interface CanvasSize extends DrawingSize {
  /** CSS pixels the canvas takes, so each drawn pixel covers `1 / ratio` CSS pixels exactly. */
  cssWidth: number
  cssHeight: number
  ratio: number
}

/**
 * The drawing buffer and CSS size of the canvas: at the device's pixel
 * ratio when the tier allows it, from the box's exact device pixels, so
 * each drawn pixel is one screen pixel; else at the tier's lower ratio,
 * which the browser scales up. Then aligned as `alignedDrawingSize` says.
 */
export function canvasSize(box: CanvasBox, maxPixelRatio: number, sceneScale: number, aoScale: number): CanvasSize {
  const device = box.pixelRatio > 0 ? box.pixelRatio : 1
  const ratio = Math.min(device, maxPixelRatio)
  // Some browsers, and emulated ratios, report CSS pixels as device pixels; a size that disagrees with the ratio is not trusted.
  const agrees = Math.abs(box.deviceWidth - box.width * device) <= 2 && Math.abs(box.deviceHeight - box.height * device) <= 2
  const exact = ratio === device && box.deviceWidth > 0 && box.deviceHeight > 0 && agrees
  const drawn = alignedDrawingSize(exact ? box.deviceWidth : Math.round(box.width * ratio), exact ? box.deviceHeight : Math.round(box.height * ratio), sceneScale, aoScale)
  return { ...drawn, cssWidth: drawn.width / ratio, cssHeight: drawn.height / ratio, ratio }
}

/** AO buffer size in pixels as GTAO computes it: its resolution scale times the drawing buffer, rounded. */
export function aoBufferSize(drawn: DrawingSize, sceneScale: number, aoScale: number): DrawingSize {
  return { width: Math.round(drawn.width * sceneScale * aoScale), height: Math.round(drawn.height * sceneScale * aoScale) }
}
