/**
 * Fits the grade's colour lookup tables from paintover pairs: a frame of
 * ours and the painting made over the same composition. For each mood it
 * aligns the pair, keeps the calm pixels inside a margin (no HUD, no edges),
 * learns how each colour moves in OKLab, and spreads that over the whole
 * colour cube smoothly, fading to no change where the pair has no colour.
 * A table keeps every colour under the chroma ceiling, and the train's red
 * passes through unchanged.
 *
 *   npx tsx scripts/painterly/fit-lut.ts [mood ...] [--dir=folder] [--compose] [--strength=0.8] [--preview=folder]
 *   npx tsx scripts/painterly/fit-lut.ts golden --source=ours.png@0,44,1365,768 --target=painting.jpeg --hud
 *
 * `--source` is the frame, with an optional crop `@x,y,width,height` (the
 * side sheets hold our frame on the left). The frame must be the grade's
 * input, so a frame drawn with the current tables needs `--compose`: the
 * new table is then the fit applied after the current one. `--hud` masks the
 * game's HUD (a frame taken without `--no-hud`). `--preview` writes each
 * source frame through its new table beside the painting. `--strength`
 * keeps that share of the fitted change, 1 by default: lower it when a full
 * fit breaks the grade test's no-jump rule. `--hold` keeps every colour's
 * chroma and lets its lightness rise by at most `HOLD_LIFT`: a pair whose
 * contents differ (a violet valley against a blue one, a clear sky against
 * clouds) otherwise teaches the table to grey and lift colours, a milky veil.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import sharp from 'sharp'
import { CHROMA_CEILING } from '../../app/engine/painterly/look/palette'
import { linearToOklab, oklabToLinear, trainShare, type Lab } from '../../app/engine/render/gouache-colour'
import { LUT_MOODS, LUT_SIZE, applyLut, identityLut, lutPath, packLut, unpackLut, type LutMood } from '../../app/engine/render/lut'

interface Pair {
  source: string
  crop?: [number, number, number, number]
  target: string
  hud: boolean
}

/** The step 3 side sheets: our frame on the left (1365 by 768 under a 44 px title), the painting on the right. */
const SIDE_CROP: [number, number, number, number] = [0, 44, 1365, 768]
const defaultPairs = (dir: string): Record<LutMood, Pair> => ({
  noon: { source: join(dir, 'step3/1-village-noon-side.png'), crop: SIDE_CROP, target: join(dir, 'target/1-village-noon.jpeg'), hud: false },
  golden: { source: join(dir, 'step3/2-valley-golden-side.png'), crop: SIDE_CROP, target: join(dir, 'target/2-valley-golden.jpeg'), hud: false },
  grey: { source: join(dir, 'step3/3-train-in-snow-side.png'), crop: SIDE_CROP, target: join(dir, 'target/3-train-in-snow.jpeg'), hud: false },
})

const PUBLIC = resolve(import.meta.dirname, '../../public')

/** Width the pair is compared at; the painting's strokes are coarser than this. */
const FIT_WIDTH = 480
/** Width the alignment search runs at, coarse then fine. */
const ALIGN_WIDTHS = [96, 200] as const
/** Search steps each way at each alignment width. */
const ALIGN_STEPS = [8, 4] as const
/** Share of each side left out: vignettes, cut strokes and the painter's signature live there. */
const MARGIN = 0.04
/** Share of pixels, the busiest, left out: a small misalignment moves their colour most. */
const EDGE_SHARE = 0.2
/** OKLab distance past which a sample counts less (Huber): snowflakes, strokes the frame lacks. */
const HUBER = 0.05
/** Smoothness: how strongly each table point follows its neighbours over its own samples. */
const SMOOTH = 0.8
/** How strongly a table point with no samples relaxes to no change. */
const RELAX = 0.004
/** Share of the neighbours' mean a composed table takes. */
const COMPOSE_SOFTEN = 0.45
/** Largest change a table may make, OKLab lightness and chroma. */
const MOST_L = 0.16
const MOST_AB = 0.07
/** Chroma a table may raise a colour to, as a share of the ceiling: filtering between points overshoots a little. */
const CEILING_SHARE = 0.92
/** The train band protection, widened so trilinear filtering cannot leak into it. */
const TRAIN_WIDEN = 1.6

