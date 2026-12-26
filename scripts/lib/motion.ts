/**
 * Motion captures for `npm run shots -- --motion=train,fly`: a stretch of
 * real-time play recorded as numbered PNG frames or as a video, to judge the
 * paint in motion (strokes that crawl, lights that smear).
 *
 * - `train` starts at the start place, on the chase camera behind a train.
 * - `fly` starts at Poschiavo and flies on at cruise, as the flyer does once
 *   the player touches the throttle.
 *
 * A video is Playwright's recording of the page, trimmed with ffmpeg to the
 * recorded stretch when ffmpeg is on the PATH.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'

export type MotionKind = 'train' | 'fly'
export type MotionRecord = 'frames' | 'video'

export const MOTION_KINDS: readonly MotionKind[] = ['train', 'fly']

/** Serialised callbacks run in Chromium, so the DOM types stay out of this Node process. */
declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __trains?: { hold(on: boolean): void }
}

export interface MotionOptions {
  origin: string
  outDir: string
  time: string
  weather: string
  seconds: number
  record: MotionRecord
  /** Frames a second written in `frames` mode. */
  fps: number
  width: number
  height: number
  /** A style sheet the page gets before recording, such as the one that hides the HUD. */
  css: string
  /** Extra query, such as `&tier=ultra`. */
  query: string
  readyTimeoutMs: number
}

export function motionSearch(kind: MotionKind, time: string, weather: string, query: string): string {
  const place = kind === 'train' ? 'preset=diavolezza&cam=train' : 'preset=poschiavo&cam=fly'
  return `?${place}&time=${time}&weather=${weather}&shot=1${query}`
}

/** Starts whatever the shot holds still: the trains, and the flyer, which a pinned shot keeps until a key is pressed. */
async function release(page: Page, kind: MotionKind): Promise<void> {
  await page.evaluate(() => window.__trains?.hold(false))
  if (kind === 'fly') {
    await page.keyboard.down('KeyW')
    await page.waitForTimeout(150)
    await page.keyboard.up('KeyW')
  }
}

async function load(page: Page, url: string, options: MotionOptions): Promise<void> {
  await page.goto(url, { waitUntil: 'load', timeout: options.readyTimeoutMs })
  await page.waitForFunction(() => window.__sceneReady === true && window.__sceneSettled === true, null, { timeout: options.readyTimeoutMs })
  if (options.css) await page.addStyleTag({ content: options.css })
}

/** Records one take; returns the files written, relative to `outDir`. */
export async function recordMotion(browser: Browser, kind: MotionKind, options: MotionOptions): Promise<string[]> {
  const url = `${options.origin}/${motionSearch(kind, options.time, options.weather, options.query)}`
  const name = `motion-${kind}-${options.time}-${options.weather}`
  const viewport = { width: options.width, height: options.height }

  if (options.record === 'frames') {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 })
    try {
      const page = await context.newPage()
      await load(page, url, options)
      const dir = join(options.outDir, name)
      mkdirSync(dir, { recursive: true })
      await release(page, kind)
      const started = Date.now()
      const count = Math.round(options.seconds * options.fps)
      const files: string[] = []
      for (let k = 0; k < count; k++) {
        // A screenshot takes longer than a frame at 10 fps on some machines; the frame is taken late rather than skipped.
        const due = started + (k * 1000) / options.fps
        const wait = due - Date.now()
        if (wait > 0) await page.waitForTimeout(wait)
        const file = join(name, `${String(k).padStart(4, '0')}.png`)
        await page.screenshot({ path: join(options.outDir, file), type: 'png' })
        files.push(file)
      }
      return files
    } finally {
      await context.close()
    }
  }

  const videoDir = join(options.outDir, `${name}-video`)
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, recordVideo: { dir: videoDir, size: viewport } })
  const opened = Date.now()
  const page = await context.newPage()
  let from = 0
  try {
    await load(page, url, options)
    await release(page, kind)
    from = (Date.now() - opened) / 1000
    await page.waitForTimeout(options.seconds * 1000)
  } finally {
    await context.close()
  }
  const recorded = await page.video()?.path()
  if (!recorded) return []
  const whole = join(options.outDir, `${name}-whole.webm`)
  renameSync(recorded, whole)
  rmSync(videoDir, { recursive: true, force: true })
  const trimmed = join(options.outDir, `${name}.webm`)
  const ffmpeg = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', from.toFixed(2), '-i', whole, '-t', String(options.seconds), '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '32', trimmed], { stdio: 'inherit' })
  if (ffmpeg.status !== 0) {
    console.warn(`ffmpeg could not trim ${whole}; the take starts ${from.toFixed(1)} s in`)
    return [`${name}-whole.webm`]
  }
  rmSync(whole)
  return [`${name}.webm`]
}
