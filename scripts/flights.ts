/**
 * Scripted flights through real input events in Chromium, written to `renders/step5/`.
 *
 * `npm run flights -- [keyboard] [touch] [portrait] [dives] [bank] [cross] [edges] [streaming] [--preset=a,b] [--built]`
 * (no names runs all). The pilot presses keys or moves fingers; it never sets the controls directly.
 */
import { glArgs } from './lib/gl-args'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, devices, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright'
import { FEEL } from '../app/engine/flight/flyer'
import { FLIGHT_PRESETS, flightStart } from '../app/engine/flight/presets'
import { openWorld, streamRest } from '../app/engine/world-data'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'

declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __sceneStats?: () => Record<string, number | string>
  __flyer?: {
    state(): FlyerState
    teleport(x: number, y: number, z: number, heading: number, pitch?: number): void
    trace(on: boolean): Trace | null
    go(): void
    hold(): void
    preset(index: number): void
  }
  __measureFrames?: (seconds: number) => Promise<Record<string, number>>
  __drawnGround?: (x: number, z: number) => { y: number; lod: number } | null
}

interface FlyerState {
  x: number
  y: number
  z: number
  heading: number
  pitch: number
  bank: number
  speed: number
  throttle: number
  height: number
  ground: number
  vx: number
  vy: number
  vz: number
  clampCount: number
}

interface Trace {
  fields: string[]
  rows: number[][]
  clampCount: number
}

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const OUT = join(ROOT, 'renders/step5')
const DEG = Math.PI / 180
/** A station is reached within this horizontal distance and this height over its ground, in metres. */
const ARRIVE_DISTANCE = 150
const ARRIVE_HEIGHT = 60
const PILOT_MS = 100
const FLIGHT_TIMEOUT_MS = 300_000

function wrap(a: number): number {
  a = (a + Math.PI) % (2 * Math.PI)
  if (a < 0) a += 2 * Math.PI
  return a - Math.PI
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(join(ROOT, 'public', path))
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const data = await openWorld(fetchBytes, { x: 0, z: 0 })
await streamRest(fetchBytes, data, { x: 0, z: 0 }, {})
const field = data.field

function station(name: string): { x: number; z: number; ground: number } {
  const found = data.line.stations.find((s) => s.name === name)
  if (!found) throw new Error(`no station ${name}`)
  return { x: found.world[0]!, z: found.world[2]!, ground: field.sampleHeight(found.world[0]!, found.world[2]!) }
}

/** The most vertical-speed sign changes, past 0.1 m/s, inside any one-second window. */
function worstSignChangesPerSecond(rows: number[][]): { worst: number; total: number } {
  const changes: number[] = []
  let sign = 0
  for (const row of rows) {
    const vy = row[4]!
    const s = vy > 0.1 ? 1 : vy < -0.1 ? -1 : 0
    if (s !== 0) {
      if (sign !== 0 && s !== sign) changes.push(row[0]!)
      sign = s
    }
  }
  let worst = 0
  for (let i = 0; i < changes.length; i++) {
    let j = i
    while (j < changes.length && changes[j]! - changes[i]! < 1) j++
    worst = Math.max(worst, j - i)
  }
  return { worst, total: changes.length }
}

function summarise(trace: Trace) {
  let minTerrain = Infinity
  let minFloor = Infinity
  for (const row of trace.rows) {
    minTerrain = Math.min(minTerrain, row[5]!)
    minFloor = Math.min(minFloor, row[6]!)
  }
  return {
    frames: trace.rows.length,
    seconds: trace.rows.length ? Math.round(trace.rows[trace.rows.length - 1]![0]! * 10) / 10 : 0,
    minClearanceTerrain: Math.round(minTerrain * 100) / 100,
    minClearanceFloor: Math.round(minFloor * 100) / 100,
    hardClamps: trace.clampCount,
    verticalSpeedSignChanges: worstSignChangesPerSecond(trace.rows),
  }
}

function path(trace: Trace, every = 6): number[][] {
  return trace.rows
    .filter((_, i) => i % every === 0)
    .map((row) => row.map((v) => Math.round(v * 10) / 10))
}

async function openFlight(page: Page, origin: string, query: string): Promise<void> {
  await page.goto(`${origin}/?${query}`, { waitUntil: 'load', timeout: 90_000 })
  await page.waitForFunction(() => window.__sceneReady === true && !!window.__flyer, null, { timeout: 90_000 })
  // Buildings are part of the floor, so the flights wait for everything.
  await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: 120_000 })
}

