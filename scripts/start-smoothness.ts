/**
 * How smooth the first 90 s after the loading screen lifts are, on the
 * machine's GPU, on the built site. For each tier and start it records every
 * frame's time from the lift while the camera moves as a player's would, and
 * prints per second p50, p95, the longest frame and the frames over 33 and
 * 50 ms; then what each long frame did: WebGPU pipelines and shader modules
 * made (counted by wrappers round `GPUDevice`), bytes uploaded, the
 * engine's CPU per slot (streaming jobs, systems, render submit, the other
 * tier's warming), node builds, tier changes and garbage collections (from
 * a Chrome trace).
 *
 * Starts: `cadera` is a new player's free flight from the Cadera preset,
 * flown ahead and turned now and then; `diavolezza` is a returning
 * player's Follow start beside the train at Bernina Diavolezza.
 *
 *   npm run build
 *   SHOTS_GPU=1 npm run start-smoothness -- [--tiers=high,ultra]
 *     [--starts=cadera,diavolezza] [--seconds=90] [--out=artifacts/start-smoothness/name.json] [--no-gc] [--long=12] [--uncapped] [--trace-all] [--cpu]
 *     [--query=key=value] [--init=experiment.js]
 *
 * `--query` adds to every page's URL; `--init` runs a script of your own
 * in the page before any other, for experiments.
 *
 * Frame times are those of the frames the engine drew: an animation frame
 * it skips while the GPU is behind leaves the last picture on screen.
 *
 * Frames keep to the display's refresh, as a player's do, unless
 * `--uncapped`; then each frame time is the frame's own work, but a GPU
 * near its limit alternates short and long frames as its queue fills.
 *
 * Exits 1 when a run misses a target: in the first 60 s no frame over
 * 50 ms, at most 2 over 33 ms, and every second's p95 within 15 % of the
 * settled p95 (seconds 60 to 90). Over means by more than 1 ms, so a frame
 * of exactly two or three refreshes of a 60 Hz display is not counted.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium, type CDPSession, type Page } from 'playwright'
import { webgpuArgs } from './lib/gl-args'
import { describeLoad, measureQuietly } from './lib/load-gate'
import { findFreePort, startServer, stopServer } from './lib/serve'
import { causeShares, drawnFrames, gpuTotals, longFrames, perSecond, verdict, type EngineFrame, type GcPause, type PageFrame } from './lib/smoothness'
import { STORAGE_KEYS } from '../app/data/tips'

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const tiers = (flags.get('tiers') ?? 'high,ultra').split(',')
const starts = (flags.get('starts') ?? 'cadera,diavolezza').split(',')
const SECONDS = Number(flags.get('seconds') ?? 90)
const traceGc = !flags.has('no-gc')
/** Also traces the GPU process and Dawn, and lists long tasks on every thread; heavier, for short runs. */
const traceAll = flags.has('trace-all')
/** Samples the main thread's JavaScript from the lift, and lists the busiest functions of each long frame shown. */
const cpuProfile = flags.has('cpu')
/** Long frames printed per run, longest first. */
const LONG_SHOWN = Number(flags.get('long') ?? 12)
const out = flags.get('out') ?? `artifacts/start-smoothness/${new Date().toISOString().replace(/[:.]/g, '-')}.json`

const START_QUERY: Record<string, string> = {
  cadera: 'preset=cadera',
  diavolezza: '',
}

/**
 * Runs in the page before any script: marks the intro seen, wraps the
 * WebGPU device and queue calls to count pipelines, shader modules and
 * bytes, and from the first animation frame after `__sceneReady` keeps one
 * record a frame with what was counted since the frame before, and starts
 * the engine's own trace. A string, because the TypeScript runner wraps
 * named functions in a helper the page lacks.
 */
