// The hue picks a family of inks, smoothed so a family covers a whole shape; the
// brightness picks the ink within it, so a tree stays darker than the meadow.
import type { Rgb } from './palette'

export const SKY_DEPTH = 65535

// Shade is violet, light is ochre and cream, snow is the paper's white, as
// in Emil Cardinaux's Rhaetian Railway posters (1913 to 1925).
const NIGHT: Rgb = [40, 40, 72]
const VIOLET: Rgb = [88, 80, 124]
const LAVENDER: Rgb = [150, 146, 180]
const SNOW_SHADE: Rgb = [202, 210, 230]
const PAPER_WHITE: Rgb = [248, 240, 218]
const SPRUCE: Rgb = [30, 60, 52]
const PINE: Rgb = [52, 98, 62]
const SAP: Rgb = [106, 142, 66]
const MEADOW: Rgb = [176, 180, 88]
const RUST: Rgb = [134, 66, 46]
const ORANGE: Rgb = [206, 122, 60]
const OCHRE: Rgb = [226, 176, 98]
const DEEP_WATER: Rgb = [28, 74, 116]
const TEAL: Rgb = [34, 122, 144]
const TURQUOISE: Rgb = [78, 176, 180]
const PALE_TURQUOISE: Rgb = [164, 214, 212]

export const POSTER_INKS: readonly Rgb[] = [
  NIGHT, VIOLET, LAVENDER, SNOW_SHADE, PAPER_WHITE, SPRUCE, PINE, SAP, MEADOW, RUST, ORANGE, OCHRE, DEEP_WATER, TEAL, TURQUOISE, PALE_TURQUOISE,
]
export const SKY = POSTER_INKS.length
export const OUTLINE_INK = NIGHT

/** Inks of one hue, darkest first, with the brightness (0 to 1 within the family) where each next one starts. */
interface Family {
  inks: number[]
  steps: number[]
}

function family(inks: Rgb[], steps: number[]): Family {
  return { inks: inks.map((c) => POSTER_INKS.indexOf(c)), steps }
}

const GREY = 0
const GREEN = 1
const WARM = 2
const WATER = 3
const FAMILIES: readonly Family[] = [
  family([NIGHT, VIOLET, LAVENDER, SNOW_SHADE, PAPER_WHITE], [0.2, 0.42, 0.66, 0.84]),
  family([SPRUCE, PINE, SAP, MEADOW], [0.26, 0.5, 0.74]),
  family([RUST, ORANGE, OCHRE, PAPER_WHITE], [0.3, 0.58, 0.86]),
  family([DEEP_WATER, TEAL, TURQUOISE, PALE_TURQUOISE], [0.25, 0.55, 0.82]),
]

/** Below this chroma (0 to 255) a colour counts as grey: rock in shade, snow, haze. */
const GREY_CHROMA = 20
const WATER_CHROMA = 30
/** A family's brightness is stretched over at least this many luma steps, so a flat patch is not spread over every ink. */
const MIN_FAMILY_SPAN = 80

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function hueOf(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  if (d === 0) return 0
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  h *= 60
  return h < 0 ? h + 360 : h
}

/** Blue and violet land is shade, so it takes the greys. */
export function familyOf(r: number, g: number, b: number, waterByHue: boolean): number {
  const chroma = Math.max(r, g, b) - Math.min(r, g, b)
  if (chroma < GREY_CHROMA) return GREY
  const h = hueOf(r, g, b)
  if (waterByHue && h >= 150 && h < 210 && chroma >= WATER_CHROMA) return WATER
  if (h >= 40 && h < 190) return GREEN
  if (h >= 190 && h < 330) return GREY
  return WARM
}

export function inkFor(f: number, light: number): number {
  const fam = FAMILIES[f]!
  let k = 0
  while (k < fam.steps.length && light >= fam.steps[k]!) k++
  return fam.inks[k]!
}

function maxDiff(a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): number {
  return Math.max(Math.abs(a[i]! - b[j]!), Math.abs(a[i + 1]! - b[j + 1]!), Math.abs(a[i + 2]! - b[j + 2]!))
}

/** The sky may change this much between neighbouring pixels (0 to 255, per channel). */
const SKY_STEP = 5
const SKY_SEED = 24
const SKY_DRIFT = 26