const readState = (page: Page) => page.evaluate(() => window.__flyer!.state())

function wantedY(target: { ground: number }, distance: number): number {
  return target.ground + Math.min(Math.max(distance * 0.12, 30), 400)
}

type Axes = { turn: number; lift: number }

async function pilot(page: Page, presetIndex: number, target: { x: number; z: number; ground: number }, steer: (axes: Axes) => Promise<void>) {
  const started = Date.now()
  // Back to the exact preset: the flyer may have moved while the world loaded.
  await page.evaluate((index) => {
    window.__flyer!.preset(index)
    window.__flyer!.trace(true)
  }, presetIndex)
  let reached = false
  let last: FlyerState | null = null
  while (Date.now() - started < FLIGHT_TIMEOUT_MS) {
    const s = await readState(page)
    last = s
    const dx = target.x - s.x
    const dz = target.z - s.z
    const d = Math.hypot(dx, dz)
    if (d < ARRIVE_DISTANCE && s.y - target.ground < ARRIVE_HEIGHT) {
      reached = true
      break
    }
    const err = wrap(Math.atan2(-dx, -dz) - s.heading)
    // Plus turn is right, which lowers the heading.
    const turn = Math.abs(err) < 3 * DEG ? 0 : Math.max(-1, Math.min(1, -err / (25 * DEG)))
    const dy = wantedY(target, d) - s.y
    const lift = Math.abs(dy) < 12 ? 0 : dy > 0 ? 1 : -1
    await steer({ turn, lift })
    await sleep(PILOT_MS)
  }
  await steer({ turn: 0, lift: 0 })
  const trace = (await page.evaluate(() => window.__flyer!.trace(false)))!
  return { reached, wallSeconds: (Date.now() - started) / 1000, last, trace }
}

function keyboardSteer(page: Page) {
  const held = new Set<string>()
  const set = async (key: string, on: boolean) => {
    if (on && !held.has(key)) {
      held.add(key)
      await page.keyboard.down(key)
    } else if (!on && held.has(key)) {
      held.delete(key)
      await page.keyboard.up(key)
    }
  }
  return async ({ turn, lift }: Axes) => {
    await set('ArrowRight', turn > 0.3)
    await set('ArrowLeft', turn < -0.3)
    await set('Space', lift > 0)
    await set('Shift', lift < 0)
  }
}

async function keyboardFlights(browser: Browser, origin: string): Promise<string[]> {
  const lines: string[] = []
  const context = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  for (const preset of FLIGHT_PRESETS.filter(wantPreset)) {
    const target = station(preset.station)
    await openFlight(page, origin, `preset=${preset.key}&cam=fly&shot=1&quality=medium`)
    const result = await pilot(page, FLIGHT_PRESETS.indexOf(preset), target, keyboardSteer(page))
    const before = await readState(page)
    await page.keyboard.down('KeyD')
    await sleep(1500)
    const after = await readState(page)
    await page.keyboard.up('KeyD')
    const strafe = strafeOf(before, after)
    const summary = summarise(result.trace)
    const start = flightStart(preset, (x, z) => field.sampleHeight(x, z))
    writeFileSync(
      join(OUT, `keyboard-${preset.key}.json`),
      `${JSON.stringify({ input: 'keyboard: ArrowLeft, ArrowRight, Space, Shift; then KeyD for the strafe check', preset: preset.key, station: preset.station, startDistance: Math.round(Math.hypot(target.x - start.x, target.z - start.z)), reached: result.reached, wallSeconds: result.wallSeconds, strafe, ...summary, fields: result.trace.fields, path: path(result.trace) })}\n`,
    )
    const line = `keyboard ${preset.key} -> ${preset.station}: ${result.reached ? 'reached' : 'NOT reached'} in ${summary.seconds} s, min clearance ${summary.minClearanceTerrain} m, D strafe ${strafe.metres} m in 1.5 s (${strafe.speed} m/s sideways)`
    console.log(line)
    lines.push(line)
  }
  await context.close()
  return lines
}

