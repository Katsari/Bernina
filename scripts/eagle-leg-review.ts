/**
 * The Lagalb to Ospizio race on the built game: the frame rate at a fixed
 * spot on the leg, and a scripted race (land on the start perch, get ready,
 * the bot flies, the finish, retry, a second run with the ghost, leave,
 * and a reload that keeps the best time), with a render of the race card,
 * one mid-race and one of the results.
 *
 *   SHOTS_GPU=1 \
 *     npx tsx scripts/eagle-leg-review.ts --built [--folder=<built site>] [--label=after] [--only=fps,race,run]
 *
 * `fps` flies the eagle in race flight over the leg at `LEG_POSE`, frozen,
 * on any build; `run` is the scripted race and the renders; `race`
 * measures the same spot during a race and just after leaving it, with
 * the ghost the run saved; `glint` renders the start perch's glint from
 * about 1.5 km and the hint 200 m out, lands with E from 140 m and counts
 * the race start on the line map; `finish` gets ready, puts the racing
 * eagle 800 m short of the finish gate looking at it, renders the gate and
 * its mark, and measures that frozen view in the race and after leaving it;
 * `chain` races all three legs with Continue (the bot, skipped to each
 * leg's last stretch), jumps to leg 2 from the map and renders leg 2's
 * start perch with its glint; `gallery` renders a gallery from its valley
 * side; `headstart` gets ready on leg 1 and reads the drop (the race train
 * out ahead by its head start, the notice with its distance), renders it,
 * finishes, continues into leg 2, retries it a few seconds in, finishes it
 * and continues into leg 3; `solids` flies the eagle into the parapet of
 * the road bridge nearest the leg spot and head on into the nearest
 * PostBus, and says whether it grazed and whether it ever passed through;
 * `speed` stoops from 90 m over the leg spot, pulls out at 15 m, skims
 * the meadow held down on the guard and renders three frames at speed,
 * with the airspeed, height and frame time of each.
 * Output goes to `renders/eagle-e5/` unless `--out` says
 * otherwise.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import {join, resolve } from 'node:path'
import { chromium, type Page } from 'playwright'
import { webgpuArgs } from './lib/gl-args'
import { findFreePort, startServer, stopServer } from './lib/serve'

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const only = new Set((flags.get('only') ?? 'fps,race,run').split(','))
const label = flags.get('label') ?? 'after'
const OUT = flags.get('out') ?? resolve('renders/eagle-e5')
/** Over the leg's safe line south of Lagalb, 15 m up, looking down the line toward Ospizio. */
const LEG_POSE = '46.42075,10.00242,15,46.41938,10.00626'
/** North-west of Bernina Lagalb, looking at the station and the start perch. */
const START_POSE = '46.4372,9.9905,20,46.4357,9.9921'
/** 50 m out on the valley side of the Galleria Grüm, at the track's height, looking at it. */
const GALLERY_POSE = '46.375815,10.028997,56.5,46.376153,10.029426'
const WIDTH = 1920
const HEIGHT = 1080

interface RaceState {
  phase: string
  from: string
  lead: number
  time: number
  split: number
  best: number
  newBest: boolean
  medal: string
  gold: number
  silver: number
  bronze: number
  startNear: string
}

interface Hooks {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __bird: {
    state(): { plumage: boolean }
    fly(on: boolean, view?: string): void
    place(x: number, y: number, z: number, heading: number): void
    input(input: { turn: number; pitch: number; flap: number; brake: number; dive: boolean } | null): void
    eagle(): { mode: string; offered: string; ready: boolean; x: number; y: number; z: number; heading: number; airspeed: number; aboveGround: number; stamina: number; flow: number; race: boolean; grazes: number }
    race(on: boolean): void
  }
  __race?: {
    state(): RaceState
    courses(): { id: string; from: string; perch: { x: number; y: number; z: number; heading: number }; gate: { x: number; z: number; ground: number }; headStart: number }[]
    autopilot(on: boolean, from?: number): void
    train(): { departure: number; unit: number; clock: number }
    leave(): void
    line(): { x: number; z: number; above: number }[]
    fade(): number
  }
  __roads: {
    vehicles(): { name: string; x: number; y: number; z: number; hx: number; hz: number }[]
    bridges(): { x: number; y: number; z: number; tx: number; tz: number; half: number }[]
  }
  __engine: {
    freeze(on: boolean): void
    measure(frames: number): Promise<{ meanFrameMs: number; frameMs: number; drawCalls: number }>
  }
}


