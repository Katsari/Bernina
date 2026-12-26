// The live preview and the capture use the same numbers, so the file holds what the
// player sees. A frame covers the edges of the shot rather than shrinking it.
import { css, posterInks, type Rgb } from './palette'
import { isItalian } from './places'

export const PHOTO_FRAMES = ['none', 'white', 'postcard', 'poster'] as const
export type PhotoFrame = (typeof PHOTO_FRAMES)[number]

export const PHOTO_FILTERS = ['none', 'warm', 'cool', 'mono', 'faded', 'poster'] as const
export type PhotoFilter = (typeof PHOTO_FILTERS)[number]

export const FRAME_LABELS: Record<PhotoFrame, string> = {
  none: 'None',
  white: 'Border',
  postcard: 'Postcard',
  poster: 'Poster',
}

export const FILTER_LABELS: Record<PhotoFilter, string> = {
  none: 'None',
  warm: 'Warm',
  cool: 'Alpine',
  mono: 'B&W',
  faded: 'Faded',
  poster: '1920s',
}

export interface PhotoLook {
  frame: PhotoFrame
  filter: PhotoFilter
  intensity: number
  title: string
  place: string
  /** Darkest first; empty until measured. */
  palette: readonly Rgb[]
}

export const DEFAULT_INTENSITY = 1

/** Named here because the Node side compiles without the DOM types. */
export interface Paint2D {
  fillStyle: unknown
  strokeStyle: unknown
  lineWidth: number
  font: string
  textAlign: 'left' | 'right' | 'center' | 'start' | 'end'
  textBaseline: 'alphabetic' | 'middle' | 'top' | 'bottom' | 'hanging' | 'ideographic'
  shadowColor: string
  shadowBlur: number
  shadowOffsetY: number
  globalAlpha: number
  save(): void
  translate(x: number, y: number): void
  rotate(angle: number): void
  restore(): void
  beginPath(): void
  closePath(): void
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  rect(x: number, y: number, w: number, h: number): void
  arc(x: number, y: number, r: number, start: number, end: number, anticlockwise?: boolean): void
  fill(rule?: 'nonzero' | 'evenodd'): void
  stroke(): void
  fillRect(x: number, y: number, w: number, h: number): void
  strokeRect(x: number, y: number, w: number, h: number): void
  fillText(text: string, x: number, y: number): void
  measureText(text: string): { width: number }
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): { addColorStop(offset: number, colour: string): void }
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray }
  putImageData(image: never, x: number, y: number): void
}

/** A colour matrix in `feColorMatrix` layout: four rows of r, g, b, a, offset, channels 0 to 1. */
export type ColourMatrix = readonly number[]

/** Rec. 709 luma weights, the ones `feColorMatrix type="saturate"` uses. */
const LR = 0.2126
const LG = 0.7152
const LB = 0.0722

/** 3 by 4 affine colour maps, row-major, composed right to left. */
type Affine = number[]

const IDENTITY: Affine = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]

function saturate(s: number): Affine {
  return [
    LR + (1 - LR) * s, LG - LG * s, LB - LB * s, 0,
    LR - LR * s, LG + (1 - LG) * s, LB - LB * s, 0,
    LR - LR * s, LG - LG * s, LB + (1 - LB) * s, 0,
  ]
}

function contrast(c: number, lift = 0): Affine {
  const o = (1 - c) * 0.5
  return [c, 0, 0, o + lift, 0, c, 0, o + lift, 0, 0, c, o + lift]
}

function tint(r: number, g: number, b: number, or = 0, og = 0, ob = 0): Affine {
  return [r, 0, 0, or, 0, g, 0, og, 0, 0, b, ob]
}

/** `a` after `b`. */
function then(a: Affine, b: Affine): Affine {
  const out: Affine = new Array(12).fill(0)
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 4; col++) {
      let v = col === 3 ? a[row * 4 + 3]! : 0
      for (let k = 0; k < 3; k++) v += a[row * 4 + k]! * b[k * 4 + col]!
      out[row * 4 + col] = v
    }
  }
  return out
}

