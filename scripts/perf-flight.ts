/**
 * Where the frame goes on this machine: CPU ms per system and streaming job
 * and GPU ms per pass, over the same whole-line flight as `test:world` and
 * held still at the heavy start states (the Cadera start, a forest,
 * Poschiavo, Pontresina), with the longest frames and what ran before them.
 *
 *   npm run perf-flight -- [--dev] [--speed=800] [--novsync] [--label=name] [--only=flight,cadera]
 *
 * Writes `artifacts/perf/<label>.json` and prints a summary. Each measurement
 * first waits for other load on the machine to drop, and prints the load
 * over it; one taken under other load is marked inconclusive.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { chromium, type Page } from 'playwright'
import { webgpuArgs } from './lib/gl-args'
import { describeLoad, measureQuietly, type Measured } from './lib/load-gate'
import { findFreePort, startServer, stopServer } from './lib/serve'
import { loadWorldData } from '../app/engine/world-data'
import { toWorld } from '../app/engine/geo'
import type { EngineProfile } from '../app/engine/api/debug'

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const SPEED = Number(flags.get('speed') ?? 800)
const label = flags.get('label') ?? 'run'
const only = flags.get('only')?.split(',')
const wanted = (name: string) => !only || only.includes(name)
/** ms a still state is profiled for. */
const HOLD_MS = 4000

const data = await loadWorldData(async (file) => {
  const buffer = readFileSync(`public${file}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}, { x: 0, z: 0 })
const points = data.line.points
const route: [number, number, number][] = []
for (let i = 0; i < data.line.chainages.length; i += 40) route.push([points[i * 3]!, points[i * 3 + 1]! + 150, points[i * 3 + 2]!])
let length = 0
for (let k = 1; k < route.length; k++) length += Math.hypot(route[k]![0] - route[k - 1]![0], route[k]![2] - route[k - 1]![2])

/** The load over a measurement, and whether it is worth reading. */
function loadNote(measured: Measured<unknown>): string {
  return `${describeLoad(measured.during)}${measured.quiet ? '' : ', INCONCLUSIVE: other load passed the gate'}`
}

function summary(name: string, profile: EngineProfile, extra = ''): void {
  const { cpu, gpu } = profile
  const slots = Object.entries(cpu.slots).filter(([, t]) => t.mean >= 0.05 || t.max >= 5).sort((a, b) => b[1].mean - a[1].mean)
  const cpuSum = Object.values(cpu.slots).reduce((a, t) => a + t.mean, 0)
  console.log(`\n== ${name}: ${cpu.frames} frames, wall ${cpu.meanWallMs} ms (${(1000 / cpu.meanWallMs).toFixed(1)} fps), CPU in slots ${cpuSum.toFixed(2)} ms, GPU ${gpu.frameMs} ms over ${gpu.samples} samples ${extra}`)
  console.log('  CPU ms mean/max: ' + slots.map(([n, t]) => `${n} ${t.mean}/${t.max}`).join(', '))
  console.log('  GPU ms: ' + Object.entries(gpu.passes).map(([n, ms]) => `${n} ${ms}`).join(', '))
  const builds = new Map<string, { n: number; ms: number }>()
  for (const b of profile.builds) {
    const key = `${b.kind} ${b.name}`
    const seen = builds.get(key) ?? { n: 0, ms: 0 }
    seen.n++
    seen.ms += b.ms
    builds.set(key, seen)
  }
  if (builds.size) console.log(`  ${profile.builds.length} late builds: ` + [...builds].sort((a, b) => b[1].ms - a[1].ms).slice(0, 20).map(([k, v]) => `${k} x${v.n} ${v.ms.toFixed(0)} ms`).join(', '))
  for (const h of cpu.hitches.slice(0, 8)) console.log(`  hitch ${h.wallMs} ms: ${Object.entries(h.slots).sort((a, b) => b[1] - a[1]).map(([n, ms]) => `${n} ${ms}`).join(', ')}`)
}

async function pose(page: Page, lat: number, lon: number, above: number, lookLat: number, lookLon: number): Promise<void> {
  const at = toWorld(lat, lon)
  const look = toWorld(lookLat, lookLon)
  const heading = Math.atan2(-(look.x - at.x), -(look.z - at.z))
  await page.evaluate(`(() => {
    window.__flyer.teleport(${at.x}, 5000, ${at.z}, ${heading}, 0)
    const ground = window.__flyer.state().ground
    window.__flyer.teleport(${at.x}, ground + ${above}, ${at.z}, ${heading}, -0.05)
    window.__flyer.hold()
  })()`)
  await page.waitForTimeout(600)
  await page.waitForFunction('window.__engine.unsettled().length === 0', null, { timeout: 90_000, polling: 250 }).catch(() => undefined)
}

/** `--cpuprofile=<state>` records a JS CPU profile of that state and prints the functions with the most self time. */
const cpuProfileState = flags.get('cpuprofile')

interface ProfileNode { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }

function topSelfTime(profile: { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] }, name: string): void {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]))
  const parent = new Map<number, number>()
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
  const keyOf = (n: ProfileNode) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()?.split('?')[0]}:${n.callFrame.lineNumber}`
  const self = new Map<string, number>()
  const inclusive = new Map<string, number>()
  let total = 0
  profile.samples.forEach((id, k) => {
    const dt = profile.timeDeltas[k]! / 1000
    total += dt
    const key = keyOf(byId.get(id)!)
    self.set(key, (self.get(key) ?? 0) + dt)
    const seen = new Set<string>()
    for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) {
      const up = keyOf(byId.get(at)!)
      if (seen.has(up)) continue
      seen.add(up)
      inclusive.set(up, (inclusive.get(up) ?? 0) + dt)
    }
  })
  const top = (map: Map<string, number>, n: number, keep: (key: string) => boolean = () => true) =>
    [...map].filter(([key]) => keep(key)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, ms]) => `    ${((ms / total) * 100).toFixed(1)}% ${key}`).join('\n')
  console.log(`  CPU profile of ${name}, ${total.toFixed(0)} ms, top self time:\n${top(self, 40)}`)
  console.log(`  top inclusive time in the game's own files:\n${top(inclusive, 60, (key) => !/three|\(|:-1/.test(key))}`)
  writeFileSync(`artifacts/perf/${label}-${name}.cpuprofile`, JSON.stringify(profile))
}