const decode = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const encode = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055)
const labOf = (r: number, g: number, b: number): Lab => linearToOklab(decode(r), decode(g), decode(b))

interface Picture {
  width: number
  height: number
  /** sRGB-encoded RGB, 0 to 1. */
  rgb: Float32Array
}

async function load(path: string, width: number, height: number, crop?: [number, number, number, number]): Promise<Picture> {
  let image = sharp(readFileSync(path)).removeAlpha()
  if (crop) image = image.extract({ left: crop[0], top: crop[1], width: crop[2], height: crop[3] })
  const raw = await image.resize(width, height, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer()
  const rgb = new Float32Array(width * height * 3)
  for (let i = 0; i < rgb.length; i++) rgb[i] = raw[i]! / 255
  return { width, height, rgb }
}

function luma(p: Picture): Float32Array {
  const out = new Float32Array(p.width * p.height)
  for (let i = 0; i < out.length; i++) out[i] = 0.2126 * p.rgb[i * 3]! + 0.7152 * p.rgb[i * 3 + 1]! + 0.0722 * p.rgb[i * 3 + 2]!
  return out
}

function gradient(values: Float32Array, width: number, height: number): Float32Array {
  const out = new Float32Array(values.length)
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x
    out[i] = Math.hypot(values[i + 1]! - values[i - 1]!, values[i + width]! - values[i - width]!)
  }
  return out
}

function sample(values: Float32Array, width: number, height: number, channels: number, x: number, y: number, c: number): number {
  const fx = Math.min(Math.max(x, 0), width - 1.001)
  const fy = Math.min(Math.max(y, 0), height - 1.001)
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const tx = fx - x0
  const ty = fy - y0
  const at = (xx: number, yy: number): number => values[(yy * width + xx) * channels + c]!
  return (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty
}

/** Painting UV to frame UV: u' = u * sx + tx, v' = v * sy + ty. */
interface Fit {
  sx: number
  sy: number
  tx: number
  ty: number
}

/** Normalised correlation of the two pictures' edges under `fit`, inside the margin, sampled nearest. */
function agreement(target: Float32Array, source: Float32Array, width: number, height: number, fit: Fit): number {
  let st = 0
  let ss = 0
  let tt = 0
  let s1 = 0
  let t1 = 0
  let n = 0
  const m = Math.ceil(width * MARGIN)
  for (let y = m; y < height - m; y++) {
    const sy = Math.round(((y / height) * fit.sy + fit.ty) * height)
    if (sy < 0 || sy >= height) continue
    for (let x = m; x < width - m; x++) {
      const sx = Math.round(((x / width) * fit.sx + fit.tx) * width)
      if (sx < 0 || sx >= width) continue
      const s = source[sy * width + sx]!
      const t = target[y * width + x]!
      st += s * t
      ss += s * s
      tt += t * t
      s1 += s
      t1 += t
      n++
    }
  }
  if (n < 100) return -1
  const cov = st / n - (s1 / n) * (t1 / n)
  return cov / Math.sqrt(Math.max((ss / n - (s1 / n) ** 2) * (tt / n - (t1 / n) ** 2), 1e-12))
}

/** A 3 by 3 box blur, so the alignment score changes smoothly with the shift. */
function soften(values: Float32Array, width: number, height: number): Float32Array {
  const out = new Float32Array(values.length)
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    let total = 0
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) total += values[(y + dy) * width + x + dx]!
    out[y * width + x] = total / 9
  }
  return out
}