async function open(page: Page, origin: string, pose: string): Promise<void> {
  await page.goto(`${origin}/?time=noon&weather=clear&quality=high&pose=${pose}&eagle=0`, { waitUntil: 'load', timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__sceneReady === true, null, { timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__sceneSettled === true, null, { timeout: 180_000 })
  await page.evaluate(() => (window as unknown as Hooks).__bird.fly(true, 'follow'))
  await page.waitForFunction(() => (window as unknown as Hooks).__bird.state().plumage && (window as unknown as Hooks).__bird.eagle().ready, null, { timeout: 120_000 })
}

/** Median frame of five 180-frame runs on a frozen frame: load from other work moves single readings. */
async function measure(page: Page): Promise<{ fps: number; medianFrameMs: number; runs: { meanFrameMs: number; gpuMs: number; drawCalls: number }[] }> {
  await page.evaluate(() => (window as unknown as Hooks).__engine.freeze(true))
  await page.waitForTimeout(1500)
  const runs: { meanFrameMs: number; gpuMs: number; drawCalls: number }[] = []
  for (let i = 0; i < 5; i++) {
    const m = await page.evaluate(() => (window as unknown as Hooks).__engine.measure(180))
    runs.push({ meanFrameMs: m.meanFrameMs, gpuMs: m.frameMs, drawCalls: m.drawCalls })
  }
  await page.evaluate(() => (window as unknown as Hooks).__engine.freeze(false))
  const frame = [...runs.map((r) => r.meanFrameMs)].sort((a, b) => a - b)[2]!
  return { fps: Number((1000 / frame).toFixed(1)), medianFrameMs: frame, runs }
}

/** Puts the flown eagle `above` metres over the floor at world (x, z), facing `heading`. */
async function placeOver(page: Page, x: number, z: number, heading: number, above: number): Promise<void> {
  const high = await page.evaluate(() => (window as unknown as Hooks).__bird.eagle().y + 400)
  await page.evaluate(([px, py, pz, h]) => (window as unknown as Hooks).__bird.place(px!, py!, pz!, h!), [x, high, z, heading])
  const over = await page.evaluate(() => (window as unknown as Hooks).__bird.eagle().aboveGround)
  await page.evaluate(([px, py, pz, h]) => (window as unknown as Hooks).__bird.place(px!, py!, pz!, h!), [x, high - over + above, z, heading])
}

async function fps(page: Page, report: Record<string, unknown>): Promise<void> {
  await page.evaluate(() => {
    const bird = (window as unknown as Hooks).__bird
    bird.race(true)
    bird.input({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: false })
  })
  await page.waitForTimeout(2000)
  report.fps = await measure(page)
  await page.evaluate(() => (window as unknown as Hooks).__bird.input(null))
}

/** A stoop from 90 m, then skimming low: three frames 0.4 s apart at speed, each with the eagle's airspeed, height and the frame time. */
async function speed(page: Page, report: Record<string, unknown>): Promise<void> {
  await page.evaluate(() => (window as unknown as Hooks).__bird.race(true))
  const at = await page.evaluate(() => (window as unknown as Hooks).__bird.eagle())
  // The hook gives the heading in degrees; placing takes radians.
  await placeOver(page, at.x, at.z, (at.heading * Math.PI) / 180, 90)
  await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: true }))
  await page.waitForFunction(() => (window as unknown as Hooks).__bird.eagle().aboveGround < 15, null, { timeout: 20_000 })
  await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0, pitch: -1, flap: 0, brake: 0, dive: false }))
  await page.waitForTimeout(1000)
  const frames: Record<string, unknown>[] = []
  for (let i = 0; i < 3; i++) {
    const e = await page.evaluate(() => (window as unknown as Hooks).__bird.eagle())
    const m = await page.evaluate(() => (window as unknown as Hooks).__engine.measure(30))
    await page.screenshot({ path: join(OUT, `speed-${i + 1}.png`) })
    frames.push({ kmh: Math.round(e.airspeed * 3.6), aboveGround: Number(e.aboveGround.toFixed(1)), flow: Number(e.flow.toFixed(2)), meanFrameMs: m.meanFrameMs })
    await page.waitForTimeout(400)
  }
  await page.evaluate(() => (window as unknown as Hooks).__bird.input(null))
  report.speed = frames
}

