/**
 * Water renders from places no flight preset reaches.
 *
 *   npx tsx scripts/water-shots.ts [--lake=bianco] [--time=noon] [--step=step9]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { loadWorldData } from '../app/engine/world-data'
import { ATLAS_METRES, DepthAtlas } from '../app/engine/water/depth-atlas'
import { atlasOptions, lakeSurfaces } from '../app/engine/water/lakes'
import { glArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'

// The page's hooks, as far as this script uses them. Scripts have no DOM types.
declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __sceneStats?: () => Record<string, number | string>
  __flyer?: {
    state(): Record<string, number>
    teleport(x: number, y: number, z: number, heading: number, pitch?: number): void
    hold(): void
  }
}

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const TIMEOUT_MS = 240_000

function flag(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

interface Pose {
  name: string
  x: number
  y: number
  z: number
  heading: number
  pitch: number
}

async function poses(lake: string): Promise<Pose[]> {
  const bytes = async (path: string) => {
    const b = readFileSync(join(ROOT, 'public', path))
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
  }
  const data = await loadWorldData(bytes)
  const atlas = new DepthAtlas(data.lakes.metres('coords'), data.lakes.raw.offsets as Int32Array, lakeSurfaces(data.lakes), atlasOptions(data.lakes))
  atlas.fillDepth(data.field)
  const rect = atlas.rects[atlas.rectOf(data.lakes.header.names.indexOf(lake === 'poschiavo' ? 'Lago di Poschiavo' : 'Lago Bianco'))]!
  if (lake === 'poschiavo') {
    const cx = rect.x0 + ((rect.w - 1) * ATLAS_METRES) / 2
    const cz = rect.z0 + ((rect.h - 1) * ATLAS_METRES) / 2
    const x = cx
    const z = rect.z0 + 120
    const up = 260
    const run = cz - z
    return [{ name: 'overview', x, y: rect.surface + up, z, heading: Math.atan2(-(cx - x), -(cz - z)), pitch: Math.atan2(-up, run) }]
  }
  const shoreAt = (i: number, j: number) => atlas.shore[(rect.v + j) * atlas.width + rect.u + i]!
  // Along much of the shore the 20 m DEM holds the bank above the drawn water, so the shallow view
  // looks for ground 0.5 to 2 m under the surface.
  let deep = { i: 0, j: 0, d: -Infinity }
  let shallow = { i: 0, j: 0, d: Infinity }
  for (let j = 1; j < rect.h - 1; j++) {
    for (let i = 1; i < rect.w - 1; i++) {
      const d = shoreAt(i, j)
      if (d > deep.d) deep = { i, j, d }
      const depth = atlas.dem[(rect.v + j) * atlas.width + rect.u + i]!
      if (d > 10 && d < 30 && depth > 0.5 && depth < 2 && Math.abs(d - 15) < Math.abs(shallow.d - 15)) shallow = { i, j, d }
    }
  }
  const world = (i: number, j: number) => ({ x: rect.x0 + i * ATLAS_METRES, z: rect.z0 + j * ATLAS_METRES })
  const d0 = world(deep.i, deep.j)
  const s0 = world(shallow.i, shallow.j)
  const gx = shoreAt(shallow.i + 1, shallow.j) - shoreAt(shallow.i - 1, shallow.j)
  const gz = shoreAt(shallow.i, shallow.j + 1) - shoreAt(shallow.i, shallow.j - 1)
  const toShore = Math.atan2(gx, gz)
  return [
    { name: 'below-level', x: d0.x, y: rect.surface - 1.5, z: d0.z, heading: 0.6, pitch: 0 },
    { name: 'below-up', x: d0.x, y: rect.surface - 4, z: d0.z, heading: 0.6, pitch: 1.0 },
    { name: 'shore-3m', x: s0.x, y: rect.surface + 3, z: s0.z, heading: toShore, pitch: -0.3 },
  ]
}

const time = flag('time', 'noon')
const step = flag('step', 'step9')
const outDir = resolve(ROOT, 'renders', step)
mkdirSync(outDir, { recursive: true })
const lake = flag('lake', 'bianco')
const list = await poses(lake)
console.log(list.map((p) => `${p.name} ${p.x.toFixed(0)} ${p.y.toFixed(1)} ${p.z.toFixed(0)}`).join('\n'))

const port = process.env.SHOTS_PORT ? Number(process.env.SHOTS_PORT) : await findFreePort()
const origin = `http://127.0.0.1:${port}`
let server: ChildProcess | null = null
if (!(await isServingBernina(origin))) server = await startServer(port, origin, false)

const browser = await chromium.launch({ args: glArgs() })
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(e.message))
  const preset = lake === 'poschiavo' ? 'poschiavo' : 'lagobianco'
  const url = `${origin}/?preset=${preset}&time=${time}&weather=clear&cam=fly&shot=1`
  await page.goto(url, { waitUntil: 'load', timeout: TIMEOUT_MS })
  await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: TIMEOUT_MS })
  await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: TIMEOUT_MS })
  for (const pose of list) {
    const started = Date.now()
    errors.length = 0
    await page.evaluate((p) => {
      window.__flyer!.teleport(p.x, p.y, p.z, p.heading, p.pitch)
      window.__flyer!.hold()
    }, pose)
    // Two 5 Hz ticks and a few frames, so the lights and fog follow the move.
    await page.waitForTimeout(1500)
    const base = `${preset}-water-${pose.name}-${time}`
    await page.screenshot({ path: join(outDir, `${base}.png`) })
    const stats = await page.evaluate(() => window.__sceneStats?.() ?? {})
    const flyer = await page.evaluate(() => window.__flyer?.state() ?? {})
    writeFileSync(
      join(outDir, `${base}.json`),
      `${JSON.stringify({ url, pose, flyer, ...stats, consoleErrors: [...errors] }, null, 2)}\n`,
    )
    console.log(`${base}  ${((Date.now() - started) / 1000).toFixed(1)}s  drawCalls ${stats.drawCalls}  errors ${errors.length}`)
  }
} finally {
  await browser.close()
  stopServer(server)
}