async function align(pair: Pair, aspect: number): Promise<Fit> {
  let best: Fit = { sx: 1, sy: 1, tx: 0, ty: 0 }
  let span = { s: 0.24, t: 0.16 }
  for (const [level, width] of ALIGN_WIDTHS.entries()) {
    const height = Math.round(width / aspect)
    const target = await load(pair.target, width, height)
    const source = await load(pair.source, width, height, pair.crop)
    const tg = soften(gradient(luma(target), width, height), width, height)
    const sg = soften(gradient(luma(source), width, height), width, height)
    const steps = ALIGN_STEPS[level]!
    let score = -2
    const centre = best
    for (let a = -steps; a <= steps; a++) for (let b = -steps; b <= steps; b++) {
      const sx = centre.sx + (a / steps) * span.s
      const sy = centre.sy + (b / steps) * span.s
      for (let c = -steps; c <= steps; c++) for (let d = -steps; d <= steps; d++) {
        const fit = { sx, sy, tx: centre.tx + (c / steps) * span.t + (1 - sx) / 2, ty: centre.ty + (d / steps) * span.t + (1 - sy) / 2 }
        const fitScore = agreement(tg, sg, width, height, fit)
        if (fitScore > score) {
          score = fitScore
          best = { sx, sy, tx: fit.tx - (1 - sx) / 2, ty: fit.ty - (1 - sy) / 2 }
        }
      }
    }
    span = { s: span.s / steps, t: span.t / steps }
    console.log(`  align at ${width}: scale ${best.sx.toFixed(4)} ${best.sy.toFixed(4)}, shift ${best.tx.toFixed(4)} ${best.ty.toFixed(4)}, edge agreement ${score.toFixed(3)}`)
  }
  return { ...best, tx: best.tx + (1 - best.sx) / 2, ty: best.ty + (1 - best.sy) / 2 }
}

interface Samples {
  /** sRGB-encoded frame colour, 3 a sample. */
  from: number[]
  /** OKLab painting colour, 3 a sample. */
  to: number[]
}

async function samples(pair: Pair, fit: Fit, aspect: number): Promise<Samples> {
  const width = FIT_WIDTH
  const height = Math.round(width / aspect)
  const target = await load(pair.target, width, height)
  const source = await load(pair.source, width, height, pair.crop)
  const busy = gradient(luma(source), width, height)
  const sorted = Float32Array.from(busy).sort()
  const calm = sorted[Math.floor(sorted.length * (1 - EDGE_SHARE))]!
  const m = Math.ceil(width * MARGIN)
  const out: Samples = { from: [], to: [] }
  for (let y = m; y < height - m; y++) for (let x = m; x < width - m; x++) {
    const u = (x / width) * fit.sx + fit.tx
    const v = (y / height) * fit.sy + fit.ty
    if (u < MARGIN || u > 1 - MARGIN || v < MARGIN || v > 1 - MARGIN) continue
    // The HUD: buttons down the right, the place label top left.
    if (pair.hud && (u > 0.94 || (u < 0.2 && v > 0.09 && v < 0.16))) continue
    const sx = u * width
    const sy = v * height
    if (sample(busy, width, height, 1, sx, sy, 0) > calm) continue
    const t = labOf(target.rgb[(y * width + x) * 3]!, target.rgb[(y * width + x) * 3 + 1]!, target.rgb[(y * width + x) * 3 + 2]!)
    out.from.push(sample(source.rgb, width, height, 3, sx, sy, 0), sample(source.rgb, width, height, 3, sx, sy, 1), sample(source.rgb, width, height, 3, sx, sy, 2))
    out.to.push(t.L, t.a, t.b)
  }
  return out
}

const N = LUT_SIZE
const nodeLab = (i: number): Lab => {
  const r = i % N
  const g = Math.floor(i / N) % N
  const b = Math.floor(i / (N * N))
  return labOf(r / (N - 1), g / (N - 1), b / (N - 1))
}

/** Trilinear corners and weights of an sRGB colour in the table. */
function corners(r: number, g: number, b: number, visit: (node: number, weight: number) => void): void {
  const at = (v: number): [number, number] => {
    const x = Math.min(Math.max(v, 0), 1) * (N - 1)
    const i = Math.min(Math.floor(x), N - 2)
    return [i, x - i]
  }
  const [r0, fr] = at(r)
  const [g0, fg] = at(g)
  const [b0, fb] = at(b)
  for (let k = 0; k < 8; k++) {
    const dr = k & 1
    const dg = (k >> 1) & 1
    const db = (k >> 2) & 1
    const w = (dr ? fr : 1 - fr) * (dg ? fg : 1 - fg) * (db ? fb : 1 - fb)
    if (w > 0) visit(r0 + dr + (g0 + dg) * N + (b0 + db) * N * N, w)
  }
}

