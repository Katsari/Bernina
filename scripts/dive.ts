/**
 * Scripted dives into Lago Bianco and Lago di Poschiavo, checking every frame with the eye under
 * the surface: under water from the first frame, and, in the first metre, the colour of the
 * water's churn and fog rather than a dry bed.
 *
 *   npx tsx scripts/dive.ts [--built] [--shots] [--splash] [--step=weather]
 *
 * `--splash` saves one 1600 by 900 frame a third of a second after the eye goes
 * into Lago di Poschiavo: the churn clearing and the bubbles rising.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { loadWorldData } from '../app/engine/world-data'
import { ATLAS_METRES, DepthAtlas } from '../app/engine/water/depth-atlas'
import { atlasOptions, lakeSurfaces } from '../app/engine/water/lakes'
import { glArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'

interface FrameRow {
  /** Eye height over the surface, in metres, of the pose this frame drew. */
  above: number
  underwater: number
  pixel: [number, number, number]
  fog: [number, number, number]
}

// The page's hooks, as far as this script uses them. Scripts have no DOM types.
declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __flyer?: {
    teleport(x: number, y: number, z: number, heading: number, pitch?: number): void
    hold(): void
  }
  __water?: { state(): { underwater: number; color: [number, number, number] } }
  __lightning?: (hold?: boolean) => void
  __afterRender?: () => void
  __dive?: { rows: FrameRow[]; done: boolean }
  requestAnimationFrame(cb: (t: number) => void): number
}
declare const document: { querySelector(s: string): { getContext(k: string): unknown; width: number; height: number } | null }

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const TIMEOUT_MS = 240_000
/** Dive speeds in m/s: a slow sink, the low cruise, and a steep dive from height at full throttle. */
const SPEEDS = { slow: 4, normal: 15, top: 60 }
/** Dive angle below the horizon, in radians (about 34 degrees). */
const PITCH = -0.6
const HEADING = 0.6

function flag(name: string): string | null {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))
  if (!hit) return null
  return hit.includes('=') ? hit.slice(name.length + 3) : 'true'
}

interface Lake {
  preset: string
  name: string
  surface: number
  x: number
  z: number
  depth: number
}

async function lakes(): Promise<Lake[]> {
  const bytes = async (path: string) => {
    const b = readFileSync(join(ROOT, 'public', path))
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
  }
  const data = await loadWorldData(bytes)
  const atlas = new DepthAtlas(data.lakes.metres('coords'), data.lakes.raw.offsets as Int32Array, lakeSurfaces(data.lakes), atlasOptions(data.lakes))
  atlas.fillDepth(data.field)
  return [
    ['lagobianco', 'Lago Bianco'],
    ['poschiavo', 'Lago di Poschiavo'],
  ].map(([preset, name]) => {
    const rect = atlas.rects[atlas.rectOf(data.lakes.header.names.indexOf(name!))]!
    let best = { i: 0, j: 0, d: -Infinity }
    for (let j = 1; j < rect.h - 1; j++) {
      for (let i = 1; i < rect.w - 1; i++) {
        const d = atlas.shore[(rect.v + j) * atlas.width + rect.u + i]!
        if (d > best.d) best = { i, j, d }
      }
    }
    const k = (rect.v + best.j) * atlas.width + rect.u + best.i
    return {
      preset: preset!,
      name: name!,
      surface: rect.surface,
      x: rect.x0 + best.i * ATLAS_METRES,
      z: rect.z0 + best.j * ATLAS_METRES,
      depth: atlas.depth[k]!,
    }
  })
}

/**
 * Counts draw calls and calls `__afterRender` after any animation frame
 * that drew, so the read pixel is the frame just drawn.
 */
function installHooks(): void {
  const w = window as unknown as Record<string, unknown>
  const proto = (w.WebGL2RenderingContext as { prototype: Record<string, (...a: unknown[]) => unknown> }).prototype
  let draws = 0
  for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
    const original = proto[name]!
    proto[name] = function (this: unknown, ...args: unknown[]) {
      draws++
      return original.apply(this, args)
    }
  }
  const raf = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = (cb) =>
    raf((t: number) => {
      const before = draws
      cb(t)
      if (draws !== before) window.__afterRender?.()
    })
}

