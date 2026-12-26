/**
 * Lake and river shore renders from poses worked out from the data.
 *
 *   npx tsx scripts/shore-shots.ts [--step=shore] [--size=800x450] [--prefix=after] [--built]
 */
import { mkdirSync, readFileSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { unpack, type PolygonHeader } from '../app/engine/data/unpack'
import { loadWorldData } from '../app/engine/world-data'
import { ATLAS_METRES, DepthAtlas } from '../app/engine/water/depth-atlas'
import { atlasOptions, lakeSurfaces } from '../app/engine/water/lakes'
import { glArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'

declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __flyer?: { teleport(x: number, y: number, z: number, heading: number, pitch?: number): void; hold(): void }
}

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const TIMEOUT_MS = 300_000

function flag(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

interface Pose {
  name: string
  time: string
  x: number
  y: number
  z: number
  heading: number
  pitch: number
}

const bytes = async (path: string) => {
  const b = readFileSync(join(ROOT, 'public', path))
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}
const data = await loadWorldData(bytes)
const atlas = new DepthAtlas(data.lakes.metres('coords'), data.lakes.raw.offsets as Int32Array, lakeSurfaces(data.lakes), atlasOptions(data.lakes))
const names = data.lakes.header.names
const rectOf = (name: string) => atlas.rects[atlas.rectOf(names.indexOf(name))]!

function look(name: string, time: string, x: number, y: number, z: number, tx: number, ty: number, tz: number): Pose {
  const dx = tx - x
  const dz = tz - z
  return { name, time, x, y, z, heading: Math.atan2(-dx, -dz), pitch: Math.atan2(ty - y, Math.hypot(dx, dz)) }
}

function shorePoint(name: string, d: number, ax: number, az: number): { x: number; z: number; gx: number; gz: number } {
  const r = rectOf(name)
  const k = atlas.rects.indexOf(r)
  let best = { x: 0, z: 0, score: -Infinity }
  for (let j = 1; j < r.h - 1; j++) {
    for (let i = 1; i < r.w - 1; i++) {
      const x = r.x0 + i * ATLAS_METRES
      const z = r.z0 + j * ATLAS_METRES
      if (Math.abs(atlas.shoreIn(k, x, z) - d) > 3) continue
      const score = x * ax + z * az
      if (score > best.score) best = { x, z, score }
    }
  }
  const gx = atlas.shoreIn(k, best.x + 4, best.z) - atlas.shoreIn(k, best.x - 4, best.z)
  const gz = atlas.shoreIn(k, best.x, best.z + 4) - atlas.shoreIn(k, best.x, best.z - 4)
  const gl = Math.hypot(gx, gz) || 1
  return { x: best.x, z: best.z, gx: gx / gl, gz: gz / gl }
}

const poses: Pose[] = []
{
  const r = rectOf('Lago Bianco')
  const s = shorePoint('Lago Bianco', 0, -1, 0)
  poses.push(look('bianco-shore-20m', 'noon', s.x + s.gx * 20, r.surface + 5, s.z + s.gz * 20, s.x, r.surface, s.z))
  poses.push(look('bianco-150m', 'noon', s.x + s.gx * 150, r.surface + 150, s.z + s.gz * 150 + 60, s.x, r.surface, s.z))
}
{
  const r = rectOf('Lej Pitschen')
  const cx = r.x0 + ((r.w - 1) * ATLAS_METRES) / 2
  const cz = r.z0 + ((r.h - 1) * ATLAS_METRES) / 2
  poses.push(look('tarn-above', 'noon', cx + 40, r.surface + 140, cz + 60, cx, r.surface, cz))
}
{
  const r = rectOf('Lej Minor')
  const s = shorePoint('Lej Minor', -30, 0, 1)
  const cx = r.x0 + ((r.w - 1) * ATLAS_METRES) / 2
  const cz = r.z0 + ((r.h - 1) * ATLAS_METRES) / 2
  poses.push(look('tarn-30m-dusk', 'dusk', s.x, r.surface + 6, s.z, cx, r.surface, cz))
}
{
  const r = rectOf('Lago di Poschiavo')
  const s = shorePoint('Lago di Poschiavo', 0, -1, 0)
  poses.push(look('poschiavo-shore', 'noon', s.x + s.gx * 30, r.surface + 8, s.z + s.gz * 30, s.x, r.surface, s.z))
}
{
  const r = rectOf('Lago di Poschiavo')
  const k = atlas.rects.indexOf(r)
  const rivers = unpack<PolygonHeader>(await bytes('/data/rivers.bin'))
  const coords = rivers.metres('coords')
  const offsets = rivers.raw.offsets as Int32Array
  let mouth = { x: 0, z: Infinity }
  for (let p = 0; p + 1 < offsets.length; p++) {
    if (!['Poschiavino', 'Torrente Poschiavino'].includes(rivers.header.names[p] ?? '')) continue
    for (let v = offsets[p]!; v < offsets[p + 1]!; v++) {
      const x = coords[v * 2]!
      const z = coords[v * 2 + 1]!
      const d = atlas.shoreIn(k, x, z)
      if (d > -40 && d < 0 && z < mouth.z) mouth = { x, z }
    }
  }
  poses.push(look('poschiavino-mouth', 'noon', mouth.x + 30, r.surface + 25, mouth.z + 70, mouth.x, r.surface, mouth.z))
}
for (const p of poses) console.log(`${p.name} ${p.x.toFixed(0)} ${p.y.toFixed(1)} ${p.z.toFixed(0)}`)

const step = flag('step', 'shore')
const prefix = flag('prefix', 'after')
const [width, height] = flag('size', '800x450').split('x').map(Number) as [number, number]
const outDir = resolve(ROOT, 'renders', step)
mkdirSync(outDir, { recursive: true })
const built = process.argv.includes('--built')
const port = process.env.SHOTS_PORT ? Number(process.env.SHOTS_PORT) : await findFreePort()
const origin = `http://127.0.0.1:${port}`
let server: ChildProcess | null = null
if (!(await isServingBernina(origin))) server = await startServer(port, origin, built)

const browser = await chromium.launch({ args: glArgs() })
try {
  for (const time of [...new Set(poses.map((p) => p.time))]) {
    const page = await browser.newPage({ viewport: { width, height } })
    page.on('pageerror', (e) => console.error(`page error: ${e.message}`))
    await page.goto(`${origin}/?preset=lagobianco&time=${time}&weather=clear&cam=fly&shot=1`, { waitUntil: 'load', timeout: TIMEOUT_MS })
    await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: TIMEOUT_MS })
    await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: TIMEOUT_MS })
    for (const pose of poses.filter((p) => p.time === time)) {
      await page.evaluate((p) => {
        window.__flyer!.teleport(p.x, p.y, p.z, p.heading, p.pitch)
        window.__flyer!.hold()
      }, pose)
      // The terrain near the new place refines over a few 5 Hz ticks.
      await page.waitForTimeout(4000)
      await page.screenshot({ path: join(outDir, `${prefix}-${pose.name}.png`) })
      console.log(`${prefix}-${pose.name}`)
    }
    await page.close()
  }
} finally {
  await browser.close()
  stopServer(server)
}