/**
 * Puts the eagle 3 m off the nearest road bridge's parapet at the deck's
 * height plus 0.5 m, or 30 m ahead of the nearest PostBus at 1.8 m, flies
 * it level toward it for `ms` and samples every frame. Returns the grazes
 * made and whether it was ever inside the solid.
 */
async function flyInto(page: Page, kind: 'bridge' | 'bus', ms: number): Promise<Record<string, unknown>> {
  return page.evaluate(async ([kind, ms]) => {
    const w = window as unknown as Hooks
    const bird = w.__bird
    const e0 = bird.eagle()
    const near = <T extends { x: number; z: number }>(list: T[]): T | undefined => list.sort((a, b) => Math.hypot(a.x - e0.x, a.z - e0.z) - Math.hypot(b.x - e0.x, b.z - e0.z))[0]
    let target: Record<string, number | string> | undefined
    let inside: (x: number, y: number, z: number) => boolean
    if (kind === 'bridge') {
      const b = near(w.__roads.bridges())
      if (!b) return { skipped: 'no road bridge' }
      const nx = b.tz
      const nz = -b.tx
      const edge = b.half + 0.75
      bird.place(b.x + nx * (edge + 3), b.y + 0.5, b.z + nz * (edge + 3), Math.atan2(-nx, -nz))
      target = { ...b }
      inside = (x, y, z) => {
        const across = (x - b.x) * nx + (z - b.z) * nz
        const along = (x - b.x) * b.tx + (z - b.z) * b.tz
        return Math.abs(along) < 2.5 && Math.abs(across) < edge - 0.3 && y < b.y + 0.95
      }
    } else {
      const list = w.__roads.vehicles()
      const v = near(list.filter((c) => c.name === 'postbus'))
      if (!v) return { skipped: 'no PostBus shown' }
      bird.place(v.x + v.hx * 30, v.y + 1.8, v.z + v.hz * 30, Math.atan2(-v.hx, -v.hz))
      target = { ...v }
      inside = (x, y, z) => {
        const now = w.__roads.vehicles().find((c) => c.name === 'postbus' && Math.hypot(c.x - v.x, c.z - v.z) < 40) ?? v
        const along = (x - now.x) * now.hx + (z - now.z) * now.hz
        const across = (x - now.x) * now.hz - (z - now.z) * now.hx
        return Math.abs(along) < 6 - 0.3 && Math.abs(across) < 1.27 - 0.2 && y < now.y + 3.3 - 0.2
      }
    }
    bird.input({ turn: 0, pitch: 0, flap: 0.5, brake: 0, dive: false })
    const before = bird.eagle().grazes
    const frame = (globalThis as unknown as { requestAnimationFrame(f: () => void): number }).requestAnimationFrame
    let through = false
    let frames = 0
    const began = performance.now()
    await new Promise<void>((done) => {
      const step = () => {
        const e = bird.eagle()
        if (inside(e.x, e.y, e.z)) through = true
        frames++
        if (performance.now() - began < ms) frame(step)
        else done()
      }
      frame(step)
    })
    bird.input(null)
    const e = bird.eagle()
    return { target, grazes: e.grazes - before, through, frames, mode: e.mode, end: { x: e.x, y: e.y, z: e.z } }
  }, [kind, ms] as const)
}

async function solids(page: Page, report: Record<string, unknown>): Promise<void> {
  report.solids = { bridge: await flyInto(page, 'bridge', 2500), bus: await flyInto(page, 'bus', 3000) }
}

/** Lands on the start perch from 35 m out, as a player does with E; returns once its card is up. */
async function toPerch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const c = (window as unknown as Hooks).__race!.courses()[0]!
    const h = c.perch.heading
    ;(window as unknown as Hooks).__bird.place(c.perch.x - Math.sin(h) * 35, c.perch.y + 5, c.perch.z - Math.cos(h) * 35, h)
  })
  await page.waitForFunction(() => (window as unknown as Hooks).__bird.eagle().offered === 'pylon', null, { timeout: 10_000 })
  await page.keyboard.press('KeyE')
  await page.waitForFunction(() => (window as unknown as Hooks).__race!.state().phase === 'perch', null, { timeout: 20_000 })
  // The HUD reads the race at 5 Hz, and its Enter key goes by what it last read.
  await page.waitForTimeout(400)
}

