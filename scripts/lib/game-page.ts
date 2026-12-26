/**
 * What `test:start` and `test:world` share: their flags, the tally of
 * checks, the server and browser, a page that records its errors, and waits
 * on the engine's own state (frames drawn, systems ticked, streaming
 * settled) instead of on the clock.
 *
 * Page code goes in as strings, because the TypeScript runner wraps named
 * functions in a helper the page lacks.
 */
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { PNG } from 'pngjs'
import { webgpuArgs } from './gl-args'
import { describeLoad, verdict, type Measured } from './load-gate'
import { findFreePort, startServer, stopServer } from './serve'
import { blackBlocks, type FrameScan } from '../../app/engine/render/frame-scan'

export type Stats = Record<string, string | number>
/** x, y, z in world metres, heading and pitch in radians: what `__flyer.teleport` takes. */
export type Pose = [number, number, number, number, number]

/** Frames for the temporal resolve to converge on a still view. */
export const CONVERGE_FRAMES = 20
/** ms a site may take to stream in and build before its `settles` check fails. */
export const SETTLE_MS = 90_000

/** `--name=value` and bare `--name` (as 'true'). */
export function parseFlags(argv = process.argv.slice(2)): Map<string, string> {
  return new Map(argv.map((a) => {
    const text = a.replace(/^--/, '')
    const at = text.indexOf('=')
    return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
  }))
}

/** Counts failed and inconclusive checks and prints each one as it is made. */
export class Checks {
  failures = 0
  inconclusive = 0

  check(label: string, ok: boolean, detail = ''): void {
    if (!ok) this.failures++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
  }

  /** A timed check: the load over its measurement is always shown, and a fail under other load is inconclusive. */
  timed(label: string, ok: boolean, detail: string, measured: Measured<unknown>): void {
    const result = verdict(ok, measured.quiet)
    if (result === 'fail') this.failures++
    if (result === 'inconclusive') this.inconclusive++
    const waited = measured.waitedMs > 1000 ? `, waited ${(measured.waitedMs / 1000).toFixed(0)} s for it to drop` : ''
    console.log(`${{ pass: 'ok  ', fail: 'FAIL', inconclusive: 'INC ' }[result]} ${label}  ${detail}, ${describeLoad(measured.during)}${waited}`)
  }

  /** Prints the outcome and exits, with 1 when a check failed. */
  finish(started: number): never {
    const seconds = `in ${((Date.now() - started) / 1000).toFixed(0)} s`
    if (this.failures > 0) {
      console.log(`${this.failures} failed${this.inconclusive > 0 ? `, ${this.inconclusive} inconclusive under other load` : ''}, ${seconds}`)
      process.exit(1)
    }
    console.log(this.inconclusive > 0 ? `all passed but ${this.inconclusive} inconclusive under other load, ${seconds}: measure those again on a quiet machine` : `all passed ${seconds}`)
    process.exit(0)
  }
}

export interface Game {
  origin: string
  browser: Browser
  /** Closes the browser and stops the server. */
  close(): Promise<void>
}

/** Serves the built site, or the dev server with `--dev`, and launches Chromium with WebGPU on the machine's GPU. */
export async function openGame(flags: Map<string, string>): Promise<Game> {
  const port = await findFreePort()
  const origin = `http://127.0.0.1:${port}`
  const server = await startServer(port, origin, !flags.has('dev'))
  try {
    const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars'] })
    return {
      origin,
      browser,
      close: async () => {
        await browser.close()
        stopServer(server)
      },
    }
  } catch (error) {
    stopServer(server)
    throw error
  }
}

export interface WatchedPage {
  context: BrowserContext
  page: Page
  /** Console errors and uncaught page errors. */
  errors: string[]
  /** three's warnings for a mesh drawn before its geometry arrived, which keeps a pipeline without vertex inputs. */
  withoutVertices: string[]
}

export async function watchedPage(browser: Browser, viewport = { width: 1920, height: 1080 }): Promise<WatchedPage> {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 })
  context.setDefaultTimeout(180_000)
  const page = await context.newPage()
  const errors: string[] = []
  const withoutVertices: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
    else if (/not found on geometry|index count of 0/.test(m.text())) withoutVertices.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  return { context, page, errors, withoutVertices }
}

/** Opens `path` and resolves once the game shows or the engine reports a load error. */
export async function openAndShow(page: Page, url: string): Promise<void> {
  await page.goto(url)
  // The dev server reloads the page once when it first bundles three/webgpu.
  await page.waitForFunction('window.__sceneReady === true || String(window.__sceneStats?.().loadError ?? "") !== ""', null, { polling: 100 })
}