function chain(...maps: Affine[]): ColourMatrix {
  // Applied in the order listed.
  const m = maps.reduce((acc, map) => then(map, acc), IDENTITY)
  return [m[0]!, m[1]!, m[2]!, 0, m[3]!, m[4]!, m[5]!, m[6]!, 0, m[7]!, m[8]!, m[9]!, m[10]!, 0, m[11]!, 0, 0, 0, 1, 0]
}

/** The 1920s entry only hints at the poster filter in the preview. */
export const FILTER_MATRIX: Record<PhotoFilter, ColourMatrix> = {
  none: chain(IDENTITY),
  warm: chain(saturate(1.06), contrast(1.03, 0.006), tint(1.05, 1.0, 0.9, 0.012, 0.006, 0)),
  cool: chain(saturate(0.92), contrast(1.1), tint(0.9, 0.99, 1.1, 0, 0.005, 0.03)),
  mono: chain(saturate(0), contrast(1.16, -0.01)),
  faded: chain(saturate(0.72), contrast(0.88, 0.025), tint(1.04, 0.985, 0.88, 0.03, 0.02, 0.005)),
  poster: chain(saturate(1.18), contrast(1.1), tint(1.03, 1.0, 0.92, 0.015, 0.01, 0)),
}

/** Darkening at the corners, 0 to 1, as the alpha of black at the farthest corner. */
export const FILTER_VIGNETTE: Record<PhotoFilter, number> = {
  none: 0,
  warm: 0.2,
  cool: 0.18,
  mono: 0.34,
  faded: 0.26,
  poster: 0,
}

export const VIGNETTE_START = 0.55

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

export function filterMatrix(filter: PhotoFilter, intensity: number): ColourMatrix {
  const t = clamp01(intensity)
  const none = FILTER_MATRIX.none
  return FILTER_MATRIX[filter].map((v, i) => none[i]! + (v - none[i]!) * t)
}

/** Column-major 4 by 4, as `Matrix4.fromArray` reads it: rgb and a constant 1 in, the offset in the last column. */
export function matrixColumns(m: ColourMatrix): number[] {
  return [m[0]!, m[5]!, m[10]!, 0, m[1]!, m[6]!, m[11]!, 0, m[2]!, m[7]!, m[12]!, 0, m[4]!, m[9]!, m[14]!, 1]
}

/** The map that undoes `m`, or null when `m` flattens colour, as full black and white does. */
export function invertMatrix(m: ColourMatrix): ColourMatrix | null {
  const [a, b, c] = [m[0]!, m[1]!, m[2]!]
  const [d, e, f] = [m[5]!, m[6]!, m[7]!]
  const [g, h, k] = [m[10]!, m[11]!, m[12]!]
  const det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g)
  if (Math.abs(det) < 1e-6) return null
  const inv = [
    (e * k - f * h) / det, (c * h - b * k) / det, (b * f - c * e) / det,
    (f * g - d * k) / det, (a * k - c * g) / det, (c * d - a * f) / det,
    (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ]
  const o = [m[4]!, m[9]!, m[14]!]
  const off = [0, 1, 2].map((r) => -(inv[r * 3]! * o[0]! + inv[r * 3 + 1]! * o[1]! + inv[r * 3 + 2]! * o[2]!))
  return [inv[0]!, inv[1]!, inv[2]!, 0, off[0]!, inv[3]!, inv[4]!, inv[5]!, 0, off[1]!, inv[6]!, inv[7]!, inv[8]!, 0, off[2]!, 0, 0, 0, 1, 0]
}

export function vignetteCss(filter: PhotoFilter, intensity: number): string {
  const a = FILTER_VIGNETTE[filter] * clamp01(intensity)
  if (a === 0) return 'none'
  return `radial-gradient(circle farthest-corner at 50% 50%, rgba(0, 0, 0, 0) ${VIGNETTE_START * 100}%, rgba(0, 0, 0, ${a.toFixed(3)}) 100%)`
}

/** Alpha is left alone: a photo is opaque. */
export function applyMatrix(data: Uint8ClampedArray, matrix: ColourMatrix): void {
  const m = matrix
  const o0 = m[4]! * 255
  const o1 = m[9]! * 255
  const o2 = m[14]! * 255
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!
    const g = data[i + 1]!
    const b = data[i + 2]!
    // Uint8ClampedArray rounds and clamps on write.
    data[i] = m[0]! * r + m[1]! * g + m[2]! * b + o0
    data[i + 1] = m[5]! * r + m[6]! * g + m[7]! * b + o1
    data[i + 2] = m[10]! * r + m[11]! * g + m[12]! * b + o2
  }
}

