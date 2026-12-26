/**
 * Renders of the track bed, stone viaducts and fences from poses no flight preset reaches.
 *
 *   npx tsx scripts/bridge-shots.ts [--step=track-bed] [--time=noon] [--only=a,b] [--size=1600x900] [--suffix=-before]
 *
 * `SHOTS_GPU=1` renders on the GPU, `SHOTS_BUILT=1` serves `.output/public`, `SHOTS_PORT` reuses a
 * running server.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { Vector3 } from 'three'
import { toWorld } from '../app/engine/geo'
import { arcOfChainage, lineTimetable } from '../app/engine/train/layout'
import { timeAtArc } from '../app/engine/train/timetable'
import { loadWorldData } from '../app/engine/world-data'
import { planFences } from '../app/engine/systems/track/fences'
import { loopChainages } from '../app/engine/train/layout'
import { layOutBuildings } from '../app/engine/systems/buildings'
import { createSite } from '../app/engine/foliage/placement'
import { glArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'

declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __sceneStats?: () => Record<string, number | string>
  __flyer?: {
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
  /** Timetable seconds that put train 0 in the picture, or null for the default. */
  trainTime: number | null
}

const bytes = async (path: string) => {
  const b = readFileSync(join(ROOT, 'public', path))
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}
const data = await loadWorldData(bytes)
const { line, field } = data
const table = lineTimetable(line)
const buildings = layOutBuildings(data.buildings, field).layout
const site = createSite(field, data.forest, data.glacier, data.lakes, line, (x, z) => buildings.topAt(x, z) > -Infinity)

function look(name: string, eye: Vector3, at: Vector3, trainTime: number | null = null): Pose {
  const dx = at.x - eye.x
  const dz = at.z - eye.z
  return {
    name,
    x: eye.x,
    y: eye.y,
    z: eye.z,
    heading: Math.atan2(-dx, -dz),
    pitch: Math.atan2(at.y - eye.y, Math.hypot(dx, dz)),
    trainTime,
  }
}

function bridgeNear(lat: number, lon: number): { start: number; end: number; mid: number } {
  const target = toWorld(lat, lon)
  const p = new Vector3()
  let best = line.bridges[0]!
  let bestD = Infinity
  for (const bridge of line.bridges) {
    line.pointAtChainage((bridge.start + bridge.end) / 2, p)
    const d = Math.hypot(p.x - target.x, p.z - target.z)
    if (d < bestD) {
      bestD = d
      best = bridge
    }
  }
  return { start: best.start, end: best.end, mid: (best.start + best.end) / 2 }
}

function frameAt(chainage: number): { p: Vector3; right: Vector3 } {
  const p = line.pointAtChainage(chainage, new Vector3())
  const t = line.tangentAtChainage(chainage, new Vector3())
  const l = Math.hypot(t.x, t.z) || 1
  return { p, right: new Vector3(-t.z / l, 0, t.x / l) }
}

