/**
 * Nothing appears after the loading screen lifts. A returning player's start
 * (`/`, the intro already seen) on the machine's GPU, on High and on Ultra:
 * the moment the game shows, the world is held still (camera, trains, wind,
 * clouds) and the view is compared over the next seconds. Any block of the
 * picture that changes and then stays, any draw or instance count that
 * grows, and any shader or pipeline built after the start fails the run.
 * Blocks that change back and forth in a still view (the temporal resolve,
 * shimmering cloud edges and cloud shadows) are left out of the picture
 * check and reported.
 *
 *   npm run build
 *   npm run test:popin -- [--dev] [--tiers=high,ultra] [--shot=file.png] [--dump=dir]
 *
 * `--shot` saves the High view at the moment the game shows. `--dump` saves,
 * per tier, the first and the last view and the blocks that appeared marked
 * in red on the last.
 *
 * On High it then turns in place, 15 degrees a step to 90 degrees each way:
 * 100 ms after each step the sides of the screen must already hold what
 * they hold once settled.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright'
import { PNG } from 'pngjs'
import { webgpuArgs } from '../lib/gl-args'
import { findFreePort, startServer, stopServer } from '../lib/serve'
import { settle, waitFrames, waitTicks, CONVERGE_FRAMES } from '../lib/game-page'
import { STORAGE_KEYS } from '../../app/data/tips'

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const tiers = (flags.get('tiers') ?? 'high,ultra').split(',')
/** ms after the game shows at which the view is read again; the loading screen is gone after about 1.2 s. */
const WATCH_MS = 5000
/**
 * Change of a pixel, 0 to 255 in its most changed channel, that counts as
 * something appearing. A far house or animal is a few pixels, so pixels are
 * counted, not block means; the temporal resolve moves a still view's
 * pixels by less.
 */
const PIXEL_CHANGE = 50
/** Share of the pixels outside the noise mask that may change by that much: on this machine a still view changes about 0.01 %, a start that lifts too early about 0.7 %. */
const CHANGED_SHARE = 0.001
/** Side of a block of the noise mask, pixels. */
const BLOCK = 8
/** ms between two reads of the view while it is watched. */
const STEP_MS = 250
/** A count may grow by this share before it counts as something appearing; GPU culling moves a few instances at a page edge. */
const COUNT_GROWTH = 0.02
/** Counts read at the moment the game shows and again later. */
const COUNTED = /^(drawCalls|triangles|.*(Drawn|Slots|DrawCalls|Meshes|Draws|Cells|Placed)$)/
/**
 * Counts that differ from frame to frame: each frame redraws only some
 * shadow cascades, and on Ultra every eighth frame also draws a batch of the
 * other tier's warming. They count as grown only when both the fewest and
 * the most over a few reads grew, as something new drawn every frame does.
 */
const ALTERNATING = new Set(['drawCalls', 'triangles'])
/** Reads of the alternating counts on each side, a fifth of a second apart, as the HUD numbers are written. */
const READS = 4
/** ms after a turn step at which the sides must already be drawn, and the mean change, 0 to 255, of a side strip from then to settled that counts as filling in; the temporal resolve alone changes a still view by about 3. */
const TURN_MS = 100
const TURN_CHANGE = 12

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

/**
 * Runs in the page before any script: marks the intro seen, holds the world
 * still from the moment the engine exists, so it stays as the loading screen
 * left it (the start follows a moving train, and one frame of travel before
 * the freeze would turn the view), and keeps the stats of the first animation
 * frame after `__sceneReady`. A string, because the TypeScript runner wraps
 * named functions in a helper the page lacks.
 */
function install(introKey: string): string {
  return `(() => {
    try { localStorage.setItem(${JSON.stringify(introKey)}, '1') } catch {}
    let frozen = false
    const watch = () => {
      if (window.__engine && !frozen) {
        window.__engine.freeze(true)
        frozen = true
      }
      if (window.__sceneReady === true && window.__engine) {
        window.__popin = { at: performance.now(), stats: window.__sceneStats() }
        return
      }
      requestAnimationFrame(watch)
    }
    requestAnimationFrame(watch)
  })()`
}

/** Only the canvas is painted, so the HUD and the fading loading screen never count as change. */
const CANVAS_ONLY = '* { visibility: hidden !important; transition: none !important } canvas { visibility: visible !important }'

async function canvasShot(page: Page): Promise<PNG> {
  return PNG.sync.read(await page.screenshot())
}

/** The most changed channel of the pixel at byte `k`, 0 to 255. */
function pixelChange(a: PNG, b: PNG, k: number): number {
  return Math.max(Math.abs(a.data[k]! - b.data[k]!), Math.abs(a.data[k + 1]! - b.data[k + 1]!), Math.abs(a.data[k + 2]! - b.data[k + 2]!))
}