async function dive(page: Page, lake: Lake, speed: number): Promise<FrameRow[]> {
  const bottom = lake.surface - Math.min(6, Math.max(lake.depth - 2, 1.5))
  const startAbove = 30
  const run = startAbove / Math.tan(-PITCH)
  // Heading h looks along (-sin h, -cos h), as the flyer defines it.
  const dx = -Math.sin(HEADING)
  const dz = -Math.cos(HEADING)
  const start = { x: lake.x - dx * run, y: lake.surface + startAbove, z: lake.z - dz * run }
  const dir = { x: dx * Math.cos(PITCH), y: Math.sin(PITCH), z: dz * Math.cos(PITCH) }
  return page.evaluate(
    ({ start, dir, speed, surface, bottom, heading, pitch }) =>
      new Promise<FrameRow[]>((done) => {
        const canvas = document.querySelector('canvas')!
        const gl = canvas.getContext('webgl2') as {
          readPixels(x: number, y: number, w: number, h: number, f: number, t: number, out: Uint8Array): void
          RGBA: number
          UNSIGNED_BYTE: number
        }
        const rows: FrameRow[] = []
        const px = new Uint8Array(4)
        let t0 = -1
        let lastY = start.y
        const place = (y: number, x: number, z: number) => {
          window.__flyer!.teleport(x, y, z, heading, pitch)
          window.__flyer!.hold()
          lastY = y
        }
        place(start.y, start.x, start.z)
        // Two 5 Hz ticks at the start pose, as a flyer arriving there would have.
        setTimeout(() => {
          window.__afterRender = () => {
            if (t0 >= 0) {
              gl.readPixels(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
              const s = window.__water!.state()
              rows.push({ above: lastY - surface, underwater: s.underwater, pixel: [px[0]!, px[1]!, px[2]!], fog: s.color })
            } else t0 = performance.now()
            const d = ((performance.now() - t0) / 1000) * speed
            const y = start.y + dir.y * d
            if (y < bottom) {
              window.__afterRender = undefined
              done(rows)
              return
            }
            place(y, start.x + dir.x * d, start.z + dir.z * d)
          }
        }, 500)
      }),
    { start, dir, speed, surface: lake.surface, bottom, heading: HEADING, pitch: PITCH },
  )
}

function toSrgb(c: number): number {
  const v = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
  return Math.round(Math.min(Math.max(v, 0), 1) * 255)
}

/** Metres under the surface over which the view is still churned white and fogged close in; deeper, a clear lake shows its green bed, plants and fish. */
const CHURNED = 1

function judge(row: FrameRow): string | null {
  if (row.above >= 0) return null
  if (row.underwater < 0.99) return `underwater ${row.underwater.toFixed(2)}`
  if (row.above < -CHURNED) return null
  const [r, g, b] = row.pixel
  // The meadow and a dry bed are green: green well over both red and blue.
  // Both water fogs are teal, with blue close to green.
  if (g > r * 1.15 && g > b * 1.25) return `green pixel ${row.pixel.join(',')}`
  // The dive's white churn of bubbles and foam: bright and nearly grey.
  if (Math.min(r, g, b) > 150 && Math.max(r, g, b) - Math.min(r, g, b) < 40) return null
  const fogLinear = row.fog.map((c) => Math.round(Math.min(c, 1) * 255))
  const fogSrgb = row.fog.map(toSrgb)
  // Under water the fog is lighter looking up and darker looking down (`uLookUnder`): the same hue at another brightness.
  const dist = (f: number[]) => {
    const k = Math.min(1.35, Math.max(0.65, (r + g + b) / Math.max(f[0]! + f[1]! + f[2]!, 1)))
    return Math.abs(r - f[0]! * k) + Math.abs(g - f[1]! * k) + Math.abs(b - f[2]! * k)
  }
  const near = Math.min(dist(fogLinear), dist(fogSrgb))
  if (near > 90) return `pixel ${row.pixel.join(',')} far from fog ${fogSrgb.join(',')} (${near})`
  return null
}

const step = flag('step') ?? 'weather'
const built = flag('built') === 'true'
const shots = flag('shots') === 'true'
const splash = flag('splash') === 'true'
const outDir = resolve(ROOT, 'renders', step)
mkdirSync(outDir, { recursive: true })
const list = await lakes()

const port = process.env.SHOTS_PORT ? Number(process.env.SHOTS_PORT) : await findFreePort()
const origin = `http://127.0.0.1:${port}`
let server: ChildProcess | null = null
if (!(await isServingBernina(origin))) server = await startServer(port, origin, built)

let failed = 0
const browser = await chromium.launch({ args: glArgs() })
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  // tsx names inner functions with an `__name` helper that the page lacks.
  await page.addInitScript('window.__name = (f) => f')
  await page.addInitScript(installHooks)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  // A shader that fails to compile is logged, not thrown.
  page.on('console', (m) => {
    if (m.type() === 'error' && /WebGLProgram|shader|GLSL/i.test(m.text())) errors.push(m.text().slice(0, 400))
  })
  for (const lake of list) {
    const url = `${origin}/?preset=${lake.preset}&time=noon&weather=clear&cam=fly&shot=1`
    await page.goto(url, { waitUntil: 'load', timeout: TIMEOUT_MS })
    await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: TIMEOUT_MS })
    await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: TIMEOUT_MS })
    console.log(`${lake.name}: surface ${lake.surface.toFixed(1)}, entry (${lake.x.toFixed(0)}, ${lake.z.toFixed(0)}), ${lake.depth.toFixed(1)} m deep`)
    for (const [name, speed] of Object.entries(SPEEDS)) {
      const rows = await dive(page, lake, speed)
      const under = rows.filter((r) => r.above < 0)
      const bad = under.map((r) => [r, judge(r)] as const).filter(([, why]) => why)
      console.log(`  ${name.padEnd(6)} ${String(speed).padStart(2)} m/s  frames ${rows.length}, under water ${under.length}, bad ${bad.length}`)
      for (const [r, why] of bad.slice(0, 5)) console.log(`    ${r.above.toFixed(2)} m: ${why}`)
      if (under.length === 0) console.log('    no frame under the surface: the dive did not reach the water')
      if (bad.length > 0 || under.length === 0) failed++
    }
  }
  if (errors.length) {
    console.log(`page errors: ${errors.join(' | ')}`)
    failed++
  }

  if (splash) {
    await page.setViewportSize({ width: 1600, height: 900 })
    const lake = list[1]!
    await page.goto(`${origin}/?preset=${lake.preset}&time=noon&weather=clear&cam=fly&shot=1`, { waitUntil: 'load', timeout: TIMEOUT_MS })
    await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: TIMEOUT_MS })
    await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: TIMEOUT_MS })
    const at = (y: number) => page.evaluate((p) => {
      window.__flyer!.teleport(p.x, p.y, p.z, 0.6, -0.25)
      window.__flyer!.hold()
    }, { x: lake.x, y, z: lake.z })
    await at(lake.surface + 1.5)
    await page.waitForTimeout(1200)
    await at(lake.surface - 1.3)
    await page.waitForTimeout(330)
    await page.screenshot({ path: join(outDir, 'poschiavo-dive-splash.png') })
    console.log(`splash in ${outDir}`)
  }

  if (shots) {
    await page.setViewportSize({ width: 1600, height: 900 })
    const bianco = list[0]!
    const url = `${origin}/?preset=lagobianco&time=golden&weather=storm&cam=fly&shot=1`
    await page.goto(url, { waitUntil: 'load', timeout: TIMEOUT_MS })
    await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: TIMEOUT_MS })
    await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: TIMEOUT_MS })
    await page.evaluate(() => window.__lightning!(true))
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(outDir, 'lagobianco-storm-flash-golden.png') })
    await page.evaluate(() => window.__lightning!(false))
    await page.evaluate((p) => {
      window.__flyer!.teleport(p.x, p.y, p.z, 0.6, 0)
      window.__flyer!.hold()
    }, { x: bianco.x, y: bianco.surface - 1.2, z: bianco.z })
    await page.waitForTimeout(1500)
    await page.screenshot({ path: join(outDir, 'lagobianco-under-surface-golden-storm.png') })
    console.log(`shots in ${outDir}`)
  }
} finally {
  await browser.close()
  stopServer(server)
}
writeFileSync(join(outDir, 'dive.json'), `${JSON.stringify({ failed }, null, 2)}\n`)
console.log(failed ? `FAIL: ${failed} dive(s) failed` : 'PASS: every frame under the surface shows the water')
process.exit(failed ? 1 : 0)
