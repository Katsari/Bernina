/**
 * Watches the fish of Lago di Poschiavo in the running game, frame by frame,
 * as the GPU gets them: 10 s with the swimmer still, then the swimmer swims
 * at full speed straight at the nearest school, through it and 15 m past.
 *
 *   npm run test:fish            (the built site, `npm run build` first)
 *   npx tsx scripts/fish-watch.ts  (nuxt dev)
 *
 * Fails when a fish moves further in a frame than its top speed allows, when
 * a school moves home within 40 m of the swimmer, when the schools are built
 * again while the swimmer stays in the lake, or when the swimmer does not
 * reach the school.
 */
import { readFileSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { loadWorldData } from '../app/engine/world-data'
import { ATLAS_METRES, DepthAtlas } from '../app/engine/water/depth-atlas'
import { atlasOptions, lakeSurfaces } from '../app/engine/water/lakes'
import { SWIM } from '../app/engine/flight/flyer'
import type { FishFrame } from '../app/engine/systems/underwater/lake-life'
import { glArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'

// The page's hooks, as far as this script uses them. Scripts have no DOM types.
declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __flyer?: { teleport(x: number, y: number, z: number, heading: number, pitch?: number): void; hold(): void }
  __water?: { fish(): FishFrame }
  __afterRender?: () => void
  requestAnimationFrame(cb: (t: number) => void): number
}

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const TIMEOUT_MS = 240_000
/** Metres a fish may move in a frame beyond its top speed times the frame's seconds: float rounding and the bed clamp. */
const MARGIN = 0.005
const REHOME_CLEAR = 40

interface Sample {
  frame: FishFrame
  eye: [number, number, number]
  /** Distance from the eye to the chased fish, metres; NaN when none is chased. */
  gap: number
}

/** The deepest open water of Lago di Poschiavo, as world x, z, and its surface. */
async function lakeSpot(): Promise<{ x: number; z: number; surface: number }> {
  const bytes = async (path: string) => {
    const b = readFileSync(join(ROOT, 'public', path))
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
  }
  const data = await loadWorldData(bytes)
  const atlas = new DepthAtlas(data.lakes.metres('coords'), data.lakes.raw.offsets as Int32Array, lakeSurfaces(data.lakes), atlasOptions(data.lakes))
  const rect = atlas.rects[atlas.rectOf(data.lakes.header.names.indexOf('Lago di Poschiavo'))]!
  let best = { i: 0, j: 0, d: -Infinity }
  for (let j = 1; j < rect.h - 1; j++) {
    for (let i = 1; i < rect.w - 1; i++) {
      const d = atlas.shore[(rect.v + j) * atlas.width + rect.u + i]!
      if (d > best.d) best = { i, j, d }
    }
  }
  return { x: rect.x0 + best.i * ATLAS_METRES, z: rect.z0 + best.j * ATLAS_METRES, surface: rect.surface }
}

/** Calls `__afterRender` after any animation frame that drew, so a read sees the frame just drawn. */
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

/**
 * Records every drawn frame. With `swim`, each frame moves the eye `speed`
 * times the frame's seconds toward the fish nearest it at the start, and on
 * through it for `past` metres.
 */
function record(page: Page, seconds: number, swim: { speed: number; past: number } | null, eye: [number, number, number]): Promise<Sample[]> {
  return page.evaluate(
    ({ seconds, swim, eye }) =>
      new Promise<Sample[]>((done) => {
        const rows: Sample[] = []
        const t0 = performance.now()
        const at = { x: eye[0], y: eye[1], z: eye[2] }
        let chased = -1
        let through = 0
        let dir = { x: 0, y: 0, z: 0 }
        window.__afterRender = () => {
          const frame = window.__water!.fish()
          const f = frame.fish
          let gap = NaN
          if (swim && f.length) {
            if (chased < 0) {
              let best = Infinity
              for (let n = 0; n < f.length; n += 4) {
                const d = Math.hypot(f[n]! - at.x, f[n + 1]! - at.y, f[n + 2]! - at.z)
                if (d < best) {
                  best = d
                  chased = f[n + 3]!
                }
              }
            }
            for (let n = 0; n < f.length; n += 4) {
              if (f[n + 3] !== chased) continue
              const dx = f[n]! - at.x
              const dy = f[n + 1]! - at.y
              const dz = f[n + 2]! - at.z
              gap = Math.hypot(dx, dy, dz)
              if (through === 0 && gap > 0.3) dir = { x: dx / gap, y: dy / gap, z: dz / gap }
            }
            if (gap < 1 && through === 0) through = 1e-6
            const step = swim.speed * frame.dt
            if (through > 0) through += step
            at.x += dir.x * step
            at.y += dir.y * step
            at.z += dir.z * step
            // Heading h looks along (-sin h, -cos h).
            window.__flyer!.teleport(at.x, at.y, at.z, Math.atan2(-dir.x, -dir.z), Math.asin(Math.max(-1, Math.min(1, dir.y))))
            window.__flyer!.hold()
          }
          rows.push({ frame, eye: [at.x, at.y, at.z], gap })
          if (performance.now() - t0 > seconds * 1000 || (swim && through > swim.past)) {
            window.__afterRender = undefined
            done(rows)
          }
        }
      }),
    { seconds, swim, eye },
  )
}

interface Verdict {
  frames: number
  skipped: number
  fish: number
  worstStep: number
  worstExcess: number
  jumps: number
  still: number
  builds: number
  rehomes: number
  closestRehome: number
}

function judge(rows: Sample[]): Verdict {
  let frames = 0
  let skipped = 0
  let worstStep = 0
  let worstExcess = -Infinity
  let jumps = 0
  let still = 0
  for (let r = 1; r < rows.length; r++) {
    const a = rows[r - 1]!.frame
    const b = rows[r]!.frame
    if (b.step !== a.step + 1) {
      skipped++
      continue
    }
    frames++
    const before = new Map<number, number>()
    for (let n = 0; n < a.fish.length; n += 4) before.set(a.fish[n + 3]!, n)
    const most = b.topSpeed * b.dt + MARGIN
    for (let n = 0; n < b.fish.length; n += 4) {
      const m = before.get(b.fish[n + 3]!)
      if (m === undefined) continue
      const d = Math.hypot(b.fish[n]! - a.fish[m]!, b.fish[n + 1]! - a.fish[m + 1]!, b.fish[n + 2]! - a.fish[m + 2]!)
      worstStep = Math.max(worstStep, d)
      worstExcess = Math.max(worstExcess, d - b.topSpeed * b.dt)
      if (d > most) jumps++
      if (d < 1e-6) still++
    }
  }
  const first = rows[0]!.frame
  const last = rows.at(-1)!.frame
  return {
    frames,
    skipped,
    fish: last.fish.length / 4,
    worstStep,
    worstExcess,
    jumps,
    still,
    builds: last.builds - first.builds,
    rehomes: last.rehomes - first.rehomes,
    closestRehome: last.closestRehome,
  }
}

const built = process.argv.includes('--built')
const spot = await lakeSpot()
const port = process.env.SHOTS_PORT ? Number(process.env.SHOTS_PORT) : await findFreePort()
const origin = `http://127.0.0.1:${port}`
let server: ChildProcess | null = null
if (!(await isServingBernina(origin))) server = await startServer(port, origin, built)

let failed = 0
const check = (label: string, ok: boolean, detail: string) => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}  ${detail}`)
}
const browser = await chromium.launch({ args: glArgs() })
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  // tsx names inner functions with an `__name` helper that the page lacks.
  await page.addInitScript('window.__name = (f) => f')
  await page.addInitScript(installHooks)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${origin}/?preset=poschiavo&time=noon&weather=clear&cam=fly&shot=1`, { waitUntil: 'load', timeout: TIMEOUT_MS })
  await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: TIMEOUT_MS })
  await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: TIMEOUT_MS })
  const eye: [number, number, number] = [spot.x, spot.surface - 4, spot.z]
  await page.evaluate((p) => {
    window.__flyer!.teleport(p[0], p[1], p[2], 0.6, 0)
    window.__flyer!.hold()
  }, eye)
  await page.waitForTimeout(2500)

  const still = await record(page, 10, null, eye)
  const s = judge(still)
  const top = still.at(-1)!.frame.topSpeed
  const dts = still.map((r) => r.frame.dt).filter((d) => d > 0).sort((a, b) => a - b)
  console.log(`still: ${s.fish} fish over ${s.frames} frames (${s.skipped} skipped), frame ${(dts[dts.length >> 1]! * 1000).toFixed(1)} ms median, top speed ${top.toFixed(2)} m/s`)
  check('still: no fish moves further in a frame than its top speed allows', s.fish > 0 && s.frames > 100 && s.jumps === 0, `largest step ${(s.worstStep * 100).toFixed(2)} cm, most over top speed ${(s.worstExcess * 100).toFixed(2)} cm, ${s.jumps} jumps`)
  check('still: every fish moves on every frame', s.still === 0, `${s.still} fish-frames standing`)
  check('still: schools never rebuilt or moved home', s.builds === 0 && s.rehomes === 0, `${s.builds} builds, ${s.rehomes} moves home`)

  const swim = await record(page, 25, { speed: SWIM.speed, past: 15 }, eye)
  const w = judge(swim)
  const gaps = swim.map((r) => r.gap).filter((g) => Number.isFinite(g))
  const reachedAt = swim.findIndex((r) => r.gap < 1)
  const start = swim[0]!.eye
  const end = swim.at(-1)!.eye
  const seconds = swim.reduce((sum, r) => sum + r.frame.dt, 0)
  console.log(`swim: ${w.fish} fish over ${w.frames} frames (${w.skipped} skipped), ${Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]).toFixed(1)} m in ${seconds.toFixed(1)} s, chased fish from ${gaps[0]?.toFixed(1)} m`)
  check('swim: no fish moves further in a frame than its top speed allows', w.fish > 0 && w.frames > 30 && w.jumps === 0, `largest step ${(w.worstStep * 100).toFixed(2)} cm, most over top speed ${(w.worstExcess * 100).toFixed(2)} cm, ${w.jumps} jumps`)
  check('swim: every fish moves on every frame', w.still === 0, `${w.still} fish-frames standing`)
  check(`swim: no school rebuilt, and none moved home within ${REHOME_CLEAR} m`, w.builds === 0 && (w.rehomes === 0 || w.closestRehome >= REHOME_CLEAR), `${w.builds} builds, ${w.rehomes} moves home, closest ${w.closestRehome.toFixed(0)} m`)
  check('swim: the swimmer reaches the school and swims on through it', reachedAt >= 0 && Math.min(...gaps) < 1, reachedAt >= 0 ? `within 1 m after ${swim.slice(0, reachedAt + 1).reduce((sum, r) => sum + r.frame.dt, 0).toFixed(1)} s, closest ${Math.min(...gaps).toFixed(2)} m` : `closest ${Math.min(...gaps).toFixed(2)} m`)
  if (errors.length) check('no page errors', false, errors.join(' | '))
} finally {
  await browser.close()
  stopServer(server)
}
console.log(failed ? `FAIL: ${failed} check(s)` : 'PASS')
process.exit(failed ? 1 : 0)
