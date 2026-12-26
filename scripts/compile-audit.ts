/**
 * A one-off audit of shader and pipeline compiles, on the built site on the
 * machine's GPU. It measures:
 * - the share of the start spent compiling: main-thread ms of the shader
 *   and pipeline builds and of the systems' precompile draws;
 * - the longest main-thread blocks under the loading screen;
 * - every build after the loading screen lifts, held still at the start,
 *   over the whole line, in a storm at night and riding a train, each with
 *   the frame it landed in.
 *
 *   npm run compile-audit -- [--query=?device=compatibility]
 *
 * Writes `artifacts/perf/compile-audit.json`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { chromium, type Page } from 'playwright'
import { webgpuArgs } from './lib/gl-args'
import { describeLoad, measureQuietly } from './lib/load-gate'
import { formatStartSplit, startSplit, type SceneStats } from './lib/start-split'
import { findFreePort, startServer, stopServer } from './lib/serve'
import { loadWorldData } from '../app/engine/world-data'
import { TrainFleet } from '../app/engine/train/fleet'
import type { LateBuild } from '../app/engine/render/build-watch'

/** Added to the page's URL, to audit a start with other options. */
const QUERY = process.argv.slice(2).find((a) => a.startsWith('--query='))?.slice('--query='.length) ?? ''
/** A frame longer than this is a hitch a player sees. */
const HITCH_MS = 50
/** Metres a second along the line, as `test:world` flies it. */
const SPEED = 800

interface Gap {
  /** ms, `performance.now()`, when the frame before began and when this one did. */
  from: number
  to: number
}
interface LongFrame {
  start: number
  duration: number
  blocking: number
}

/** Frame gaps over 20 ms and long animation frames, recorded in the page from its first script. */
const RECORDER = `(() => {
  window.__auditGaps = []
  window.__auditLong = []
  let last = -1
  const step = (now) => {
    if (last >= 0 && now - last > 20) window.__auditGaps.push({ from: last, to: now })
    last = now
    requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__auditLong.push({ start: e.startTime, duration: e.duration, blocking: e.blockingDuration ?? 0 })
    }).observe({ type: 'long-animation-frame', buffered: true })
  } catch {}
})()`

async function builds(page: Page): Promise<LateBuild[]> {
  return (await page.evaluate('window.__engine.builds()')) as LateBuild[]
}

async function gaps(page: Page): Promise<Gap[]> {
  return (await page.evaluate('window.__auditGaps.splice(0)')) as Gap[]
}

/** The late builds by kind, and the hitches with the builds that ran inside them. */
function lateReport(name: string, late: LateBuild[], frameGaps: Gap[]): Record<string, unknown> {
  const byKind: Record<string, { n: number; ms: number; max: number }> = {}
  for (const b of late) {
    const sum = (byKind[b.kind] ??= { n: 0, ms: 0, max: 0 })
    sum.n++
    sum.ms += b.ms
    sum.max = Math.max(sum.max, b.ms)
  }
  const hitches = frameGaps.filter((g) => g.to - g.from > HITCH_MS).map((g) => {
    const inside = late.filter((b) => b.at >= g.from && b.at < g.to)
    return { ms: Math.round(g.to - g.from), at: Math.round(g.from), buildMs: Math.round(inside.reduce((a, b) => a + b.ms, 0)), builds: inside.map((b) => `${b.kind} ${b.name} ${b.ms}`) }
  })
  const withBuilds = hitches.filter((h) => h.builds.length > 0)
  console.log(`\n== ${name}: ${late.length} builds after the start`)
  for (const [kind, sum] of Object.entries(byKind)) console.log(`  ${kind}: ${sum.n}, ${sum.ms.toFixed(0)} ms, longest ${sum.max.toFixed(0)} ms`)
  console.log(`  ${hitches.length} frames over ${HITCH_MS} ms, ${withBuilds.length} of them with builds inside`)
  for (const h of withBuilds.sort((a, b) => b.ms - a.ms).slice(0, 10)) console.log(`    ${h.ms} ms frame, ${h.buildMs} ms of builds: ${h.builds.slice(0, 6).join(', ')}${h.builds.length > 6 ? ', ...' : ''}`)
  return { byKind, hitches, late }
}