/** Right of heading h is (cos h, -sin h) in x, z. Returns metres and m/s. */
function strafeOf(before: FlyerState, after: FlyerState): { metres: number; speed: number } {
  const rx = Math.cos(before.heading)
  const rz = -Math.sin(before.heading)
  return {
    metres: Math.round(((after.x - before.x) * rx + (after.z - before.z) * rz) * 10) / 10,
    speed: Math.round((after.vx * Math.cos(after.heading) - after.vz * Math.sin(after.heading)) * 10) / 10,
  }
}

/** CDP touch, since Playwright's own touchscreen only taps. */
class Fingers {
  private readonly points = new Map<number, { x: number; y: number }>()
  constructor(private readonly cdp: CDPSession) {}
  private list() {
    return [...this.points].map(([id, p]) => ({ x: p.x, y: p.y, id, radiusX: 8, radiusY: 8, force: 1 }))
  }
  async down(id: number, x: number, y: number) {
    this.points.set(id, { x, y })
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: this.list() })
  }
  async move(id: number, x: number, y: number) {
    const p = this.points.get(id)
    if (!p || (p.x === x && p.y === y)) return
    p.x = x
    p.y = y
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: this.list() })
  }
  async up(id: number) {
    this.points.delete(id)
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: this.list() })
  }
}

const ORIENTATIONS = {
  landscape: { viewport: { width: 839, height: 412 }, stick: { x: 190, y: 290 }, drag: { x: 620, y: 290 } },
  portrait: { viewport: { width: 412, height: 839 }, stick: { x: 100, y: 660 }, drag: { x: 260, y: 660 } },
} as const
type Orientation = keyof typeof ORIENTATIONS

async function touchContext(browser: Browser, way: Orientation): Promise<BrowserContext> {
  const pixel = devices['Pixel 7']!
  const { viewport } = ORIENTATIONS[way]
  return browser.newContext({ ...pixel, viewport, screen: viewport })
}

async function slide(page: Page, fingers: Fingers, fraction: number): Promise<void> {
  const box = (await page.locator('.throttle__track').boundingBox())!
  const x = box.x + box.width / 2
  const from = box.y + box.height / 2
  const to = box.y + Math.min(Math.max(fraction, 0.005), 0.995) * box.height
  await fingers.down(12, x, from)
  for (let k = 1; k <= 8; k++) await fingers.move(12, x, from + ((to - from) * k) / 8)
  await fingers.up(12)
  // Past the slider's double-tap window.
  await sleep(350)
}

async function touchFlights(browser: Browser, origin: string, way: Orientation): Promise<string[]> {
  const lines: string[] = []
  const { viewport, stick: STICK, drag: DRAG } = ORIENTATIONS[way]
  const context = await touchContext(browser, way)
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const presets = FLIGHT_PRESETS.filter(wantPreset)
  for (const preset of way === 'portrait' && !presetFlag ? presets.slice(0, 1) : presets) {
    const target = station(preset.station)
    // No `shot=`, so the page picks its own quality the way a phone visit does.
    await openFlight(page, origin, `preset=${preset.key}&cam=fly`)
    const stats = await page.evaluate(() => window.__sceneStats!())
    const fingers = new Fingers(cdp)

    const t0 = (await readState(page)).throttle
    await slide(page, fingers, 0)
    const tOut = (await readState(page)).throttle
    await slide(page, fingers, 1)
    const tIn = (await readState(page)).throttle
    await slide(page, fingers, 1 / 3)

    await fingers.down(1, STICK.x, STICK.y)
    await fingers.down(2, DRAG.x, DRAG.y)
    const steer = async ({ turn, lift }: Axes) => {
      await fingers.move(1, STICK.x + turn * 55, STICK.y)
      await fingers.move(2, DRAG.x, DRAG.y - lift * 70)
    }
    const result = await pilot(page, FLIGHT_PRESETS.indexOf(preset), target, steer)
    await fingers.up(1)
    await fingers.up(2)

    const before = await readState(page)
    await fingers.down(3, DRAG.x, DRAG.y)
    await fingers.move(3, DRAG.x + 60, DRAG.y)
    await sleep(1500)
    const afterStrafe = await readState(page)
    await fingers.up(3)
    await fingers.down(4, STICK.x, STICK.y)
    await fingers.move(4, STICK.x, STICK.y - 55)
    await sleep(800)
    const afterPitch = await readState(page)
    await fingers.up(4)
    const strafe = strafeOf(before, afterStrafe)

    const summary = summarise(result.trace)
    const start = flightStart(preset, (x, z) => field.sampleHeight(x, z))
    writeFileSync(
      join(OUT, `${way === 'portrait' ? 'portrait' : 'touch'}-${preset.key}.json`),
      `${JSON.stringify({
        input: 'touch only: joystick zone, drag zone, throttle slider (CDP Input.dispatchTouchEvent)',
        device: `Playwright Pixel 7, ${way} ${viewport.width} by ${viewport.height}`,
        quality: stats.quality,
        preset: preset.key,
        station: preset.station,
        startDistance: Math.round(Math.hypot(target.x - start.x, target.z - start.z)),
        throttle: { before: t0, afterSlideUp: tOut, afterSlideDown: tIn },
        strafe,
        pitchAfterStickUpDeg: Math.round((afterPitch.pitch / DEG) * 10) / 10,
        reached: result.reached,
        wallSeconds: result.wallSeconds,
        ...summary,
        fields: result.trace.fields,
        path: path(result.trace),
      })}\n`,
    )
    const line =
      `touch ${way} ${preset.key} -> ${preset.station}: ${result.reached ? 'reached' : 'NOT reached'} in ${summary.seconds} s, ` +
      `min clearance ${summary.minClearanceTerrain} m, quality ${stats.quality}, slider ${t0.toFixed(2)} -> ${tOut.toFixed(2)} -> ${tIn.toFixed(2)}, ` +
      `drag strafe ${strafe.metres} m in 1.5 s (${strafe.speed} m/s sideways), stick-up pitch ${((afterPitch.pitch - before.pitch) / DEG).toFixed(1)} deg`
    console.log(line)
    lines.push(line)
  }
  await context.close()
  return lines
}