function install(introKey: string): string {
  return `(() => {
    try { localStorage.setItem(${JSON.stringify(introKey)}, '1') } catch {}
    const keys = ['renderPipelines', 'renderPipelinesAsync', 'computePipelines', 'computePipelinesAsync', 'shaderModules', 'pipelineCallMs', 'buffers', 'bufferBytes', 'mappedBytes', 'textures', 'textureBytes', 'writeBufferBytes', 'writeTextureBytes', 'submits', 'workgroups', 'draws', 'instances', 'destroyed']
    const fresh = () => Object.fromEntries(keys.map((k) => [k, 0]))
    let counts = fresh()
    const before = fresh()
    const probe = { frames: [], from: -1, before, lateLabels: [] }
    window.__smooth = probe
    const timed = (proto, name, key, extra) => {
      const original = proto[name]
      if (!original) return
      proto[name] = function (...args) {
        const t = performance.now()
        const result = original.apply(this, args)
        counts.pipelineCallMs += performance.now() - t
        counts[key]++
        if (probe.from >= 0 && key !== 'shaderModules' && probe.lateLabels.length < 400) probe.lateLabels.push(Math.round(performance.now() - probe.from) + ' ' + (args[0]?.label ?? '?'))
        if (extra) extra(args)
        return result
      }
    }
    if (typeof GPUDevice !== 'undefined') {
      const d = GPUDevice.prototype
      timed(d, 'createRenderPipeline', 'renderPipelines')
      timed(d, 'createRenderPipelineAsync', 'renderPipelinesAsync')
      timed(d, 'createComputePipeline', 'computePipelines')
      timed(d, 'createComputePipelineAsync', 'computePipelinesAsync')
      timed(d, 'createShaderModule', 'shaderModules')
      const createBuffer = d.createBuffer
      d.createBuffer = function (desc) {
        counts.buffers++
        counts.bufferBytes += desc.size || 0
        if (desc.mappedAtCreation) counts.mappedBytes += desc.size || 0
        return createBuffer.call(this, desc)
      }
      const createTexture = d.createTexture
      d.createTexture = function (desc) {
        counts.textures++
        const s = desc.size || {}
        const w = s.width ?? s[0] ?? 1, h = s.height ?? s[1] ?? 1, l = s.depthOrArrayLayers ?? s[2] ?? 1
        counts.textureBytes += w * h * l * 4 * ((desc.mipLevelCount || 1) > 1 ? 4 / 3 : 1)
        return createTexture.call(this, desc)
      }
      const q = GPUQueue.prototype
      const writeBuffer = q.writeBuffer
      q.writeBuffer = function (buffer, offset, data, dataOffset, size) {
        const unit = data.BYTES_PER_ELEMENT || 1
        counts.writeBufferBytes += size !== undefined ? size * unit : data.byteLength - (dataOffset || 0) * unit
        return writeBuffer.apply(this, arguments)
      }
      const writeTexture = q.writeTexture
      q.writeTexture = function (dest, data) {
        counts.writeTextureBytes += data.byteLength || 0
        return writeTexture.apply(this, arguments)
      }
      const copyImage = q.copyExternalImageToTexture
      q.copyExternalImageToTexture = function (source, dest, size) {
        const w = size.width ?? size[0] ?? 1, h = size.height ?? size[1] ?? 1
        counts.writeTextureBytes += w * h * 4
        return copyImage.apply(this, arguments)
      }
      const c = GPUComputePassEncoder.prototype
      const dispatch = c.dispatchWorkgroups
      c.dispatchWorkgroups = function (x, y, z) {
        counts.workgroups += x * (y || 1) * (z || 1)
        return dispatch.apply(this, arguments)
      }
      const r = GPURenderPassEncoder.prototype
      const draw = r.draw
      r.draw = function (v, i) {
        counts.draws++
        counts.instances += i ?? 1
        return draw.apply(this, arguments)
      }
      const drawIndexed = r.drawIndexed
      r.drawIndexed = function (n, i) {
        counts.draws++
        counts.instances += i ?? 1
        return drawIndexed.apply(this, arguments)
      }
      for (const name of ['drawIndirect', 'drawIndexedIndirect']) {
        const original = r[name]
        r[name] = function () {
          counts.draws++
          counts.instances++
          return original.apply(this, arguments)
        }
      }
      for (const proto of [GPUBuffer.prototype, GPUTexture.prototype]) {
        const destroy = proto.destroy
        proto.destroy = function () {
          counts.destroyed++
          return destroy.apply(this, arguments)
        }
      }
      const submit = q.submit
      q.submit = function () {
        counts.submits++
        return submit.apply(this, arguments)
      }
    }
    const tick = (now) => {
      if (probe.from < 0 && window.__sceneReady === true && window.__engine) {
        probe.from = now
        for (const k of keys) before[k] = counts[k]
        counts = fresh()
        performance.mark('smooth-from')
        window.__engine.trace(true)
      }
      if (probe.from >= 0) {
        probe.frames.push({ at: now, gpu: counts })
        counts = fresh()
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })()`
}