/** Presses `key` and returns the ms until the eagle has dropped and the fade is gone. */
async function readyAfter(page: Page, key: string): Promise<number> {
  const began = Date.now()
  await page.keyboard.press(key)
  try {
    // The fade must start first: during a race the end state already holds before the key acts.
    await page.waitForFunction(() => (window as unknown as Hooks).__race!.fade() > 0, null, { timeout: 5000, polling: 'raf' })
    await page.waitForFunction(() => ['racing', 'failed'].includes((window as unknown as Hooks).__race!.state().phase) && (window as unknown as Hooks).__race!.fade() === 0, null, { timeout: 10_000, polling: 'raf' })
  } catch (error) {
    const seen = await page.evaluate(() => ({ race: (window as unknown as Hooks).__race!.state(), fade: (window as unknown as Hooks).__race!.fade(), eagle: (window as unknown as Hooks).__bird.eagle(), active: (globalThis as unknown as { document: { activeElement: { outerHTML: string } | null } }).document.activeElement?.outerHTML.slice(0, 120) }))
    throw new Error(`no ready after ${key}: ${JSON.stringify(seen)}`, { cause: error })
  }
  return Date.now() - began
}

async function race(page: Page, report: Record<string, unknown>): Promise<void> {
  await toPerch(page)
  await readyAfter(page, 'Enter')
  await page.waitForFunction(() => (window as unknown as Hooks).__race!.state().phase === 'racing', null, { timeout: 40_000 })
  // The leg spot's line point, 15 m up, facing down the line as `fps` does.
  const line = await page.evaluate(() => (window as unknown as Hooks).__race!.line())
  const p = line[6]!
  const q = line[7]!
  await placeOver(page, p.x, p.z, Math.atan2(q.x - p.x, q.z - p.z), 15)
  await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: false }))
  await page.waitForTimeout(2000)
  // The same frozen view in the race and just after leaving it: the difference is the race's own cost.
  await page.evaluate(() => (window as unknown as Hooks).__engine.freeze(true))
  const inRace = { ...(await measure(page)), state: await page.evaluate(() => (window as unknown as Hooks).__race!.state()) }
  await page.evaluate(() => {
    ;(window as unknown as Hooks).__race!.leave()
    ;(window as unknown as Hooks).__engine.freeze(true)
  })
  const left = await measure(page)
  report.race = { inRace, left }
}

/** Puts the eagle `distance` metres from the start perch along the perch's drop line, `above` metres over the floor, gliding toward it. */
async function towardPerch(page: Page, distance: number, above: number): Promise<void> {
  const c = await page.evaluate(() => (window as unknown as Hooks).__race!.courses()[0]!.perch)
  const x = c.x + Math.sin(c.heading) * distance
  const z = c.z + Math.cos(c.heading) * distance
  await placeOver(page, x, z, c.heading + Math.PI, above)
}

async function glint(page: Page, report: Record<string, unknown>): Promise<void> {
  const out: Record<string, unknown> = {}
  await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: false }))
  await towardPerch(page, 1500, 60)
  await page.waitForTimeout(3000)
  out.far = await page.evaluate(() => ({ race: (window as unknown as Hooks).__race!.state().startNear, eagle: (window as unknown as Hooks).__bird.eagle() }))
  await page.screenshot({ path: join(OUT, 'glint-1500m.png') })
  await towardPerch(page, 200, 20)
  await page.waitForFunction(() => (window as unknown as Hooks).__race!.state().startNear !== '', null, { timeout: 10_000 })
  await page.waitForTimeout(1200)
  out.hint = await page.evaluate(() => (globalThis as unknown as { document: { querySelector(s: string): { textContent: string | null } | null } }).document.querySelector('.race__hint--on')?.textContent ?? '')
  await page.screenshot({ path: join(OUT, 'hint-200m.png') })
  await towardPerch(page, 140, 15)
  await page.evaluate(() => (window as unknown as Hooks).__bird.input(null))
  await page.waitForFunction(() => (window as unknown as Hooks).__bird.eagle().offered === 'pylon', null, { timeout: 10_000 })
  await page.keyboard.press('KeyE')
  const began = Date.now()
  await page.waitForFunction(() => (window as unknown as Hooks).__race!.state().phase === 'perch', null, { timeout: 30_000 })
  out.landedFrom140m = `${((Date.now() - began) / 1000).toFixed(1)} s`
  await page.evaluate(() => (window as unknown as Hooks).__race!.leave())
  await page.keyboard.press('KeyM')
  await page.waitForSelector('.map__race', { timeout: 20_000 })
  out.mapStarts = await page.evaluate(() => (globalThis as unknown as { document: { querySelectorAll(s: string): { length: number } } }).document.querySelectorAll('.map__race').length)
  await page.keyboard.press('Escape')
  report.glint = out
}