export function drawVignette(ctx: Paint2D, w: number, h: number, filter: PhotoFilter, intensity: number): void {
  const a = FILTER_VIGNETTE[filter] * clamp01(intensity)
  if (a === 0) return
  const r = Math.hypot(w, h) / 2
  const gradient = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, r)
  gradient.addColorStop(VIGNETTE_START, 'rgba(0, 0, 0, 0)')
  gradient.addColorStop(1, `rgba(0, 0, 0, ${a.toFixed(3)})`)
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, w, h)
}

const RED = '#c8102e'
const WHITE_PAPER = '#fbfaf6'
const CREAM = '#f1e8d4'
const POSTCARD_INK = '#4a3b2a'
const POSTMARK = 'rgba(58, 52, 70, 0.55)'
const SERIF = "'Fraunces', Georgia, 'Times New Roman', serif"
const SANS = "'Source Sans 3', 'Source Sans Pro', 'Segoe UI', system-ui, sans-serif"
/** Loaded by the HUD from `public/fonts`; the fallbacks are condensed faces most systems have. */
export const POSTER_FONT_FAMILY = 'Bernina Poster'
const POSTER_FONT = `'${POSTER_FONT_FAMILY}', 'Oswald', 'League Gothic', 'Arial Narrow', sans-serif`
const POSTER_MARGIN = 0.035
const POSTER_BAND = 0.2

export interface PhotoBox { x: number; y: number; width: number; height: number }

function stampRect(w: number, h: number): PhotoBox {
  const s = Math.min(w, h)
  const b = Math.round(s * 0.035)
  return { x: w - b - s * 0.035 - s * 0.13, y: b + s * 0.035, width: s * 0.13, height: s * 0.16 }
}

/** The HUD test keeps the photo mode buttons out of it. */
export function stampBox(w: number, h: number): PhotoBox {
  const s = Math.min(w, h)
  const r = stampRect(w, h)
  // The postmark's wavy lines reach 3.02 ring radii left of its centre; see `stamp`.
  const left = r.x - r.width * 0.05 - r.width * 0.36 * 3.02 - s * 0.003
  const pad = s * 0.01
  return { x: left, y: r.y - pad, width: r.x + r.width + pad - left, height: r.height + 2 * pad }
}

export function frameOpening(frame: PhotoFrame, w: number, h: number): PhotoBox {
  const s = Math.min(w, h)
  let left = 0
  let top = 0
  let bottom = 0
  if (frame === 'white') left = top = bottom = Math.round(s * 0.04)
  else if (frame === 'postcard') {
    left = top = Math.round(s * 0.035)
    bottom = Math.round(s * 0.085)
  } else if (frame === 'poster') {
    left = top = Math.round(s * POSTER_MARGIN)
    bottom = Math.round(s * POSTER_BAND)
  }
  return { x: left, y: top, width: w - 2 * left, height: h - top - bottom }
}

/** Sizes follow the shorter side, so a phone held upright gets the same proportions. */
export function drawFrame(ctx: Paint2D, w: number, h: number, look: PhotoLook): void {
  if (look.frame === 'none') return
  const s = Math.min(w, h)
  ctx.save()
  if (look.frame === 'white') whiteFrame(ctx, w, h, s)
  else if (look.frame === 'postcard') postcardFrame(ctx, w, h, s, look)
  else posterFrame(ctx, w, h, s, look)
  ctx.restore()
}

function border(ctx: Paint2D, w: number, h: number, left: number, top: number, right: number, bottom: number, colour: string): void {
  ctx.fillStyle = colour
  ctx.beginPath()
  ctx.rect(0, 0, w, h)
  ctx.rect(left, top, w - left - right, h - top - bottom)
  ctx.fill('evenodd')
}