/** Indices of the `BLOCK` square blocks holding a pixel that changes by more than `PIXEL_CHANGE` from `a` to `b`. */
function changedSet(a: PNG, b: PNG): Set<number> {
  const out = new Set<number>()
  const across = Math.floor(a.width / BLOCK)
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      if (pixelChange(a, b, (y * a.width + x) * 4) > PIXEL_CHANGE) out.add(Math.floor(y / BLOCK) * across + Math.floor(x / BLOCK))
    }
  }
  return out
}

/** Pixels outside the `noisy` blocks that change by more than `PIXEL_CHANGE` from `a` to `b`: what appeared and stayed. */
function appearedPixels(a: PNG, b: PNG, noisy: ReadonlySet<number>): { count: number; share: number; blocks: number[] } {
  const across = Math.floor(a.width / BLOCK)
  const blocks = new Set<number>()
  let count = 0
  let total = 0
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const block = Math.floor(y / BLOCK) * across + Math.floor(x / BLOCK)
      if (noisy.has(block)) continue
      total++
      if (pixelChange(a, b, (y * a.width + x) * 4) <= PIXEL_CHANGE) continue
      count++
      blocks.add(block)
    }
  }
  return { count, share: count / Math.max(total, 1), blocks: [...blocks] }
}

/** Mean change, 0 to 255, of the lower 65 % of a vertical strip from `x0` to `x1`, shares of the width, sampled every 4 pixels. */
function stripChange(a: PNG, b: PNG, x0: number, x1: number): number {
  let sum = 0
  let n = 0
  for (let y = Math.floor(a.height * 0.35); y < a.height; y += 4) {
    for (let x = Math.floor(a.width * x0); x < Math.floor(a.width * x1); x += 4) {
      const k = (y * a.width + x) * 4
      sum += Math.abs(a.data[k]! - b.data[k]!) + Math.abs(a.data[k + 1]! - b.data[k + 1]!) + Math.abs(a.data[k + 2]! - b.data[k + 2]!)
      n += 3
    }
  }
  return sum / n
}

/** Turns the held world's camera in place and returns the largest late change of a side strip, and where. */
async function turnInPlace(page: Page): Promise<{ worst: number; where: string }> {
  const start = (await page.evaluate('window.__flyer.state()')) as { x: number; y: number; z: number; heading: number; pitch: number }
  let worst = 0
  let where = ''
  for (const dir of [1, -1]) {
    for (let step = 1; step <= 6; step++) {
      const heading = start.heading + dir * step * (Math.PI / 12)
      await page.evaluate(`(() => { window.__flyer.teleport(${start.x}, ${start.y}, ${start.z}, ${heading}, ${start.pitch}); window.__flyer.hold() })()`)
      await page.waitForTimeout(TURN_MS)
      const early = await canvasShot(page)
      await waitTicks(page)
      await settle(page, 30_000)
      await waitFrames(page, CONVERGE_FRAMES)
      const late = await canvasShot(page)
      for (const [side, x0, x1] of [['left', 0, 0.2], ['right', 0.8, 1]] as const) {
        const d = stripChange(early, late, x0, x1)
        if (d > worst) {
          worst = d
          where = `${side} side after ${step * 15} degrees ${dir > 0 ? 'left' : 'right'}`
        }
      }
    }
  }
  await page.evaluate(`window.__flyer.teleport(${start.x}, ${start.y}, ${start.z}, ${start.heading}, ${start.pitch})`)
  return { worst, where }
}

/** `shot` with the outline of each block in `blocks` drawn in red. */
function marked(shot: PNG, blocks: readonly number[]): PNG {
  const out = PNG.sync.read(PNG.sync.write(shot))
  const across = Math.floor(shot.width / BLOCK)
  for (const k of blocks) {
    const bx = (k % across) * BLOCK
    const by = Math.floor(k / across) * BLOCK
    for (let i = 0; i < BLOCK; i++) {
      for (const [x, y] of [[bx + i, by], [bx + i, by + BLOCK - 1], [bx, by + i], [bx + BLOCK - 1, by + i]] as const) {
        const p = (y * out.width + x) * 4
        out.data[p] = 255
        out.data[p + 1] = 0
        out.data[p + 2] = 0
      }
    }
  }
  return out
}