/** The change in OKLab at every table point, fitted to the samples with Huber weights, then smoothed and filled. */
function fitField(data: Samples): Float32Array {
  const count = data.from.length / 3
  const source = new Float32Array(count * 3)
  for (let s = 0; s < count; s++) {
    const lab = labOf(data.from[s * 3]!, data.from[s * 3 + 1]!, data.from[s * 3 + 2]!)
    source.set([lab.L, lab.a, lab.b], s * 3)
  }
  const robust = new Float32Array(count).fill(1)
  let field: Float32Array = new Float32Array(N * N * N * 3)
  for (let round = 0; round < 3; round++) {
    const sum = new Float64Array(N * N * N * 3)
    const weight = new Float64Array(N * N * N)
    for (let s = 0; s < count; s++) {
      corners(data.from[s * 3]!, data.from[s * 3 + 1]!, data.from[s * 3 + 2]!, (node, w) => {
        const ww = w * robust[s]!
        weight[node]! += ww
        for (let c = 0; c < 3; c++) sum[node * 3 + c]! += ww * (data.to[s * 3 + c]! - source[s * 3 + c]!)
      })
    }
    field = solve(sum, weight, count)
    for (let s = 0; s < count; s++) {
      const d = [0, 0, 0]
      corners(data.from[s * 3]!, data.from[s * 3 + 1]!, data.from[s * 3 + 2]!, (node, w) => {
        for (let c = 0; c < 3; c++) d[c]! += w * field[node * 3 + c]!
      })
      const miss = Math.hypot(...[0, 1, 2].map((c) => source[s * 3 + c]! + d[c]! - data.to[s * 3 + c]!))
      robust[s] = miss <= HUBER ? 1 : HUBER / miss
    }
  }
  return field
}

/**
 * Smooth membrane over the cube: each point balances its own samples'
 * mean change against its six neighbours, with a weak pull to no change.
 */
function solve(sum: Float64Array, weight: Float64Array, count: number): Float32Array {
  const field = new Float32Array(N * N * N * 3)
  const mean = new Float32Array(N * N * N * 3)
  // Weights relative to an even spread of the samples, capped, so a crowded point does not freeze its neighbours.
  const even = count / (N * N * N)
  const w = new Float32Array(N * N * N)
  for (let i = 0; i < w.length; i++) {
    w[i] = Math.min(weight[i]! / Math.max(even, 1e-6), 8) * 0.05
    if (weight[i]! > 0) for (let c = 0; c < 3; c++) mean[i * 3 + c] = sum[i * 3 + c]! / weight[i]!
  }
  for (let iteration = 0; iteration < 600; iteration++) {
    for (let i = 0; i < w.length; i++) {
      const r = i % N
      const g = Math.floor(i / N) % N
      const b = Math.floor(i / (N * N))
      let neighbours = 0
      const near = [0, 0, 0]
      const add = (j: number): void => {
        neighbours++
        for (let c = 0; c < 3; c++) near[c]! += field[j * 3 + c]!
      }
      if (r > 0) add(i - 1)
      if (r < N - 1) add(i + 1)
      if (g > 0) add(i - N)
      if (g < N - 1) add(i + N)
      if (b > 0) add(i - N * N)
      if (b < N - 1) add(i + N * N)
      const total = w[i]! + SMOOTH * neighbours + RELAX
      for (let c = 0; c < 3; c++) field[i * 3 + c] = (w[i]! * mean[i * 3 + c]! + SMOOTH * near[c]!) / total
    }
  }
  return field
}

/** Most a held table lifts a colour's OKLab lightness. */
const HOLD_LIFT = 0.02

