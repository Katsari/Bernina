/**
 * Records the showcase video frame by frame from the built site.
 *
 * `SHOTS_GPU=1 npx tsx scripts/video/record.ts [--out=dir] [--size=1920x1080]
 *  [--shots=s01-dawn,s02-loop] [--frames=N] [--stills=0,0.5,1] [--audio]`
 *
 * Each shot moves the loaded world with `__setShot`, warms the ground along
 * its camera path, then runs the page on the virtual clock of
 * `page-clock.ts`: one engine frame of exactly 1/60 s per video frame, the
 * camera placed through `window.__record` (`?record=1`), the motion design
 * layer of `overlay.ts` drawn, and the screen captured into a lossless-ish
 * clip per shot. `--stills` takes single frames at those fractions of each
 * shot instead, for checking framing. `--audio` renders the game's own
 * sound offline in step with the frames. `assemble.ts` joins the clips.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type CDPSession, type Page } from 'playwright'
import type { MapMeta } from '../../app/data/map'
import { glArgs } from '../lib/gl-args'
import { findFreePort, startServer, stopServer } from '../lib/serve'
import { drawOverlay, installOverlay, type OverlayData, type OverlayState } from './overlay'
import { installClock } from './page-clock'
import { Vector3 } from 'three'
import { path, type Pose } from './paths'
import { buildShots, type HudMode, type Live, type Shot } from './shots'
import { loadWorld, ROOT, type World } from './world'

const FPS = 60
const SAMPLE_RATE = 48000
const TIMEOUT = 240_000

interface Args {
  out: string
  width: number
  height: number
  shots: string[] | null
  frames: number
  stills: number[] | null
  audio: boolean
  /** A JSON file of trial views, each rendered as a still instead of the shot list. */
  probe: string | null
}

/** A trial view for `--probe`: world points, a query, and a train clock. */
interface ProbeView {
  id: string
  query: string
  eye: [number, number, number]
  look: [number, number, number]
  fov?: number
  trainTime?: number
  /** Metres over the ground for the eye; its y is then ignored. */
  above?: number
  /** Puts a unit's middle at an arc, running in a direction: [unit, arc, direction]. */
  trainAt?: [number, number, 1 | -1]
}

function readArgs(): Args {
  const get = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]
  const [width, height] = (get('size') ?? '1920x1080').split('x').map(Number)
  return {
    out: get('out') ?? join(ROOT, 'renders/video'),
    width: width!,
    height: height!,
    shots: get('shots')?.split(',') ?? null,
    frames: Number(get('frames') ?? 0),
    stills: get('stills')?.split(',').map(Number) ?? null,
    audio: process.argv.includes('--audio'),
    probe: get('probe') ?? null,
  }
}

type PageWindow = Record<string, any>
declare const window: PageWindow
declare const document: { fonts: { load(font: string): Promise<unknown>; ready: Promise<unknown> } }

async function waitFor(page: Page, test: () => boolean): Promise<void> {
  await page.waitForFunction(test, null, { timeout: TIMEOUT, polling: 200 })
}