function findCliff(): { x: number; z: number; heading: number; rise: number } {
  let best = { x: 0, z: 0, heading: 0, rise: 0 }
  const edge = field.half - 6000
  for (let x = -edge; x < edge; x += 150) {
    for (let z = -edge; z < edge; z += 150) {
      const h = field.sampleHeight(x, z)
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2
        const rise = field.sampleHeight(x - Math.sin(a) * 400, z - Math.cos(a) * 400) - h
        if (rise > best.rise) best = { x, z, heading: a, rise }
      }
    }
  }
  return best
}

function findBuilding(): { x: number; z: number; height: number } {
  const packed = data.buildings!
  const centres = packed.metres('centres')
  const height = packed.metres('height')
  const nearStation = (i: number) =>
    data.line.stations.some((s) => Math.hypot(s.world[0]! - centres[i * 2]!, s.world[2]! - centres[i * 2 + 1]!) < 1000)
  let best = -1
  for (let i = 0; i < packed.header.count; i++) {
    if (height[i]! < 100 && (best < 0 || height[i]! > height[best]!) && nearStation(i)) best = i
  }
  return { x: centres[best * 2]!, z: centres[best * 2 + 1]!, height: height[best]! }
}

async function dive(page: Page, name: string, setup: () => { x: number; y: number; z: number; heading: number; pitch: number }, keys: string[], seconds: number) {
  const s = setup()
  await page.evaluate((a) => window.__flyer!.teleport(a.x, a.y, a.z, a.heading, a.pitch), s)
  await sleep(300)
  await page.evaluate(() => window.__flyer!.trace(true))
  for (const key of keys) await page.keyboard.down(key)
  await sleep(seconds * 1000)
  for (const key of keys) await page.keyboard.up(key)
  const trace = (await page.evaluate(() => window.__flyer!.trace(false)))!
  const summary = summarise(trace)
  writeFileSync(join(OUT, `dive-${name}.json`), `${JSON.stringify({ dive: name, start: s, keys, ...summary, fields: trace.fields, rows: trace.rows.map((r) => r.map((v) => Math.round(v * 100) / 100)) })}\n`)
  const sc = summary.verticalSpeedSignChanges
  const line = `dive ${name}: min clearance terrain ${summary.minClearanceTerrain} m, floor ${summary.minClearanceFloor} m, hard clamps ${summary.hardClamps}, worst sign changes in 1 s ${sc.worst} (total ${sc.total}) over ${summary.seconds} s`
  console.log(line)
  return line
}