/** A ridge is a hard step, and a hazy far ridge still differs from the row's mean sky, so neither is taken. */
export function skyMask(src: ArrayLike<number>, w: number, h: number, open?: Uint8Array): Uint8Array {
  const mask = new Uint8Array(w * h)
  const median = [0, 0, 0]
  for (let c = 0; c < 3; c++) {
    const row = Array.from({ length: w }, (_, x) => src[x * 4 + c]!).sort((a, b) => a - b)
    median[c] = row[w >> 1]!
  }
  const [mr, mg, mb] = median as [number, number, number]
  const mChroma = Math.max(mr, mg, mb) - Math.min(mr, mg, mb)
  const mHue = hueOf(mr, mg, mb)
  const mLuma = luma(mr, mg, mb)
  const skyLike = mLuma >= 110 && (mLuma >= 170 || mChroma < 40 || (mHue >= 180 && mHue < 330))
  if (!skyLike) return mask

  const reference = median.slice()
  for (let y = 0; y < h; y++) {
    const row = y * w
    const near = (p: number) => (!open || open[p] === 1) && maxDiff(src, p * 4, reference, 0) <= (y === 0 ? SKY_SEED : SKY_DRIFT)
    for (let x = 0; x < w; x++) {
      const p = row + x
      if (near(p) && (y === 0 || (mask[p - w] && maxDiff(src, p * 4, src, (p - w) * 4) <= SKY_STEP))) mask[p] = 1
    }
    // Spread along the row both ways, under overhangs of cloud or rock.
    for (let x = 1; x < w; x++) {
      const p = row + x
      if (!mask[p] && mask[p - 1] && near(p) && maxDiff(src, p * 4, src, (p - 1) * 4) <= SKY_STEP) mask[p] = 1
    }
    for (let x = w - 2; x >= 0; x--) {
      const p = row + x
      if (!mask[p] && mask[p + 1] && near(p) && maxDiff(src, p * 4, src, (p + 1) * 4) <= SKY_STEP) mask[p] = 1
    }
    let r = 0
    let g = 0
    let b = 0
    let n = 0
    for (let x = 0; x < w; x++) {
      const p = row + x
      if (!mask[p]) continue
      r += src[p * 4]!
      g += src[p * 4 + 1]!
      b += src[p * 4 + 2]!
      n++
    }
    if (n === 0) break
    reference[0] = r / n
    reference[1] = g / n
    reference[2] = b / n
  }
  return mask
}

function rowMeans(src: ArrayLike<number>, mask: Uint8Array, w: number, h: number): { rgb: Float64Array; count: Float64Array } {
  const rgb = new Float64Array(h * 3)
  const count = new Float64Array(h)
  for (let y = 0; y < h; y++) {
    let r = 0
    let g = 0
    let b = 0
    let n = 0
    for (let x = 0; x < w; x++) {
      const p = y * w + x
      if (!mask[p]) continue
      r += src[p * 4]!
      g += src[p * 4 + 1]!
      b += src[p * 4 + 2]!
      n++
    }
    count[y] = n
    if (n > 0) rgb.set([r / n, g / n, b / n], y * 3)
  }
  return { rgb, count }
}

/** Rows are weighted by pixel count, so a wide stretch of sky outweighs a sliver between peaks. */
export function skyGradient(src: ArrayLike<number>, mask: Uint8Array, w: number, h: number): Float64Array {
  const { rgb, count } = rowMeans(src, mask, w, h)
  const sigma = Math.max(3, h * 0.05)
  const reach = Math.ceil(sigma * 3)
  const out = new Float64Array(h * 3)
  const weight = new Float64Array(h)
  for (let y = 0; y < h; y++) {
    let r = 0
    let g = 0
    let b = 0
    let n = 0
    for (let k = Math.max(0, y - reach); k <= Math.min(h - 1, y + reach); k++) {
      if (count[k] === 0) continue
      const wk = count[k]! * Math.exp(-((k - y) ** 2) / (2 * sigma * sigma))
      r += rgb[k * 3]! * wk
      g += rgb[k * 3 + 1]! * wk
      b += rgb[k * 3 + 2]! * wk
      n += wk
    }
    weight[y] = n
    if (n > 0) out.set([r / n, g / n, b / n], y * 3)
  }
  // Rows beyond the blur's reach of any sky copy the nearest row that has one.
  let last = -1
  for (let y = 0; y < h; y++) {
    if (weight[y]! > 0) last = y
    else if (last >= 0) out.set(out.subarray(last * 3, last * 3 + 3), y * 3)
  }
  last = -1
  for (let y = h - 1; y >= 0; y--) {
    if (weight[y]! > 0) last = y
    else if (last >= 0) out.set(out.subarray(last * 3, last * 3 + 3), y * 3)
  }
  for (let y = 0; y < h; y++) {
    const l = luma(out[y * 3]!, out[y * 3 + 1]!, out[y * 3 + 2]!)
    for (let c = 0; c < 3; c++) out[y * 3 + c] = Math.max(0, Math.min(255, l + (out[y * 3 + c]! - l) * 1.3 + 6))
  }
  return out
}