async function finish(page: Page, report: Record<string, unknown>): Promise<void> {
  const out: Record<string, unknown> = {}
  await toPerch(page)
  await readyAfter(page, 'Enter')
  await page.waitForFunction(() => (window as unknown as Hooks).__race!.state().phase === 'racing', null, { timeout: 40_000 })
  const gate = await page.evaluate(() => (window as unknown as Hooks).__race!.courses()[0]!.gate)
  const line = await page.evaluate(() => (window as unknown as Hooks).__race!.line())
  // Back along the safe line from the gate until 800 m out.
  let x = gate.x
  let z = gate.z
  for (let k = line.length - 1; k >= 0; k--) {
    x = line[k]!.x
    z = line[k]!.z
    if (Math.hypot(x - gate.x, z - gate.z) >= 800) break
  }
  const d = Math.hypot(x - gate.x, z - gate.z)
  const ux = (x - gate.x) / d
  const uz = (z - gate.z) / d
  await placeOver(page, gate.x + ux * 800, gate.z + uz * 800, Math.atan2(-ux, -uz), 40)
  await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: false }))
  await page.waitForTimeout(2500)
  await page.evaluate(() => (window as unknown as Hooks).__engine.freeze(true))
  await page.waitForTimeout(800)
  out.mark = await page.evaluate(() => (globalThis as unknown as { document: { querySelector(s: string): { textContent: string | null } | null } }).document.querySelector('.race__finish--on')?.textContent ?? '')
  out.eagle = await page.evaluate(() => (window as unknown as Hooks).__bird.eagle())
  await page.screenshot({ path: join(OUT, 'finish-800m.png') })
  const inRace = { ...(await measure(page)), state: await page.evaluate(() => (window as unknown as Hooks).__race!.state().phase) }
  await page.evaluate(() => {
    ;(window as unknown as Hooks).__race!.leave()
    ;(window as unknown as Hooks).__engine.freeze(true)
  })
  await page.waitForTimeout(1200)
  out.inRace = inRace
  out.left = await measure(page)
  await page.evaluate(() => (window as unknown as Hooks).__bird.input(null))
  report.finish = out
}

/** Races the current leg: the bot flies from the drop, then is moved to the safe line's last stretch, still racing, until the leg ends. */
async function flyLeg(page: Page, out: Record<string, unknown>, name: string, dropWait: number): Promise<void> {
  await page.evaluate(() => (window as unknown as Hooks).__race!.autopilot(true))
  await page.waitForFunction(() => (window as unknown as Hooks).__race!.state().phase === 'racing', null, { timeout: dropWait })
  await page.waitForTimeout(8000)
  out[`${name}At8`] = await page.evaluate(() => (window as unknown as Hooks).__race!.state())
  const line = await page.evaluate(() => (window as unknown as Hooks).__race!.line())
  const from = line.length - 3
  const a = line[from]!
  const b = line[from + 1]!
  await placeOver(page, a.x, a.z, Math.atan2(b.x - a.x, b.z - a.z), 20)
  await page.evaluate((k) => (window as unknown as Hooks).__race!.autopilot(true, k), from)
  await page.waitForFunction(() => ['finished', 'failed', 'off'].includes((window as unknown as Hooks).__race!.state().phase), null, { timeout: 180_000 })
  await page.evaluate(() => (window as unknown as Hooks).__race!.autopilot(false))
  out[name] = await page.evaluate(() => (window as unknown as Hooks).__race!.state())
  await page.waitForTimeout(1200)
}