async function dives(browser: Browser, origin: string): Promise<string[]> {
  const context = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  await openFlight(page, origin, 'preset=poschiavo&cam=fly&shot=1&quality=medium')
  const lines: string[] = []
  lines.push(
    await dive(page, 'ground', () => {
      const x = -5500
      const z = -8750
      return { x, y: field.sampleHeight(x, z) + 150, z, heading: Math.PI, pitch: -30 * DEG }
    }, ['ArrowDown', 'Shift'], 30),
  )
  const cliff = findCliff()
  lines.push(
    await dive(page, 'cliff', () => {
      const x = cliff.x + Math.sin(cliff.heading) * 500
      const z = cliff.z + Math.cos(cliff.heading) * 500
      return { x, y: field.sampleHeight(x, z) + 15, z, heading: cliff.heading, pitch: 0 }
    }, ['Shift'], 30),
  )
  const building = findBuilding()
  lines.push(
    await dive(page, 'building', () => {
      const x = building.x + 250
      const z = building.z
      return { x, y: field.sampleHeight(x, z) + 6, z, heading: Math.PI / 2, pitch: 0 }
    }, ['Shift'], 25),
  )
  lines.push(`cliff at ${Math.round(cliff.x)}, ${Math.round(cliff.z)}: ${Math.round(cliff.rise)} m rise in 400 m; tallest building ${building.height.toFixed(1)} m at ${Math.round(building.x)}, ${Math.round(building.z)}`)
  await context.close()
  return lines
}

async function bankShot(browser: Browser, origin: string): Promise<string[]> {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  await openFlight(page, origin, 'preset=poschiavo&cam=fly&shot=1')
  await page.keyboard.down('ArrowLeft')
  // Long enough for the full turn rate and bank on a slow software renderer.
  await page.waitForFunction(() => Math.abs(window.__flyer!.state().bank) > 14.5 * (Math.PI / 180), null, { timeout: 30_000 })
  const s = await readState(page)
  await page.screenshot({ path: join(OUT, 'bank-turn.png') })
  await page.keyboard.up('ArrowLeft')
  const stats = await page.evaluate(() => window.__sceneStats!())
  writeFileSync(join(OUT, 'bank-turn.json'), `${JSON.stringify({ bankDeg: s.bank / DEG, pitchDeg: s.pitch / DEG, ...stats }, null, 2)}\n`)
  await context.close()
  return [`bank shot at ${(s.bank / DEG).toFixed(1)} deg bank, draw calls ${stats.drawCalls}`]
}

async function cross(browser: Browser, origin: string): Promise<string[]> {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  // Only the first-frame data is waited for: the point is to fly while the
  // rest streams in.
  await page.goto(`${origin}/?preset=lagobianco&cam=fly&shot=1&quality=high`, { waitUntil: 'load', timeout: 90_000 })
  await page.waitForFunction(() => window.__sceneReady === true && !!window.__flyer, null, { timeout: 90_000 })
  const from = station('St. Moritz')
  const to = station('Tirano RhB')
  await page.evaluate(
    (a) => window.__flyer!.teleport(a.x, a.y, a.z, Math.atan2(-(a.tx - a.x), -(a.tz - a.z)), 0),
    { x: from.x, y: from.ground + 1500, z: from.z, tx: to.x, tz: to.z },
  )
  const measuring = page.evaluate(() => window.__measureFrames!(60))
  await page.keyboard.down('KeyW')
  const started = Date.now()
  const held = new Set<string>()
  while (Date.now() - started < 60_000) {
    const s = await readState(page)
    const err = wrap(Math.atan2(-(to.x - s.x), -(to.z - s.z)) - s.heading)
    const turnKey = Math.abs(err) < 3 * DEG ? '' : err > 0 ? 'ArrowLeft' : 'ArrowRight'
    // Top speed needs 1000 m over the ground; Space holds it over the ridges.
    const climbKey = s.height < 1100 ? 'Space' : ''
    for (const key of ['ArrowLeft', 'ArrowRight', 'Space']) {
      const want = key === turnKey || key === climbKey
      if (want && !held.has(key)) {
        held.add(key)
        await page.keyboard.down(key)
      } else if (!want && held.has(key)) {
        held.delete(key)
        await page.keyboard.up(key)
      }
    }
    await sleep(200)
  }
  for (const key of held) await page.keyboard.up(key)
  await page.keyboard.up('KeyW')
  const frames = await measuring
  const end = await readState(page)
  const stats = await page.evaluate(() => window.__sceneStats!())
  const travelled = Math.hypot(end.x - from.x, end.z - from.z)
  const result = { seconds: 60, endHeight: Math.round(end.height), travelledMetres: Math.round(travelled), endSpeed: Math.round(end.speed), throttle: end.throttle, frames, tilesArrived: stats.tilesArrived, buildingsLoaded: stats.buildingsLoaded }
  writeFileSync(join(OUT, 'cross.json'), `${JSON.stringify(result, null, 2)}\n`)
  await context.close()
  return [
    `cross: ${Math.round(travelled)} m in 60 s wall time, end speed ${Math.round(end.speed)} m/s, ${frames.frames} frames, ` +
      `longest frame ${frames.longestFrameMs?.toFixed(0)} ms, longest work outside render ${frames.longestWorkMs?.toFixed(1)} ms, ` +
      `longest render ${frames.longestRenderMs?.toFixed(0)} ms, longest task ${frames.longestTaskMs?.toFixed(0)} ms`,
  ]
}

