/**
 * The first seconds after the loading screen goes, on the built site, for both starts:
 * a returning player's (`/` with the intro already seen, so the Cadera start) and the
 * first flight (`/?intro=1`, started as soon as it shows). Records when the screen
 * lifts, and long tasks, frame gaps and new shader programs for 10 s after, and fails
 * on a long task over the limit on the desktop.
 *
 *   npm run build
 *   SHOTS_GPU=1 npm run test:start -- [--device=desktop|pixel7|both] [--query=preset=alpgrum]
 *     [--limit=100] [--cpu[=load]] [--waits] [--files] [--gl] [--gaps] [--trace=file.json] [--shot=file.png]
 *     [--fly[=Poschiavo,Pontresina]]
 *
 * `--query` measures that one page instead of both. `--cpu` also prints the functions with
 * the most main-thread self time in that window, and `--cpu=load` the same from the
 * navigation to the reveal, with the busiest work of each half second. `--waits` prints
 * what the world still waited for over time, `--files` every download and the start's
 * marks, `--gl` the large uploads, slow GL calls and big instance buffers rewritten, and
 * `--shot` saves the view 1.5 s after the screen lifts. `--fly` then flies a straight
 * line through each named station's village at `FLY_SPEED` and fails if a frame uploads
 * more than `FLY_UPLOAD_LIMIT` bytes of instance data.
 */
import { chromium, type Browser, type CDPSession } from 'playwright'
import { glArgs } from '../lib/gl-args'
import { findFreePort, startServer, stopServer } from '../lib/serve'
import { STORAGE_KEYS } from '../../app/data/tips'
import { readFileSync } from 'node:fs'
import { openWorld } from '../../app/engine/world-data'

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const WINDOW_MS = 10_000
const LIMIT_MS = Number(flags.get('limit') ?? 100)
/** A returning player's start, then the first flight, which plays at once once shown. */
const paths = flags.has('query') ? [`/?${flags.get('query')}`] : ['/', '/?intro=1']
const deviceFlag = flags.get('device') ?? 'desktop'
const devices = deviceFlag === 'both' ? ['desktop', 'pixel7'] : [deviceFlag]
const cpu = flags.has('cpu')
/** `--cpu=load` profiles from the navigation to the reveal instead. */
const cpuLoad = flags.get('cpu') === 'load'

/** Metres per second, and the length of each straight flight, centred on the station. */
const FLY_SPEED = 100
const FLY_LENGTH = 4000
/** Metres over the station. */
const FLY_ABOVE = 120
const FLY_UPLOAD_LIMIT = 2_000_000
const flyNames = flags.has('fly') ? (flags.get('fly') === 'true' ? 'Poschiavo,Pontresina' : flags.get('fly')!).split(',') : []

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

/**
 * Runs in the page before any script. Times are `performance.now()` ms. A
 * string, because the TypeScript runner wraps named functions in a helper the page lacks.
 */
function install(introKey: string): string {
  return `(() => {
    try { localStorage.setItem(${JSON.stringify(introKey)}, '1') } catch {}
    const tasks = []
    const frames = []
    const waits = []
    const log = { tasks, frames, waits, ready: -1, shown: -1, settled: -1 }
    window.__startLog = log
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) tasks.push({ at: e.startTime, ms: e.duration })
    }).observe({ type: 'longtask', buffered: true })
    const hook = new EventTarget()
    let renderer = null
    hook.addEventListener('observe', (event) => {
      const o = event.detail
      if (o.isWebGLRenderer || o.getContext) renderer = o
    })
    window.__THREE_DEVTOOLS__ = hook
    const tick = (now) => {
      if (log.ready < 0 && window.__sceneReady === true) log.ready = now
      if (log.settled < 0 && window.__sceneSettled === true) log.settled = now
      const poster = document.getElementById('bernina-loading')
      // The fade begins 350 ms after the poster stops covering the game.
      if (log.shown < 0 && log.ready >= 0 && (!poster || poster.classList.contains('bl--out'))) log.shown = poster ? now - 350 : now
      frames.push({ at: now, programs: renderer?.info.programs?.length ?? 0, calls: renderer?.info.render.calls ?? 0, geometries: renderer?.info.memory.geometries ?? 0, textures: renderer?.info.memory.textures ?? 0, instance: window.__instanceBytes ?? 0 })
      window.__instanceBytes = 0
      if (window.__sceneStats && (waits.length === 0 || now - waits.at(-1).at > 250)) {
        const stats = window.__sceneStats()
        const list = stats.quality + ' ' + stats.detailLevel + ' ' + stats.renderScale + ' ' + stats.renderPath + ' | start: ' + stats.startWaits + ' | all: ' + stats.unsettled
        if (waits.length === 0 || waits.at(-1).list !== list) waits.push({ at: now, list })
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })()`
}

