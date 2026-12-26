/**
 * GPU time per part of the frame, on the machine's own GPU, from the built site.
 *
 *   npm run build
 *   SHOTS_GPU=1 npm run gpu-profile -- [--presets=alpgrum,brusio,poschiavo]
 *     [--quality=high|ultra] [--frames=240] [--size=1920x1080] [--fine]
 *
 * Every draw, clear, resolve and mipmap build is wrapped in an
 * EXT_disjoint_timer_query_webgl2 query and booked to the group of the mesh
 * being drawn, so the table adds up to the frame's GPU time. The scene is
 * found through three.js's devtools hook, so the engine carries no profiling
 * code. Vsync is off, so the mean frame is what a frame costs. The queries
 * add a little time of their own; compare runs of the same kind.
 *
 * Other modes, one per run:
 *   --timing=N     N means of 3 s of frames, no queries (run pairs: ±1 ms noise)
 *   --overdraw=re  fragments per pixel that pass the depth test, for groups matching re
 *   --uploads      buffer bytes sent per frame
 *   --cpu=S        main-thread self time per function over S seconds
 *   --grab=dir     a 1080p PNG per preset, for pixel differences
 *   --names        every mesh and material name
 * Also: --fine (per mesh name), --stats, --serve=dir (another build),
 * --extra=&scale=0.5 (URL parameters), --ctx=antialias:0 (context attributes).
 */
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { glArgs } from './lib/gl-args'
import { findFreePort, isServingBernina } from './lib/serve'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const presets = (flags.get('presets') ?? 'alpgrum,brusio,poschiavo').split(',')
const quality = flags.get('quality') ?? 'high'
const frames = Number(flags.get('frames') ?? 240)
const [width, height] = (flags.get('size') ?? '1920x1080').split('x').map(Number) as [number, number]
const served = resolve(ROOT, flags.get('serve') ?? '.output/public')
const extra = flags.get('extra') ?? ''

