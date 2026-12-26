/**
 * GPU cost of each paint stage, by difference: the same frozen frame drawn
 * with one stage at a time left out (`paintOff=` in the URL), each variant's
 * frame the median GPU time of `--samples` frames. Per-pass timestamp
 * labels on the integrated GPU book earlier work to later passes, so only
 * whole-frame totals are compared.
 *
 *   npm run build
 *   npx tsx scripts/painterly/paint-cost.ts
 *     [--tier=high|ultra] [--size=1920x1080] [--samples=60] [--poses=noon,golden,snow]
 *     [--variants=glow,...] [--rounds=3] [--grab=dir] [--serve=dir] [--out=file.json]
 *
 * `--grab=dir` also saves each pose's full frame as a PNG, for
 * `look-diff.ts`. `--serve=dir` measures another build's `.output/public`.
 * The integrated GPU's clock follows its load and the CPU's, so the frame
 * drifts by a few ms over a minute. Each round times the full frame before
 * and after every variant, and a stage's cost is the median over rounds of
 * the mean of those two full frames less the variant.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Page } from 'playwright'
import { webgpuArgs } from '../lib/gl-args'
import { findFreePort, startServer, stopServer } from '../lib/serve'

declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __setShot?: (search: string) => void
  __engine?: {
    freeze(on: boolean): void
    measure(frames: number, samples: number): Promise<{ frameMs: number; frameMedianMs: number; meanFrameMs: number; samples: number; passes: Record<string, number>; width: number; height: number; passNames: string[] }>
  }
}

const ROOT = resolve(import.meta.dirname, '../..')
const READY_TIMEOUT_MS = 240_000
/** Lets a rebuilt graph compile its shaders and fill the temporal history before it is timed. */
const WARM_MS = 2500
const HIDE_HUD_CSS = '.stage > :not(.stage__canvas) { display: none !important; }'

/** The three target poses of the gouache plan. */
const POSES: Record<string, string> = {
  noon: 'preset=poschiavo&time=noon&weather=clear&cam=fly&shot=1&pose=46.3192,10.0655,70,46.3248,10.0585',
  golden: 'preset=morteratsch&time=golden&weather=clear&cam=fly&shot=1',
  snow: 'preset=diavolezza&time=noon&weather=snow&cam=train&shot=1',
}

/** Variant name to the stages it leaves out; `full` leaves out none. */
const VARIANTS: Record<string, string> = {
  full: '',
  glow: 'glow',
  grade: 'grade',
  upsample: 'upsample',
  kuwahara: 'kuwahara',
  tensor: 'tensor',
  source: 'kuwahara,tensor',
  paint: 'paint',
  none: 'paint,glow,grade',
}

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const tier = flags.get('tier') === 'ultra' ? 'ultra' : 'high'
const [width, height] = (flags.get('size') ?? (tier === 'ultra' ? '2560x1440' : '1920x1080')).split('x').map(Number) as [number, number]
const samples = Number(flags.get('samples') ?? 60)
const poses = (flags.get('poses') ?? Object.keys(POSES).join(',')).split(',')
const variants = (flags.get('variants') ?? Object.keys(VARIANTS).filter((v) => v !== 'full').join(',')).split(',')
const rounds = Number(flags.get('rounds') ?? 3)
const grab = flags.get('grab')
const extra = flags.get('extra') ?? ''

for (const name of [...poses, ...variants]) {
  if (!(name in POSES) && !(name in VARIANTS)) throw new Error(`unknown pose or variant: ${name}`)
}

async function settle(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: READY_TIMEOUT_MS })
  await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: READY_TIMEOUT_MS })
}

function search(pose: string, variant: string): string {
  const off = VARIANTS[variant]
  return `?${POSES[pose]}${tier === 'ultra' ? '&tier=ultra' : ''}${off ? `&paintOff=${off}` : ''}${extra}`
}

