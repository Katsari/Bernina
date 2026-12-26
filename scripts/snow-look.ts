/**
 * The value range of snow-covered ground on two slopes of one view, facing
 * different ways, so one is lit and one shaded at golden hour; at noon and
 * golden hour, in clear and snow weather, High tier, 1920 by 1080, in one
 * browser run. Says whether snow has form and light or reads as one flat
 * white. Pixels are read in memory; `--save` also writes one 640 by 360
 * capture per case, and `--crop=x,y,w,h` a full-size cut of it.
 *
 *   npm run snow-look -- --label=after [--times=noon,golden] [--weathers=clear,snow] [--save] [--site=<built folder>]
 *
 * Output: `artifacts/look-dev/snow-<label>/snow.json` and `snow.md`.
 * V and S are HSV, 0 to 100; "spread" is the 90th minus the 10th percentile
 * of V; "cool" is blue minus red, 0 to 100, positive for a blue cast.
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
const times = (flags.get('times') ?? 'noon,golden').split(',')
const weathers = (flags.get('weathers') ?? 'clear,snow').split(',')
const outDir = resolve(ROOT, 'artifacts/look-dev', `snow-${label}`)
mkdirSync(outDir, { recursive: true })
const WIDTH = 1920
const HEIGHT = 1080
const RESOLVE_MS = 2500
const SETTLE_MS = 90_000

type Rect = [x: number, y: number, w: number, h: number]
type Region = 'left' | 'right'
interface View { pose: string; regions: Record<Region, Rect> }
/**
 * Clear weather: over the Pers glacier looking south-west at a snow-covered
 * shoulder of Piz Palü. Snow weather: lower, from the Diavolezza ridge over
 * the glacier, under the snow cloud's base. Both regions are snow alone.
 * `--pose=` replaces the pose, for finding new regions.
 */
const VIEWS: Record<string, View> = {
  clear: { pose: '46.3905,9.9745,150,46.3775,9.9580', regions: { left: [360, 780, 420, 240], right: [1500, 690, 300, 150] } },
  snow: { pose: '46.4135,9.9905,260,46.3800,9.9620', regions: { left: [60, 930, 480, 120], right: [930, 870, 300, 150] } },
}
const viewFor = (weather: string): View => {
  const view = VIEWS[weather] ?? VIEWS.snow!
  const pose = flags.get('pose')
  return pose ? { ...view, pose } : view
}

interface Stat { value: number; spread: number; low: number; high: number; saturation: number; cool: number }

function regionStat(png: PNG, [x0, y0, w, h]: Rect): Stat {
  const values: number[] = []
  let saturation = 0
  let cool = 0
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * png.width + x) * 4
      const r = png.data[i]! / 255
      const g = png.data[i + 1]! / 255
      const b = png.data[i + 2]! / 255
      const top = Math.max(r, g, b)
      values.push(top)
      saturation += top > 0 ? (top - Math.min(r, g, b)) / top : 0
      cool += b - r
    }
  }
  values.sort((a, b) => a - b)
  const n = values.length
  const at = (q: number) => 100 * values[Math.min(n - 1, Math.floor(q * n))]!
  const value = (100 * values.reduce((s, v) => s + v, 0)) / n
  return { value, spread: at(0.9) - at(0.1), low: at(0.1), high: at(0.9), saturation: (100 * saturation) / n, cool: (100 * cool) / n }
}

interface ShotWindow {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __setShot?: (search: string) => void
}

const results: Record<string, Record<Region, Stat> & { gap: number }> = {}
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
// `--site=<folder>`: serve another built site, such as a saved build from before a change.
const site = flags.get('site')
let server: ChildProcess | null = await (site ? startServer(port, origin, true, site) : startServer(port, origin, true))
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
    for (const time of times) {
      const view = viewFor(weather)
      const search = `?shot=1&tier=high&life=0&weather=${weather}&time=${time}&pose=${view.pose}`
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
      const left = regionStat(png, view.regions.left)
      const right = regionStat(png, view.regions.right)
      const key = `${weather} ${time}`
      results[key] = { left, right, gap: right.value - left.value }
      if (flags.has('save')) {
        const full = resolve(outDir, `${weather}-${time}-full.png`)
        writeFileSync(full, buffer)
        spawnSync('convert', [full, '-resize', '640x360', resolve(outDir, `${weather}-${time}.png`)])
        // `--crop=x,y,w,h`: also a full-size cut of the frame, to judge the near detail.
        const crop = flags.get('crop')?.split(',')
        if (crop?.length === 4) spawnSync('convert', [full, '-crop', `${crop[2]}x${crop[3]}+${crop[0]}+${crop[1]}`, resolve(outDir, `${weather}-${time}-crop.png`)])
        spawnSync('rm', [full])
      }
      const line = (s: Stat) => `V${s.value.toFixed(1)} (${s.low.toFixed(0)} to ${s.high.toFixed(0)}) S${s.saturation.toFixed(1)} cool ${s.cool.toFixed(1)}`
      console.log(`${key}${settled ? '' : ' (NOT settled)'}: left ${line(left)}, right ${line(right)}`)
    }
  }
} finally {
  await browser.close()
  stopServer(server)
  server = null
}

const rows = ['| Case | Left V | Left spread | Left S | Left cool | Right V | Right spread | Right S | Right cool | Gap |', '|---|---|---|---|---|---|---|---|---|---|']
for (const [key, s] of Object.entries(results)) {
  rows.push(`| ${key} | ${[s.left.value, s.left.spread, s.left.saturation, s.left.cool, s.right.value, s.right.spread, s.right.saturation, s.right.cool, s.gap].map((n) => n.toFixed(1)).join(' | ')} |`)
}
writeFileSync(resolve(outDir, 'snow.json'), `${JSON.stringify({ views: VIEWS, errors: errors.slice(0, 20), results }, null, 2)}\n`)
writeFileSync(resolve(outDir, 'snow.md'), `${rows.join('\n')}\n`)
console.log(rows.join('\n'))
if (errors.length > 0) console.log('page errors:', errors.slice(0, 5))