/** Holds `key` for `ms`. */
async function hold(page: Page, key: string, ms: number): Promise<void> {
  await page.keyboard.down(key)
  await page.waitForTimeout(ms)
  await page.keyboard.up(key)
}

/** A new player's flight: throttle up, fly ahead, a gentle turn now and then, a look down and up. */
async function flyAhead(page: Page, seconds: number, from: number): Promise<void> {
  await hold(page, 'KeyW', 2500)
  const turns = ['ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight']
  let k = 0
  while (((await page.evaluate('performance.now()')) as number) < from + seconds * 1000) {
    await page.waitForTimeout(6000)
    await hold(page, turns[k++ % turns.length]!, 1200)
  }
}

/** A main-thread or GPU-process task of at least `TASK_MS` from the Chrome trace, ms in the page's clock. */
interface TraceTask {
  at: number
  ms: number
  /** `main` for the page's main thread, `gpu` for the GPU process's, else the thread's name. */
  thread: string
  name: string
}

const TASK_MS = 8

/** GC pauses on the page's main thread, and long tasks there and on the GPU process's main thread, from a Chrome trace stream, in the page's clock. */
async function readTrace(cdp: CDPSession, fromPage: number): Promise<{ gcs: GcPause[]; tasks: TraceTask[]; markTs: number }> {
  const done = new Promise<string>((resolve) => cdp.once('Tracing.tracingComplete', (event) => resolve((event as { stream: string }).stream)))
  await cdp.send('Tracing.end')
  const stream = await done
  const threads = new Map<string, string>()
  const events: { key: string; name: string; ts: number; dur: number; gc: boolean }[] = []
  let markTs = -1
  let rest = ''
  const take = (line: string) => {
    const text = line.trim().replace(/^\{"traceEvents":\[/, '').replace(/^\[|,$|\]$/g, '')
    if (!text.startsWith('{')) return
    let e: { pid: number; tid: number; name: string; ph: string; ts: number; dur?: number; args?: { name?: string; data?: { functionName?: string; url?: string } } }
    try {
      e = JSON.parse(text)
    } catch {
      return
    }
    const key = `${e.pid}:${e.tid}`
    if (e.ph === 'M' && e.name === 'thread_name') threads.set(key, e.args?.name ?? '')
    else if (e.name === 'smooth-from' && markTs < 0) markTs = e.ts
    else if (e.ph === 'X') {
      const gc = /^(MinorGC|MajorGC|V8\.GC(Scavenger|FinalizeMC|MarkCompactor|Compactor|IncrementalMarking\w*|MinorMS\w*))$/.test(e.name)
      const dur = e.dur ?? 0
      const topLevel = traceAll && /^(ThreadControllerImpl::RunTask|RunTask)$/.test(e.name)
      if (!gc && !topLevel && dur < (traceAll ? 300 : TASK_MS * 1000)) return
      const data = e.args?.data
      const name = data?.functionName || data?.url ? `${e.name} ${data.functionName ?? ''} ${(data.url ?? '').split('/').pop()}`.trim() : e.name
      events.push({ key, name, ts: e.ts, dur, gc })
    }
  }
  for (;;) {
    const { data, eof, base64Encoded } = (await cdp.send('IO.read', { handle: stream, size: 4 << 20 })) as { data: string; eof: boolean; base64Encoded?: boolean }
    const chunk = rest + (base64Encoded ? Buffer.from(data, 'base64').toString('utf8') : data)
    const lines = chunk.split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) take(line)
    if (eof) break
  }
  take(rest)
  await cdp.send('IO.close', { handle: stream })
  if (markTs < 0) return { gcs: [], tasks: [], markTs }
  const named = (wanted: string) => new Set([...threads].filter(([, name]) => name === wanted).map(([key]) => key))
  const main = named('CrRendererMain')
  const gpuMain = named('CrGpuMain')
  const pageMs = (ts: number) => (ts - markTs) / 1000 + fromPage
  // Nested GC events of one pause: keep the outermost of each start time.
  const pauses = new Map<number, GcPause>()
  const tasks: TraceTask[] = []
  for (const e of events) {
    if (e.gc) {
      if (!main.has(e.key)) continue
      const kept = pauses.get(e.ts)
      if (!kept || kept.ms < e.dur / 1000) pauses.set(e.ts, { at: pageMs(e.ts), ms: e.dur / 1000, name: e.name })
    } else if (main.has(e.key) || gpuMain.has(e.key) || traceAll) {
      tasks.push({ at: pageMs(e.ts), ms: e.dur / 1000, thread: main.has(e.key) ? 'main' : gpuMain.has(e.key) ? 'gpu' : threads.get(e.key) ?? e.key, name: e.name })
    }
  }
  return { gcs: [...pauses.values()].sort((a, b) => a.at - b.at), tasks, markTs }
}

interface ProfileNode {
  id: number
  callFrame: { functionName: string; url: string; lineNumber: number }
}

/** Main-thread JavaScript samples: when each was taken, in the trace's clock (µs), and its function. */
async function readSamples(cdp: CDPSession): Promise<{ ts: number; name: string }[]> {
  const { profile } = (await cdp.send('Profiler.stop')) as { profile: { nodes: ProfileNode[]; startTime: number; samples: number[]; timeDeltas: number[] } }
  const names = new Map(profile.nodes.map((n) => [n.id, `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`]))
  let ts = profile.startTime
  return profile.samples.map((id, k) => {
    ts += profile.timeDeltas[k] ?? 0
    return { ts, name: names.get(id) ?? '?' }
  })
}

/** The functions with the most samples in the gap that ends at `end` (page ms) and lasted `ms`. */
function samplesIn(samples: readonly { ts: number; name: string }[], toPage: (ts: number) => number, end: number, ms: number): string {
  const counts = new Map<string, number>()
  for (const sample of samples) {
    const at = toPage(sample.ts)
    if (at < end - ms || at >= end || /^\((idle|program|garbage collector)\)/.test(sample.name)) continue
    counts.set(sample.name, (counts.get(sample.name) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, n]) => `${name} ${n}`).join(', ')
}

/** The longest trace tasks overlapping the gap that ends at `end` and lasted `ms`, as text. */
function tasksIn(tasks: readonly TraceTask[], end: number, ms: number): string {
  const start = end - ms
  // With `--trace-all`, each thread's busy ms in the gap from its top-level tasks, which may each be short.
  const busy = new Map<string, number>()
  for (const t of tasks) {
    if (!/^(ThreadControllerImpl::RunTask|RunTask)$/.test(t.name) || t.at >= end || t.at + t.ms <= start) continue
    busy.set(t.thread, (busy.get(t.thread) ?? 0) + Math.min(t.at + t.ms, end) - Math.max(t.at, start))
  }
  const busiest = [...busy].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([thread, b]) => `${thread} busy ${b.toFixed(0)}`)
  // And the GPU process's work in the gap by name, nested events counted under each of their names.
  const gpuWork = new Map<string, number>()
  for (const t of tasks) {
    if (t.thread !== 'gpu' || /RunTask$/.test(t.name) || t.at >= end || t.at + t.ms <= start) continue
    gpuWork.set(t.name, (gpuWork.get(t.name) ?? 0) + Math.min(t.at + t.ms, end) - Math.max(t.at, start))
  }
  busiest.push(...[...gpuWork].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([name, b]) => `gpu work ${name} ${b.toFixed(0)}`))
  return [...busiest, ...tasks
    .filter((t) => t.ms >= TASK_MS && t.at < end && t.at + t.ms > start && !/^(FireAnimationFrame|FunctionCall\s*$|RunTask|v8\.callFunction|ThreadControllerImpl::RunTask)/.test(t.name))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, traceAll ? 8 : 3)
    .map((t) => `${t.thread} ${t.name} ${t.ms.toFixed(0)}`)].join(', ')
}