interface Row {
  pose: string
  variant: string
  round: number
  /** Position in the round, so each variant finds the full frames on either side. */
  step: number
  medianMs: number
  meanMs: number
  wallMs: number
  samples: number
}

const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, true, flags.get('serve') ?? '.output/public')
const browser = await chromium.launch({
  args: [...webgpuArgs(), '--disable-lcd-text', '--force-color-profile=srgb', '--hide-scrollbars', '--disable-gpu-vsync', '--disable-frame-rate-limit'],
})
const rows: Row[] = []
try {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  page.on('pageerror', (error) => console.error(`page error: ${String(error)}`))
  if (grab) mkdirSync(grab, { recursive: true })
  for (const pose of poses) {
    await page.goto(`${origin}/${search(pose, 'full')}`, { waitUntil: 'load', timeout: READY_TIMEOUT_MS })
    await settle(page)
    await page.addStyleTag({ content: HIDE_HUD_CSS })
    await page.evaluate(() => window.__engine!.freeze(true))
    await page.waitForTimeout(WARM_MS)
    if (grab) await page.screenshot({ path: join(grab, `${pose}.png`), type: 'png' })
    for (let round = 0; round < rounds; round++) {
      const order = ['full', ...variants.flatMap((v) => [v, 'full'])]
      for (const [step, variant] of order.entries()) {
        await page.evaluate((next) => window.__setShot!(next), search(pose, variant))
        await settle(page)
        await page.waitForTimeout(WARM_MS)
        const read = await page.evaluate((n) => window.__engine!.measure(n, n), samples)
        const row: Row = { pose, variant, round, step, medianMs: read.frameMedianMs, meanMs: read.frameMs, wallMs: read.meanFrameMs, samples: read.samples }
        rows.push(row)
        console.log(`${pose.padEnd(7)} ${round} ${variant.padEnd(9)} median ${row.medianMs.toFixed(2)} ms, mean ${row.meanMs.toFixed(2)}, wall ${row.wallMs.toFixed(2)} (${read.width}x${read.height}, ${row.samples} frames)`)
      }
    }
  }
} finally {
  await browser.close()
  stopServer(server)
}

function median(values: number[]): number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (sorted.length === 0) return Number.NaN
  const middle = sorted.length / 2
  return sorted.length % 2 ? sorted[Math.floor(middle)]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

const report: Record<string, Record<string, number>> = {}
for (const pose of poses) {
  const mine = rows.filter((r) => r.pose === pose)
  const at = (variant: string, round: number): Row | undefined => mine.find((r) => r.variant === variant && r.round === round)
  const fullAround = (row: Row): number => {
    const sides = mine.filter((r) => r.round === row.round && r.variant === 'full' && Math.abs(r.step - row.step) === 1)
    return sides.reduce((a, r) => a + r.medianMs, 0) / sides.length
  }
  /** The variant's frame less the full frames round it, median over rounds; NaN when it was not timed. */
  const saving = (variant: string): number =>
    median(Array.from({ length: rounds }, (_, k) => {
      const row = at(variant, k)
      return row ? fullAround(row) - row.medianMs : Number.NaN
    }))
  const full = mine.filter((r) => r.variant === 'full').map((r) => r.medianMs)
  report[pose] = {
    frame: median(full),
    spread: Math.max(...full) - Math.min(...full),
    ...Object.fromEntries(variants.map((v) => [v, saving(v)])),
  }
}
const round = (v: number): number => Math.round(v * 100) / 100
console.log('\nms saved by leaving each variant\'s stages out, median over rounds (frame is the full frame, spread its range):')
for (const [pose, costs] of Object.entries(report)) {
  console.log(`${pose.padEnd(7)} ${Object.entries(costs).map(([k, v]) => `${k} ${round(v)}`).join(', ')}`)
}
const out = flags.get('out')
if (out) writeFileSync(resolve(ROOT, out), `${JSON.stringify({ tier, width, height, samples, rounds, rows, report }, null, 2)}\n`)
