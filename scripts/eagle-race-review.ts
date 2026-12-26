/**
 * The eagle at the Galleria Scala, south of Ospizio Bernina, on the built
 * game: the frame rate flying beside the gallery, one render, and a 10 s
 * capture of a low pass along the gallery beside a southbound train.
 *
 *   SHOTS_GPU=1 \
 *     npx tsx scripts/eagle-race-review.ts --built [--tier=high] [--label=after] [--only=fps,render,capture]
 *
 * `?eagle=0` starts from the drone at the pose, so every build frames the same view.
 * Output: `renders/eagle-e1/` unless `--out` says otherwise:
 * `gallery-<tier>-<label>.png`, `gallery-<label>.json` and `pass-<label>.mp4`.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import {join, resolve } from 'node:path'
import { chromium, type Page } from 'playwright'
import { webgpuArgs } from './lib/gl-args'
import { findFreePort, startServer, stopServer } from './lib/serve'

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const only = new Set((flags.get('only') ?? 'fps,render,capture').split(','))
const tier = flags.get('tier') ?? 'high'
const label = flags.get('label') ?? 'after'
const OUT = flags.get('out') ?? resolve('renders/eagle-e1')
/** 12 m out on the valley side of the Galleria Scala's north end, 6 m over the floor, looking south along it. */
const GALLERY_POSE = '46.393899,10.033195,6,46.392621,10.033031'
/** Train clock: a southbound regional unit passes the gallery's north end about 30 s later. */
const TRAIN_TIME = 43130
/** The capture searches the train clock over these seconds for the moment that train's middle is `TRAIN_BEHIND` metres behind the eagle, so it draws alongside. */
const CAPTURE_SEARCH = [43120, 43220] as const
const TRAIN_BEHIND = 40
const WIDTH = 1920
const HEIGHT = 1080
const CAPTURE_SECONDS = 10

interface Hooks {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __bird: {
    state(): { plumage: boolean }
    fly(on: boolean, view?: string): void
    input(input: { turn: number; pitch: number; flap: number; brake: number; dive: boolean } | null): void
    eagle(): Record<string, number | string | boolean>
    race?(on: boolean): void
  }
  __trains: { setTime(seconds: number): void; state(): { trains: { direction: number; active: boolean; x: number; z: number }[] } }
  __engine: {
    freeze(on: boolean): void
    measure(frames: number): Promise<{ meanFrameMs: number; frameMs: number; passes: Record<string, number>; drawCalls: number }>
  }
}