function poses(): Pose[] {
  const list: Pose[] = []
  // Brusio: the loop centre is the `brusio` world preset's point.
  const brusio = bridgeNear(46.2538732, 10.1279388)
  const centre = toWorld(46.2542175, 10.1278742)
  const mid = frameAt(brusio.mid).p
  const out = new Vector3(mid.x - centre.x, 0, mid.z - centre.z).normalize()
  const ground = field.sampleHeight(mid.x, mid.z)
  const low = new Vector3(mid.x, ground + 6, mid.z)
  list.push(look('brusio-150', new Vector3(mid.x + out.x * 120, mid.y + 90, mid.z + out.z * 120), low))
  {
    const eye = new Vector3(mid.x - out.x * 30, 0, mid.z - out.z * 30)
    eye.y = field.sampleHeight(eye.x, eye.z) + 3
    list.push(look('brusio-30', eye, new Vector3(mid.x, ground + 7, mid.z)))
  }
  {
    const pila = bridgeNear(46.3750444, 10.0421442)
    const { p, right } = frameAt(pila.mid)
    const g = field.sampleHeight(p.x, p.z)
    // From the lower side of the slope, so the arches are not hidden behind the hill.
    const side = field.sampleHeight(p.x + right.x * 40, p.z + right.z * 40) < field.sampleHeight(p.x - right.x * 40, p.z - right.z * 40) ? 1 : -1
    const eye = new Vector3(p.x + right.x * side * 60, 0, p.z + right.z * side * 60)
    eye.y = Math.max(field.sampleHeight(eye.x, eye.z) + 8, p.y + 6)
    list.push(look('valdapila-60', eye, new Vector3(p.x, (p.y + g) / 2, p.z)))
  }
  {
    const bianco = bridgeNear(46.4049825, 10.0246606)
    const { p, right } = frameAt(bianco.mid)
    const eye = new Vector3(p.x + right.x * 45, 0, p.z + right.z * 45)
    eye.y = Math.max(field.sampleHeight(eye.x, eye.z) + 6, p.y + 8)
    list.push(look('lagobianco-steel-45', eye, p))
  }
  {
    const chainage = 14900
    const { p, right } = frameAt(chainage)
    const eye = new Vector3(p.x + right.x * 10, 0, p.z + right.z * 10)
    eye.y = field.sampleHeight(eye.x, eye.z) + 3
    const ahead = frameAt(chainage + 14).p
    list.push(look('bed-10m-train', eye, new Vector3(ahead.x, ahead.y + 0.6, ahead.z), timeAtArc(table, arcOfChainage(line, chainage - 30))))
  }
  {
    const station = line.stations.find((s) => s.name === 'Poschiavo')!
    const { p, right } = frameAt(station.chainage)
    const eye = new Vector3(p.x + right.x * 45, 0, p.z + right.z * 45)
    eye.y = field.sampleHeight(eye.x, eye.z) + 30
    list.push(look('poschiavo-station', eye, p))
  }
  {
    const run = planFences(line, site, loopChainages(line)).runs.find((r) => r.start > 22800) ?? null
    if (run) {
      const chainage = run.start + Math.min(60, (run.end - run.start) / 2)
      const { p, right } = frameAt(chainage)
      const side = run.side
      const eye = new Vector3(p.x + right.x * side * 18, 0, p.z + right.z * side * 18)
      eye.y = field.sampleHeight(eye.x, eye.z) + 4
      const at = frameAt(chainage + 25)
      list.push(look('fence', eye, new Vector3(at.p.x + at.right.x * side * 5, at.p.y, at.p.z + at.right.z * side * 5)))
    }
  }
  return list
}

const time = flag('time', 'noon')
const step = flag('step', 'track-bed')
const suffix = flag('suffix', '')
const only = flag('only', '').split(',').filter(Boolean)
const [width, height] = flag('size', '1600x900').split('x').map(Number) as [number, number]
const outDir = resolve(ROOT, 'renders', step)
mkdirSync(outDir, { recursive: true })
const list = poses().filter((pose) => only.length === 0 || only.includes(pose.name))
console.log(list.map((p) => `${p.name} ${p.x.toFixed(0)} ${p.y.toFixed(1)} ${p.z.toFixed(0)}`).join('\n'))

const built = process.env.SHOTS_BUILT === '1'
const port = process.env.SHOTS_PORT ? Number(process.env.SHOTS_PORT) : await findFreePort()
const origin = `http://127.0.0.1:${port}`
let server: ChildProcess | null = null
if (!(await isServingBernina(origin))) server = await startServer(port, origin, built)

const browser = await chromium.launch({ args: glArgs() })
try {
  const page = await browser.newPage({ viewport: { width, height } })
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(e.message))
  for (const pose of list) {
    const started = Date.now()
    errors.length = 0
    const train = pose.trainTime === null ? '' : `&trainTime=${pose.trainTime.toFixed(0)}`
    const url = `${origin}/?preset=brusio&time=${time}&weather=clear&cam=fly&shot=1${train}`
    await page.goto(url, { waitUntil: 'load', timeout: TIMEOUT_MS })
    await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: TIMEOUT_MS })
    await page.evaluate((p) => {
      window.__flyer!.teleport(p.x, p.y, p.z, p.heading, p.pitch)
      window.__flyer!.hold()
    }, pose)
    await page.waitForTimeout(1500)
    await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: TIMEOUT_MS })
    await page.waitForTimeout(1500)
    const base = `${pose.name}-${time}${suffix}`
    await page.screenshot({ path: join(outDir, `${base}.png`) })
    const stats = await page.evaluate(() => window.__sceneStats?.() ?? {})
    writeFileSync(join(outDir, `${base}.json`), `${JSON.stringify({ url, pose, ...stats, consoleErrors: [...errors] }, null, 2)}\n`)
    console.log(`${base}  ${((Date.now() - started) / 1000).toFixed(1)}s  drawCalls ${stats.drawCalls}  triangles ${stats.triangles}  errors ${errors.length}`)
  }
} finally {
  await browser.close()
  stopServer(server)
}