/** Runs in the page before any script. */
function install(): void {
  type Entry = { key: string; query: unknown; tris: number }
  const w = window as unknown as Record<string, unknown>
  const hook = new EventTarget()
  const scenes: unknown[] = []
  let renderer: any = null
  hook.addEventListener('observe', (event) => {
    const o = (event as CustomEvent).detail
    if (o.isScene) scenes.push(o)
    else if (o.isWebGLRenderer || o.getContext) renderer = o
  })
  w.__THREE_DEVTOOLS__ = hook

  let group = 'untagged'
  let pass = 'main'
  let active = false
  let gl: any = null
  let ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null
  const free: unknown[] = []
  let pending: Entry[] = []
  const totals = new Map<string, { ns: number; draws: number; tris: number }>()
  let recording = false
  let disjoint = 0
  const overdraw = { on: false, match: null as RegExp | null, result: null as unknown }

  function classify(o: any, m: any): string {
    const name = `${o.name ?? ''}|${m?.name ?? ''}`
    const rules: [RegExp, string][] = [
      [/foliage-(grass|meadow|flowers)/, 'foliage-grass'],
      [/foliage-card/, 'foliage-cards'],
      [/foliage-(boulder|rock|outcrop|scree|tor|whaleback)/, 'rocks'],
      [/foliage|\btree|shrub/, 'foliage-trees'],
      [/terrain|ground|relief|ring/, 'terrain'],
      [/water|lake|river|fall/, 'water'],
      [/building|roof|chimney|balcon|landmark|tower|church/, 'buildings'],
      [/sky|star|moon/, 'sky'],
      [/cloud|wisp|streak/, 'clouds'],
      [/track|rail|sleeper|ballast|bridge|portal|mast|wire|catenary|fence|viaduct/, 'track'],
      [/train|coach|car-|allegra|interior/, 'trains'],
      [/road|lamp|cars|guard|street|props|flags/, 'roads'],
      [/animal|cow|ibex|dog|people|hiker|life|eagle|bird|glider|chough|blob/, 'life'],
      [/cable/, 'cablecars'],
      [/rain|snow|particle|splash/, 'particles'],
    ]
    const fine = w.__gpFine ? `:${String(o.name ?? '').replace(/[-\d]+$/, '')}` : ''
    for (const [re, g] of rules) if (re.test(name)) return g + fine
    return `other:${name}`
  }

  function tag(root: any): void {
    root.traverse((o: any) => {
      if (o.__gp) return
      o.__gp = true
      const before = o.onBeforeRender
      const after = o.onAfterRender
      const beforeShadow = o.onBeforeShadow
      o.onBeforeRender = function (...a: any[]) {
        group = classify(o, a[4])
        return before.apply(this, a)
      }
      o.onAfterRender = function (...a: any[]) {
        group = 'untagged'
        return after.apply(this, a)
      }
      o.onBeforeShadow = function (...a: any[]) {
        group = classify(o, o.material)
        return beforeShadow.apply(this, a)
      }
    })
  }

  function key(): string {
    return pass === 'main' ? group : `${pass}:${group}`
  }

  /**
   * Overdraw: every draw of a matching group adds 1/255 to the target's alpha
   * through the blend constant, and every other draw leaves alpha alone, so
   * alpha counts the fragments of the group that passed the depth test.
   */
  function countLayers(name: string, original: (...a: any[]) => unknown, a: any[]): unknown {
    const g = gl!
    if (name === 'clear') {
      const out = original(...a)
      if (a[0] & g.COLOR_BUFFER_BIT) {
        const mask = g.getParameter(g.COLOR_WRITEMASK)
        const clear = g.getParameter(g.COLOR_CLEAR_VALUE)
        g.colorMask(false, false, false, true)
        g.clearColor(0, 0, 0, 0)
        original(g.COLOR_BUFFER_BIT)
        g.colorMask(mask[0], mask[1], mask[2], mask[3])
        g.clearColor(clear[0], clear[1], clear[2], clear[3])
      }
      return out
    }
    if (!/^draw/.test(name)) return original(...a)
    const mask = g.getParameter(g.COLOR_WRITEMASK)
    const blend = g.isEnabled(g.BLEND)
    const f = [g.BLEND_SRC_RGB, g.BLEND_DST_RGB, g.BLEND_SRC_ALPHA, g.BLEND_DST_ALPHA].map((p) => g.getParameter(p))
    const e = [g.BLEND_EQUATION_RGB, g.BLEND_EQUATION_ALPHA].map((p) => g.getParameter(p))
    if (overdraw.match!.test(group)) {
      if (!blend) {
        g.enable(g.BLEND)
        g.blendFuncSeparate(g.ONE, g.ZERO, g.CONSTANT_ALPHA, g.ONE)
      } else g.blendFuncSeparate(f[0], f[1], g.CONSTANT_ALPHA, g.ONE)
      g.blendEquationSeparate(e[0], g.FUNC_ADD)
      g.blendColor(0, 0, 0, 1 / 255)
      g.colorMask(mask[0], mask[1], mask[2], true)
    } else g.colorMask(mask[0], mask[1], mask[2], false)
    const out = original(...a)
    if (!blend) g.disable(g.BLEND)
    g.blendFuncSeparate(f[0], f[1], f[2], f[3])
    g.blendEquationSeparate(e[0], e[1])
    g.colorMask(mask[0], mask[1], mask[2], mask[3])
    return out
  }

  function wrapGL(): void {
    gl = renderer.getContext()
    ext = gl!.getExtension('EXT_disjoint_timer_query_webgl2')
    const g = gl as any
    const timed = (name: string, fixed: string | null, tris: (a: any[]) => number) => {
      const original = g[name].bind(g)
      g[name] = (...a: any[]) => {
        if (overdraw.on && pass === 'main') return countLayers(name, original, a)
        if (!recording || active || !ext) return original(...a)
        const query = free.pop() ?? g.createQuery()
        active = true
        g.beginQuery(ext.TIME_ELAPSED_EXT, query)
        const out = original(...a)
        g.endQuery(ext.TIME_ELAPSED_EXT)
        active = false
        pending.push({ key: fixed ?? key(), query, tris: tris(a) })
        return out
      }
    }
    timed('drawArrays', null, (a) => (a[0] === 4 ? a[2] / 3 : 0))
    timed('drawElements', null, (a) => (a[0] === 4 ? a[1] / 3 : 0))
    timed('drawArraysInstanced', null, (a) => (a[0] === 4 ? (a[2] / 3) * a[3] : 0))
    timed('drawElementsInstanced', null, (a) => (a[0] === 4 ? (a[1] / 3) * a[4] : 0))
    timed('clear', 'clear', () => 0)
    timed('blitFramebuffer', 'resolve', () => 0)
    timed('generateMipmap', 'mipmaps', () => 0)

    const render = renderer.render.bind(renderer)
    renderer.render = (root: any, camera: any) => {
      const scene = scenes.includes(root)
      const target = renderer.getRenderTarget()
      const was = pass
      if (scene) {
        tag(root)
        const name = target?.texture?.name ?? ''
        pass = !target || /finish/.test(name) ? 'main' : `rt-${name || 'unnamed'}`
      } else pass = `post-${root.name || root.material?.name || root.type}`
      const r = render(root, camera)
      pass = was
      if (scene && overdraw.on && target && /finish/.test(target.texture?.name ?? '')) {
        const px = new Uint8Array(target.width * target.height * 4)
        renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, px)
        const hist = new Array(8).fill(0)
        let sum = 0
        for (let k = 3; k < px.length; k += 4) {
          const layers = px[k]!
          sum += layers
          hist[Math.min(Math.round(layers), 7)]++
        }
        const n = px.length / 4
        overdraw.result = { meanPerPixel: sum / n, share: hist.map((h) => Math.round((h / n) * 1000) / 10) }
        overdraw.on = false
      }
      return r
    }
    const shadow = renderer.shadowMap
    const shadowRender = shadow.render.bind(shadow)
    shadow.render = (...a: any[]) => {
      const was = pass
      pass = 'shadow'
      const r = shadowRender(...a)
      pass = was
      group = 'untagged'
      return r
    }
  }

  function collect(): void {
    if (!gl || !ext) return
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      disjoint++
      for (const e of pending) free.push(e.query)
      pending = []
      return
    }
    let k = 0
    for (; k < pending.length; k++) {
      const e = pending[k]!
      if (!gl.getQueryParameter(e.query, gl.QUERY_RESULT_AVAILABLE)) break
      const ns = gl.getQueryParameter(e.query, gl.QUERY_RESULT) as number
      const t = totals.get(e.key) ?? { ns: 0, draws: 0, tris: 0 }
      t.ns += ns
      t.draws++
      t.tris += e.tris
      totals.set(e.key, t)
      free.push(e.query)
    }
    pending = pending.slice(k)
  }

  w.__gpuProfile = async (count: number) => {
    if (!renderer) return { error: 'no renderer seen' }
    if (!gl) wrapGL()
    if (!ext) return { error: 'EXT_disjoint_timer_query_webgl2 missing' }
    totals.clear()
    disjoint = 0
    let n = 0
    const start = performance.now()
    recording = true
    const raf = (window as any).requestAnimationFrame.bind(window)
    await new Promise<void>((done) => {
      const step = () => {
        collect()
        if (++n >= count) done()
        else raf(step)
      }
      raf(step)
    })
    recording = false
    const elapsed = performance.now() - start
    // Let the last queries land.
    for (let i = 0; i < 30 && pending.length; i++) {
      await new Promise((r) => setTimeout(r, 20))
      collect()
    }
    const measured = n - 1
    const rows = [...totals.entries()].map(([key, t]) => ({
      key,
      ms: t.ns / 1e6 / measured,
      draws: t.draws / measured,
      tris: t.tris / measured,
    }))
    rows.sort((a, b) => b.ms - a.ms)
    return { frames: measured, meanFrameMs: elapsed / n, disjoint, rows }
  }

  w.__meshNames = () => {
    const out: Record<string, number> = {}
    for (const s of scenes as any[]) s.traverse((o: any) => {
      if (!o.isMesh && !o.isPoints && !o.isLine) return
      const k = `${o.visible ? '' : '(hidden) '}${o.type} ${o.name} | ${o.material?.name ?? ''}`
      out[k] = (out[k] ?? 0) + 1
    })
    return out
  }

  /** Scene objects whose group matches `re` are hidden; returns how many were. */
  w.__hideGroups = (re: string | null) => {
    let hidden = 0
    const pattern = re ? new RegExp(re) : null
    for (const s of scenes as any[]) s.traverse((o: any) => {
      if (!o.isMesh && !o.isPoints) return
      if (o.__gpHidden !== undefined) {
        o.visible = o.__gpHidden
        delete o.__gpHidden
      }
      if (pattern && o.visible && pattern.test(classify(o, o.material))) {
        o.__gpHidden = o.visible
        o.visible = false
        hidden++
      }
    })
    return hidden
  }
  /** Bytes sent by bufferSubData and bufferData per frame, by the group being drawn or updated when sent. */
  w.__uploads = async (count: number) => {
    if (!gl) wrapGL()
    const g = gl as any
    const out = new Map<string, { bytes: number; calls: number }>()
    const wrap = (name: string) => {
      const original = g[name]
      g[name] = function (...a: any[]) {
        const data = a[name === 'bufferSubData' ? 2 : 1]
        let bytes = typeof data === 'number' ? data : data?.byteLength ?? 0
        if (name === 'bufferSubData' && a.length >= 5 && a[4]) bytes = a[4] * (data?.BYTES_PER_ELEMENT ?? 1)
        const k = `${name} ${pass}:${group} size ${bytes}`
        const e = out.get(k) ?? { bytes: 0, calls: 0 }
        e.bytes += bytes
        e.calls++
        out.set(k, e)
        return original.apply(g, a)
      }
      return () => { g[name] = original }
    }
    const undo = [wrap('bufferSubData'), wrap('bufferData')]
    for (let i = 0; i < count; i++) await new Promise((r) => (window as any).requestAnimationFrame(r))
    for (const u of undo) u()
    return [...out.entries()].map(([k, e]) => ({ k, kbPerFrame: e.bytes / 1024 / count, callsPerFrame: e.calls / count }))
      .sort((a, b) => b.kbPerFrame - a.kbPerFrame).slice(0, 20)
  }

  w.__overdraw = async (re: string) => {
    if (!gl) wrapGL()
    overdraw.match = new RegExp(re)
    overdraw.result = null
    overdraw.on = true
    for (let i = 0; i < 20 && overdraw.on; i++) await new Promise((r) => (window as any).requestAnimationFrame(r))
    return overdraw.result
  }
}

