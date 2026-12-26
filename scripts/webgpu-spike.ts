/**
 * Measures the game at `/` (`app/engine/api/start.ts`) on the machine's GPU
 * at 1920 by 1080 unless `--size` says otherwise, vsync off, one page per configuration, once the view has
 * settled: mean frame time and GPU ms per pass from `window.__engine.measure`.
 *
 *   npm run webgpu-spike -- [--only=high] [--frames=200] [--query=preset=alpgrum&time=golden] [--size=1920x1080] [--label=name] [--shot [--clip=x,y,w,h]] [--built]
 *
 * Writes `artifacts/webgpu-spike/<config>.json`, and with `--shot` one PNG per
 * configuration. `--built` serves `.output/public` instead of the dev server.
 * `--size` sets the viewport, and `--label` goes into the file names so runs
 * at other poses or sizes do not overwrite each other.
 */
import type { ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { webgpuArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'

declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __sceneStats?: () => Record<string, number | string>
  __engine?: { measure(frames: number): Promise<unknown> }
}

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const frames = Number(flags.get('frames') ?? 200)

const CONFIGS: Record<string, string> = {
  high: 'tier=high',
  ultra: 'tier=ultra',
  'webgl2-high': 'tier=high&backend=webgl',
}
const extra = flags.get('query') ?? ''
const shot = flags.has('shot')
/** `--clip=x,y,w,h` saves only that part of the view, for a cheap check of one spot. */
const clip = flags.get('clip')?.split(',').map(Number)
/** ms the view may take to settle before it is measured anyway. */
const SETTLE_MS = 90_000
const only = flags.get('only')?.split(',')
const outDir = resolve(ROOT, 'artifacts/webgpu-spike')
const [viewWidth, viewHeight] = (flags.get('size') ?? '1920x1080').split('x').map(Number)
const label = flags.get('label')
mkdirSync(outDir, { recursive: true })

const port = Number(process.env.SHOTS_PORT ?? 0) || (await findFreePort())
const origin = `http://127.0.0.1:${port}`
let server: ChildProcess | null = null
if (!(await isServingBernina(origin))) server = await startServer(port, origin, flags.has('built'))
process.once('exit', () => stopServer(server))

const browser = await chromium.launch({ args: [...webgpuArgs(), '--disable-gpu-vsync', '--disable-frame-rate-limit', '--hide-scrollbars'] })
try {
  for (const [config, search] of Object.entries(CONFIGS)) {
    if (only && !only.includes(config)) continue
    const name = label ? `${config}-${label}` : config
    const context = await browser.newContext({ viewport: { width: viewWidth ?? 1920, height: viewHeight ?? 1080 }, deviceScaleFactor: 1 })
    context.setDefaultTimeout(180_000)
    const page = await context.newPage()
    const errors: string[] = []
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`) })
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    const query = [search, extra].filter(Boolean).join('&')
    // The HUD's tips and intro stay out of automated runs, since the browser reports `navigator.webdriver`.
    await page.goto(`${origin}/?${query}`)
    let result: unknown = null
    let settled = false
    // The dev server reloads the page once when it first bundles three/webgpu.
    for (let attempt = 0; attempt < 3 && result === null; attempt++) {
      try {
        await page.waitForFunction(() => window.__sceneReady === true || String(window.__sceneStats?.().loadError ?? '') !== '')
        const failure = await page.evaluate(() => String(window.__sceneStats?.().loadError ?? ''))
        if (failure) {
          result = { error: failure }
          break
        }
        settled = await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: SETTLE_MS }).then(() => true, () => false)
        result = await page.evaluate(async (n) => {
          await new Promise((r) => setTimeout(r, 2000))
          return window.__engine!.measure(n)
        }, frames)
      } catch (error) {
        if (!/destroyed|navigat/i.test(String(error))) throw error
        await page.waitForLoadState('load')
      }
    }
    const stats = await page.evaluate(() => window.__sceneStats?.() ?? {})
    const gpu = await page.evaluate(() => ({ webgpu: 'gpu' in navigator }))
    if (shot) await page.screenshot({ path: resolve(outDir, `${name}.png`), ...(clip?.length === 4 ? { clip: { x: clip[0]!, y: clip[1]!, width: clip[2]!, height: clip[3]! } } : {}) })
    const report = { name, search: query, gpu, settled, result, stats, errors: errors.slice(0, 20) }
    writeFileSync(resolve(outDir, `${name}.json`), `${JSON.stringify(report, null, 2)}\n`)
    console.log(name, settled ? 'settled' : 'not settled', JSON.stringify(result), errors.slice(0, 5))
    await context.close()
  }
} finally {
  await browser.close()
  stopServer(server)
}