/** The overlay's fixed data: the map sheet, the route on it and the height profile. */
function overlayData(world: World): OverlayData {
  const meta = JSON.parse(readFileSync(join(ROOT, 'public/data/map/map.json'), 'utf8')) as MapMeta
  const e = meta.extent
  const sheet = (x: number, z: number) => [((x - e.minX) / (e.maxX - e.minX)) * meta.size, ((z - e.minZ) / (e.maxZ - e.minZ)) * meta.size] as const
  const route: string[] = []
  const heights: number[] = []
  for (let arc = 0; arc <= world.line.length; arc += 40) {
    const p = world.trackAt(arc)
    const [u, v] = sheet(p.x, p.z)
    route.push(`${u.toFixed(1)},${v.toFixed(1)}`)
    heights.push(p.y)
  }
  const first = world.trackAt(0)
  const last = world.trackAt(world.line.length)
  const [x0, y0] = sheet(first.x, first.z)
  const [x1, y1] = sheet(last.x, last.z)
  // The route spans more height than width, so the view is sized on its height.
  const top = Math.min(y0, y1) - 190
  const height = Math.abs(y1 - y0) + 380
  const width = (height * 16) / 9
  const cx = (x0 + x1) / 2
  const low = Math.min(...heights)
  const high = Math.max(...heights)
  const profile = heights
    .map((h, i) => `${i === 0 ? 'M' : 'L'}${((i / (heights.length - 1)) * 1000).toFixed(1)},${(150 - ((h - low) / (high - low)) * 140).toFixed(1)}`)
    .join('')
  return {
    mapUrl: '/data/map/map.webp',
    mapSize: meta.size,
    route: route.join(' '),
    mapView: [cx - width / 2, top, width, height],
    routeEnds: [
      { name: 'St. Moritz', x: x0, y: y0 },
      { name: 'Tirano', x: x1, y: y1 },
    ],
    profile,
    title: 'Bernina',
    url: 'bernina.katsari.workers.dev',
  }
}

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)
const smooth = (v: number) => {
  const t = clamp01(v)
  return t * t * (3 - 2 * t)
}

/** The motion design layer at `t` seconds into a shot. */
function overlayAt(shot: Shot, t: number): OverlayState {
  const state: OverlayState = { label: null, map: null, end: null }
  if (shot.label) {
    const fadeIn = smooth((t - 0.45) / 0.7)
    const fadeOut = 1 - smooth((t - (shot.seconds - 1.15)) / 0.55)
    const opacity = Math.min(fadeIn, fadeOut)
    if (opacity > 0) state.label = { ...shot.label, opacity, rise: (1 - fadeIn) * 10 }
  }
  if (shot.map) {
    const drawn = smooth((t - 0.1) / (shot.seconds - 0.35))
    state.map = { opacity: 1, drawn, zoom: 1.06 - 0.06 * smooth(t / shot.seconds), names: smooth((t - 0.15) / 0.4) }
  }
  if (shot.endCard !== undefined) {
    const e = t - shot.endCard
    if (e > 0) state.end = { scrim: smooth(e / 1.2), title: smooth((e - 0.4) / 1.0), profile: smooth((e - 1.0) / 1.6), url: smooth((e - 2.2) / 0.9) }
  }
  return state
}

/** H cycles minimal, pilot, hidden. */
async function setHud(page: Page, from: HudMode, to: HudMode): Promise<HudMode> {
  const order: HudMode[] = ['minimal', 'pilot', 'hidden']
  let at = order.indexOf(from)
  while (order[at] !== to) {
    await page.keyboard.press('KeyH')
    at = (at + 1) % 3
  }
  return to
}

async function capture(cdp: CDPSession): Promise<Buffer> {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })
  return Buffer.from(shot.data, 'base64')
}

function encoder(file: string, width: number, height: number): ChildProcessWithoutNullStreams {
  const ff = spawn('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
    '-vf', `scale=${width}:${height}:flags=lanczos`,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '8', '-pix_fmt', 'yuv444p', file,
  ])
  ff.stderr.on('data', (chunk) => process.stderr.write(`  [ffmpeg] ${chunk}`))
  return ff
}

async function write(ff: ChildProcessWithoutNullStreams, data: Buffer): Promise<void> {
  if (!ff.stdin.write(data)) await new Promise((resolve) => ff.stdin.once('drain', resolve))
}

async function live(page: Page): Promise<Live> {
  return page.evaluate(() => ({ cabins: window.__cablecars?.cabins() ?? [], gliders: window.__gliders?.() ?? [] }))
}

async function poseAt(page: Page, shot: Shot, u: number): Promise<Pose | null> {
  const camera = shot.camera
  if (camera.kind === 'path') return camera.pose(u, shot.seconds)
  if (camera.kind === 'follow') return camera.pose(u, shot.seconds, await live(page))
  return null
}

