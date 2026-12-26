/**
 * Mean value and saturation of the sky, the far ridges and the near ground in
 * every weather, at two views (the vista over Lago Bianco and the opening
 * view above Cadera), High tier, 1920 by 1080, in one browser run. Also the
 * value gap between the far ridges and the sky, which says whether the
 * ridges still read against it. Pixels are read in memory; `--save` also
 * writes one 640 by 360 vista capture per weather.
 *
 *   npm run weather-look -- --label=after [--time=noon] [--weathers=rain,storm] [--save]
 *
 * Output: `artifacts/look-dev/weather-<label>/weather.json` and `weather.md`.
 * Regions are the fixed rectangles of `look-colour.ts`; HSV means, 0 to 100.
 */
import { spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'
import { webgpuArgs } from './lib/gl-args'
import { findFreePort, startServer, stopServer } from './lib/serve'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const label = flags.get('label') ?? 'run'
const time = flags.get('time') ?? 'noon'
const weathers = (flags.get('weathers') ?? 'clear,fog,overcast,rain,snow,storm').split(',')
const outDir = resolve(ROOT, 'artifacts/look-dev', `weather-${label}`)
mkdirSync(outDir, { recursive: true })
const WIDTH = 1920
const HEIGHT = 1080
const RESOLVE_MS = 2500
const SETTLE_MS = 90_000

type Rect = [x: number, y: number, w: number, h: number]
type Region = 'sky' | 'far' | 'near'
const VIEWS: Record<string, { search: string; regions: Record<Region, Rect> }> = {
  vista: {
    search: 'pose=46.4178,10.0169,240,46.39884,10.02419',
    regions: { sky: [48, 48, 768, 240], far: [144, 360, 528, 84], near: [48, 720, 312, 336] },
  },
  cadera: {
    search: 'preset=cadera',
    regions: { sky: [240, 48, 1440, 192], far: [720, 456, 480, 96], near: [72, 600, 360, 120] },
  },
}

interface Stat { value: number; saturation: number }

function regionStat(png: PNG, [x0, y0, w, h]: Rect): Stat {
  let value = 0
  let saturation = 0
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * png.width + x) * 4
      const r = png.data[i]! / 255
      const g = png.data[i + 1]! / 255
      const b = png.data[i + 2]! / 255
      const top = Math.max(r, g, b)
      value += top
      saturation += top > 0 ? (top - Math.min(r, g, b)) / top : 0
    }
  }
  const n = w * h
  return { value: (100 * value) / n, saturation: (100 * saturation) / n }
}

interface ShotWindow {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __setShot?: (search: string) => void
}

const results: Record<string, Record<string, Record<Region, Stat> & { ridgeGap: number }>> = {}
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
let server: ChildProcess | null = await startServer(port, origin, true)
process.once('exit', () => stopServer(server))
const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars'] })
const errors: string[] = []
try {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })
  page.setDefaultTimeout(180_000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  let loaded = false
  for (const weather of weathers) {
    results[weather] = {}
    for (const [view, spec] of Object.entries(VIEWS)) {
      const search = `?shot=1&tier=high&life=0&weather=${weather}&time=${time}&${spec.search}`
      // A fresh page starts at its preset and drops `pose`, so the first shot is moved to as well.
      if (!loaded) {
        await page.goto(`${origin}/${search}`)
        await page.waitForFunction(() => (window as unknown as ShotWindow).__sceneReady === true)
        loaded = true
      }
      await page.evaluate((next) => (window as unknown as ShotWindow).__setShot?.(next), search)
      await page.waitForFunction(() => (window as unknown as ShotWindow).__sceneReady === true)
      await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas.stage__canvas { visibility: visible !important; }' })
      const settled = await page.waitForFunction(() => (window as unknown as ShotWindow).__sceneSettled === true, null, { timeout: SETTLE_MS }).then(() => true, () => false)
      await page.waitForTimeout(RESOLVE_MS)
      const buffer = await page.screenshot()
      const png = PNG.sync.read(buffer)
      const stats = Object.fromEntries(Object.entries(spec.regions).map(([region, rect]) => [region, regionStat(png, rect)])) as Record<Region, Stat>
      results[weather]![view] = { ...stats, ridgeGap: Math.abs(stats.far.value - stats.sky.value) }
      if (flags.has('save') && view === 'vista') {
        const full = resolve(outDir, `${weather}-${view}-full.png`)
        writeFileSync(full, buffer)
        spawnSync('convert', [full, '-resize', '640x360', resolve(outDir, `${weather}-${view}.png`)])
        spawnSync('rm', [full])
      }
      const s = results[weather]![view]!
      console.log(`${weather} ${view}${settled ? '' : ' (NOT settled)'}: sky V${s.sky.value.toFixed(1)} S${s.sky.saturation.toFixed(1)}, far V${s.far.value.toFixed(1)} S${s.far.saturation.toFixed(1)}, near V${s.near.value.toFixed(1)} S${s.near.saturation.toFixed(1)}, ridge gap ${s.ridgeGap.toFixed(1)}`)
    }
  }
} finally {
  await browser.close()
  stopServer(server)
  server = null
}

const rows = ['| Weather | View | Sky V | Sky S | Far V | Far S | Near V | Near S | Ridge gap |', '|---|---|---|---|---|---|---|---|---|']
for (const [weather, views] of Object.entries(results)) {
  for (const [view, s] of Object.entries(views)) {
    rows.push(`| ${weather} | ${view} | ${[s.sky.value, s.sky.saturation, s.far.value, s.far.saturation, s.near.value, s.near.saturation, s.ridgeGap].map((n) => n.toFixed(1)).join(' | ')} |`)
  }
}
writeFileSync(resolve(outDir, 'weather.json'), `${JSON.stringify({ time, errors: errors.slice(0, 20), results }, null, 2)}\n`)
writeFileSync(resolve(outDir, 'weather.md'), `${rows.join('\n')}\n`)
console.log(rows.join('\n'))
if (errors.length > 0) console.log('page errors:', errors.slice(0, 5))
