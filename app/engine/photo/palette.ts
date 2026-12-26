/** Red, green and blue, 0 to 255. */
export type Rgb = readonly [number, number, number]

const ITERATIONS = 10

function luma(c: Rgb): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

/** The "redmean" weighted distance, squared: closer to how far apart colours look than plain RGB. */
export function colourDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const r = (a[0]! + b[0]!) / 2
  const dr = a[0]! - b[0]!
  const dg = a[1]! - b[1]!
  const db = a[2]! - b[2]!
  return (2 + r / 256) * dr * dr + 4 * dg * dg + (2 + (255 - r) / 256) * db * db
}

/** Darkest first. Clusters start at brightness quantiles, so the same picture gives the same palette. */
export function extractPalette(rgba: ArrayLike<number>, k: number): Rgb[] {
  const n = Math.floor(rgba.length / 4)
  if (n === 0) return []
  const order = Array.from({ length: n }, (_, i) => i)
  const bright = (i: number) => 0.2126 * rgba[i * 4]! + 0.7152 * rgba[i * 4 + 1]! + 0.0722 * rgba[i * 4 + 2]!
  order.sort((a, b) => bright(a) - bright(b))
  let centres: number[][] = []
  for (let c = 0; c < k; c++) {
    const i = order[Math.min(n - 1, Math.floor(((c + 0.5) / k) * n))]!
    centres.push([rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!])
  }
  const sums = new Float64Array(k * 4)
  for (let pass = 0; pass < ITERATIONS; pass++) {
    sums.fill(0)
    for (let i = 0; i < n; i++) {
      const p: Rgb = [rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!]
      let best = 0
      let bestD = Infinity
      for (let c = 0; c < centres.length; c++) {
        const d = colourDistance(p, centres[c]!)
        if (d < bestD) {
          bestD = d
          best = c
        }
      }
      sums[best * 4] = sums[best * 4]! + p[0]
      sums[best * 4 + 1] = sums[best * 4 + 1]! + p[1]
      sums[best * 4 + 2] = sums[best * 4 + 2]! + p[2]
      sums[best * 4 + 3] = sums[best * 4 + 3]! + 1
    }
    const next: number[][] = []
    for (let c = 0; c < centres.length; c++) {
      const count = sums[c * 4 + 3]!
      if (count > 0) next.push([sums[c * 4]! / count, sums[c * 4 + 1]! / count, sums[c * 4 + 2]! / count])
    }
    centres = next
  }
  return centres.map((c) => [Math.round(c[0]!), Math.round(c[1]!), Math.round(c[2]!)] as const).sort((a, b) => luma(a) - luma(b))
}

/** WCAG relative luminance, 0 to 1. */
function luminance(c: Rgb): number {
  const lin = (v: number) => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

function chroma(c: Rgb): number {
  return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2])
}

function hue(c: Rgb): number {
  const [r, g, b] = c
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  if (d === 0) return 0
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  h *= 60
  return h < 0 ? h + 360 : h
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)]
}

function inkOn(c: Rgb, paper: Rgb, ratio: number): Rgb {
  let ink = c
  for (let k = 0; k < 24 && contrastRatio(ink, paper) < ratio; k++) ink = [ink[0] * 0.9, ink[1] * 0.9, ink[2] * 0.9]
  return [Math.round(ink[0]), Math.round(ink[1]), Math.round(ink[2])]
}

function saturated(c: Rgb, amount: number): Rgb {
  const l = luma(c)
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(l + (v - l) * amount)))
  return [clamp(c[0]), clamp(c[1]), clamp(c[2])]
}

export function css(c: Rgb): string {
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`
}

export const POSTER_PAPER: Rgb = [241, 232, 212]

export interface PosterInks {
  paper: Rgb
  title: Rgb
  second: Rgb
}

/** A grey or empty palette falls back to the RhB poster green. */
export function posterInks(palette: readonly Rgb[]): PosterInks {
  const lightest = palette[palette.length - 1]
  const paper = lightest ? mix(POSTER_PAPER, lightest, 0.12) : POSTER_PAPER
  const candidates = palette.map((c) => inkOn(saturated(c, 1.25), paper, 4.5)).sort((a, b) => chroma(b) - chroma(a))
  const fallback: Rgb = [46, 94, 70]
  const title = candidates[0] && chroma(candidates[0]) >= 18 ? candidates[0] : fallback
  const apart = (c: Rgb) => {
    const d = Math.abs(hue(c) - hue(title))
    return Math.min(d, 360 - d) >= 40 && chroma(c) >= 18
  }
  const other = candidates.find(apart)
  const darkest = palette[0] ? inkOn(palette[0], paper, 7) : [40, 44, 60] as Rgb
  return { paper, title, second: other ?? darkest }
}