/** Moves the world to the shot, warms the ground along its path and leaves the page on the manual clock at the first frame. */
async function prepare(page: Page, shot: Shot, hud: HudMode): Promise<HudMode> {
  await page.evaluate(() => {
    window.__vclock.manual(false)
    // Back to the flight view first: leaving a seat puts the flyer where the seat was.
    if (window.__cameras.mode() !== 'fly') window.__cameras.set('fly')
    window.__record.pose(null)
    window.__record.skyRate(1)
  })
  await page.waitForTimeout(200)
  const wind = shot.query.includes('windfx') ? '' : '&windfx=0'
  const search = `?${shot.query}${wind}&trainTime=${shot.trainTime}&shot=1&quality=ultra&record=1`
  await page.evaluate((s) => window.__setShot(s), search)
  await waitFor(page, () => window.__sceneReady === true)
  await waitFor(page, () => window.__sceneSettled === true)
  hud = await setHud(page, hud, shot.hud)

  const camera = shot.camera
  if (camera.kind === 'ride') {
    await page.evaluate((p) => window.__record.pose(p), camera.near)
    await page.waitForTimeout(300)
    await page.evaluate((c) => {
      window.__record.pose(null)
      window.__cameras.seat(c.coach)
      window.__cameras.lookAngles(c.yaw, c.pitch)
    }, camera)
  } else {
    const warm = camera.kind === 'path' && shot.seconds > 1 ? 8 : 0
    for (let k = 0; k <= warm; k++) {
      const pose = camera.kind === 'path' ? camera.pose(k / warm, shot.seconds) : camera.start
      await page.evaluate((p) => window.__record.pose(p), pose)
      await page.waitForTimeout(k === 0 ? 1500 : 500)
    }
    if (camera.kind === 'follow') {
      // The cable clock is set so the first cabin passes the paraglider nearest the rope as the shot runs.
      await page.evaluate((lead) => {
        const cabinsAt = (t: number) => {
          window.__record.cableTime(t)
          return window.__cablecars.cabins()
        }
        const gliders = window.__gliders()
        let bestT = 0
        let bestD = Infinity
        for (let t = 0; t < 3600; t += 1) {
          const cabin = cabinsAt(t)[0]
          for (const g of gliders) {
            const d = Math.hypot(cabin.x - g.x, cabin.z - g.z) + Math.abs(cabin.y - g.y) * 0.5
            if (d < bestD) {
              bestD = d
              bestT = t
            }
          }
        }
        window.__cableStart = bestT - lead
      }, shot.seconds * 0.6)
    }
    const first = camera.kind === 'path' ? camera.pose(0, shot.seconds) : camera.start
    await page.evaluate((p) => window.__record.pose(p), first)
    await page.waitForTimeout(1500)
  }
  if (shot.sky) await page.evaluate((sky) => window.__record.skyRate(sky.rate), shot.sky)
  // A short run-up on the manual clock, so particles, wisps and the sound are under way at the first frame.
  const runUp = 30
  await page.evaluate(({ time, runUp, fps }) => {
    window.__vclock.manual(true)
    if (window.__cableStart !== undefined) window.__record.cableTime(window.__cableStart - runUp / fps)
    window.__cableStart = undefined
    window.__trains.setTime(time - runUp / fps)
    window.__trains.hold(false)
    window.__vclock.step(runUp)
  }, { time: shot.trainTime, runUp, fps: FPS })
  return hud
}

async function runEvent(page: Page, action: string): Promise<void> {
  if (action === 'lightning') await page.evaluate(() => window.__lightning(false))
  else if (action === 'photoMode') await page.keyboard.press('KeyO')
  else if (action === 'postcardFrame') await page.locator('.photobar__chip', { hasText: 'Postcard' }).click()
  else if (action === 'shutter') await page.keyboard.press('KeyP')
}

/** Trial views as one-frame shots that hold still. */
function probeShots(views: ProbeView[], world: World): Shot[] {
  return views.map((v) => {
    const eye = new Vector3(...v.eye)
    if (v.above !== undefined) eye.y = world.ground(eye.x, eye.z) + v.above
    const pose = path({ eye: [eye], look: [new Vector3(...v.look)], fov: [v.fov ?? 50, v.fov ?? 50] })
    return { id: v.id, seconds: 1, query: v.query, trainTime: v.trainAt ? world.timeAtArc(...v.trainAt) : v.trainTime ?? 30000, camera: { kind: 'path', pose }, hud: 'hidden', label: null }
  })
}