interface Log {
  tasks: { at: number; ms: number }[]
  frames: { at: number; programs: number; calls: number; geometries: number; textures: number; instance: number }[]
  /** What the world still waits for, each time it changes. */
  waits: { at: number; list: string }[]
  ready: number
  /** When the poster stops covering the game. */
  shown: number
  settled: number
}

/** Main-thread self time by function, and the commonest stacks of each busy run over the limit. */
async function printProfile(cdp: CDPSession): Promise<void> {
  const { profile } = (await cdp.send('Profiler.stop')) as { profile: { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] } }
  const byId = new Map(profile.nodes.map((n) => [n.id, n]))
  const self = new Map<string, number>()
  profile.samples.forEach((id, k) => {
    const f = byId.get(id)!.callFrame
    if (f.functionName === '(idle)' || f.functionName === '(program)') return
    const key = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber}:${f.columnNumber}`
    self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[k] ?? 0) / 1000)
  })
  const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)
  for (const [key, ms] of top) console.log(`    ${ms.toFixed(0).padStart(6)} ms  ${key}`)
  // A run of busy samples with no idle one between is one long task.
  const parent = new Map<number, number>()
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
  const name = (id: number) => {
    const f = byId.get(id)!.callFrame
    return `${f.functionName || '(anon)'}:${f.lineNumber}:${f.columnNumber}`
  }
  let run: number[] = []
  let runMs = 0
  const report = () => {
    if (runMs >= LIMIT_MS) {
      const stacks = new Map<string, number>()
      for (const id of run) {
        const chain: string[] = []
        for (let at: number | undefined = id; at !== undefined && chain.length < 7; at = parent.get(at)) chain.push(name(at))
        const key = chain.join(' < ')
        stacks.set(key, (stacks.get(key) ?? 0) + 1)
      }
      console.log(`    busy run of ${runMs.toFixed(0)} ms, commonest stacks:`)
      for (const [key, n] of [...stacks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)) console.log(`      ${n} samples  ${key}`)
    }
    run = []
    runMs = 0
  }
  profile.samples.forEach((id, k) => {
    const f = byId.get(id)!.callFrame.functionName
    if (f === '(idle)') report()
    else {
      run.push(id)
      runMs += (profile.timeDeltas[k] ?? 0) / 1000
    }
  })
  report()
  if (!cpuLoad) return
  // Busy share of each half second, with the functions under the root that took the most of it.
  const BUCKET_MS = 500
  const buckets = new Map<number, { busy: number; by: Map<string, number> }>()
  let at = 0
  profile.samples.forEach((id, k) => {
    const ms = (profile.timeDeltas[k] ?? 0) / 1000
    at += ms
    const f = byId.get(id)!.callFrame.functionName
    if (f === '(idle)' || f === '(program)') return
    const b = Math.floor(at / BUCKET_MS)
    const bucket = buckets.get(b) ?? { busy: 0, by: new Map<string, number>() }
    buckets.set(b, bucket)
    bucket.busy += ms
    const chain: string[] = []
    for (let up: number | undefined = id; up !== undefined; up = parent.get(up)) chain.push(byId.get(up)!.callFrame.functionName || '(anon)')
    chain.reverse()
    let from = 1
    while (from < chain.length - 1 && /^(onAnimationFrame|frame|update)$/.test(chain[from]!)) from++
    const key = chain.slice(from, from + 3).join('>')
    bucket.by.set(key, (bucket.by.get(key) ?? 0) + ms)
  })
  for (const [b, bucket] of [...buckets.entries()].sort((x, y) => x[0] - y[0])) {
    const top = [...bucket.by.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([key, ms]) => `${ms.toFixed(0)} ${key}`)
    console.log(`    ${((b * BUCKET_MS) / 1000).toFixed(1)}s busy ${bucket.busy.toFixed(0).padStart(3)} ms: ${top.join(' | ')}`)
  }
}

interface ProfileNode { id: number; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number }; children?: number[] }

async function measure(browser: Browser, origin: string, device: string, path: string): Promise<void> {
  const phone = device === 'pixel7'
  const size = phone ? { width: 839, height: 412 } : { width: 1920, height: 1080 }
  const context = await browser.newContext({
    viewport: size,
    screen: size,
    isMobile: phone,
    hasTouch: phone,
    deviceScaleFactor: phone ? 2 : 1,
    serviceWorkers: flags.get('sw') === '0' ? 'block' : 'allow',
  })
  await context.addInitScript(install(STORAGE_KEYS.introSeen))
  // Bytes handed to the GPU for per-instance attributes, summed per frame into `__instanceBytes`.
  await context.addInitScript(`(() => {
    const arrays = new WeakMap()
    window.__instanceLog = []
    const scenes = []
    window.__THREE_DEVTOOLS__?.addEventListener('observe', (event) => { if (event.detail.isScene) scenes.push(event.detail) })
    const list = () => {
      for (const scene of scenes) scene.traverse((o) => {
        if (o.instanceMatrix) arrays.set(o.instanceMatrix.array, o.name + '.instanceMatrix')
        if (o.instanceColor) arrays.set(o.instanceColor.array, o.name + '.instanceColor')
        for (const [key, a] of Object.entries(o.geometry?.attributes ?? {})) if (a.isInstancedBufferAttribute) arrays.set(a.array, o.name + '.' + key)
      })
      setTimeout(list, 1000)
    }
    list()
    const p = WebGL2RenderingContext.prototype
    for (const name of ['bufferData', 'bufferSubData']) {
      const f = p[name]
      p[name] = function (...args) {
        const src = args[name === 'bufferData' ? 1 : 2]
        if (src && arrays.has(src)) {
          const each = src.BYTES_PER_ELEMENT ?? 1
          const length = name === 'bufferSubData' && args[4] ? args[4] * each : src.byteLength - (name === 'bufferSubData' ? (args[3] ?? 0) * each : 0)
          window.__instanceBytes = (window.__instanceBytes ?? 0) + length
          if (length > 20000) window.__instanceLog.push({ at: performance.now(), name: name + ' ' + arrays.get(src), bytes: length })
        }
        return f.apply(this, args)
      }
    }
  })()`)
  if (flags.get('gl') === 'true') {
    await context.addInitScript(`(() => {
      const calls = []
      window.__glCalls = calls
      const scenes = []
      window.__THREE_DEVTOOLS__?.addEventListener('observe', (event) => { if (event.detail.isScene) scenes.push(event.detail) })
      let big = []
      let listedAt = 0
      const watch = (now) => {
        const scene = scenes.reduce((m, s) => (!m || s.children.length > m.children.length ? s : m), null)
        if (scene && now - listedAt > 2000) {
          listedAt = now
          big = []
          scene.traverse((o) => {
            const g = o.geometry
            if (!g) return
            for (const [key, a] of Object.entries(g.attributes)) if (a.array && a.array.byteLength > 1000000) big.push({ o, key, a, v: a.version })
            if (o.instanceMatrix && o.instanceMatrix.array.byteLength > 1000000) big.push({ o, key: 'instanceMatrix', a: o.instanceMatrix, v: o.instanceMatrix.version })
          })
        }
        for (const b of big) if (b.a.version !== b.v) { b.v = b.a.version; calls.push({ at: now, name: 'changed ' + b.o.name + '.' + b.key, bytes: b.a.array.byteLength, ms: 0 }) }
        requestAnimationFrame(watch)
      }
      requestAnimationFrame(watch)
      const p = WebGL2RenderingContext.prototype
      const size = (a) => a && a.byteLength !== undefined ? a.byteLength : (a && a.width ? a.width * a.height * 4 : (typeof a === 'number' ? a : 0))
      for (const name of ['bufferData', 'bufferSubData', 'texImage2D', 'texSubImage2D', 'texImage3D', 'texStorage2D', 'compileShader', 'linkProgram', 'readPixels', 'getProgramParameter', 'getShaderParameter', 'finish', 'getError']) {
        const f = p[name]
        p[name] = function (...args) {
          const t = performance.now()
          const r = f.apply(this, args)
          const ms = performance.now() - t
          let bytes = 0
          if (name === 'bufferSubData' && args[4]) bytes = args[4] * (args[2].BYTES_PER_ELEMENT ?? 1)
          else if (name.startsWith('buffer')) bytes = size(args[name === 'bufferData' ? 1 : 2])
          else if (name === 'texImage2D' || name === 'texSubImage2D') bytes = size(args.find((a) => a && (a.byteLength !== undefined || a.width)))
          if (bytes > 200000 || ms > 2 || name === 'compileShader' || name === 'linkProgram') calls.push({ at: t, name, bytes, ms, stack: bytes > 2000000 ? new Error().stack.split('\\n').slice(2, 12).map((l) => l.trim().split(' (')[0]).join(' < ') : '' })
          return r
        }
      }
    })()`)
  }
  const page = await context.newPage()
  page.on('console', (m) => m.type() === 'error' && console.log(`  [page] ${m.text()}`))
  page.on('pageerror', (e) => console.log(`  [page] ${e.message}`))
  const cdp = await context.newCDPSession(page)
  if (cpu) {
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 })
  }
  if (cpuLoad) await cdp.send('Profiler.start')
  await page.goto(origin + path, { waitUntil: 'commit', timeout: 60_000 })
  if (cpu && !cpuLoad) {
    // From the end of the build under the loading screen, so the reveal itself is in the profile.
    await page.waitForFunction("window.__startLog && (window.__startLog.shown >= 0 || (window.__sceneStats?.().startWaits === '' && window.__sceneStats().unsettled !== ''))", null, { timeout: 240_000, polling: 50 })
    await cdp.send('Profiler.start')
  }
  await page.waitForFunction('window.__startLog && window.__startLog.shown >= 0', null, { timeout: 240_000, polling: 50 }).catch(async (error: unknown) => {
    console.log(`  ${device}: ${await page.evaluate('JSON.stringify({ ready: window.__sceneReady, log: !!window.__startLog, at: location.href })')}`)
    throw error
  })
  const shot = flags.get('shot')
  if (shot) await page.waitForTimeout(1500).then(() => page.screenshot({ path: shot }))
  if (new URLSearchParams(path.slice(1)).get('intro') === '1') await page.evaluate('window.__intro?.play()')
  if (cpuLoad) await printProfile(cdp)
  const trace = flags.get('trace')
  if (trace) await browser.startTracing(page, { path: trace, categories: ['devtools.timeline', 'gpu', 'gpu.angle', 'disabled-by-default-gpu.service', 'disabled-by-default-gpu.device', 'toplevel'] })
  await page.waitForTimeout(WINDOW_MS + 300)
  if (trace) await browser.stopTracing()
  const log = (await page.evaluate('window.__startLog')) as Log
  const start = log.shown
  const end = start + WINDOW_MS
  const tasks = log.tasks.filter((t) => t.at + t.ms > start && t.at < end)
  const frames = log.frames.filter((f) => f.at >= start && f.at < end)
  let worstGap = 0
  const gaps: string[] = []
  for (let k = 1; k < frames.length; k++) {
    const gap = frames[k]!.at - frames[k - 1]!.at
    worstGap = Math.max(worstGap, gap)
    if (gap > 50) gaps.push(`${((frames[k - 1]!.at - start) / 1000).toFixed(2)}s:${gap.toFixed(0)}`)
    if (gap > 100 && flags.get('gaps') === 'true') {
      for (let j = Math.max(k - 3, 0); j <= Math.min(k + 1, frames.length - 1); j++) console.log(`    frame ${((frames[j]!.at - start) / 1000).toFixed(3)}s ${JSON.stringify(frames[j])}`)
    }
  }
  const longest = tasks.reduce((m, t) => Math.max(m, t.ms), 0)
  const total = tasks.reduce((s, t) => s + t.ms, 0)
  const programsAtReady = frames[0]?.programs ?? 0
  const programsAtEnd = frames.at(-1)?.programs ?? 0
  const label = `${device} ${path}`
  const settled = log.settled < 0 ? 'not within the window' : `${(log.settled / 1000).toFixed(1)} s`
  console.log(`  ${label}: first frame at ${(log.ready / 1000).toFixed(1)} s, loading screen lifted at ${(start / 1000).toFixed(1)} s, world settled at ${settled}`)
  console.log(`  ${label}: ${tasks.length} long tasks, longest ${longest.toFixed(0)} ms, total ${total.toFixed(0)} ms in the first 10 s`)
  console.log(`  ${label}: ${frames.length} frames, worst gap ${worstGap.toFixed(0)} ms, ${gaps.length} gaps over 50 ms ${gaps.join(' ')}`)
  console.log(`  ${label}: shader programs ${programsAtReady} at the first frame, ${programsAtEnd} after 10 s`)
  const listed = tasks.filter((t) => t.ms >= 50).map((t) => `${((t.at - start) / 1000).toFixed(2)}s:${t.ms.toFixed(0)}`)
  if (listed.length) console.log(`  ${label}: tasks over 50 ms (s after first frame:ms) ${listed.join(' ')}`)
  const growth: string[] = []
  for (let k = 1; k < frames.length; k++) {
    const added = frames[k]!.programs - frames[k - 1]!.programs
    if (added > 0) growth.push(`${((frames[k]!.at - start) / 1000).toFixed(2)}s:+${added}`)
  }
  if (growth.length) console.log(`  ${label}: programs added ${growth.join(' ')}`)
  if (flags.get('gl') === 'true') {
    const calls = (await page.evaluate('window.__glCalls')) as { at: number; name: string; bytes: number; ms: number }[]
    for (const c of calls) if (c.at > start - 1500) console.log(`    gl ${((c.at - start) / 1000).toFixed(3)}s ${c.name} ${(c.bytes / 1024).toFixed(0)} KB ${c.ms.toFixed(1)} ms ${(c as { stack?: string }).stack ?? ""}`)
  }
  if (flags.get('files') === 'true') {
    const files = (await page.evaluate("performance.getEntriesByType('resource').map((e) => [e.name.replace(location.origin, ''), e.startTime, e.responseEnd, e.transferSize])")) as [string, number, number, number][]
    for (const [name, from, to, size] of files) console.log(`    file ${(from / 1000).toFixed(2)}s to ${(to / 1000).toFixed(2)}s ${(size / 1024).toFixed(0)} KB ${name}`)
    const marks = (await page.evaluate("performance.getEntriesByType('mark').map((e) => [e.name, e.startTime])")) as [string, number][]
    for (const [name, at] of marks) console.log(`    mark ${(at / 1000).toFixed(2)}s ${name}`)
  }
  if (flags.get('waits') === 'true') for (const w of log.waits) console.log(`    ${((w.at - start) / 1000).toFixed(2)}s waits for: ${w.list}`)
  if (cpu && !cpuLoad) await printProfile(cdp)
  if (!phone) {
    check(`${label}: no long task over ${LIMIT_MS} ms in the first 10 s after the loading screen`, longest <= LIMIT_MS, `longest ${longest.toFixed(0)} ms`)
  }
  for (const flight of path === paths[0] ? flights : []) await fly(page, `${device} ${flight.name}`, flight)
  await context.close()
}

interface Flight { name: string; from: [number, number]; to: [number, number]; y: number }

/** A straight line through the station, along the one from the station before it to the one after. */
async function planFlights(): Promise<Flight[]> {
  if (flyNames.length === 0) return []
  const data = await openWorld(async (file) => {
    const buffer = readFileSync(`public${file}`)
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
  }, { x: 0, z: 0 })
  const stations = data.line.stations
  return flyNames.map((name) => {
    const k = stations.findIndex((s) => s.name === name)
    if (k < 1 || k >= stations.length - 1) throw new Error(`no station ${name} between two others`)
    const [x, y, z] = stations[k]!.world
    const a = stations[k - 1]!.world
    const b = stations[k + 1]!.world
    const length = Math.hypot(b[0] - a[0], b[2] - a[2])
    const dx = ((b[0] - a[0]) / length) * (FLY_LENGTH / 2)
    const dz = ((b[2] - a[2]) / length) * (FLY_LENGTH / 2)
    return { name, from: [x - dx, z - dz], to: [x + dx, z + dz], y: y + FLY_ABOVE }
  })
}

/** Moves the flyer every frame along the line, then reports its frame gaps and instance uploads. */
async function fly(page: import('playwright').Page, label: string, flight: Flight): Promise<void> {
  const seconds = FLY_LENGTH / FLY_SPEED
  await page.evaluate(`(() => {
    const f = ${JSON.stringify(flight)}
    const heading = Math.atan2(-(f.to[0] - f.from[0]), -(f.to[1] - f.from[1]))
    let start = -1
    const step = (now) => {
      if (start < 0) start = now
      const t = Math.min((now - start) / ${seconds * 1000}, 1)
      window.__flyer.teleport(f.from[0] + (f.to[0] - f.from[0]) * t, f.y, f.from[1] + (f.to[1] - f.from[1]) * t, heading, -0.12)
      if (t < 1) requestAnimationFrame(step)
      else window.__flightEnd = now
    }
    window.__flightStart = performance.now()
    window.__flightEnd = -1
    requestAnimationFrame(step)
  })()`)
  await page.waitForFunction('window.__flightEnd >= 0', null, { timeout: (seconds + 60) * 1000, polling: 250 })
  const { from, to, frames } = (await page.evaluate('({ from: window.__flightStart, to: window.__flightEnd, frames: window.__startLog.frames })')) as { from: number; to: number; frames: Log['frames'] }
  const during = frames.filter((f) => f.at >= from && f.at <= to)
  let worstGap = 0
  let over50 = 0
  for (let k = 1; k < during.length; k++) {
    const gap = during[k]!.at - during[k - 1]!.at
    worstGap = Math.max(worstGap, gap)
    if (gap > 50) over50++
    if (gap > 50 && flags.get('gaps') === 'true') console.log(`    gap ${((during[k - 1]!.at - from) / 1000).toFixed(2)}s ${gap.toFixed(0)} ms, instance KB ${during.slice(Math.max(k - 2, 0), k + 2).map((f) => (f.instance / 1024).toFixed(0)).join(' ')}`)
  }
  if (flags.get('gaps') === 'true') {
    const log = (await page.evaluate('window.__instanceLog')) as { at: number; name: string; bytes: number }[]
    for (const e of log) if (e.at >= from && e.at <= to) console.log(`    upload ${((e.at - from) / 1000).toFixed(2)}s ${(e.bytes / 1024).toFixed(0)} KB ${e.name}`)
  }
  const uploads = during.map((f) => f.instance)
  const most = Math.max(0, ...uploads)
  const total = uploads.reduce((sum, b) => sum + b, 0)
  const calls = Math.max(0, ...during.map((f) => f.calls))
  console.log(`  ${label} flight: ${during.length} frames, worst gap ${worstGap.toFixed(0)} ms, ${over50} gaps over 50 ms, most draw calls ${calls}`)
  console.log(`  ${label} flight: instance uploads most ${(most / 1e6).toFixed(2)} MB in a frame, ${(total / 1e6).toFixed(1)} MB in all, ${uploads.filter((b) => b > 0).length} frames uploading`)
  check(`${label} flight: no frame uploads more than ${FLY_UPLOAD_LIMIT / 1e6} MB of instance data`, most <= FLY_UPLOAD_LIMIT, `most ${(most / 1e6).toFixed(2)} MB`)
}

const flights = await planFlights()
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, true)
const browser = await chromium.launch({ args: glArgs() })
try {
  for (const path of paths) for (const device of devices) await measure(browser, origin, device, path)
} finally {
  await browser.close()
  stopServer(server)
}
if (failures > 0) {
  console.log(`${failures} failed`)
  process.exit(1)
}
console.log('all passed')