/** Continue from the results with Enter: ms until the next leg stands ready with the fade gone, its train and where the eagle stands. */
async function continueLeg(page: Page, out: Record<string, unknown>, name: string): Promise<void> {
  const before = await page.evaluate(() => (window as unknown as Hooks).__race!.train())
  out[`${name}Button`] = await page.evaluate(() => (globalThis as unknown as { document: { querySelector(s: string): { textContent: string | null } | null } }).document.querySelector('.race__button--wide')?.textContent ?? '')
  out[`${name}Ms`] = await readyAfter(page, 'Enter')
  const after = await page.evaluate(() => (window as unknown as Hooks).__race!.train())
  const course = await page.evaluate(() => {
    const r = (window as unknown as Hooks).__race!
    const s = r.state()
    return r.courses().find((c) => c.from === s.from)!
  })
  const eagle = await page.evaluate(() => (window as unknown as Hooks).__bird.eagle())
  out[name] = {
    state: await page.evaluate(() => (window as unknown as Hooks).__race!.state()),
    sameUnit: before.unit === after.unit,
    departureLater: after.departure - before.departure,
    onPerch: Math.hypot(eagle.x - course.perch.x, eagle.z - course.perch.z),
  }
}

async function chain(page: Page, report: Record<string, unknown>): Promise<void> {
  const out: Record<string, unknown> = {}
  report.chain = out
  await page.evaluate(() => localStorage.removeItem('bernina.eagle.v1'))
  await toPerch(page)
  await readyAfter(page, 'Enter')
  await flyLeg(page, out, 'leg1', 5000)
  await continueLeg(page, out, 'continue1')
  await flyLeg(page, out, 'leg2', 5000)
  await page.screenshot({ path: join(OUT, 'results-leg2.png') })
  await continueLeg(page, out, 'continue2')
  await flyLeg(page, out, 'leg3', 5000)
  out.lastButton = await page.evaluate(() => (globalThis as unknown as { document: { querySelector(s: string): { textContent: string | null } | null } }).document.querySelector('.race__button--wide')?.textContent ?? 'none')
  await page.screenshot({ path: join(OUT, 'results-leg3.png') })
  await page.locator('.race__button', { hasText: 'Leave' }).click({ timeout: 5000 })
  // The map: every start with its medal, and a jump to leg 2's perch.
  await page.keyboard.press('KeyM')
  await page.waitForSelector('.map__race', { timeout: 20_000 })
  out.mapStarts = await page.evaluate(() => Array.from((globalThis as unknown as { document: { querySelectorAll(s: string): ArrayLike<{ getAttribute(n: string): string | null; disabled: boolean }> } }).document.querySelectorAll('.map__race')).map((b) => `${b.getAttribute('aria-label')}${b.disabled ? ' (shut)' : ''}`))
  await page.screenshot({ path: join(OUT, 'map-starts.png') })
  await page.locator('.map__race[aria-label*="Ospizio Bernina to Alp"]').click({ timeout: 5000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__race!.state().phase === 'perch', null, { timeout: 20_000 })
  out.afterJump = await page.evaluate(() => (window as unknown as Hooks).__race!.state())
  await page.evaluate(() => (window as unknown as Hooks).__race!.leave())
}

/** Leg 2's start perch and its glint from 250 m out along its drop line, in free flight; leg 2 must be open. */
async function glint2(page: Page, report: Record<string, unknown>): Promise<void> {
  await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: false }))
  const c = await page.evaluate(() => (window as unknown as Hooks).__race!.courses().find((k) => k.id === 'ospizio-alpgruem')!.perch)
  await placeOver(page, c.x + Math.sin(c.heading) * 250, c.z + Math.cos(c.heading) * 250, c.heading + Math.PI, 25)
  await page.waitForTimeout(3500)
  report.glint2 = await page.evaluate(() => ({ race: (window as unknown as Hooks).__race!.state(), eagle: (window as unknown as Hooks).__bird.eagle() }))
  await page.screenshot({ path: join(OUT, 'leg2-start-glint.png') })
  await page.evaluate(() => (window as unknown as Hooks).__bird.input(null))
}