const data = await loadWorldData(async (file) => {
  const buffer = readFileSync(`public${file}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}, { x: 0, z: 0 })
const points = data.line.points
const route: [number, number, number][] = []
for (let i = 0; i < data.line.chainages.length; i += 40) route.push([points[i * 3]!, points[i * 3 + 1]! + 150, points[i * 3 + 2]!])

/** Flies `path` at `SPEED` metres a second and resolves when it ends. */
async function fly(page: Page, path: [number, number, number][]): Promise<void> {
  let length = 0
  for (let k = 1; k < path.length; k++) length += Math.hypot(path[k]![0] - path[k - 1]![0], path[k]![2] - path[k - 1]![2])
  await page.evaluate(`(() => {
    const route = ${JSON.stringify(path)}
    const legs = [0]
    for (let k = 1; k < route.length; k++) legs.push(legs[k - 1] + Math.hypot(route[k][0] - route[k - 1][0], route[k][2] - route[k - 1][2]))
    const total = legs[legs.length - 1]
    window.__auditFlight = { end: -1 }
    let start = -1, k = 1
    const step = (now) => {
      if (start < 0) start = now
      const s = Math.min(((now - start) / 1000) * ${SPEED}, total)
      while (k < route.length - 1 && legs[k] < s) k++
      const a = route[k - 1], b = route[k]
      const t = (s - legs[k - 1]) / Math.max(legs[k] - legs[k - 1], 1e-6)
      window.__flyer.teleport(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, Math.atan2(-(b[0] - a[0]), -(b[2] - a[2])), -0.15)
      if (s < total) requestAnimationFrame(step)
      else window.__auditFlight.end = now
    }
    requestAnimationFrame(step)
  })()`)
  await page.waitForFunction('window.__auditFlight.end >= 0', null, { timeout: (length / SPEED + 120) * 1000, polling: 500 })
}

mkdirSync('artifacts/perf', { recursive: true })
const report: Record<string, unknown> = {}
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, true)
const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars'] })
try {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
  context.setDefaultTimeout(180_000)
  await context.addInitScript(RECORDER)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  const start = await measureQuietly(async () => {
    await page.goto(`${origin}/${QUERY}`)
    await page.waitForFunction('window.__sceneReady === true || String(window.__sceneStats?.().loadError ?? "") !== ""', null, { polling: 100 })
  })
  const stats = (await page.evaluate('window.__sceneStats()')) as SceneStats
  if (stats.loadError) throw new Error(String(stats.loadError))
  const split = startSplit(stats)
  console.log(`start on ${stats.adapter}, ${describeLoad(start.during)}${start.quiet ? '' : ', INCONCLUSIVE: other load passed the gate'}`)
  console.log(formatStartSplit(split))

  await gaps(page)
  const longFrames = (await page.evaluate('window.__auditLong.splice(0)')) as LongFrame[]
  const compileMs = split.compileMs + split.precompileMs
  console.log(`\n== under the loading screen`)
  console.log(`  compiling holds the start ${compileMs.toFixed(0)} ms of ${split.readyMs} ms (${((compileMs / split.readyMs) * 100).toFixed(0)} %): builds while drawing ${split.compileMs.toFixed(0)} ms, precompile draws ${split.precompileMs.toFixed(0)} ms, some of which are those builds`)
  console.log(`  longest main-thread blocks: ${longFrames.map((f) => Math.round(f.blocking)).sort((a, b) => b - a).slice(0, 5).join(', ')} ms`)
  report.start = { stats, split, load: start.during, quiet: start.quiet, longFrames }

  // Still at the start view, where the loading screen lifted.
  await page.waitForTimeout(10_000)
  report.held = lateReport('held 10 s at the start view', await builds(page), await gaps(page))

  await fly(page, route)
  report.line = lateReport(`the whole line at ${SPEED} m/s`, await builds(page), await gaps(page))

  await page.evaluate("window.__weather.set('storm'), window.__weather.time(1)")
  await page.waitForTimeout(5000)
  await fly(page, route.slice(0, Math.round(route.length / 4)))
  report.storm = lateReport('a storm at night over a quarter of the line', await builds(page), await gaps(page))
  await page.evaluate("window.__weather.set('clear'), window.__weather.time(0.4)")

  await page.evaluate(`(() => {
    window.__cameras.set('fly')
    window.__trains.setTime(${TrainFleet.timeOnArc(data.line, 38_500, -1)})
    const t = window.__trains.state().trains[0]
    window.__flyer.teleport(t.x + 20, t.y + 6, t.z, 0, 0)
    window.__flyer.hold()
    window.__cameras.seat(1, 0)
  })()`)
  await page.waitForTimeout(5000)
  report.ride = lateReport('riding a train above Cadera, 5 s', await builds(page), await gaps(page))
  await page.evaluate("window.__cameras.set('fly')")

  report.errors = errors.slice(0, 10)
  if (errors.length) console.log('errors:', errors.slice(0, 5))
  await context.close()
} finally {
  await browser.close()
  stopServer(server)
}
writeFileSync('artifacts/perf/compile-audit.json', `${JSON.stringify(report, null, 2)}\n`)