async function main(): Promise<void> {
  const args = readArgs()
  mkdirSync(args.out, { recursive: true })
  console.log('Loading the world data for planning.')
  const world = await loadWorld()
  const all = args.probe ? probeShots(JSON.parse(readFileSync(args.probe, 'utf8')) as ProbeView[], world) : buildShots(world)
  if (args.probe) args.stills = [0]
  const shots = args.shots ? all.filter((s) => args.shots!.includes(s.id)) : all
  const frameCount = (s: Shot) => (args.frames > 0 ? Math.min(args.frames, Math.round(s.seconds * FPS)) : Math.round(s.seconds * FPS))
  const audioSeconds = args.audio ? shots.reduce((sum, s) => sum + frameCount(s) / FPS, 0) + 4 : 0

  const port = await findFreePort()
  const origin = `http://127.0.0.1:${port}`
  const server = await startServer(port, origin, true)
  process.once('exit', () => stopServer(server))
  const browser = await chromium.launch({
    args: [...glArgs(), '--disable-lcd-text', '--force-color-profile=srgb', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'],
  })
  const run = Date.now()
  const audioFile = `game-audio-${run}.wav`
  const manifest: { id: string; frames: number; audioStart: number; file: string; audio: string | null }[] = []
  try {
    const context = await browser.newContext({ viewport: { width: args.width, height: args.height }, deviceScaleFactor: 1, colorScheme: 'dark' })
    const page = await context.newPage()
    page.on('console', (m) => m.type() === 'error' && console.log(`  [page] ${m.text()}`))
    page.on('pageerror', (e) => console.log(`  [page error] ${e.message}`))
    // tsx keeps function names with an `__name` helper that the page lacks, and these functions run there.
    await page.addInitScript({ content: 'window.__name = (f) => f' })
    await page.addInitScript({ content: `window.__drawOverlay = ${drawOverlay.toString()}` })
    await page.addInitScript(installClock, { fps: FPS, audioSeconds, sampleRate: SAMPLE_RATE })
    const first = shots[0]!
    await page.goto(`${origin}/?${first.query}&trainTime=${first.trainTime}&shot=1&quality=ultra&record=1`, { timeout: TIMEOUT })
    console.log('Page loaded, waiting for the first frame.')
    await waitFor(page, () => window.__sceneReady === true)
    console.log('First frame, waiting for the world to settle.')
    await waitFor(page, () => window.__sceneSettled === true)
    console.log('Settled.')
    await page.evaluate(installOverlay, overlayData(world))
    await page.evaluate(async () => {
      await Promise.all(['500 40px Fraunces', '600 20px "Source Sans 3"'].map((f) => document.fonts.load(f)))
    })
    // A trusted key press starts the game's sound.
    await page.keyboard.press('Control')
    const cdp = await context.newCDPSession(page)
    let hud: HudMode = 'minimal'

    for (const shot of shots) {
      const started = Date.now()
      const frames = frameCount(shot)
      console.log(`${shot.id}: preparing.`)
      hud = await prepare(page, shot, hud)
      if (args.stills) {
        for (const fraction of args.stills) {
          const i = Math.round(fraction * (frames - 1))
          await page.evaluate(({ time }) => window.__trains.setTime(time), { time: shot.trainTime + i / FPS })
          const pose = await poseAt(page, shot, frames > 1 ? i / (frames - 1) : 0)
          await page.evaluate(({ pose, overlay, sky }) => {
            window.__record.pose(pose)
            if (sky !== null) window.__record.dayTime(sky)
            window.__vclock.step(20)
            window.__drawOverlay(overlay)
          }, { pose, overlay: overlayAt(shot, i / FPS), sky: shot.sky ? shot.sky.from + (shot.sky.to - shot.sky.from) * fraction : null })
          writeFileSync(join(args.out, `${shot.id}-${String(Math.round(fraction * 100)).padStart(3, '0')}.png`), await capture(cdp))
        }
        if (shot.camera.kind === 'follow') console.log(JSON.stringify(await live(page)))
        console.log(`${shot.id}: stills in ${((Date.now() - started) / 1000).toFixed(0)} s.`)
        continue
      }
      const file = join(args.out, `${shot.id}.mkv`)
      const ff = encoder(file, args.width, args.height)
      const audioStart = args.audio ? await page.evaluate(() => window.__vaudio.seconds()) : 0
      const events = [...(shot.events ?? [])]
      for (let i = 0; i < frames; i++) {
        const t = i / FPS
        while (events.length > 0 && events[0]!.at <= t) await runEvent(page, events.shift()!.action)
        const pose = await poseAt(page, shot, frames > 1 ? i / (frames - 1) : 0)
        const sky = shot.sky ? shot.sky.from + (shot.sky.to - shot.sky.from) * (i / Math.max(frames - 1, 1)) : null
        await page.evaluate(({ pose, overlay, sky, wake }) => {
          window.__record.pose(pose)
          if (sky !== null) window.__record.dayTime(sky)
          if (wake) window.dispatchEvent(new window.Event('pointermove'))
          window.__vclock.step(1)
          window.__drawOverlay(overlay)
        }, { pose, overlay: overlayAt(shot, t), sky, wake: shot.hud !== 'hidden' })
        if (args.audio) await page.evaluate(() => window.__vaudio.advance(1))
        const png = await capture(cdp)
        if (i === 0 || i === Math.floor(frames / 2) || i === frames - 1) writeFileSync(join(args.out, `${shot.id}-${String(i).padStart(4, '0')}.png`), png)
        await write(ff, png)
        if (i % 60 === 59) console.log(`  ${shot.id}: ${i + 1}/${frames} frames, ${((Date.now() - started) / 1000).toFixed(0)} s`)
      }
      ff.stdin.end()
      await new Promise((resolve) => ff.on('close', resolve))
      manifest.push({ id: shot.id, frames, audioStart, file, audio: args.audio ? audioFile : null })
      console.log(`${shot.id}: ${frames} frames in ${((Date.now() - started) / 1000).toFixed(0)} s.`)
      // Photo mode and its postcard close before the next shot.
      await page.evaluate(() => window.__vclock.manual(false))
      if (shot.events?.some((e) => e.action === 'photoMode')) {
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
      }
    }

    if (args.audio && !args.stills) {
      const count = await page.evaluate(() => window.__vaudio.finish(4 * 1024 * 1024))
      const parts: Buffer[] = []
      for (let k = 0; k < count; k++) parts.push(Buffer.from(await page.evaluate((i) => window.__vaudio.piece(i), k), 'base64'))
      const pcm = Buffer.concat(parts)
      const header = Buffer.alloc(44)
      header.write('RIFF', 0)
      header.writeUInt32LE(36 + pcm.length, 4)
      header.write('WAVEfmt ', 8)
      header.writeUInt32LE(16, 16)
      header.writeUInt16LE(1, 20)
      header.writeUInt16LE(2, 22)
      header.writeUInt32LE(SAMPLE_RATE, 24)
      header.writeUInt32LE(SAMPLE_RATE * 4, 28)
      header.writeUInt16LE(4, 32)
      header.writeUInt16LE(16, 34)
      header.write('data', 36)
      header.writeUInt32LE(pcm.length, 40)
      writeFileSync(join(args.out, audioFile), Buffer.concat([header, pcm]))
      console.log(`Sound: ${(pcm.length / 4 / SAMPLE_RATE).toFixed(1)} s written.`)
    }
    if (!args.stills) writeFileSync(join(args.out, `manifest-${run}.json`), JSON.stringify(manifest, null, 2))
  } finally {
    await browser.close()
    stopServer(server)
  }
}

await main()