interface RunResult {
  tier: string
  start: string
  adapter: string
  load: string
  quiet: boolean
  shownAtMs: number
  readyMs: number
  rows: ReturnType<typeof perSecond>
  verdict: ReturnType<typeof verdict>
  long: (ReturnType<typeof longFrames>[number] & { tasks: string; js: string })[]
  shares: ReturnType<typeof causeShares>
  /** WebGPU counts before the lift and over the first 60 s after it. */
  beforeLift: Record<string, number>
  firstMinute: ReturnType<typeof gpuTotals>
  lateLabels: string[]
  gc: { count: number; ms: number; longest: number }
  tiers: string[]
  drawCalls: { first: number; settled: number }
  triangles: { first: number; settled: number }
  errors: string[]
  /** The first 3 s of frames after the lift, for a closer look. */
  firstFrames: PageFrame[]
  /** Animation frames the engine skipped while the GPU was behind, over the whole page. */
  skipped: number
}

async function runOne(tier: string, start: string, origin: string, browser: Awaited<ReturnType<typeof chromium.launch>>): Promise<RunResult> {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
  context.setDefaultTimeout(240_000)
  await context.addInitScript(install(STORAGE_KEYS.introSeen))
  if (flags.has('init')) await context.addInitScript(readFileSync(flags.get('init')!, 'utf8'))
  const page = await context.newPage()
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error' && errors.length < 20) errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  const cdp = await context.newCDPSession(page)
  if (traceGc) {
    await cdp.send('Tracing.start', {
      transferMode: 'ReturnAsStream',
      traceConfig: { includedCategories: ['v8', 'devtools.timeline', 'blink.user_timing', ...(traceAll ? ['gpu', 'gpu.dawn', 'disabled-by-default-gpu.dawn', 'viz', 'cc', 'toplevel'] : [])], excludedCategories: ['*'] },
    })
  }
  const query = [START_QUERY[start] ?? '', `tier=${tier}`, flags.get('query') ?? ''].filter(Boolean).join('&')
  const measured = await measureQuietly(async () => {
    await page.goto(`${origin}/?${query}`)
    await page.waitForFunction('window.__smooth?.from >= 0 || String(window.__sceneStats?.().loadError ?? "") !== ""', null, { polling: 50 })
    const from = (await page.evaluate('window.__smooth.from')) as number
    if (cpuProfile) {
      await cdp.send('Profiler.enable')
      await cdp.send('Profiler.setSamplingInterval', { interval: 250 })
      await cdp.send('Profiler.start')
    }
    // Read only after the window: the stats walk every system and would show as a long frame of their own.
    if (from < 0) throw new Error(String(await page.evaluate('window.__sceneStats().loadError')))
    if (start === 'cadera') await flyAhead(page, SECONDS, from)
    else await page.waitForFunction(`performance.now() > ${from + SECONDS * 1000}`, null, { polling: 500, timeout: (SECONDS + 30) * 1000 })
    await page.waitForFunction(`performance.now() > ${from + SECONDS * 1000 + 200}`, null, { polling: 200 })
    return from
  })
  const from = measured.value
  const probe = (await page.evaluate('({ frames: window.__smooth.frames, before: window.__smooth.before, lateLabels: window.__smooth.lateLabels })')) as { frames: PageFrame[]; before: Record<string, number>; lateLabels: string[] }
  const engine = (await page.evaluate('window.__engine.traceRead()')) as EngineFrame[]
  const late = (await page.evaluate('window.__sceneStats()')) as Record<string, string | number>
  const stats = late
  const samples = cpuProfile ? await readSamples(cdp) : []
  const { gcs, tasks, markTs } = traceGc ? await readTrace(cdp, from) : { gcs: [], tasks: [], markTs: -1 }
  const toPage = (ts: number) => (ts - markTs) / 1000 + from
  await context.close()
  const frames = drawnFrames(probe.frames, engine)
  const at = frames.map((f) => f.at)
  const rows = perSecond(at, from, SECONDS)
  const long = longFrames(frames, engine, gcs, from, SECONDS)
  const inWindow = (e: EngineFrame, lo: number, hi: number) => e.now - from >= lo * 1000 && e.now - from < hi * 1000
  const meanOf = (lo: number, hi: number, key: 'drawCalls' | 'triangles') => {
    const list = engine.filter((e) => inWindow(e, lo, hi))
    return Math.round(list.reduce((sum, e) => sum + e[key], 0) / Math.max(list.length, 1))
  }
  const gcFirst = gcs.filter((g) => g.at >= from && g.at < from + 60_000)
  return {
    tier,
    start,
    adapter: String(stats.adapter ?? ''),
    load: describeLoad(measured.during),
    quiet: measured.quiet,
    shownAtMs: Number(stats.startShownAtMs ?? 0),
    readyMs: Number(stats.startReadyMs ?? 0),
    rows,
    verdict: verdict(rows, at, from),
    long: long.map((l) => ({ ...l, tasks: tasksIn(tasks, l.at, l.ms), js: markTs >= 0 ? samplesIn(samples, toPage, l.at, l.ms) : '' })),
    shares: causeShares(long.filter((f) => f.t < 60)),
    beforeLift: probe.before,
    firstMinute: gpuTotals(frames, from, 60),
    lateLabels: probe.lateLabels,
    gc: { count: gcFirst.length, ms: Math.round(gcFirst.reduce((s, g) => s + g.ms, 0)), longest: Math.round(Math.max(0, ...gcFirst.map((g) => g.ms)) * 10) / 10 },
    tiers: [...new Set(engine.map((e) => `${e.tier} ${e.width}x${e.height}`))],
    drawCalls: { first: meanOf(0, 10, 'drawCalls'), settled: meanOf(60, SECONDS, 'drawCalls') },
    triangles: { first: meanOf(0, 10, 'triangles'), settled: meanOf(60, SECONDS, 'triangles') },
    firstFrames: frames.filter((f) => f.at - from < 3000),
    skipped: Number(late.gpuFramesSkipped ?? 0),
    errors: [...errors, ...(Number(late.gpuErrors) > 0 ? [String(late.gpuFirstErrors)] : [])],
  }
}

