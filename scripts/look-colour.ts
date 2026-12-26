/**
 * Mean hue, saturation and value per region of the look-dev captures, for
 * the WebGPU and legacy main renders side by side, as a Markdown table.
 * Regions are fixed rectangles per view on the 1920 by 1080 captures.
 *
 *   npm run look-colour -- --run=after-step2 --main=main-0a7ffa9 [--keys=noon,afternoon]
 *   npm run look-colour -- --water --run=r3-before
 *
 * `--water` instead samples Lago Bianco's water in 9 by 9 pixel patches,
 * near the shore, in the middle and far off, in the two reference photos and
 * in the `bianco` view of the run and of main at noon and in the afternoon.
 *
 * Hue is the circular mean weighted by saturation, in degrees; saturation
 * and value are HSV means, 0 to 100.
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { COLOR_KEYS } from '../app/engine/lighting/color-script'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const run = flags.get('run') ?? 'after-step2'
const mainRun = flags.get('main') ?? 'main-0a7ffa9'
const keyNames = (flags.get('keys') ?? 'noon,afternoon').split(',')

type Rect = [x: number, y: number, w: number, h: number]
type Region = 'sky' | 'far mountains' | 'near meadow' | 'forest' | 'water' | 'train red'
/** Per view and region: rectangle in the WebGPU frame, and in main's when it differs; null where absent. */
const REGIONS: Record<string, Partial<Record<Region, { webgpu: Rect; main?: Rect | null }>>> = {
  vista: {
    'sky': { webgpu: [48, 48, 768, 240] },
    'far mountains': { webgpu: [144, 360, 528, 84] },
    'near meadow': { webgpu: [48, 720, 312, 336] },
    'water': { webgpu: [1344, 792, 480, 240] },
  },
  valley: {
    'sky': { webgpu: [600, 24, 1080, 144] },
    'far mountains': { webgpu: [552, 288, 696, 168], main: [552, 456, 696, 144] },
    'forest': { webgpu: [48, 571, 864, 72], main: [1440, 600, 432, 192] },
    'near meadow': { webgpu: [240, 720, 1440, 312], main: [240, 888, 1440, 168] },
  },
  train: {
    'near meadow': { webgpu: [48, 696, 672, 360], main: [720, 672, 480, 384] },
    'train red': { webgpu: [1200, 456, 480, 192], main: null },
  },
  cadera: {
    'sky': { webgpu: [240, 48, 1440, 192] },
    'far mountains': { webgpu: [720, 456, 480, 96] },
    'forest': { webgpu: [1488, 600, 384, 456] },
    'near meadow': { webgpu: [72, 600, 360, 120] },
  },
}

interface Hsv { h: number; s: number; v: number }

function meanHsv(file: string, [x0, y0, w, tall]: Rect): Hsv {
  const png = PNG.sync.read(readFileSync(file))
  let sx = 0
  let sy = 0
  let ss = 0
  let sv = 0
  let n = 0
  for (let y = y0; y < y0 + tall; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * png.width + x) * 4
      const r = png.data[i]! / 255
      const g = png.data[i + 1]! / 255
      const b = png.data[i + 2]! / 255
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const d = max - min
      const s = max > 0 ? d / max : 0
      let hue = 0
      if (d > 1e-6) hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
      const a = (hue * 60 * Math.PI) / 180
      sx += Math.cos(a) * s
      sy += Math.sin(a) * s
      ss += s
      sv += max
      n++
    }
  }
  const h = ((Math.atan2(sy, sx) * 180) / Math.PI + 360) % 360
  return { h, s: (ss / n) * 100, v: (sv / n) * 100 }
}

const format = (c: Hsv | null) => (c ? `${c.h.toFixed(0)}, ${c.s.toFixed(0)}, ${c.v.toFixed(0)}` : 'none')

type Point = [name: string, x: number, y: number]
const PATCH = 4
/** Water points per image: near the shore, the middle, and far off. */
const WATER: { label: string; file: (run: string) => string; points: Point[] }[] = [
  { label: 'photo, vista', file: () => 'assets/reference/look/lago-bianco/lago-bianco-vista.png', points: [['far', 300, 396], ['far', 600, 398], ['middle', 450, 432], ['middle', 650, 440], ['near', 600, 478], ['near', 680, 488]] },
  { label: 'photo, train', file: () => 'assets/reference/look/lago-bianco/lago-bianco-train.png', points: [['far', 200, 428], ['far', 60, 432], ['middle', 250, 470], ['middle', 100, 500], ['near', 200, 600], ['near', 60, 620]] },
  ...(['noon', 'afternoon'] as const).flatMap((key) => {
    const order = COLOR_KEYS.find((k) => k.name === key)!.order
    return [
      { label: `webgpu ${key}`, file: (r: string) => `artifacts/look-dev/${r}/${order}-${key}-bianco.png`, points: [['far', 600, 690], ['far', 1200, 670], ['middle', 500, 790], ['middle', 1300, 760], ['near', 400, 930], ['near', 900, 850]] as Point[] },
      { label: `main ${key}`, file: () => `artifacts/look-dev/${mainRun}/${order}-${key}-bianco.png`, points: [['far', 600, 450], ['far', 1300, 420], ['middle', 500, 580], ['middle', 1300, 520], ['near', 400, 760], ['near', 800, 620]] as Point[] },
    ]
  }),
]

if (flags.has('water')) {
  const out = [`Lago Bianco water, run \`${run}\` against \`${mainRun}\` and reference photos. Each cell is hue in degrees, saturation and value in %, of a 9 by 9 pixel patch.`, '', '| Image | Place | x, y | Hue, saturation, value |', '|---|---|---|---|']
  for (const image of WATER) {
    const file = resolve(ROOT, image.file(run))
    if (!existsSync(file)) continue
    for (const [name, x, y] of image.points) out.push(`| ${image.label} | ${name} | ${x}, ${y} | ${format(meanHsv(file, [x - PATCH, y - PATCH, 2 * PATCH + 1, 2 * PATCH + 1]))} |`)
  }
  console.log(out.join('\n'))
  process.exit(0)
}

const lines = [`Run \`${run}\` against \`${mainRun}\`. Each cell is hue in degrees, saturation and value in %.`, '', '| Key | View | Region | WebGPU | Main | Saturation gap |', '|---|---|---|---|---|---|']
for (const key of COLOR_KEYS.filter((k) => keyNames.includes(k.name))) {
  for (const [view, regions] of Object.entries(REGIONS)) {
    const name = `${key.order}-${key.name}-${view}.png`
    const webgpuFile = resolve(ROOT, 'artifacts/look-dev', run, name)
    const mainFile = resolve(ROOT, 'artifacts/look-dev', mainRun, name)
    if (!existsSync(webgpuFile)) continue
    for (const [region, rects] of Object.entries(regions)) {
      const webgpu = meanHsv(webgpuFile, rects.webgpu)
      const mainRect = rects.main === undefined ? rects.webgpu : rects.main
      const main = mainRect && existsSync(mainFile) ? meanHsv(mainFile, mainRect) : null
      const gap = main ? `${(webgpu.s - main.s).toFixed(0)}` : ''
      lines.push(`| ${key.name} | ${view} | ${region} | ${format(webgpu)} | ${format(main)} | ${gap} |`)
    }
  }
}
console.log(lines.join('\n'))