/** The race now: its state, seconds since the race train left, the leg's head start, and the eagle's metres from the start perch. */
async function moment(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const r = (window as unknown as Hooks).__race!
    const s = r.state()
    const train = r.train()
    const course = r.courses().find((c) => c.from === s.from)!
    const eagle = (window as unknown as Hooks).__bird.eagle()
    return { state: s, sinceDeparture: train.clock - train.departure, unit: train.unit, headStart: course.headStart, fromPerch: Math.hypot(eagle.x - course.perch.x, eagle.z - course.perch.z), eagleY: eagle.y - course.perch.y, mode: eagle.mode }
  })
}

function noticeText(page: Page): Promise<string> {
  return page.evaluate(() => (globalThis as unknown as { document: { querySelector(s: string): { textContent: string | null } | null } }).document.querySelector('.race__notice--on')?.textContent ?? '')
}

async function headStart(page: Page, report: Record<string, unknown>): Promise<void> {
  const out: Record<string, unknown> = {}
  report.headStart = out
  await page.evaluate(() => localStorage.removeItem('bernina.eagle.v1'))
  await toPerch(page)
  out.dropMs = await readyAfter(page, 'Enter')
  out.leg1Drop = await moment(page)
  await page.waitForTimeout(700)
  out.leg1Notice = await noticeText(page)
  await page.screenshot({ path: join(OUT, 'drop-notice.png') })
  await page.waitForTimeout(5500)
  out.leg1NoticeAt6 = await noticeText(page)
  await flyLeg(page, out, 'leg1', 5000)
  await continueLeg(page, out, 'continue1')
  out.leg2Drop = await moment(page)
  await page.waitForTimeout(700)
  out.leg2Notice = await noticeText(page)
  await page.waitForTimeout(4000)
  out.leg2BeforeRetry = await moment(page)
  out.retryMs = await readyAfter(page, 'Backspace')
  out.leg2AfterRetry = await moment(page)
  await flyLeg(page, out, 'leg2', 5000)
  await continueLeg(page, out, 'continue2')
  out.leg3Drop = await moment(page)
  await page.waitForTimeout(700)
  out.leg3Notice = await noticeText(page)
  await page.evaluate(() => (window as unknown as Hooks).__race!.leave())
}

async function run(page: Page, report: Record<string, unknown>): Promise<void> {
  const out: Record<string, unknown> = {}
  report.run = out
  await toPerch(page)
  await page.waitForTimeout(1500)
  out.card = await page.evaluate(() => (window as unknown as Hooks).__race!.state())
  await page.screenshot({ path: join(OUT, 'race-card.png') })
  out.readyMs = await readyAfter(page, 'Enter')
  await page.evaluate(() => (window as unknown as Hooks).__race!.autopilot(true))
  await page.waitForFunction(() => (window as unknown as Hooks).__race!.state().phase === 'racing', null, { timeout: 40_000 })
  await page.waitForTimeout(25_000)
  out.run1At25 = await page.evaluate(() => ({ race: (window as unknown as Hooks).__race!.state(), eagle: (window as unknown as Hooks).__bird.eagle() }))
  // The rest of the leg would take five minutes: on to the safe line's last stretch, still racing.
  const line = await page.evaluate(() => (window as unknown as Hooks).__race!.line())
  const from = line.length - 3
  const a = line[from]!
  const b = line[from + 1]!
  await placeOver(page, a.x, a.z, Math.atan2(b.x - a.x, b.z - a.z), 20)
  await page.evaluate((k) => (window as unknown as Hooks).__race!.autopilot(true, k), from)
  await page.waitForFunction(() => ['finished', 'failed', 'off'].includes((window as unknown as Hooks).__race!.state().phase), null, { timeout: 180_000 })
  out.run1 = await page.evaluate(() => (window as unknown as Hooks).__race!.state())
  await page.evaluate(() => (window as unknown as Hooks).__race!.autopilot(false))
  await page.waitForTimeout(1200)
  await page.screenshot({ path: join(OUT, 'results.png') })
  // Retry: back on the perch with the same train and air.
  out.retryMs = await readyAfter(page, 'Backspace')
  out.afterRetry = await page.evaluate(() => (window as unknown as Hooks).__race!.state())
  await page.waitForFunction(() => (window as unknown as Hooks).__race!.state().phase === 'racing', null, { timeout: 40_000 })
  // A second run that brakes for its first 5 s, so the ghost of the first flies ahead of it.
  await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0, pitch: 0, flap: 0, brake: 1, dive: false }))
  await page.waitForTimeout(5000)
  await page.evaluate(() => {
    ;(window as unknown as Hooks).__bird.input(null)
    ;(window as unknown as Hooks).__race!.autopilot(true)
  })
  await page.waitForTimeout(15_000)
  out.run2 = await page.evaluate(() => ({ race: (window as unknown as Hooks).__race!.state(), eagle: (window as unknown as Hooks).__bird.eagle(), stats: (window as unknown as { __sceneStats(): Record<string, unknown> }).__sceneStats() }))
  await page.screenshot({ path: join(OUT, 'mid-race.png') })
  // Leave through the pause dialog.
  await page.evaluate(() => (window as unknown as Hooks).__race!.autopilot(false))
  await page.keyboard.press('Escape')
  await page.locator('.pause__leave').click({ timeout: 5000 })
  await page.waitForTimeout(500)
  out.afterLeave = await page.evaluate(() => (window as unknown as Hooks).__race!.state().phase)
  // A reload keeps the best time.
  out.saved = await page.evaluate(() => localStorage.getItem('bernina.eagle.v1'))
}