const presetFlag = process.argv.find((a) => a.startsWith('--preset='))?.slice(9).split(',')
const wantPreset = (preset: { key: string }) => !presetFlag || presetFlag.includes(preset.key)

async function edges(browser: Browser, origin: string): Promise<string[]> {
  const context = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  await openFlight(page, origin, 'preset=lagobianco&cam=fly&shot=1&quality=medium')
  const near = field.half - FEEL.edgeLimit
  const only = process.argv.find((a) => a.startsWith('--edge='))?.slice(7).split(',')
  const poses: [string, number, number | null, number, number, number][] = [
    // name, x, y (null: 600 m over the ground), z, heading, pitch
    ['east-review', 19773, 3200, 12000, -Math.PI / 2, -0.1],
    ['east-low', near, null, 0, -Math.PI / 2, -0.1],
    ['east-high', near, 5200, -8000, -Math.PI / 2, -0.25],
    ['west-low', -near, null, 0, Math.PI / 2, -0.1],
    ['west-high', -near, 5200, 4000, Math.PI / 2, -0.25],
    ['north-low', 0, null, -near, 0, -0.1],
    ['north-high', -6000, 5200, -near, 0, -0.25],
    ['south-low', 0, null, near, Math.PI, -0.1],
    ['south-high', 6000, 5200, near, Math.PI, -0.25],
  ]
  const lines: string[] = []
  for (const [name, x, y, z, heading, pitch] of poses) {
    if (only && !only.includes(name)) continue
    const height = y ?? field.sampleHeight(Math.max(-near, Math.min(near, x)), Math.max(-near, Math.min(near, z))) + 600
    await page.evaluate((a) => {
      window.__flyer!.teleport(a.x, a.y, a.z, a.heading, a.pitch)
      window.__flyer!.hold()
    }, { x, y: height, z, heading, pitch })
    await sleep(4000)
    const s = await readState(page)
    await page.screenshot({ path: join(OUT, `edge-${name}.png`) })
    const stats = await page.evaluate(() => window.__sceneStats!())
    const inside = Math.round(field.half - Math.max(Math.abs(s.x), Math.abs(s.z)))
    const pose = { x: Math.round(s.x), y: Math.round(s.y), z: Math.round(s.z), heading: s.heading, pitch: s.pitch }
    writeFileSync(join(OUT, `edge-${name}.json`), `${JSON.stringify({ pose, insideEdgeMetres: inside, ...stats }, null, 2)}\n`)
    lines.push(
      `edge ${name}: at (${pose.x}, ${pose.y}, ${pose.z}), heading ${(s.heading / DEG).toFixed(0)} deg, ${inside} m inside the edge, ` +
        `${stats.drawCalls} draw calls, ${stats.triangles} triangles, far ring ${stats.farTriangles} triangles`,
    )
  }
  await context.close()
  return lines
}