function whiteFrame(ctx: Paint2D, w: number, h: number, s: number): void {
  const b = Math.round(s * 0.04)
  border(ctx, w, h, b, b, b, b, WHITE_PAPER)
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.14)'
  ctx.lineWidth = Math.max(1, s * 0.0015)
  ctx.strokeRect(b, b, w - 2 * b, h - 2 * b)
}

function postcardFrame(ctx: Paint2D, w: number, h: number, s: number, look: PhotoLook): void {
  const b = Math.round(s * 0.035)
  const foot = Math.round(s * 0.085)
  border(ctx, w, h, b, b, b, foot, CREAM)
  ctx.strokeStyle = 'rgba(74, 59, 42, 0.35)'
  ctx.lineWidth = Math.max(1, s * 0.0015)
  ctx.strokeRect(b, b, w - 2 * b, h - b - foot)

  const size = foot * 0.42
  const baseline = h - foot * 0.36
  ctx.fillStyle = POSTCARD_INK
  ctx.textBaseline = 'alphabetic'
  ctx.font = `600 ${size.toFixed(1)}px ${SERIF}`
  ctx.fillText(frameName(look), b, baseline)
  ctx.font = `600 ${(size * 0.5).toFixed(1)}px ${SANS}`
  ctx.textAlign = 'right'
  ctx.fillStyle = 'rgba(74, 59, 42, 0.7)'
  ctx.fillText('POSTCARD', w - b, baseline)
  ctx.textAlign = 'left'

  const r = stampRect(w, h)
  stamp(ctx, r.x, r.y, r.width, r.height, s, look.title)
}