/** The table's bytes from a change field: limited, held under the ceiling, the train's red left alone; with `hold`, no chroma lost and little lift. */
function bake(field: Float32Array, hold: boolean): Uint8Array {
  const lut = new Uint8Array(N * N * N * 4)
  for (let i = 0; i < N * N * N; i++) {
    const lab = nodeLab(i)
    const C = Math.hypot(lab.a, lab.b)
    const hue = (Math.atan2(lab.b, lab.a) * 180) / Math.PI
    const keep = Math.min(1, trainShare(lab.L, C, hue) * TRAIN_WIDEN + trainShare(lab.L, C * 1.15, hue))
    const clampTo = (v: number, most: number): number => Math.max(-most, Math.min(most, v))
    let dL = Math.min(clampTo(field[i * 3]!, MOST_L), hold ? HOLD_LIFT : MOST_L)
    let da = clampTo(field[i * 3 + 1]!, MOST_AB)
    let db = clampTo(field[i * 3 + 2]!, MOST_AB)
    dL *= 1 - keep
    da *= 1 - keep
    db *= 1 - keep
    const L = lab.L + dL
    let a = lab.a + da
    let b = lab.b + db
    // Under the ceiling, except in the train's band, which keeps its own chroma.
    const most = CHROMA_CEILING * CEILING_SHARE + Math.max(C - CHROMA_CEILING * CEILING_SHARE, 0) * keep
    if (hold) {
      const moved = Math.hypot(a, b)
      if (moved < C && moved > 1e-6) {
        a *= C / moved
        b *= C / moved
      }
    }
    const Cout = Math.hypot(a, b)
    if (Cout > most) {
      a *= most / Cout
      b *= most / Cout
    }
    const rgb = oklabToLinear({ L, a, b })
    for (let c = 0; c < 3; c++) lut[i * 4 + c] = Math.round(Math.min(Math.max(encode(Math.min(Math.max(rgb[c]!, 0), 1)), 0), 1) * 255)
    lut[i * 4 + 3] = 255
  }
  return lut
}

/** `fit` after `before`: what a frame drawn through `before` needs to reach the painting. */
function compose(before: Uint8Array, fit: Uint8Array): Uint8Array {
  const out = new Uint8Array(before.length)
  for (let i = 0; i < N * N * N; i++) {
    const [r, g, b] = applyLut(fit, N, before[i * 4]! / 255, before[i * 4 + 1]! / 255, before[i * 4 + 2]! / 255)
    out.set([Math.round(r * 255), Math.round(g * 255), Math.round(b * 255), 255], i * 4)
  }
  return smoothTable(out)
}

/** One light pass toward the six neighbours' mean: two fits in a row can stack their small kinks into a step. */
function smoothTable(lut: Uint8Array): Uint8Array {
  const out = new Uint8Array(lut)
  for (let i = 0; i < N * N * N; i++) {
    const r = i % N
    const g = Math.floor(i / N) % N
    const b = Math.floor(i / (N * N))
    const near = [r > 0 ? i - 1 : -1, r < N - 1 ? i + 1 : -1, g > 0 ? i - N : -1, g < N - 1 ? i + N : -1, b > 0 ? i - N * N : -1, b < N - 1 ? i + N * N : -1].filter((j) => j >= 0)
    for (let c = 0; c < 3; c++) {
      const mean = near.reduce((sum, j) => sum + lut[j * 4 + c]!, 0) / near.length
      out[i * 4 + c] = Math.round(lut[i * 4 + c]! * (1 - COMPOSE_SOFTEN) + mean * COMPOSE_SOFTEN)
    }
  }
  return out
}

function readLut(path: string): Uint8Array {
  return unpackLut(new Uint8Array(inflateRawSync(readFileSync(path))), N)
}

function meanMiss(data: Samples, lut: Uint8Array): number {
  let total = 0
  const count = data.from.length / 3
  for (let s = 0; s < count; s++) {
    const [r, g, b] = applyLut(lut, N, data.from[s * 3]!, data.from[s * 3 + 1]!, data.from[s * 3 + 2]!)
    const lab = labOf(r, g, b)
    total += Math.hypot(lab.L - data.to[s * 3]!, lab.a - data.to[s * 3 + 1]!, lab.b - data.to[s * 3 + 2]!)
  }
  return total / count
}