/** Region `r` holds the pixels `order[start[r]]` to `order[start[r + 1] - 1]`. */
export function regions(labels: Uint8Array, w: number, h: number): { id: Int32Array; start: number[]; order: Int32Array } {
  const n = w * h
  const id = new Int32Array(n).fill(-1)
  const order = new Int32Array(n)
  const start: number[] = []
  let filled = 0
  for (let seed = 0; seed < n; seed++) {
    if (id[seed] !== -1) continue
    const r = start.length
    start.push(filled)
    const label = labels[seed]
    id[seed] = r
    order[filled++] = seed
    // `order` doubles as the queue: the region's pixels are appended as found.
    for (let q = start[r]!; q < filled; q++) {
      const p = order[q]!
      const x = p % w
      const next = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p + w < n ? p + w : -1]
      for (const t of next) {
        if (t >= 0 && id[t] === -1 && labels[t] === label) {
          id[t] = r
          order[filled++] = t
        }
      }
    }
  }
  start.push(filled)
  return { id, start, order }
}

export function mergeSmall(labels: Uint8Array, w: number, h: number, minArea: number): void {
  const n = w * h
  const votes = new Int32Array(256)
  for (let round = 0; round < 6; round++) {
    const { id, start, order } = regions(labels, w, h)
    let changed = false
    for (let r = 0; r + 1 < start.length; r++) {
      const from = start[r]!
      const to = start[r + 1]!
      if (to - from >= minArea) continue
      votes.fill(0)
      let best = -1
      for (let q = from; q < to; q++) {
        const p = order[q]!
        const x = p % w
        for (const t of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p + w < n ? p + w : -1]) {
          if (t < 0 || id[t] === r) continue
          const l = labels[t]!
          votes[l]!++
          if (best < 0 || votes[l]! > votes[best]!) best = l
        }
      }
      if (best < 0 || best === labels[order[from]!]) continue
      for (let q = from; q < to; q++) labels[order[q]!] = best
      changed = true
    }
    if (!changed) break
  }
}

/** Frays the stair steps off the edges. */
function majority(labels: Uint8Array, w: number, h: number): Uint8Array<ArrayBuffer> {
  const out = labels.slice()
  const votes = new Uint8Array(256)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let best = labels[y * w + x]!
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) votes[labels[(y + dy) * w + x + dx]!]!++
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const l = labels[(y + dy) * w + x + dx]!
          if (votes[l]! >= 5) best = l
        }
      }
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) votes[labels[(y + dy) * w + x + dx]!] = 0
      out[y * w + x] = best
    }
  }
  return out
}

export interface PosterMap {
  rgba: Uint8ClampedArray
  labels: Uint8Array
  inks: number
  sky: number
  water: number
}

function stretch(histogram: Float64Array, count: number): [number, number] {
  let lo = 0
  let hi = 255
  for (let v = 0, sum = 0; v < 256; v++) {
    sum += histogram[v]!
    if (sum <= count * 0.03) lo = v
    if (sum < count * 0.97) hi = v + 1
  }
  if (hi - lo < MIN_FAMILY_SPAN) {
    const mid = (lo + hi) / 2
    lo = Math.max(0, Math.min(255 - MIN_FAMILY_SPAN, mid - MIN_FAMILY_SPAN / 2))
    hi = lo + MIN_FAMILY_SPAN
  }
  return [lo, hi]
}

const DETAIL_GAIN = 2
const FLATTEN = 0.45

/** Evens out large light and shade and boosts local detail, as a painter lightens a slope in shadow. */
function localContrast(src: ArrayLike<number>, w: number, h: number, sky: Uint8Array): Uint8Array {
  const n = w * h
  const l = new Float64Array(n)
  // Summed-area tables of land brightness and land pixel count.
  const sum = new Float64Array((w + 1) * (h + 1))
  const count = new Float64Array((w + 1) * (h + 1))
  let total = 0
  let land = 0
  for (let y = 0; y < h; y++) {
    let rowSum = 0
    let rowCount = 0
    for (let x = 0; x < w; x++) {
      const p = y * w + x
      l[p] = luma(src[p * 4]!, src[p * 4 + 1]!, src[p * 4 + 2]!)
      if (!sky[p]) {
        rowSum += l[p]!
        rowCount++
        total += l[p]!
        land++
      }
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1]! + rowSum
      count[(y + 1) * (w + 1) + x + 1] = count[y * (w + 1) + x + 1]! + rowCount
    }
  }
  const mean = land > 0 ? total / land : 128
  const r = Math.max(4, Math.round(w * 0.025))
  const out = new Uint8Array(n)
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r)
    const y1 = Math.min(h, y + r + 1)
    for (let x = 0; x < w; x++) {
      const p = y * w + x
      if (sky[p]) continue
      const x0 = Math.max(0, x - r)
      const x1 = Math.min(w, x + r + 1)
      const at = (yy: number, xx: number) => yy * (w + 1) + xx
      const c = count[at(y1, x1)]! - count[at(y0, x1)]! - count[at(y1, x0)]! + count[at(y0, x0)]!
      const local = (sum[at(y1, x1)]! - sum[at(y0, x1)]! - sum[at(y1, x0)]! + sum[at(y0, x0)]!) / Math.max(1, c)
      const base = local + (mean - local) * FLATTEN
      out[p] = Math.max(0, Math.min(255, Math.round(base + (l[p]! - local) * DETAIL_GAIN)))
    }
  }
  return out
}