mkdirSync(OUT, { recursive: true })
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const folder = flags.get('folder')
const server = await startServer(port, origin, flags.get('built') === 'true' || folder !== undefined, folder)
const browser = await chromium.launch({ args: [...webgpuArgs(), '--disable-gpu-vsync', '--disable-frame-rate-limit', '--hide-scrollbars'] })
const report: Record<string, unknown> = { label, legPose: LEG_POSE }
const errors: string[] = []
try {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(String(e)))
  if (only.has('glint')) {
    await open(page, origin, START_POSE)
    await glint(page, report)
  }
  if (only.has('finish')) {
    await open(page, origin, START_POSE)
    await finish(page, report)
  }
  if (only.has('chain')) {
    await open(page, origin, START_POSE)
    await chain(page, report)
    await glint2(page, report)
  }
  if (only.has('headstart')) {
    await open(page, origin, START_POSE)
    await headStart(page, report)
  }
  if (only.has('gallery')) {
    // The drone's view of the Grüm gallery from its valley side, in a fresh context: a visit with saved state opens on the start view instead of the pose.
    const fresh = await (await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })).newPage()
    fresh.on('pageerror', (e) => errors.push(String(e)))
    await fresh.goto(`${origin}/?time=noon&weather=clear&quality=high&pose=${GALLERY_POSE}&eagle=0`, { waitUntil: 'load', timeout: 180_000 })
    await fresh.waitForFunction(() => (window as unknown as Hooks).__sceneReady === true, null, { timeout: 180_000 })
    // The drone flies on at its cruising speed unless the frame is held.
    await fresh.evaluate(() => (window as unknown as Hooks).__engine.freeze(true))
    await fresh.waitForFunction(() => (window as unknown as Hooks).__sceneSettled === true, null, { timeout: 180_000 })
    await fresh.waitForTimeout(4000)
    await fresh.screenshot({ path: join(OUT, 'gallery-valley-side.png') })
    await fresh.close()
  }
  if (only.has('fps')) {
    await open(page, origin, LEG_POSE)
    await fps(page, report)
  }
  if (only.has('speed')) {
    await open(page, origin, LEG_POSE)
    await speed(page, report)
  }
  if (only.has('solids')) {
    await open(page, origin, LEG_POSE)
    await solids(page, report)
  }
  if (only.has('run')) {
    await open(page, origin, START_POSE)
    await run(page, report)
    await page.reload({ waitUntil: 'load' })
    await page.waitForFunction(() => (window as unknown as Hooks).__sceneReady === true, null, { timeout: 180_000 })
    await page.evaluate(() => (window as unknown as Hooks).__bird.fly(true, 'follow'))
    await page.waitForFunction(() => (window as unknown as Hooks).__bird.state().plumage && (window as unknown as Hooks).__bird.eagle().ready, null, { timeout: 120_000 })
    await toPerch(page)
    ;(report.run as Record<string, unknown>).afterReload = await page.evaluate(() => (window as unknown as Hooks).__race!.state())
  }
  // After the run when both are asked for, so the race flies with the saved ghost.
  if (only.has('race')) {
    await open(page, origin, START_POSE)
    await race(page, report)
  }
} finally {
  report.errors = errors
  writeFileSync(join(OUT, `leg-${label}.json`), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  await browser.close()
  stopServer(server)
}