async function preview(pair: Pair, lut: Uint8Array, path: string): Promise<void> {
  const meta = await sharp(pair.target).metadata()
  const height = meta.height ?? 768
  const width = Math.round(((pair.crop?.[2] ?? 16) / (pair.crop?.[3] ?? 9)) * height)
  const source = await load(pair.source, width, height, pair.crop)
  const out = Buffer.alloc(width * height * 3)
  for (let i = 0; i < width * height; i++) {
    const [r, g, b] = applyLut(lut, N, source.rgb[i * 3]!, source.rgb[i * 3 + 1]!, source.rgb[i * 3 + 2]!)
    out[i * 3] = Math.round(r * 255)
    out[i * 3 + 1] = Math.round(g * 255)
    out[i * 3 + 2] = Math.round(b * 255)
  }
  const ours = await sharp(out, { raw: { width, height, channels: 3 } }).png().toBuffer()
  const painting = await sharp(pair.target).removeAlpha().png().toBuffer()
  const gap = 12
  await sharp({ create: { width: width + gap + (meta.width ?? 1376), height, channels: 3, background: '#16161c' } })
    .composite([{ input: ours, left: 0, top: 0 }, { input: painting, left: width + gap, top: 0 }])
    .png().toFile(path)
}

/** The table with only `strength` (0 to 1) of its change from the identity kept. */
function weaken(lut: Uint8Array, strength: number): Uint8Array {
  if (!(strength >= 0 && strength <= 1)) throw new Error(`--strength must be 0 to 1, not ${strength}`)
  if (strength === 1) return lut
  const identity = identityLut(N)
  return lut.map((v, i) => Math.round(identity[i]! + (v - identity[i]!) * strength))
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const option = (name: string): string | undefined => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
  const flag = (name: string): boolean => args.includes(`--${name}`)
  const dir = option('dir') ?? resolve('renders/painterly')
  const named = args.filter((a) => !a.startsWith('--'))
  const moods = (named.length ? named : [...LUT_MOODS]) as LutMood[]
  const unknown = moods.filter((m) => !LUT_MOODS.includes(m))
  if (unknown.length) throw new Error(`unknown mood ${unknown.join(', ')}; moods are ${LUT_MOODS.join(', ')}`)
  const pairs = defaultPairs(dir)
  const sourceArg = option('source')
  if (sourceArg || option('target')) {
    if (moods.length !== 1 || !sourceArg || !option('target')) throw new Error('--source and --target go together, with one mood')
    const [file, crop] = sourceArg.split('@')
    pairs[moods[0]!] = { source: file!, crop: crop ? (crop.split(',').map(Number) as [number, number, number, number]) : undefined, target: option('target')!, hud: flag('hud') }
  }
  const previewDir = option('preview')
  if (previewDir) mkdirSync(previewDir, { recursive: true })

  for (const mood of moods) {
    const pair = pairs[mood]
    console.log(`${mood}: ${pair.source} -> ${pair.target}`)
    const meta = await sharp(pair.target).metadata()
    const aspect = (meta.width ?? 16) / (meta.height ?? 9)
    const fit = await align(pair, aspect)
    const data = await samples(pair, fit, aspect)
    const fitted = weaken(bake(fitField(data), flag('hold')), Number(option('strength') ?? 1))
    const outPath = join(PUBLIC, lutPath(mood))
    mkdirSync(dirname(outPath), { recursive: true })
    const lut = flag('compose') ? compose(readLut(outPath), fitted) : fitted
    const identity = identityLut(N)
    console.log(`  ${data.from.length / 3} samples; mean OKLab miss ${meanMiss(data, identity).toFixed(4)} before, ${meanMiss(data, fitted).toFixed(4)} after`)
    const packed = deflateRawSync(packLut(lut, N), { level: 9 })
    writeFileSync(outPath, packed)
    console.log(`  wrote ${outPath}, ${packed.length} bytes`)
    if (previewDir) await preview(pair, fitted, join(previewDir, `${mood}.png`))
  }
}

await main()