/** The floor must follow the drawn ground while tiles stream in: never under it plus 2 m. */
async function streaming(browser: Browser, origin: string): Promise<string[]> {
  const context = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  await page.goto(`${origin}/?preset=lagobianco&cam=fly&shot=1&quality=medium`, { waitUntil: 'load', timeout: 90_000 })
  await page.waitForFunction(() => window.__sceneReady === true && !!window.__flyer, null, { timeout: 90_000 })
  // Brusio to Tirano: the tiles farthest from the Lago Bianco start, so the
  // last to stream in.
  const x = 9000
  const z = 11500
  await page.evaluate((a) => {
    window.__flyer!.teleport(a.x, a.y, a.z, Math.PI * 0.8, 0)
    window.__flyer!.trace(true)
  }, { x, y: field.sampleHeight(x, z) + 25, z })
  await page.keyboard.down('Shift')
  let minOverDrawn = Infinity
  let worstMismatchFull = 0
  let samples = 0
  let settledAt = -1
  const started = Date.now()
  while (Date.now() - started < 40_000) {
    const r = await page.evaluate(() => {
      const s = window.__flyer!.state()
      const drawn = window.__drawnGround!(s.x, s.z)
      return { s, drawn, settled: window.__sceneSettled === true }
    })
    if (r.drawn) {
      samples++
      minOverDrawn = Math.min(minOverDrawn, r.s.y - r.drawn.y)
      if (r.drawn.lod === 0) worstMismatchFull = Math.max(worstMismatchFull, Math.abs(r.s.ground - r.drawn.y))
    }
    if (settledAt < 0 && r.settled) settledAt = (Date.now() - started) / 1000
    await sleep(100)
  }
  await page.keyboard.up('Shift')
  const trace = (await page.evaluate(() => window.__flyer!.trace(false)))!
  const summary = summarise(trace)
  const result = {
    samples,
    settledAfterSeconds: settledAt,
    minClearanceOverDrawnGround: Math.round(minOverDrawn * 100) / 100,
    worstSampleHeightVsDrawnAtFullDetail: Math.round(worstMismatchFull * 100) / 100,
    ...summary,
  }
  writeFileSync(join(OUT, 'streaming.json'), `${JSON.stringify({ ...result, fields: trace.fields, path: path(trace) })}\n`)
  await context.close()
  const ok = minOverDrawn >= 2 - 0.05 && worstMismatchFull < 0.5
  return [
    `streaming: ${ok ? 'ok' : 'FAIL'}, ${samples} samples, scene settled after ${settledAt} s, min clearance over the drawn ground ` +
      `${result.minClearanceOverDrawnGround} m, worst sampleHeight vs drawn at full detail ${result.worstSampleHeightVsDrawnAtFullDetail} m, hard clamps ${summary.hardClamps}`,
  ]
}

async function main() {
  const argv = process.argv.slice(2)
  const built = argv.includes('--built')
  const names = argv.filter((a) => !a.startsWith('--'))
  const want = (name: string) => names.length === 0 || names.includes(name)
  mkdirSync(OUT, { recursive: true })

  const explicitPort = Number(process.env.SHOTS_PORT ?? 0)
  const port = explicitPort || (await findFreePort())
  const origin = `http://127.0.0.1:${port}`
  let server: ChildProcess | null = null
  if (await isServingBernina(origin)) console.log(`Reusing the server already on ${origin}.`)
  else {
    server = await startServer(port, origin, built)
    process.once('exit', () => stopServer(server))
  }
  const browser = await chromium.launch({ args: glArgs() })
  const lines: string[] = []
  try {
    if (want('keyboard')) lines.push(...(await keyboardFlights(browser, origin)))
    if (want('touch')) lines.push(...(await touchFlights(browser, origin, 'landscape')))
    if (want('portrait')) lines.push(...(await touchFlights(browser, origin, 'portrait')))
    if (want('dives')) lines.push(...(await dives(browser, origin)))
    if (want('bank')) lines.push(...(await bankShot(browser, origin)))
    if (want('cross')) lines.push(...(await cross(browser, origin)))
    if (want('edges')) lines.push(...(await edges(browser, origin)))
    if (want('streaming')) lines.push(...(await streaming(browser, origin)))
  } finally {
    await browser.close()
    stopServer(server)
  }
  writeFileSync(join(OUT, `flights-summary-${names.join('-') || 'all'}.txt`), `${lines.join('\n')}\n`)
  console.log('\n' + lines.join('\n'))
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