async function hold(page: Page, name: string): Promise<{ profile: EngineProfile; stats: Record<string, string | number>; load: string; quiet: boolean }> {
  await page.waitForTimeout(1000)
  const measured = await measureQuietly(() => profileHeld(page, name))
  return { ...measured.value, load: loadNote(measured), quiet: measured.quiet }
}

async function profileHeld(page: Page, name: string): Promise<{ profile: EngineProfile; stats: Record<string, string | number> }> {
  const cdp = cpuProfileState === name ? await page.context().newCDPSession(page) : null
  if (cdp) {
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
    await cdp.send('Profiler.start')
  }
  await page.evaluate('window.__engine.startProfile()')
  await page.waitForTimeout(HOLD_MS)
  const profile = (await page.evaluate('window.__engine.stopProfile()')) as EngineProfile
  if (cdp) topSelfTime((await cdp.send('Profiler.stop')).profile as never, name)
  const stats = (await page.evaluate('window.__sceneStats()')) as Record<string, string | number>
  if (flags.has('census')) {
    const census = (await page.evaluate('window.__engine.census()')) as Record<string, { objects: number; visible: number; autoMatrix: number; casters: number }>
    const rows = Object.entries(census).sort((a, b) => b[1].objects - a[1].objects)
    const all = rows.reduce((a, [, c]) => [a[0]! + c.objects, a[1]! + c.visible, a[2]! + c.autoMatrix], [0, 0, 0])
    console.log(`  census of ${name}: ${all[0]} objects, ${all[1]} visible, ${all[2]} composed every frame; ` + rows.slice(0, 20).map(([n, c]) => `${n} ${c.objects}/${c.visible}/${c.autoMatrix}/${c.casters}`).join(', '))
  }
  return { profile, stats }
}