function print(r: RunResult): void {
  const v = r.verdict
  console.log(`\n== ${r.tier} ${r.start}: ${r.adapter}, ${r.load}${r.quiet ? '' : ', INCONCLUSIVE: other load passed the gate'}`)
  console.log(`  shown at ${r.shownAtMs} ms; tiers drawn: ${r.tiers.join(', ')}; frames skipped while the GPU was behind: ${r.skipped}`)
  console.log('   s  frames   p50   p95   max  >33  >50')
  for (const row of r.rows) {
    console.log(`  ${String(row.second).padStart(2)}  ${String(row.frames).padStart(6)} ${row.p50.toFixed(1).padStart(5)} ${row.p95.toFixed(1).padStart(5)} ${row.max.toFixed(0).padStart(5)} ${String(row.over33).padStart(4)} ${String(row.over50).padStart(4)}`)
  }
  console.log(`  first 60 s: p50 ${v.first.p50}, p95 ${v.first.p95}, max ${v.first.max}, >33 ${v.first.over33}, >50 ${v.first.over50}; settled (60 to ${r.rows.length} s): p50 ${v.settled.p50}, p95 ${v.settled.p95}, max ${v.settled.max}`)
  console.log(`  worst second p95 ${v.worstSecondP95} at ${v.worstSecond} s, limit ${(v.settled.p95 * 1.15).toFixed(1)}`)
  console.log(`  ${v.ok.noFrameOver50 ? 'ok  ' : 'FAIL'} no frame over 50 ms in the first 60 s`)
  console.log(`  ${v.ok.atMost2Over33 ? 'ok  ' : 'FAIL'} at most 2 frames over 33 ms in the first 60 s`)
  console.log(`  ${v.ok.p95Within15 ? 'ok  ' : 'FAIL'} every second's p95 within 15 % of the settled p95`)
  const f = r.firstMinute
  console.log(`  before the lift: ${r.beforeLift.renderPipelines} render + ${r.beforeLift.renderPipelinesAsync} async, ${r.beforeLift.computePipelines} compute + ${r.beforeLift.computePipelinesAsync} async pipelines, ${r.beforeLift.shaderModules} shader modules`)
  console.log(`  first 60 s: ${f.renderPipelines} render + ${f.renderPipelinesAsync} async, ${f.computePipelines} compute + ${f.computePipelinesAsync} async pipelines, ${f.shaderModules} shader modules (${f.pipelineCallMs.toFixed(0)} ms in the calls); ${(f.mappedBytes / 1e6).toFixed(1)} MB geometry, ${(f.writeBufferBytes / 1e6).toFixed(1)} MB buffer writes, ${(f.writeTextureBytes / 1e6).toFixed(1)} MB texture writes, ${f.textures} textures (${(f.textureBytes / 1e6).toFixed(1)} MB)`)
  console.log(`  GC in the first 60 s: ${r.gc.count} pauses, ${r.gc.ms} ms, longest ${r.gc.longest} ms; draw calls ${r.drawCalls.first} (0 to 10 s) against ${r.drawCalls.settled} (settled), triangles ${(r.triangles.first / 1e6).toFixed(2)} M against ${(r.triangles.settled / 1e6).toFixed(2)} M`)
  console.log(`  causes of the ${r.long.filter((l) => l.t < 60).length} frames over 33 ms in the first 60 s: ${r.shares.map((s) => `${s.cause} ${s.frames} (${Math.round(s.share * 100)} %, ${s.excessMs} ms over)`).join(', ') || 'none'}`)
  for (const l of [...r.long].sort((a, b) => b.ms - a.ms).slice(0, LONG_SHOWN)) {
    const slots = l.engine ? Object.entries(l.engine.slots).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, ms]) => `${n} ${ms}`).join(', ') : 'no engine frame'
    const g = l.gpu
    console.log(`    ${l.t.toFixed(1).padStart(5)} s ${l.ms.toFixed(0).padStart(4)} ms  ${l.causes.join('+')}  | pipelines ${g.renderPipelines + g.renderPipelinesAsync}/${g.computePipelines + g.computePipelinesAsync}, modules ${g.shaderModules}, builds ${l.engine?.builds ?? 0} (${l.engine?.buildMs ?? 0} ms), up ${((g.mappedBytes + g.writeBufferBytes + g.writeTextureBytes) / 1e6).toFixed(2)} MB, wg ${g.workgroups}, draws ${g.draws} (${g.instances}), destroyed ${g.destroyed}, gc ${l.gcMs} ms | ${slots}${l.tasks ? ` | trace: ${l.tasks}` : ''}${l.js ? ` | js: ${l.js}` : ''}`)
  }
  if (r.lateLabels.length) console.log(`  pipelines after the lift (s, label): ${r.lateLabels.slice(0, 30).map((l) => `${(Number(l.split(' ')[0]) / 1000).toFixed(1)} ${l.split(' ').slice(1).join(' ')}`).join('; ')}${r.lateLabels.length > 30 ? ` and ${r.lateLabels.length - 30} more` : ''}`)
  if (r.errors.length) console.log(`  errors: ${r.errors.slice(0, 3).join(' | ')}`)
}