async function serve(): Promise<{ origin: string; stop: () => void }> {
  const port = await findFreePort()
  const origin = `http://127.0.0.1:${port}`
  const child = spawn('npx', ['serve', '-s', served, '-l', String(port), '--no-clipboard'], {
    cwd: ROOT, stdio: 'ignore', detached: true,
  })
  const stop = () => { try { process.kill(-child.pid!, 'SIGTERM') } catch { /* gone */ } }
  process.once('exit', stop)
  for (let i = 0; i < 100; i++) {
    if (await isServingBernina(origin)) return { origin, stop }
    await new Promise((r) => setTimeout(r, 500))
  }
  stop()
  throw new Error('server did not start')
}

async function main(): Promise<void> {
  const { origin, stop } = await serve()
  const browser = await chromium.launch({
    args: [...glArgs(), '--force-color-profile=srgb', '--hide-scrollbars', '--disable-gpu-vsync', '--disable-frame-rate-limit'],
  })
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
    // tsx keeps function names with a `__name` helper the page does not have.
    await page.addInitScript({ content: `var __name = (f) => f; (${install.toString()})()` })
    const ctx = flags.get('ctx')
    if (ctx) {
      // Overrides WebGL context attributes, e.g. --ctx=preserveDrawingBuffer:0,antialias:0
      const attrs = Object.fromEntries(ctx.split(',').map((kv) => { const [k, v] = kv.split(':'); return [k, v === '1'] }))
      await page.addInitScript((a) => {
        const canvas = (window as any).HTMLCanvasElement.prototype
        const get = canvas.getContext
        canvas.getContext = function (kind: string, options?: object) {
          return get.call(this, kind, kind.startsWith('webgl') ? { ...options, ...a } : options)
        }
      }, attrs)
    }
    page.on('pageerror', (e) => console.log('pageerror', e.message))
    for (const preset of presets) {
      const url = `${origin}/?preset=${preset}&time=noon&weather=clear&cam=fly&shot=1&quality=${quality}${extra}`
      await page.goto(url, { waitUntil: 'load', timeout: 180_000 })
      await page.waitForFunction(() => (window as any).__sceneReady === true, null, { timeout: 180_000 })
      await page.waitForFunction(() => (window as any).__sceneSettled === true, null, { timeout: 180_000 })
      await page.waitForTimeout(3000)
      if (flags.has('names')) {
        console.log(JSON.stringify(await page.evaluate(() => (window as any).__meshNames()), null, 1))
        continue
      }
      const grab = flags.get('grab')
      if (grab) {
        await page.screenshot({ path: `${grab}/${preset}-${quality}.png`, type: 'png' })
        continue
      }
      const stats = await page.evaluate(() => (window as any).__sceneStats?.())
      if (flags.has('stats')) console.log(JSON.stringify(stats))
      if (flags.has('fine')) await page.evaluate(() => { (window as any).__gpFine = true })
      const hide = flags.get('hide')
      if (hide) console.log('hidden', await page.evaluate((re) => (window as any).__hideGroups(re), hide))
      const counted = flags.get('overdraw')
      if (counted) {
        for (const re of counted.split(',')) {
          const r = await page.evaluate((x) => (window as any).__overdraw(x), re)
          console.log(`overdraw ${preset} ${re}: ${JSON.stringify(r)}`)
        }
        continue
      }
      if (flags.has('uploads')) {
        const rows = await page.evaluate(() => (window as any).__uploads(120))
        console.log(`uploads ${preset}`)
        for (const r of rows) console.log(`${r.kbPerFrame.toFixed(1).padStart(8)} KB/frame ${r.callsPerFrame.toFixed(1).padStart(5)} calls  ${r.k}`)
        continue
      }
      if (flags.has('cpu')) {
        // Main-thread self time per function over a few seconds of frames.
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Profiler.enable')
        await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
        await cdp.send('Profiler.start')
        await page.waitForTimeout(Number(flags.get('cpu')) * 1000 || 4000)
        const { profile } = (await cdp.send('Profiler.stop')) as any
        const dt = (profile.endTime - profile.startTime) / 1000 / profile.samples.length
        const self = new Map<string, number>()
        const byId = new Map<number, any>(profile.nodes.map((n: any) => [n.id, n]))
        const hits = new Map<number, number>()
        for (const id of profile.samples) hits.set(id, (hits.get(id) ?? 0) + 1)
        for (const [id, count] of hits) {
          const f = byId.get(id).callFrame
          const key = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber}:${f.columnNumber}`
          self.set(key, (self.get(key) ?? 0) + count * dt)
        }
        const seconds = (profile.endTime - profile.startTime) / 1e6
        const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)
        console.log(`cpu ${preset}: ${seconds.toFixed(1)} s`)
        for (const [k, ms] of top) console.log(`${(ms / seconds / 1000 * 100).toFixed(1).padStart(5)} %  ${k}`)
        continue
      }
      if (flags.has('timing')) {
        const runs: number[] = []
        for (let i = 0; i < Number(flags.get('timing')); i++) {
          const m = await page.evaluate(() => (window as any).__measureFrames(3))
          runs.push(Math.round((3000 / m.frames) * 100) / 100)
        }
        console.log(`timing ${preset} ${quality}${extra} ctx=${flags.get('ctx') ?? ''}: mean frame ms ${runs.join(' ')}`)
        continue
      }
      const result = await page.evaluate((n) => (window as any).__gpuProfile(n), frames)
      console.log(`\n## ${preset} ${quality}${extra} ${width}x${height}: drawCalls ${stats.drawCalls} triangles ${stats.triangles} path ${stats.renderPath}`)
      if (result.error) { console.log(result.error); continue }
      const total = result.rows.reduce((s: number, r: any) => s + r.ms, 0)
      console.log(`frames ${result.frames}, mean frame ${result.meanFrameMs.toFixed(2)} ms, GPU sum ${total.toFixed(2)} ms, disjoint ${result.disjoint}`)
      for (const r of result.rows) {
        if (r.ms < 0.02) continue
        console.log(`${r.key.padEnd(44)} ${r.ms.toFixed(2).padStart(6)} ms ${r.draws.toFixed(0).padStart(5)} draws ${(r.tris / 1000).toFixed(0).padStart(6)}k tris`)
      }
    }
  } finally {
    await browser.close()
    stop()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