/** Flies the whole line at `SPEED` over `seconds`, profiling it. */
async function flyLine(page: Page, seconds: number): Promise<{ profile: EngineProfile; flown: { frames: number; worst: number; over100: number; over50: number } }> {
  const cdp = cpuProfileState === 'flight' ? await page.context().newCDPSession(page) : null
  if (cdp) {
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 })
    await cdp.send('Profiler.start')
  }
  await page.evaluate('window.__engine.startProfile()')
  await page.evaluate(`(() => {
    const route = ${JSON.stringify(route)}
    const legs = [0]
    for (let k = 1; k < route.length; k++) legs.push(legs[k - 1] + Math.hypot(route[k][0] - route[k - 1][0], route[k][2] - route[k - 1][2]))
    const total = legs[legs.length - 1]
    const log = { frames: 0, worst: 0, end: -1, over100: 0, over50: 0 }
    window.__lineFlight = log
    let start = -1, last = -1, k = 1
    const step = (now) => {
      if (start < 0) start = now
      if (last >= 0) {
        const gap = now - last
        log.worst = Math.max(log.worst, gap)
        if (gap > 100) log.over100++
        if (gap > 50) log.over50++
      }
      last = now
      log.frames++
      const s = Math.min(((now - start) / 1000) * ${SPEED}, total)
      while (k < route.length - 1 && legs[k] < s) k++
      const a = route[k - 1], b = route[k]
      const t = (s - legs[k - 1]) / Math.max(legs[k] - legs[k - 1], 1e-6)
      window.__flyer.teleport(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, Math.atan2(-(b[0] - a[0]), -(b[2] - a[2])), -0.15)
      if (s < total) requestAnimationFrame(step)
      else log.end = now
    }
    requestAnimationFrame(step)
  })()`)
  await page.waitForFunction('window.__lineFlight.end >= 0', null, { timeout: (seconds + 120) * 1000, polling: 500 })
  const profile = (await page.evaluate('window.__engine.stopProfile()')) as EngineProfile
  if (cdp) topSelfTime((await cdp.send('Profiler.stop')).profile as never, 'flight')
  const flown = (await page.evaluate('window.__lineFlight')) as { frames: number; worst: number; over100: number; over50: number }
  return { profile, flown }
}

mkdirSync('artifacts/perf', { recursive: true })
const report: Record<string, unknown> = { label, speed: SPEED, novsync: flags.has('novsync') }
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, !flags.has('dev'))
const vsync = flags.has('novsync') ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []
const browser = await chromium.launch({ args: [...webgpuArgs(), ...vsync, '--hide-scrollbars'] })
try {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
  context.setDefaultTimeout(180_000)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  await page.goto(origin + '/')
  await page.waitForFunction('window.__sceneReady === true || String(window.__sceneStats?.().loadError ?? "") !== ""', null, { polling: 100 })

  if (wanted('cadera')) {
    await page.waitForFunction('window.__engine.unsettled().length === 0', null, { timeout: 90_000, polling: 250 }).catch(() => undefined)
    const seen = await hold(page, 'cadera')
    summary('cadera start', seen.profile, `${seen.stats.drawCalls} calls, ${seen.stats.triangles} triangles, ${seen.load}`)
    report.cadera = seen
  }

  if (wanted('flight')) {
    const seconds = length / SPEED
    const measured = await measureQuietly(() => flyLine(page, seconds))
    const { profile, flown } = measured.value
    summary('whole line', profile, `| ${(flown.frames / seconds).toFixed(1)} fps by frames, worst ${flown.worst.toFixed(0)} ms, ${flown.over100} over 100 ms, ${flown.over50} over 50 ms, ${loadNote(measured)}`)
    report.flight = { profile, flown, seconds, load: loadNote(measured), quiet: measured.quiet }
    await page.waitForFunction('window.__engine.unsettled().length === 0', null, { timeout: 90_000, polling: 500 }).catch(() => undefined)
  }

  const STATES: [string, [number, number, number, number, number]][] = [
    ['forest', [46.44639, 9.93655, 40, 46.41491, 9.935]],
    ['poschiavo', [46.3236, 10.0575, 70, 46.3262, 10.0585]],
    ['pontresina', [46.4935, 9.9050, 60, 46.4955, 9.9036]],
  ]
  for (const [name, at] of STATES) {
    if (!wanted(name)) continue
    await pose(page, ...at)
    const seen = await hold(page, name)
    summary(name, seen.profile, `${seen.stats.drawCalls} calls, ${seen.stats.triangles} triangles, ${seen.load}`)
    report[name] = seen
  }
  report.errors = errors.slice(0, 10)
  if (errors.length) console.log('errors:', errors.slice(0, 5))
  await context.close()
} finally {
  await browser.close()
  stopServer(server)
}
mkdirSync('artifacts/perf', { recursive: true })
writeFileSync(`artifacts/perf/${label}.json`, `${JSON.stringify(report, null, 2)}\n`)