const dev = flags.has('dev')
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, !dev)
const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars'] })
try {
  for (const tier of tiers) {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
    context.setDefaultTimeout(180_000)
    await context.addInitScript(install(STORAGE_KEYS.introSeen))
    const page = await context.newPage()
    const errors: string[] = []
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    await page.goto(`${origin}/?tier=${tier}`)
    await page.waitForFunction('window.__popin !== undefined || String(window.__sceneStats?.().loadError ?? "") !== ""', null, { polling: 50 })
    await page.addStyleTag({ content: CANVAS_ONLY })
    const first = await canvasShot(page)
    const shown = (await page.evaluate('window.__popin')) as { at: number; stats: Record<string, string | number> }
    check(`${tier}: the engine starts without a load error`, shown.stats.loadError === '', String(shown.stats.loadError ?? 'no stats'))
    if (shown.stats.loadError) continue
    console.log(`  ${tier}: shown at ${shown.stats.startReadyMs} ms, streamed ${shown.stats.startSettleMs} ms, held ${shown.stats.startHeldFrames} frames after the warm frame, timed out ${shown.stats.startTimedOut}`)
    console.log(`  ready at: ${shown.stats.startReadyAt}`)
    check(`${tier}: every system's first view was ready when the game showed`, String(shown.stats.startUnready ?? '') === '' && Number(shown.stats.startTimedOut) === 0, `unready: ${shown.stats.startUnready || 'none'}`)
    if (tier === 'high' && flags.has('shot')) writeFileSync(flags.get('shot')!, PNG.sync.write(first))
    const readStats = async () => (await page.evaluate('window.__sceneStats()')) as Record<string, string | number>
    const early = [shown.stats]
    for (let k = 1; k < READS; k++) {
      await page.waitForTimeout(200)
      early.push(await readStats())
    }
    // Something appearing changes its pixels once and stays; a shimmer, such as cloud edges and cloud shadows, changes them back and forth.
    const shots = [first]
    while (((await page.evaluate('performance.now()')) as number) < shown.at + WATCH_MS) {
      await page.waitForTimeout(STEP_MS)
      shots.push(await canvasShot(page))
    }
    const last = shots.at(-1)!
    const across = Math.floor(first.width / BLOCK)
    const blocks = across * Math.floor(first.height / BLOCK)
    const steps = new Map<number, number>()
    for (let k = 1; k < shots.length; k++) for (const b of changedSet(shots[k - 1]!, shots[k]!)) steps.set(b, (steps.get(b) ?? 0) + 1)
    const noisy = new Set<number>()
    for (const [b, n] of steps) {
      if (n < 2) continue
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) noisy.add(b + dy * across + dx)
    }
    const appeared = appearedPixels(first, last, noisy)
    const dump = flags.get('dump')
    if (dump) {
      mkdirSync(dump, { recursive: true })
      writeFileSync(join(dump, `${tier}-first.png`), PNG.sync.write(first))
      writeFileSync(join(dump, `${tier}-last.png`), PNG.sync.write(marked(last, appeared.blocks)))
    }
    check(`${tier}: nothing appears in the view in the ${WATCH_MS / 1000} s after the game shows`, appeared.share <= CHANGED_SHARE,
      `${appeared.count} pixels (${(appeared.share * 100).toFixed(3)} %) changed by more than ${PIXEL_CHANGE} of 255 by ${WATCH_MS / 1000} s; ${(noisy.size / blocks * 100).toFixed(2)} % of the view changes on its own and is left out`)
    const lates: Record<string, string | number>[] = []
    for (let k = 0; k < READS; k++) {
      lates.push(await readStats())
      await page.waitForTimeout(200)
    }
    const late = lates[0]!
    const values = (reads: Record<string, string | number>[], key: string) => reads.map((r) => Number(r[key]))
    const grew = (from: number, to: number) => to > from * (1 + COUNT_GROWTH) + 1
    const grown = Object.keys(shown.stats)
      .filter((key) => COUNTED.test(key) && typeof shown.stats[key] === 'number' && typeof late[key] === 'number')
      .filter((key) => ALTERNATING.has(key)
        ? grew(Math.min(...values(early, key)), Math.min(...values(lates, key))) && grew(Math.max(...values(early, key)), Math.max(...values(lates, key)))
        : grew(Number(shown.stats[key]), Number(late[key])))
      .map((key) => ALTERNATING.has(key) ? `${key} ${values(early, key).join('/')} to ${values(lates, key).join('/')}` : `${key} ${shown.stats[key]} to ${late[key]}`)
    check(`${tier}: no draw or instance count grows after the game shows`, grown.length === 0, grown.join(', ') || 'none grew')
    check(`${tier}: no shader or pipeline is built after the game shows`, Number(late.lateBuilds) === 0, `${late.lateBuilds} builds`)
    if (tier === 'high') {
      const turn = await turnInPlace(page)
      check(`${tier}: turning 90 degrees each way, no side of the screen fills in later than ${TURN_MS} ms`, turn.worst < TURN_CHANGE, `largest late change ${turn.worst.toFixed(1)} of 255 on the ${turn.where}`)
    }
    check(`${tier}: no WebGPU or page errors`, errors.length === 0 && Number(late.gpuErrors) === 0, [...errors.slice(0, 3), String(late.gpuFirstErrors || '')].filter(Boolean).join(' | ') || 'none')
    await context.close()
  }
} finally {
  await browser.close()
  stopServer(server)
}
console.log(failures === 0 ? 'start pop-in: all ok' : `start pop-in: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