export async function sceneStats(page: Page): Promise<Stats> {
  return (await page.evaluate('window.__sceneStats()')) as Stats
}

/** Resolves once the engine has run `count` more frames. */
export async function waitFrames(page: Page, count: number): Promise<void> {
  const target = ((await page.evaluate('window.__engine.frames()')) as number) + count
  await page.waitForFunction(`window.__engine.frames() >= ${target}`, null, { polling: 'raf', timeout: 60_000 })
}

/** Resolves once every system has ticked since the call, so each has planned for the camera as it is now. */
export async function waitTicks(page: Page): Promise<void> {
  const before = JSON.stringify(await page.evaluate('window.__engine.ticks()'))
  await page.waitForFunction(`(() => { const before = ${before}; return window.__engine.ticks().every((n, k) => n > before[k]) })()`, null, { polling: 50, timeout: 10_000 })
}

/** True once no system is still loading or building, false after `timeoutMs`. */
export async function settle(page: Page, timeoutMs = SETTLE_MS): Promise<boolean> {
  return page.waitForFunction('window.__engine.unsettled().length === 0', null, { timeout: timeoutMs, polling: 250 }).then(() => true, () => false)
}

/**
 * After the camera moved: every system plans for the new place, streaming
 * settles, and the temporal resolve converges. Returns whether it settled
 * and the stats then.
 */
export async function settleHere(page: Page, timeoutMs = SETTLE_MS): Promise<{ calm: boolean; seen: Stats }> {
  await waitTicks(page)
  const calm = await settle(page, timeoutMs)
  await waitFrames(page, CONVERGE_FRAMES)
  return { calm, seen: await sceneStats(page) }
}

/** Puts the flyer at `pose` every frame, until `releasePose`. */
export async function holdPose(page: Page, pose: Pose | number[]): Promise<void> {
  await page.evaluate(`(() => { const pose = ${JSON.stringify(pose)}; window.__testPose = pose; const keep = () => { if (window.__testPose !== pose) return; window.__flyer.teleport(...pose); window.__flyer.hold(); requestAnimationFrame(keep) }; keep() })()`)
}

export async function releasePose(page: Page): Promise<void> {
  await page.evaluate('window.__testPose = null')
}

/** From (x, y, z) toward a target: the pose `__flyer.teleport` takes. */
export function facing(x: number, y: number, z: number, tx: number, ty: number, tz: number): Pose {
  return [x, y, z, Math.atan2(-(tx - x), -(tz - z)), Math.atan2(ty - y, Math.hypot(tx - x, tz - z))]
}

/** Mean display colour of the middle 16 by 16 pixels of a 1920 by 1080 view, 0 to 255. */
export async function middleColour(page: Page): Promise<number[]> {
  const shot = PNG.sync.read(await page.screenshot({ clip: { x: 952, y: 532, width: 16, height: 16 } }))
  const sum = [0, 0, 0]
  for (let k = 0; k < shot.data.length; k += 4) for (let c = 0; c < 3; c++) sum[c]! += shot.data[k + c]!
  return sum.map((v) => v / (shot.data.length / 4))
}

/**
 * The last frame is clean: no NaN or infinite pixel in the scene colour or
 * any pass target, and no 8 by 8 block of pure black on screen, which is how
 * a NaN spread by the temporal resolve or a fully occluded AO shows.
 */
export async function checkFrame(checks: Checks, page: Page, label: string): Promise<void> {
  const scans = (await page.evaluate('window.__engine.scanFrame()')) as Record<string, FrameScan>
  const bad = Object.entries(scans).filter(([, scan]) => scan.nonFinite > 0).map(([name, scan]) => `${name} ${scan.nonFinite}`)
  const shot = PNG.sync.read(await page.screenshot())
  const blocks = blackBlocks(shot.data, shot.width, shot.height)
  checks.check(`${label}: no NaN pixels and no black blocks`, Object.keys(scans).length > 0 && bad.length === 0 && blocks === 0, `${bad.join(', ') || 'no NaN'}, ${blocks} black blocks`)
}

/** No WebGPU validation error, no console or page error, and every mesh drew with its vertex attributes. */
export async function checkClean(checks: Checks, watched: WatchedPage): Promise<void> {
  const last = await sceneStats(watched.page)
  checks.check('no uncaptured WebGPU errors', Number(last.gpuErrors) === 0, `${last.gpuErrors}: ${last.gpuFirstErrors}`)
  checks.check('no console errors', watched.errors.length === 0, watched.errors.slice(0, 5).join(' | '))
  checks.check('every mesh drew with its vertex attributes', watched.withoutVertices.length === 0, watched.withoutVertices.slice(0, 3).join(' | '))
}