/** With `scene`, water always takes the water inks and only pixels where nothing was drawn can be sky. */
export function mapPoster(src: ArrayLike<number>, w: number, h: number, minArea: number, scene: ArrayLike<number> | null = null): PosterMap {
  const n = w * h
  let open: Uint8Array | undefined
  if (scene) {
    open = new Uint8Array(n)
    for (let p = 0; p < n; p++) open[p] = scene[p * 4 + 1]! * 256 + scene[p * 4 + 2]! === SKY_DEPTH ? 1 : 0
  }
  const sky = skyMask(src, w, h, open)
  const isWater = (p: number) => scene !== null && scene[p * 4]! > 127

  // Families first, smoothed, so each shape keeps one family and only its
  // brightness picks lighter and darker inks inside it.
  let families: Uint8Array<ArrayBuffer> = new Uint8Array(n)
  for (let p = 0; p < n; p++) {
    families[p] = sky[p] ? 255 : isWater(p) ? WATER : familyOf(src[p * 4]!, src[p * 4 + 1]!, src[p * 4 + 2]!, scene === null)
  }
  families = majority(majority(families, w, h), w, h)
  for (let p = 0; p < n; p++) {
    if (sky[p]) families[p] = 255
    else if (isWater(p)) families[p] = WATER
    else if (scene && families[p] === WATER) families[p] = GREY
  }

  const lumas = localContrast(src, w, h, sky)
  const histograms = FAMILIES.map(() => new Float64Array(256))
  const counts = new Float64Array(FAMILIES.length)
  for (let p = 0; p < n; p++) {
    const f = families[p]!
    if (f === 255) continue
    histograms[f]![lumas[p]!]!++
    counts[f]!++
  }
  const ranges = histograms.map((hist, f) => stretch(hist, counts[f]!))

  const inkAt = (p: number) => {
    const f = families[p]!
    if (f === 255) return SKY
    const [lo, hi] = ranges[f]!
    return inkFor(f, Math.max(0, Math.min(1, (lumas[p]! - lo) / (hi - lo))))
  }
  let labels: Uint8Array<ArrayBuffer> = new Uint8Array(n)
  for (let p = 0; p < n; p++) labels[p] = inkAt(p)
  labels = majority(labels, w, h)
  mergeSmall(labels, w, h, minArea)
  // Merging may carry a land ink onto the water or a water ink onto land;
  // with the scene known, each takes its own family's ink back.
  const waterInks = new Set(FAMILIES[WATER]!.inks)
  if (scene) {
    for (let p = 0; p < n; p++) {
      if (labels[p] !== SKY && isWater(p) !== waterInks.has(labels[p]!)) labels[p] = inkAt(p)
    }
  }

  const gradient = skyGradient(src, sky, w, h)
  const rgba = new Uint8ClampedArray(n * 4)
  const used = new Set<number>()
  let skyCount = 0
  let waterCount = 0
  for (let p = 0; p < n; p++) {
    const l = labels[p]!
    if (l === SKY) {
      const y = Math.floor(p / w)
      rgba[p * 4] = gradient[y * 3]!
      rgba[p * 4 + 1] = gradient[y * 3 + 1]!
      rgba[p * 4 + 2] = gradient[y * 3 + 2]!
      skyCount++
    } else {
      const c = POSTER_INKS[l]!
      rgba[p * 4] = c[0]
      rgba[p * 4 + 1] = c[1]
      rgba[p * 4 + 2] = c[2]
      used.add(l)
      if (waterInks.has(l)) waterCount++
    }
    rgba[p * 4 + 3] = 255
  }
  return { rgba, labels, inks: used.size, sky: skyCount / n, water: waterCount / n }
}