async function open(page: Page, origin: string, errors: string[]): Promise<void> {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(`${origin}/?time=noon&weather=clear&cam=fly&shot=1&quality=${tier}&pose=${GALLERY_POSE}&trainTime=${TRAIN_TIME}&eagle=0`, { waitUntil: 'load', timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__sceneReady === true, null, { timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__sceneSettled === true, null, { timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__bird.state().plumage, null, { timeout: 60_000 })
}

/** Flies the eagle from the pose's camera, flapping `flap` and pitching `pitch`; race-mode flight where the build has it. */
async function fly(page: Page, flap: number, pitch = 0): Promise<void> {
  await page.evaluate(([f, p]) => {
    const bird = (window as unknown as Hooks).__bird
    bird.fly(false)
    bird.fly(true, 'follow')
    bird.race?.(true)
    bird.input({ turn: 0, pitch: p!, flap: f!, brake: 0, dive: false })
  }, [flap, pitch])
}

async function fps(page: Page, report: Record<string, unknown>): Promise<void> {
  await fly(page, 0)
  await page.waitForTimeout(2000)
  await page.evaluate(() => (window as unknown as Hooks).__engine.freeze(true))
  await page.waitForTimeout(1500)
  // Load from other work moves single readings, so the median of five is kept.
  const runs: { meanFrameMs: number; gpuMs: number; drawCalls: number }[] = []
  for (let i = 0; i < 5; i++) {
    const m = await page.evaluate(() => (window as unknown as Hooks).__engine.measure(180))
    runs.push({ meanFrameMs: m.meanFrameMs, gpuMs: m.frameMs, drawCalls: m.drawCalls })
  }
  const median = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]!
  const frame = median(runs.map((r) => r.meanFrameMs))
  report.fps = { runs, medianFrameMs: frame, fps: Number((1000 / frame).toFixed(1)), eagle: await page.evaluate(() => (window as unknown as Hooks).__bird.eagle()) }
  if (only.has('render')) await page.screenshot({ path: join(OUT, `gallery-${tier}-${label}.png`) })
  await page.evaluate(() => (window as unknown as Hooks).__engine.freeze(false))
}

/** Frames as the page presents them, through the DevTools screencast, then joined at their own timing. */
async function capture(page: Page, report: Record<string, unknown>): Promise<void> {
  const dir = join(OUT, `pass-${label}-frames`)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  // Low and flapping, so it keeps up beside the train along the gallery.
  await fly(page, 1, -0.25)
  report.captureTrainTime = await page.evaluate(([from, to, behind]) => {
    const w = window as unknown as Hooks
    const e = w.__bird.eagle() as { x: number; z: number; heading: number }
    const h = (e.heading * Math.PI) / 180
    const aimX = e.x - Math.sin(h) * behind!
    const aimZ = e.z - Math.cos(h) * behind!
    let best = from!
    let bestD = Infinity
    for (let t = from!; t <= to!; t += 0.5) {
      w.__trains.setTime(t)
      for (const train of w.__trains.state().trains) {
        if (!train.active || train.direction !== 1) continue
        const d = Math.hypot(train.x - aimX, train.z - aimZ)
        if (d < bestD) {
          bestD = d
          best = t
        }
      }
    }
    w.__trains.setTime(best)
    return best
  }, [CAPTURE_SEARCH[0], CAPTURE_SEARCH[1], TRAIN_BEHIND])
  const cdp = await page.context().newCDPSession(page)
  const stamps: number[] = []
  let recording = true
  cdp.on('Page.screencastFrame', (frame: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    // A frame already on its way when the screencast stops arrives after the folder is gone.
    if (!recording) return
    const index = stamps.length
    stamps.push(frame.metadata.timestamp ?? performance.now() / 1000)
    writeFileSync(join(dir, `${String(index).padStart(4, '0')}.jpg`), Buffer.from(frame.data, 'base64'))
    void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 85, maxWidth: WIDTH, maxHeight: HEIGHT, everyNthFrame: 1 })
  await page.waitForTimeout(CAPTURE_SECONDS * 1000)
  await cdp.send('Page.stopScreencast')
  recording = false
  const list = stamps.map((t, i) => `file '${String(i).padStart(4, '0')}.jpg'\nduration ${Math.max(0.001, (stamps[i + 1] ?? t + 1 / 30) - t).toFixed(4)}`).join('\n')
  writeFileSync(join(dir, 'list.txt'), list)
  const video = join(OUT, `pass-${label}.mp4`)
  const done = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-vsync', 'vfr', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '20', video], { stdio: 'inherit' })
  report.capture = { frames: stamps.length, seconds: CAPTURE_SECONDS, video: done.status === 0 ? video : null }
  if (done.status === 0) rmSync(dir, { recursive: true, force: true })
}

mkdirSync(OUT, { recursive: true })
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, flags.get('built') === 'true')
const browser = await chromium.launch({ args: [...webgpuArgs(), '--disable-gpu-vsync', '--disable-frame-rate-limit', '--hide-scrollbars'] })
const report: Record<string, unknown> = { tier, label, pose: GALLERY_POSE, trainTime: TRAIN_TIME }
const errors: string[] = []
try {
  const page = await (await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })).newPage()
  await open(page, origin, errors)
  if (only.has('fps') || only.has('render')) await fps(page, report)
  if (only.has('capture')) {
    await open(page, origin, errors)
    await capture(page, report)
  }
} finally {
  report.errors = errors
  writeFileSync(join(OUT, `gallery-${label}.json`), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  await browser.close()
  await stopServer(server)
}