function stamp(ctx: Paint2D, x: number, y: number, sw: number, sh: number, s: number, title: string): void {
  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.25)'
  ctx.shadowBlur = s * 0.006
  ctx.shadowOffsetY = s * 0.002
  ctx.fillStyle = WHITE_PAPER
  perforated(ctx, x, y, sw, sh, sw / 30)
  ctx.restore()
  const inset = sw * 0.1
  const ix = x + inset
  const iy = y + inset
  const iw = sw - 2 * inset
  const ih = sh - 2 * inset
  ctx.fillStyle = RED
  ctx.fillRect(ix, iy, iw, ih)
  ctx.fillStyle = WHITE_PAPER
  ctx.beginPath()
  ctx.moveTo(ix + iw * 0.08, iy + ih * 0.7)
  ctx.lineTo(ix + iw * 0.42, iy + ih * 0.3)
  ctx.lineTo(ix + iw * 0.58, iy + ih * 0.47)
  ctx.lineTo(ix + iw * 0.7, iy + ih * 0.38)
  ctx.lineTo(ix + iw * 0.92, iy + ih * 0.7)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = RED
  ctx.beginPath()
  ctx.moveTo(ix + iw * 0.28, iy + ih * 0.7)
  ctx.lineTo(ix + iw * 0.42, iy + ih * 0.5)
  ctx.lineTo(ix + iw * 0.5, iy + ih * 0.6)
  ctx.lineTo(ix + iw * 0.62, iy + ih * 0.52)
  ctx.lineTo(ix + iw * 0.74, iy + ih * 0.7)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = WHITE_PAPER
  dot(ctx, ix + iw * 0.76, iy + ih * 0.2, iw * 0.08)
  ctx.font = `700 ${(ih * 0.13).toFixed(1)}px ${SANS}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.fillText(title.toUpperCase(), ix + iw / 2, iy + ih * 0.9)
  ctx.textAlign = 'left'

  const cx = x - sw * 0.05
  const cy = y + sh * 0.62
  const r = sw * 0.36
  ctx.strokeStyle = POSTMARK
  ctx.lineWidth = Math.max(1, s * 0.0022)
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(cx, cy, r * 0.72, 0, Math.PI * 2)
  ctx.stroke()
  for (let k = -1; k <= 1; k++) {
    ctx.beginPath()
    const ly = cy + k * r * 0.28
    for (let t = 0; t <= 24; t++) {
      const lx = cx - r * 1.1 - t * r * 0.08
      const wy = ly + Math.sin(t * 0.9) * r * 0.06
      if (t === 0) ctx.moveTo(lx, wy)
      else ctx.lineTo(lx, wy)
    }
    ctx.stroke()
  }
}

/** The bites are part of the path, so the picture shows through them. */
function perforated(ctx: Paint2D, x: number, y: number, w: number, h: number, r: number): void {
  const corners = [x, y, x + w, y, x + w, y + h, x, y + h]
  ctx.beginPath()
  ctx.moveTo(x, y)
  for (let e = 0; e < 4; e++) {
    const ax = corners[e * 2]!
    const ay = corners[e * 2 + 1]!
    const bx = corners[((e + 1) % 4) * 2]!
    const by = corners[((e + 1) % 4) * 2 + 1]!
    const length = Math.hypot(bx - ax, by - ay)
    const holes = Math.max(2, Math.round(length / (r * 3.2)))
    const angle = (e * Math.PI) / 2
    for (let k = 0; k < holes; k++) {
      const f = (k + 0.5) / holes
      // Anticlockwise from behind to ahead passes through the inward side.
      ctx.arc(ax + (bx - ax) * f, ay + (by - ay) * f, r, angle + Math.PI, angle, true)
    }
    ctx.lineTo(bx, by)
  }
  ctx.closePath()
  ctx.fill()
}

function dot(ctx: Paint2D, x: number, y: number, r: number): void {
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fill()
}

/** Repeatable, so the lettering wobbles the same way in preview and file. */
function wobble(i: number, salt: number): number {
  const v = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453
  return (v - Math.floor(v)) * 2 - 1
}

function letters(ctx: Paint2D, text: string, x: number, y: number, spacing: number, size: number, salt: number): number {
  let at = x
  let i = 0
  for (const letter of text) {
    const width = ctx.measureText(letter).width
    ctx.save()
    ctx.translate(at + width / 2, y + wobble(i, salt) * size * 0.012)
    ctx.rotate(wobble(i, salt + 1) * 0.008)
    ctx.fillText(letter, -width / 2, 0)
    ctx.restore()
    at += width + spacing
    i++
  }
  return at - spacing
}

function spaced(ctx: Paint2D, text: string, spacing: number): number {
  let width = 0
  for (const letter of text) width += ctx.measureText(letter).width
  return width + spacing * Math.max(0, [...text].length - 1)
}

/** The name a frame prints: the place, or the title where no place is near. */
function frameName(look: PhotoLook): string {
  return look.place || look.title
}

/** A Rhaetian Railway poster of the 1910s. */
function posterFrame(ctx: Paint2D, w: number, h: number, s: number, look: PhotoLook): void {
  const inks = posterInks(look.palette)
  const m = Math.round(s * POSTER_MARGIN)
  const band = Math.round(s * POSTER_BAND)
  border(ctx, w, h, m, m, m, band, css(inks.paper))
  ctx.strokeStyle = css(inks.title)
  ctx.lineWidth = Math.max(1, s * 0.004)
  ctx.strokeRect(m, m, w - 2 * m, h - m - band)

  const inner = w - 2 * m
  const top = h - band
  const title = frameName(look).toUpperCase()
  let size = band * 0.58
  ctx.font = `700 ${size.toFixed(1)}px ${POSTER_FONT}`
  const natural = spaced(ctx, title, size * 0.08)
  if (natural > inner) {
    size *= inner / natural
    ctx.font = `700 ${size.toFixed(1)}px ${POSTER_FONT}`
  }
  const spacing = size * 0.08
  const x = m + Math.max(0, (inner - spaced(ctx, title, spacing)) / 2)
  // Oswald's capitals are about 0.8 of the size tall.
  const titleBase = top + band * 0.1 + size * 0.8
  ctx.fillStyle = css(inks.title)
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  letters(ctx, title, x, titleBase, spacing, size, 1)

  const small = band * 0.2
  const secondBase = Math.min(h - m * 0.6, titleBase + band * 0.1 + small * 0.8)
  const second = isItalian(look.place) ? 'VALTELLINA - ITALIA' : 'GRAUBÜNDEN - SCHWEIZ'
  ctx.font = `700 ${small.toFixed(1)}px ${POSTER_FONT}`
  ctx.fillStyle = css(inks.second)
  const secondSpacing = small * 0.12
  letters(ctx, second, m + Math.max(0, (inner - spaced(ctx, second, secondSpacing)) / 2), secondBase, secondSpacing, small, 2)
}