const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, true)
const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars', ...(flags.has('uncapped') ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : [])] })
const results: RunResult[] = []
try {
  for (const start of starts) {
    for (const tier of tiers) {
      const result = await runOne(tier, start, origin, browser)
      results.push(result)
      print(result)
      mkdirSync(dirname(out), { recursive: true })
      writeFileSync(out, JSON.stringify(results, null, 1))
    }
  }
} finally {
  await browser.close()
  stopServer(server)
}
console.log(`\nsummary (first 60 s; saved to ${out}):`)
console.log('  tier   start       shown s  p50   p95  max  >33  >50  settled p95  worst s p95  pipelines after lift  ok')
for (const r of results) {
  const v = r.verdict
  const ok = v.ok.noFrameOver50 && v.ok.atMost2Over33 && v.ok.p95Within15
  const p = r.firstMinute.renderPipelines + r.firstMinute.renderPipelinesAsync + r.firstMinute.computePipelines + r.firstMinute.computePipelinesAsync
  console.log(`  ${r.tier.padEnd(6)} ${r.start.padEnd(11)} ${(r.shownAtMs / 1000).toFixed(1).padStart(6)} ${v.first.p50.toFixed(1).padStart(5)} ${v.first.p95.toFixed(1).padStart(5)} ${v.first.max.toFixed(0).padStart(4)} ${String(v.first.over33).padStart(4)} ${String(v.first.over50).padStart(4)} ${v.settled.p95.toFixed(1).padStart(12)} ${v.worstSecondP95.toFixed(1).padStart(12)} ${String(p).padStart(21)}  ${ok ? 'ok' : 'FAIL'}`)
}
process.exit(results.every((r) => r.verdict.ok.noFrameOver50 && r.verdict.ok.atMost2Over33 && r.verdict.ok.p95Within15) ? 0 : 1)
