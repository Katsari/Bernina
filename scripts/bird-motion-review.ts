/**
 * The golden eagle's motion review on the built game, clear noon.
 *
 * B2 sections (`strips`, `flight`, `cost`):
 * - Animation strips: each flight state flown in Node by the flight model
 *   and the animator, eight frames at fixed intervals, drawn from the side
 *   and from behind, beside the reference frame sheets.
 * - Flight captures: the eagle flown in the game on a scripted path, frames
 *   at fixed intervals from the follow camera and from the back view.
 * - Cost: the whole frame flying the eagle against the same frozen frame
 *   undrawn, follow camera and back view.
 *
 * B3 sections (`flaps`, `landing`, `ground`, `takeoff`, `captures`, `dive`):
 * - Flaps: holding height before (B2, recorded in `renders/b3/before/`) and
 *   after, as strips and as a minute of wingbeat amplitude.
 * - Landing, ground and take-off strips: flown in Node on a test world
 *   (`scripts/lib/bird-world.ts`): the approach, flare and landing on a
 *   crag, open ground, a pylon and a train roof; idle actions, a stride and
 *   a hop; take-off by drop, run and from a train; beside the reference frames.
 * - Captures: the same in the game from the follow camera at real crags,
 *   meadows, pylons and trains, and a dive with its streaks and trails.
 *
 * B10 section (`gait`): one stride of the walk and of the run, ten
 * frames each from the side.
 *
 *   SHOTS_GPU=1 \
 *     npm run bird-motion -- --built [--only=flaps,landing,...] [--iteration=NN]
 *
 * Output: `renders/<out>/`, `renders/b4/` unless `--out` says otherwise.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { EagleAnimator } from '../app/engine/bird/animator'
import { NO_INPUT, createEagleState, stepEagle, type EagleInput, type FlightWorld } from '../app/engine/bird/flight'
import { strokeWing } from '../app/engine/bird/animator'
import { FeatherFlutter } from '../app/engine/bird/flutter'
import { POSES, clonePose, type BirdPose } from '../app/engine/bird/pose'
import type { IdleAction } from '../app/engine/bird/idle'
import { BIRD_DT, testPlay, type TestPlay, type TestWorld } from './lib/bird-world'
import { webgpuArgs } from './lib/gl-args'
import { findFreePort, startServer, stopServer } from './lib/serve'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const only = new Set((flags.get('only') ?? 'flaps,landing,ground,takeoff,captures,dive,cost').split(','))
const tier = flags.get('tier') ?? 'high'
const refs = flags.get('refs') ?? resolve('assets/reference/golden-eagle')
const iteration = flags.get('iteration')
/** Near the Bernina pass looking north with the noon sun behind the camera, as the B1 review. Lat, lon, metres above ground, look lat, look lon. */
const VIEW_POSE = flags.get('pose') ?? '46.40,9.975,300,46.4847,9.9533'
/** A flight start over the Lago Bianco side of the pass, looking down the valley toward Alp Grüm. */
const FLIGHT_POSE = flags.get('flight-pose') ?? '46.415,10.02,140,46.38,10.06'
const WIDTH = 1920
const HEIGHT = 1080
const OUT = join(ROOT, 'renders', flags.get('out') ?? 'b4')
const SETTLE_MS = 1200

interface Hooks {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __sceneStats?: () => Record<string, number | string>
  __bird: {
    show(options: Record<string, unknown>): void
    hide(): void
    state(): { plumage: boolean }
    fly(on: boolean, view?: string): void
    drawn(on: boolean): void
    tune(options: { lod?: number | null; shadow?: boolean }): void
    input(input: EagleInput | null): void
    eagle(): Record<string, number | string | boolean>
    place(x: number, y: number, z: number, heading: number): void
    spots(reach?: number): { kind: string; x: number; y: number; z: number; approach: number; carrier: number }[]
    land(spot?: { kind: string; x: number; y: number; z: number; approach: number; carrier: number }): boolean
    walk(walk: { x: number; z: number; space: boolean } | null): void
    takeOff(): void
    idle(action: string, side?: number): void
    call(): void
  }
  __trains: {
    hold(on: boolean): void
    state(): { trains: { active: boolean; speed: number; direction: number; x: number; y: number; z: number }[] }
    car(train: number, car: number): { x: number; y: number; z: number } | null
  }
  __engine: {
    measure(frames: number): Promise<{ frameMs: number; meanFrameMs: number; drawCalls: number; triangles: number; passes: Record<string, number> }>
    freeze(on: boolean): void
  }
}

/** One strip: a scripted flight in Node and when to take its eight frames. */
interface Strip {
  name: string
  label: string
  script: (t: number) => EagleInput
  /** Seconds flown before the first frame. */
  warm: number
  /** Seconds between frames; 'beat' spreads the frames over one wingbeat. */
  every: number | 'beat'
  /** Starts the frames at the top of a wingbeat. */
  onBeat?: boolean
}

const STRIPS: Strip[] = [
  { name: 'glide', label: 'Gliding', script: () => ({ ...NO_INPUT, pitch: -0.12 }), warm: 6, every: 0.4 },
  { name: 'circle', label: 'Circling slow, braked', script: () => ({ ...NO_INPUT, pitch: -0.1, turn: 0.6, brake: 0.6 }), warm: 6, every: 0.5 },
  { name: 'climb', label: 'Flapping, climbing (one beat)', script: () => ({ ...NO_INPUT, pitch: 1 }), warm: 4, every: 'beat', onBeat: true },
  { name: 'cruise', label: 'Flapping hard, level (one beat)', script: () => ({ ...NO_INPUT, flap: 1 }), warm: 4, every: 'beat', onBeat: true },
  { name: 'hold', label: 'Holding height: calm beats and glides', script: () => NO_INPUT, warm: 3, every: 0.45 },
  { name: 'bank', label: 'Rolling into a turn', script: (t) => ({ ...NO_INPUT, pitch: -0.1, turn: t > 4 ? 1 : 0 }), warm: 4, every: 0.15 },
  { name: 'stoop', label: 'Folding into the stoop', script: (t) => ({ ...NO_INPUT, pitch: -0.1, dive: t > 4 }), warm: 4, every: 0.16 },
  { name: 'pullout', label: 'Opening out of the stoop', script: (t) => ({ ...NO_INPUT, dive: t < 10 }), warm: 10, every: 0.18 },
  { name: 'brake', label: 'Braking', script: (t) => ({ ...NO_INPUT, brake: t > 4 ? 1 : 0 }), warm: 4, every: 0.25 },
]
const FRAMES = 8

interface StripFrame {
  pose: BirdPose
  /** Degrees: flight path above level and bank, right wing down (+). */
  pitch: number
  roll: number
  label: string
}

/** Flies `strip` in Node over open flat ground at noon and returns its frames. */
function flyStrip(strip: Strip): StripFrame[] {
  const world: FlightWorld = {
    heightAt: () => 0, floorAt: () => 0, sun: { x: 0, y: 0.8, z: 0.6 }, windDirection: { x: 1, z: 0 }, windSpeed: 3,
    time: 0, elevationOffset: 2000, half: 1e6,
  }
  const s = createEagleState(0, 1500, 0, 0)
  const animator = new EagleAnimator()
  animator.reset(s)
  const dt = 1 / 240
  let t = 0
  const step = (): void => {
    stepEagle(s, strip.script(t), world, dt)
    animator.update(s, dt, { turbulence: 0.2, look: null })
    t += dt
  }
  while (t < strip.warm) step()
  if (strip.onBeat) {
    // Run on to the top of a stroke, so the strip starts there.
    let last = s.flapPhase
    while (!(s.flapPhase < last && s.flap > 0.3)) {
      last = s.flapPhase
      step()
    }
  }
  const frames: StripFrame[] = []
  for (let i = 0; i < FRAMES; i++) {
    const every = strip.every === 'beat' ? 1 / (s.beatRate * FRAMES) : strip.every
    frames.push({
      pose: clonePose(animator.pose),
      pitch: (s.climbAngle * 180) / Math.PI,
      roll: (s.bank * 180) / Math.PI,
      label: strip.every === 'beat' ? `phase ${s.flapPhase.toFixed(2)}` : `${(t - strip.warm).toFixed(2)} s, ${s.airspeed.toFixed(0)} m/s`,
    })
    const until = t + every
    while (t < until) step()
  }
  return frames
}

function run(command: string, args: string[]): void {
  const out = spawnSync(command, args, { stdio: 'inherit' })
  if (out.status !== 0) throw new Error(`${command} failed`)
}

function montage(files: string[], labels: string[], out: string, columns: number, tile: string, title?: string): void {
  const args = ['-background', '#1b1d22', '-fill', '#e8e4da', '-font', 'DejaVu-Sans', '-pointsize', '18']
  // ImageMagick reads % in a label as a format escape.
  files.forEach((file, i) => args.push('-label', labels[i]!.replace(/%/g, '%%'), file))
  args.push('-tile', `${columns}x`, '-geometry', `${tile}+4+4`)
  if (title) args.push('-title', title.replace(/%/g, '%%'))
  args.push(out)
  run('montage', args)
}

function stack(files: string[], out: string): void {
  run('convert', [...files, '-background', '#1b1d22', '-append', out])
}

function besides(left: string, right: string, out: string, height: number): void {
  run('convert', [left, '-resize', `x${height}`, right, '-resize', `x${height}`, '-background', '#1b1d22', '+append', out])
}

async function open(page: Page, origin: string, pose: string, errors: string[]): Promise<void> {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(`${origin}/?time=noon&weather=clear&cam=fly&shot=1&quality=${tier}&life=0&pose=${pose}`, { waitUntil: 'load', timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__sceneReady === true, null, { timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__sceneSettled === true, null, { timeout: 180_000 })
  // The plumage is painted beside the game; every capture waits for it.
  await page.waitForFunction(() => (window as unknown as Hooks).__bird.state().plumage, null, { timeout: 60_000 })
}

async function strips(page: Page): Promise<void> {
  const cells = join(OUT, 'cells')
  mkdirSync(cells, { recursive: true })
  const rows: Record<'side' | 'behind', string[]> = { side: [], behind: [] }
  // Side on, beak to the right; behind looks along heading slightly from above.
  const views = { side: { angle: 0, below: 0, crop: 600 }, behind: { angle: 90, below: -20, crop: 600 } } as const
  for (const strip of STRIPS) {
    const frames = flyStrip(strip)
    for (const [view, how] of Object.entries(views) as ['side' | 'behind', (typeof views)['side' | 'behind']][]) {
      const files: string[] = []
      for (const [i, frame] of frames.entries()) {
        const file = join(cells, `${strip.name}-${view}-${i}.png`)
        await page.evaluate((o) => (window as unknown as Hooks).__bird.show(o), {
          pose: frame.pose, angle: how.angle, below: how.below, pitch: frame.pitch, roll: frame.roll, distance: 3.4, lod: 0,
        })
        await page.waitForTimeout(SETTLE_MS)
        await page.screenshot({ path: file, clip: { x: (WIDTH - how.crop) / 2, y: (HEIGHT - how.crop) / 2, width: how.crop, height: how.crop } })
        files.push(file)
      }
      const row = join(cells, `strip-${strip.name}-${view}.png`)
      montage(files, frames.map((f) => f.label), row, FRAMES, '300x300', strip.label)
      rows[view].push(row)
    }
  }
  await page.evaluate(() => (window as unknown as Hooks).__bird.hide())
  for (const view of ['side', 'behind'] as const) {
    const sheet = join(OUT, `strips-${view}.png`)
    stack(rows[view], sheet)
    const reference = join(refs, view === 'side' ? 'animation-frames.jpeg' : 'animation-frames-from-behind.jpeg')
    if (existsSync(reference)) besides(sheet, reference, join(OUT, `strips-${view}-vs-frames.png`), 1600)
  }
}

/** The scripted flight: glide, turn, flap up, stoop, open out, turn the other way. */
function flightInput(t: number): EagleInput {
  if (t < 2.5) return NO_INPUT
  if (t < 5.5) return { ...NO_INPUT, turn: 0.7 }
  if (t < 8) return { ...NO_INPUT, pitch: 1 }
  if (t < 12) return { ...NO_INPUT, dive: true, pitch: -0.3 }
  if (t < 14) return NO_INPUT
  return { ...NO_INPUT, turn: -0.8, brake: 0.5 }
}

async function flight(page: Page, view: 'follow' | 'back', report: Record<string, unknown>): Promise<void> {
  const frames = join(OUT, 'cells')
  mkdirSync(frames, { recursive: true })
  await page.evaluate((v) => {
    const bird = (window as unknown as Hooks).__bird
    bird.fly(true, v)
    bird.input({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: false })
  }, view)
  const backLod = flags.get('back-lod')
  if (view === 'back' && backLod !== undefined) await page.evaluate((l) => (window as unknown as Hooks).__bird.tune({ lod: l }), Number(backLod))
  await page.waitForTimeout(800)
  const files: string[] = []
  const labels: string[] = []
  const track: Record<string, unknown>[] = []
  const start = Date.now()
  for (let i = 0; i < 24; i++) {
    const t = (Date.now() - start) / 1000
    await page.evaluate((input) => (window as unknown as Hooks).__bird.input(input), flightInput(t))
    const file = join(frames, `flight-${view}-${String(i).padStart(2, '0')}.png`)
    await page.screenshot({ path: file })
    const eagle = await page.evaluate(() => (window as unknown as Hooks).__bird.eagle())
    track.push({ t: Number(t.toFixed(2)), ...eagle })
    files.push(file)
    labels.push(`${t.toFixed(1)} s  ${Number(eagle.airspeed).toFixed(0)} m/s  bank ${Number(eagle.bank).toFixed(0)}  dive ${Number(eagle.dive).toFixed(2)}`)
    // Wait out the rest of the 0.75 s interval in the game's own time, as the page draws.
    const next = (i + 1) * 750
    const wait = next - (Date.now() - start)
    if (wait > 0) await page.waitForTimeout(wait)
  }
  montage(files, labels, join(OUT, `flight-${view}.png`), 4, '640x360')
  const suffix = view === 'back' && flags.get('back-lod') !== undefined ? `-level${flags.get('back-lod')}` : ''
  for (const pick of [2, 6, 13, 17]) copyFileSync(files[pick]!, join(OUT, `flight-${view}${suffix}-${pick}.png`))
  report[`flight-${view}`] = track
  await page.evaluate(() => {
    const bird = (window as unknown as Hooks).__bird
    bird.input(null)
    bird.fly(false)
  })
}

/** The eagle's cost: flown into place, the world held still, the same frame measured with the eagle drawn and undrawn, for each camera. */
async function cost(page: Page, report: Record<string, unknown>): Promise<void> {
  const out: Record<string, unknown> = {}
  for (const view of ['follow', 'back'] as const) {
    await page.evaluate((v) => {
      const bird = (window as unknown as Hooks).__bird
      bird.fly(true, v)
      bird.input({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: false })
    }, view)
    await page.waitForTimeout(2500)
    await page.evaluate(() => (window as unknown as Hooks).__engine.freeze(true))
    const measure = async (tune: { lod?: number | null; shadow?: boolean; drawn: boolean }) => {
      await page.evaluate((t) => {
        const bird = (window as unknown as Hooks).__bird
        bird.drawn(t.drawn)
        bird.tune({ lod: t.lod ?? null, shadow: t.shadow ?? true })
      }, tune)
      await page.waitForTimeout(1500)
      return page.evaluate(() => (window as unknown as Hooks).__engine.measure(180))
    }
    // Load from other work moves single readings by a millisecond or more, so drawn and undrawn alternate five times and the medians are compared.
    const drawn: number[] = []
    const undrawn: number[] = []
    for (let i = 0; i < 5; i++) {
      undrawn.push((await measure({ drawn: false })).frameMs)
      drawn.push((await measure({ drawn: true })).frameMs)
    }
    const median = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]!
    const hidden = await measure({ drawn: false })
    const variants: Record<string, unknown> = { drawnMs: drawn, undrawnMs: undrawn, eagleMs: Number((median(drawn) - median(undrawn)).toFixed(2)) }
    for (const [name, tune] of [['level 1', { lod: 1 }], ['no shadow', { shadow: false }]] as const) {
      const m = await measure({ drawn: true, ...tune })
      variants[name] = { gpuMs: m.frameMs, eagleMs: Number((m.frameMs - hidden.frameMs).toFixed(2)) }
    }
    out[view] = { hiddenGpuMs: hidden.frameMs, ...variants }
    await page.evaluate(() => {
      const bird = (window as unknown as Hooks).__bird
      bird.tune({ lod: null, shadow: true })
      bird.drawn(true)
      bird.input(null)
      bird.fly(false)
      ;(window as unknown as Hooks).__engine.freeze(false)
    })
  }
  report.cost = out
}

/** A row of eight frames for a sheet. */
interface Row {
  name: string
  label: string
  frames: StripFrame[]
  /** Degrees turned from side on and elevation offset; side on when absent. */
  angle?: number
  below?: number
  /** Metres from the eye; 3.4 when absent. */
  distance?: number
  /** A joint to frame instead of the body's middle, for close rows. */
  focus?: string
}

/** A frame of the eagle flown in Node by the play code: its pose and the frame's pitch and roll in degrees. */
function playFrame(p: TestPlay, label: string): StripFrame {
  const f = p.play.frame
  return { pose: clonePose(f.pose), pitch: (f.pitch * 180) / Math.PI, roll: (f.roll * 180) / Math.PI, label }
}

/** Draws each row side on, eight frames at 300 px, stacks them and puts `reference` beside the sheet when it exists. */
async function drawRows(page: Page, rows: Row[], sheet: string, reference: string | null): Promise<void> {
  const cells = join(OUT, 'cells')
  mkdirSync(cells, { recursive: true })
  const files: string[] = []
  for (const row of rows) {
    const shots: string[] = []
    for (const [i, frame] of row.frames.entries()) {
      const file = join(cells, `${row.name}-${i}.png`)
      await page.evaluate((o) => (window as unknown as Hooks).__bird.show(o), { pose: frame.pose, angle: row.angle ?? 0, below: row.below ?? 0, pitch: frame.pitch, roll: frame.roll, distance: row.distance ?? 3.4, focus: row.focus ?? null, lod: 0 })
      await page.waitForTimeout(SETTLE_MS)
      await page.screenshot({ path: file, clip: { x: (WIDTH - 600) / 2, y: (HEIGHT - 600) / 2, width: 600, height: 600 } })
      shots.push(file)
    }
    const out = join(cells, `row-${row.name}.png`)
    montage(shots, row.frames.map((f) => f.label), out, row.frames.length, '300x300', row.label)
    files.push(out)
  }
  await page.evaluate(() => (window as unknown as Hooks).__bird.hide())
  const path = join(OUT, `${sheet}.png`)
  stack(files, path)
  if (reference && existsSync(reference)) besides(path, reference, join(OUT, `${sheet}-vs-frames.png`), 1600)
}

/** Runs `p` until `done` or `seconds`, recording a frame every step with its time. */
function record(p: TestPlay, seconds: number, done: () => boolean = () => false): { t: number; frame: StripFrame; mode: string }[] {
  const out: { t: number; frame: StripFrame; mode: string }[] = []
  for (let t = 0; t < seconds && !done(); t += BIRD_DT) {
    p.step()
    out.push({ t, frame: playFrame(p, ''), mode: p.play.mode })
  }
  return out
}

/** Picks frames at `times` seconds from `zero` in a recording, labelled with the offset. */
function pick(rec: { t: number; frame: StripFrame }[], zero: number, times: number[], unit = 's'): StripFrame[] {
  return times.map((dt) => {
    const at = rec.reduce((best, r) => (Math.abs(r.t - (zero + dt)) < Math.abs(best.t - (zero + dt)) ? r : best), rec[0]!)
    return { ...at.frame, label: `${dt >= 0 ? '+' : ''}${dt.toFixed(2)} ${unit}` }
  })
}

const LANDING_TIMES = [-1.5, -1.1, -0.75, -0.45, -0.22, 0, 0.35, 1.1]

/** The test worlds the strips land in: a crag knob, a meadow, a pylon arm 25 m up, and a train car at 12 m/s. */
function landingWorld(kind: 'crag' | 'ground' | 'pylon' | 'train'): { world: TestWorld; start: [number, number, number, number] } {
  if (kind === 'crag') {
    const knob = (x: number, z: number): number => -z * 0.4 + 12 * Math.exp(-((x * x + (z - 70) ** 2) / (2 * 8 ** 2)))
    const top = knob(0, 70)
    return { world: { height: knob, spots: [{ kind: 'crag', x: 0, y: top, z: 70, vx: 0, vz: 0, approach: Math.PI, carrier: -1, room: 1 }], train: null, time: 0 }, start: [0, top + 14, 160, Math.PI] }
  }
  if (kind === 'pylon') {
    return { world: { height: () => -25, spots: [{ kind: 'pylon', x: 0, y: 0, z: 70, vx: 0, vz: 0, approach: NaN, carrier: -1, room: 3 }], train: null, across: 3, time: 0 }, start: [0, 10, 0, 0] }
  }
  if (kind === 'train') return { world: { height: () => 0, spots: [], train: { z0: 60, speed: 12, tunnelAt: 1e9 }, time: 0 }, start: [-40, 14, 55, 0.85] }
  return { world: { height: () => 0, spots: [], train: null, time: 0 }, start: [0, 25, 0, 0] }
}

/** Lands in Node on `kind` and returns the play, its recording and the touchdown time. */
function simulateLanding(kind: 'crag' | 'ground' | 'pylon' | 'train'): { p: TestPlay; rec: { t: number; frame: StripFrame; mode: string }[]; touch: number } {
  const { world, start } = landingWorld(kind)
  const p = testPlay(world)
  p.play.place(start[0], start[1], start[2], start[3])
  p.step(20)
  const target = p.play.offered
  if (!target || target.kind !== kind) throw new Error(`no ${kind} spot offered in the test world (got ${target?.kind ?? 'none'})`)
  p.controls.actionPresses++
  const rec = record(p, 30, () => p.play.mode === 'ground')
  const touch = rec.length ? rec[rec.length - 1]!.t : 0
  // Keep two more seconds after touchdown for the settle.
  const after = record(p, 2)
  const offset = rec.length ? rec[rec.length - 1]!.t + BIRD_DT : 0
  for (const r of after) rec.push({ ...r, t: r.t + offset })
  return { p, rec, touch }
}

async function landingSheets(page: Page): Promise<void> {
  const rows: Row[] = []
  for (const kind of ['crag', 'ground', 'pylon', 'train'] as const) {
    const { rec, touch } = simulateLanding(kind)
    rows.push({ name: `land-${kind}`, label: `Approach, flare and landing: ${kind === 'ground' ? 'open ground' : kind === 'train' ? 'train roof' : kind}`, frames: pick(rec, touch, LANDING_TIMES), angle: -55, below: 5 })
  }
  await drawRows(page, rows, 'landing-side', join(refs, 'animation-frames.jpeg'))
}

async function groundSheets(page: Page): Promise<void> {
  const { p } = simulateLanding('ground')
  record(p, 3)
  const idle: StripFrame[] = []
  const actions: [IdleAction, number, number][] = [['warble', 1, 1.0], ['mantle', 1, 1.2], ['preen', -1, 2.0]]
  for (const [action, side, at] of actions) {
    p.play.idle(action, side)
    record(p, at)
    idle.push({ ...playFrame(p, `${action}`) })
    record(p, 4)
  }
  for (let k = 0; k < 4; k++) {
    record(p, 1.7)
    idle.push(playFrame(p, `head turns ${k + 1}`))
  }
  p.play.scriptedWalk = { x: 0, z: 1, space: false }
  record(p, 2)
  const walk: StripFrame[] = []
  for (let k = 0; k < FRAMES; k++) {
    record(p, 0.05)
    walk.push(playFrame(p, `${(k * 0.05).toFixed(2)} s`))
  }
  p.play.scriptedWalk = { x: 0, z: 0, space: false }
  record(p, 1.5)
  p.play.scriptedWalk = { x: 0, z: 0, space: true }
  p.step(4)
  p.play.scriptedWalk = { x: 0, z: 0, space: false }
  const hop: StripFrame[] = []
  for (let k = 0; k < FRAMES; k++) {
    hop.push(playFrame(p, `${(k * 0.07).toFixed(2)} s`))
    record(p, 0.07)
  }
  record(p, 1.5)
  p.play.call()
  const call: StripFrame[] = []
  const length = p.play.voice.length
  for (let k = 0; k < FRAMES; k++) {
    call.push(playFrame(p, `${(k * length / FRAMES).toFixed(2)} s`))
    record(p, length / FRAMES)
  }
  await drawRows(page, [
    { name: 'call', label: 'A call (C or the pad\'s Y): head up, beak open on each note', frames: call, angle: -10, below: 0, distance: 0.5, focus: 'head' },
    { name: 'idle', label: 'Standing: warble, mantle, preen, head turns', frames: idle, angle: -25, below: -5, distance: 2.4 },
    { name: 'walk', label: 'Walking: one stride', frames: walk, distance: 2.4 },
    { name: 'hop', label: 'A hop (tap of Space)', frames: hop, distance: 2.8 },
  ], 'ground-side', join(refs, 'perching.png'))
}

/** Walking slow and fast, each from the side and from the front, and a standing idle strip: one foot at a time, the sway over the supporting leg, the steady head. */
async function walkSheets(page: Page): Promise<void> {
  const rows: Row[] = []
  for (const [pace, share, every] of [['slow', 0.4, 0.1], ['fast', 1, 0.06]] as const) {
    const { p } = simulateLanding('ground')
    record(p, 3)
    p.play.scriptedWalk = { x: 0, z: share, space: false }
    record(p, 2)
    const frames: StripFrame[] = []
    for (let k = 0; k < FRAMES; k++) {
      record(p, every)
      frames.push(playFrame(p, `${(k * every).toFixed(2)} s`))
    }
    rows.push({ name: `walk-${pace}-side`, label: `Walking ${pace}, from the side`, frames, distance: 2.4 })
    rows.push({ name: `walk-${pace}-front`, label: `Walking ${pace}, from the front`, frames, angle: -90, distance: 2.4 })
  }
  const { p } = simulateLanding('ground')
  record(p, 3)
  const idle: StripFrame[] = []
  for (let k = 0; k < FRAMES; k++) {
    record(p, 1.1)
    idle.push(playFrame(p, `${(k * 1.1).toFixed(1)} s`))
  }
  rows.push({ name: 'stand-idle', label: 'Standing idle, three-quarter', frames: idle, angle: -40, distance: 2.4 })
  await drawRows(page, rows, 'walking', null)
}

/** One stride of the walk and of the run (Shift), side on, ten frames from a left foot's touchdown to its next. */
async function gaitSheets(page: Page): Promise<void> {
  const rows: Row[] = []
  for (const [pace, run] of [['walk', false], ['run', true]] as const) {
    const { p } = simulateLanding('ground')
    record(p, 3)
    p.play.scriptedWalk = { x: 0, z: 1, space: false, run }
    record(p, 2.5)
    const rec: { t: number; frame: StripFrame }[] = []
    const downs: number[] = []
    let was = p.play.walker.feet[0].swing
    for (let t = 0; t < 3 && downs.length < 2; t += BIRD_DT) {
      p.step()
      const swing = p.play.walker.feet[0].swing
      if (was > 0 && swing === 0) downs.push(t)
      was = swing
      rec.push({ t, frame: playFrame(p, '') })
    }
    const [from, to] = [downs[0] ?? 0, downs[1] ?? 1]
    const times = Array.from({ length: 10 }, (_, k) => (k * (to - from)) / 10)
    rows.push({ name: `gait-${pace}`, label: run ? 'Running (Shift): one stride, two leaps, side on' : 'Walking: one stride, side on', frames: pick(rec, from, times), distance: 2.4 })
  }
  await drawRows(page, rows, 'gait-side', null)
}

async function takeoffSheets(page: Page): Promise<void> {
  const rows: Row[] = []
  for (const kind of ['crag', 'ground', 'train'] as const) {
    const { p } = simulateLanding(kind)
    record(p, 2.5)
    p.play.takeOff()
    const rec = record(p, 4, () => p.play.mode === 'flight')
    const times = kind === 'ground' ? [0, 0.25, 0.5, 0.75, 0.9, 1.1, 1.4, 1.9] : [0, 0.15, 0.3, 0.42, 0.55, 0.75, 1.0, 1.4]
    const name = p.play.takeoffKind || (kind === 'crag' ? 'drop' : kind === 'ground' ? 'run' : 'carrier')
    rows.push({ name: `takeoff-${kind}`, label: `Take-off: ${name === 'drop' ? 'drop from a crag' : name === 'run' ? 'run and bound on flat ground' : 'off a moving train'}`, frames: pick(rec, 0, times), angle: -40 })
  }
  await drawRows(page, rows, 'takeoff-side', join(refs, 'animation-frames.jpeg'))
}

/** A close look at a glide in gusty air: the fingers and the tail's edges moving each on their own, eight frames 0.12 s apart. */
async function flutterSheets(page: Page): Promise<void> {
  const flutter = new FeatherFlutter()
  const pose = clonePose(POSES.glide)
  const frames: { flutter: Record<string, number[]>; label: string }[] = []
  for (let t = 0; t < 4.96; t += 1 / 120) {
    const o = flutter.update(1 / 120, { airspeed: 18, turbulence: 0.7, load: 1.15, dive: 0, flap: 0 })
    if (t > 4 && frames.length < FRAMES && Math.round((t - 4) * 120) % 14 === 0) {
      frames.push({ flutter: { primaryLift: Array.from(o.primaryLift), primaryTwist: Array.from(o.primaryTwist), rectrixLift: Array.from(o.rectrixLift), rectrixTurn: Array.from(o.rectrixTurn) }, label: `${(t - 4).toFixed(2)} s` })
    }
  }
  const cells = join(OUT, 'cells')
  mkdirSync(cells, { recursive: true })
  const rows: string[] = []
  for (const [name, focus, label] of [['tip', 'primaryL7', 'Wingtip fingers in gusty air at 18 m/s'], ['tail', 'tail', 'The tail\'s edges in the same air']] as const) {
    const files: string[] = []
    for (const [i, f] of frames.entries()) {
      const file = join(cells, `flutter-${name}-${i}.png`)
      await page.evaluate((o) => (window as unknown as Hooks).__bird.show(o), { pose, flutter: f.flutter, focus, angle: name === 'tip' ? 40 : 90, below: name === 'tip' ? -35 : -60, distance: name === 'tip' ? 1.3 : 1.1, lod: 0 })
      await page.waitForTimeout(SETTLE_MS)
      await page.screenshot({ path: file, clip: { x: (WIDTH - 700) / 2, y: (HEIGHT - 700) / 2, width: 700, height: 700 } })
      files.push(file)
    }
    const row = join(cells, `row-flutter-${name}.png`)
    montage(files, frames.map((f) => f.label), row, FRAMES, '300x300', label)
    rows.push(row)
  }
  await page.evaluate(() => (window as unknown as Hooks).__bird.hide())
  stack(rows, join(OUT, 'flutter.png'))
}

/** The wing's feathers through a wingbeat and a glide, from the back view (on the eagle's shoulders) and from behind at the follow distance. */
async function featherSheets(page: Page): Promise<void> {
  const cells = join(OUT, 'cells')
  mkdirSync(cells, { recursive: true })
  const rows: string[] = []
  for (const view of ['back', 'follow'] as const) {
    const files: string[] = []
    const labels: string[] = []
    const poses: [string, BirdPose][] = [['glide', clonePose(POSES.glide)], ['soar', clonePose(POSES.soar)]]
    for (let k = 0; k < 6; k++) {
      const p = clonePose(POSES.glide)
      strokeWing(k / 6, p.wingL)
      strokeWing(k / 6, p.wingR)
      poses.push([`beat ${(k / 6).toFixed(2)}`, p])
    }
    for (const [i, [label, pose]] of poses.entries()) {
      const file = join(cells, `feathers-${view}-${i}.png`)
      await page.evaluate((o) => (window as unknown as Hooks).__bird.show(o), view === 'back'
        ? { pose, mount: true, lod: 0 }
        : { pose, angle: 90, below: -15, distance: 4, lod: 1 })
      await page.waitForTimeout(SETTLE_MS)
      await page.screenshot({ path: file, clip: view === 'back' ? { x: 0, y: 270, width: WIDTH, height: 810 } : { x: (WIDTH - 1000) / 2, y: (HEIGHT - 600) / 2, width: 1000, height: 600 } })
      files.push(file)
      labels.push(label)
    }
    const row = join(cells, `row-feathers-${view}.png`)
    montage(files, labels, row, 4, view === 'back' ? '720x304' : '500x300', view === 'back' ? 'Back view: glide, soar and a wingbeat' : 'Follow distance from behind: glide, soar and a wingbeat')
    rows.push(row)
  }
  await page.evaluate(() => (window as unknown as Hooks).__bird.hide())
  stack(rows, join(OUT, 'feathers.png'))
}

/** The B2 and B3 height hold: strips from the recording and the new code, and a minute of beat amplitude. */
async function flapSheets(page: Page): Promise<void> {
  const before = join(ROOT, 'renders/b3/before/hold-b2.json')
  const world: FlightWorld = { heightAt: () => 0, floorAt: () => 0, sun: { x: 0, y: 0.8, z: 0.6 }, windDirection: { x: 1, z: 0 }, windSpeed: 3, time: 0, elevationOffset: 2000, half: 1e6 }
  const s = createEagleState(0, 1500, 0, 0)
  const animator = new EagleAnimator()
  animator.reset(s)
  const dt = 1 / 240
  const timeline: number[][] = []
  const frames: StripFrame[] = []
  let flapping = 0
  for (let t = 0; t < 60; t += dt) {
    stepEagle(s, NO_INPUT, world, dt)
    animator.update(s, dt, { turbulence: 0.2, look: null })
    if (s.flap > 0.2) flapping += dt
    if (Math.round(t * 240) % 24 === 0) timeline.push([t, s.flap, s.y - 1500])
    if (t >= 3 && frames.length < FRAMES && Math.round((t - 3) * 240) % 360 === 0) frames.push({ pose: clonePose(animator.pose), pitch: (s.climbAngle * 180) / Math.PI, roll: 0, label: `${(t - 3).toFixed(1)} s, flap ${s.flap.toFixed(2)}` })
  }
  const rows: Row[] = []
  let old: { timeline: number[][]; frames: StripFrame[]; flapShare: number } | null = null
  if (existsSync(before)) {
    old = JSON.parse(readFileSync(before, 'utf8')) as { timeline: number[][]; frames: StripFrame[]; flapShare: number }
    rows.push({ name: 'hold-b2', label: `Before (B2): holding height, flapping ${(old.flapShare * 100).toFixed(0)} % of the time`, frames: old.frames })
  }
  rows.push({ name: 'hold-b3', label: `After: holding height, flapping ${((flapping / 60) * 100).toFixed(0)} % of the time`, frames })
  await drawRows(page, rows, 'flaps-side', null)
  // A minute of beat amplitude, before above and after below.
  const w = 1600
  const h = 140
  const line = (data: number[][], y0: number, colour: string): string =>
    `<polyline fill="none" stroke="${colour}" stroke-width="2" points="${data.map(([t, a]) => `${((t! / 60) * w).toFixed(1)},${(y0 + h - a! * (h - 10)).toFixed(1)}`).join(' ')}"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h * 2 + 70}"><rect width="100%" height="100%" fill="#1b1d22"/>` +
    `<text x="10" y="22" fill="#e8e4da" font-family="DejaVu Sans" font-size="18">Wingbeat amplitude over 60 s holding height, before (B2) and after</text>` +
    (old ? line(old.timeline, 30, '#d98c5f') : '') + line(timeline, 40 + h, '#8fc7e8') + '</svg>'
  const svgPath = join(OUT, 'cells/flaps-timeline.svg')
  writeFileSync(svgPath, svg)
  run('convert', [svgPath, join(OUT, 'flaps-timeline.png')])
}

/** Screenshots every `every` seconds while `step` runs, into a montage named `name`; returns the readouts. */
async function capture(page: Page, name: string, count: number, every: number, label: (e: Record<string, number | string | boolean>, t: number) => string, each?: (i: number) => Promise<void>): Promise<Record<string, unknown>[]> {
  const cells = join(OUT, 'cells')
  mkdirSync(cells, { recursive: true })
  const files: string[] = []
  const labels: string[] = []
  const track: Record<string, unknown>[] = []
  const start = Date.now()
  for (let i = 0; i < count; i++) {
    await each?.(i)
    const t = (Date.now() - start) / 1000
    const file = join(cells, `${name}-${String(i).padStart(2, '0')}.png`)
    await page.screenshot({ path: file })
    const e = await page.evaluate(() => (window as unknown as Hooks).__bird.eagle())
    track.push({ t: Number(t.toFixed(2)), ...e })
    files.push(file)
    labels.push(label(e, t))
    const wait = (i + 1) * every * 1000 - (Date.now() - start)
    if (wait > 0) await page.waitForTimeout(wait)
  }
  montage(files, labels, join(OUT, `${name}.png`), 4, '640x360')
  for (const k of [Math.floor(count / 3), Math.floor((2 * count) / 3)]) copyFileSync(files[k]!, join(OUT, `${name}-${k}.png`))
  return track
}

const describe = (e: Record<string, number | string | boolean>, t: number): string =>
  `${t.toFixed(1)} s  ${e.mode}${e.takeoff ? ' ' + e.takeoff : ''}${e.idle ? ' ' + e.idle : ''}  ${Number(e.airspeed).toFixed(0)} m/s`


/** Flies the eagle in, waits for the landing cover, and returns the spots near (x, z). */
async function spotsAround(page: Page, x: number, y: number, z: number, heading: number, reach = 400): Promise<{ kind: string; x: number; y: number; z: number; approach: number; carrier: number }[]> {
  await page.evaluate(([px, py, pz, h]) => {
    const b = (window as unknown as Hooks).__bird
    b.fly(true, 'follow')
    b.place(px!, py!, pz!, h!)
    b.input({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: false })
  }, [x, y, z, heading])
  for (let k = 0; k < 40; k++) {
    await page.waitForTimeout(500)
    const ready = await page.evaluate(() => (window as unknown as Hooks).__bird.eagle().ready)
    if (ready && k > 6) break
  }
  return page.evaluate((r) => (window as unknown as Hooks).__bird.spots(r), reach)
}

/** Lands on `spot` from `distance` m out along its approach and `above` m up, and captures it; then stands, walks and takes off. */
async function landCapture(page: Page, name: string, spot: { kind: string; x: number; y: number; z: number; approach: number; carrier: number }, distance: number, above: number, report: Record<string, unknown>, after = true): Promise<void> {
  const heading = Number.isFinite(spot.approach) ? spot.approach : 0
  const sx = spot.x - Math.sin(heading) * distance
  const sz = spot.z - Math.cos(heading) * distance
  await page.evaluate(([px, py, pz, h]) => {
    const b = (window as unknown as Hooks).__bird
    b.place(px!, py!, pz!, h!)
    b.input(null)
    b.walk(null)
  }, [sx, spot.y + above, sz, heading])
  await page.waitForTimeout(600)
  const landed = await page.evaluate((s) => (window as unknown as Hooks).__bird.land(s), spot)
  report[`${name}-committed`] = landed
  if (!landed) return
  report[name] = await capture(page, name, 16, 0.5, describe)
  if (!after) return
  report[`${name}-idle`] = await capture(page, `${name}-idle`, 8, 0.6, describe, async (i) => {
    if (i === 0) await page.evaluate(() => (window as unknown as Hooks).__bird.idle('warble'))
    if (i === 3) await page.evaluate(() => (window as unknown as Hooks).__bird.call())
    if (i === 6) await page.evaluate(() => (window as unknown as Hooks).__bird.idle('mantle'))
  })
  report[`${name}-walk`] = await capture(page, `${name}-walk`, 8, 0.4, describe, async (i) => {
    if (i === 0) await page.evaluate(() => (window as unknown as Hooks).__bird.walk({ x: 0, z: 1, space: false }))
  })
  await page.evaluate(() => (window as unknown as Hooks).__bird.walk(null))
  await page.waitForTimeout(500)
  report[`${name}-takeoff`] = await capture(page, `${name}-takeoff`, 12, 0.3, describe, async (i) => {
    if (i === 0) await page.evaluate(() => (window as unknown as Hooks).__bird.takeOff())
  })
}

async function captures(page: Page, report: Record<string, unknown>): Promise<void> {
  const [px, py, pz] = await page.evaluate(() => {
    const s = (window as unknown as Hooks).__bird
    s.fly(true, 'follow')
    const e = s.eagle()
    return [Number(e.x), Number(e.y), Number(e.z)]
  })
  // A crag near the start, landed on from its open side.
  const around = await spotsAround(page, px, py + 60, pz, 0)
  report.spotsNearStart = around.reduce<Record<string, number>>((n, s) => ({ ...n, [s.kind]: (n[s.kind] ?? 0) + 1 }), {})
  const crag = around.find((s) => s.kind === 'crag') ?? around.find((s) => s.kind === 'ridge')
  if (crag) await landCapture(page, 'capture-crag', crag, 85, 16, report)
  // Open ground: flown low over the valley floor until open ground is offered, then landed on.
  await page.evaluate(([x, y, z]) => {
    const b = (window as unknown as Hooks).__bird
    b.place(x!, y!, z!, 0)
    b.input({ turn: 0, pitch: -0.1, flap: 0, brake: 0, dive: false })
  }, [px, py - 15, pz])
  let open = ''
  for (let k = 0; k < 30 && open !== 'ground' && open !== 'roof'; k++) {
    await page.waitForTimeout(200)
    open = String(await page.evaluate(() => (window as unknown as Hooks).__bird.eagle().offered))
  }
  report.groundOffered = open
  if (open === 'ground' || open === 'roof') {
    await page.evaluate(() => {
      const b = (window as unknown as Hooks).__bird
      b.input(null)
      b.land()
    })
    report['capture-ground'] = await capture(page, 'capture-ground', 14, 0.5, describe)
    report['capture-ground-walk'] = await capture(page, 'capture-ground-walk', 8, 0.4, describe, async (i) => {
      if (i === 0) await page.evaluate(() => (window as unknown as Hooks).__bird.walk({ x: 0, z: 1, space: false }))
    })
    await page.evaluate(() => (window as unknown as Hooks).__bird.walk(null))
    report['capture-ground-takeoff'] = await capture(page, 'capture-ground-takeoff', 12, 0.3, describe, async (i) => {
      if (i === 0) await page.evaluate(() => (window as unknown as Hooks).__bird.takeOff())
    })
  }
  // The nearest cable car pylon.
  const everywhere = await page.evaluate(() => (window as unknown as Hooks).__bird.spots(20000))
  const pylons = everywhere.filter((s) => s.kind === 'pylon')
  report.pylons = pylons.length
  if (pylons[0]) {
    await spotsAround(page, pylons[0].x, pylons[0].y + 40, pylons[0].z - 120, 0, 300)
    await landCapture(page, 'capture-pylon', { ...pylons[0], approach: NaN }, 80, 12, report, false)
  }
  // A train: flown in from its side so that the eagle's motion relative to the train points at a car, landed on when offered.
  // Review shots hold the trains still; this one needs them running.
  await page.evaluate(() => (window as unknown as Hooks).__trains.hold(false))
  const state = await page.evaluate(() => (window as unknown as Hooks).__trains.state())
  const t = state.trains.findIndex((tr) => tr.active && tr.speed > 4 && tr.speed < 14)
  if (t >= 0) {
    const a = await page.evaluate((k) => (window as unknown as Hooks).__trains.car(k, 1), t)
    await page.waitForTimeout(500)
    const b = await page.evaluate((k) => (window as unknown as Hooks).__trains.car(k, 1), t)
    if (a && b) {
      const vx = (b.x - a.x) / 0.5
      const vz = (b.z - a.z) / 0.5
      const speed = Math.hypot(vx, vz)
      // Meet the car 4 s on, flying at it square to the track at 13.5 m/s.
      const ahead = 4
      const mx = b.x + vx * ahead
      const mz = b.z + vz * ahead
      const sideX = -vz / Math.max(speed, 1e-3)
      const sideZ = vx / Math.max(speed, 1e-3)
      const sx = mx + sideX * 13.5 * ahead
      const sz = mz + sideZ * 13.5 * ahead
      await page.evaluate(([x, y, z, h]) => {
        const bird = (window as unknown as Hooks).__bird
        bird.place(x!, y!, z!, h!)
        bird.input(null)
      }, [sx, b.y + 14, sz, Math.atan2(-sideX, -sideZ)])
      let offered = ''
      for (let k = 0; k < 12 && offered !== 'train'; k++) {
        await page.waitForTimeout(150)
        offered = String(await page.evaluate(() => (window as unknown as Hooks).__bird.eagle().offered))
      }
      report.trainSpeed = speed
      report.trainOffered = offered
      if (offered === 'train') {
        await page.evaluate(() => (window as unknown as Hooks).__bird.land())
        report['capture-train'] = await capture(page, 'capture-train', 16, 0.4, describe)
        report['capture-train-ride'] = await capture(page, 'capture-train-ride', 8, 0.6, describe)
        report['capture-train-takeoff'] = await capture(page, 'capture-train-takeoff', 10, 0.3, describe, async (i) => {
          if (i === 0) await page.evaluate(() => (window as unknown as Hooks).__bird.takeOff())
        })
      }
    }
  } else report['capture-train'] = 'no moving train found'
  await page.evaluate(() => (window as unknown as Hooks).__bird.fly(false))
}

/** A glide with its wingtip ribbons, then a stoop from high up with its wind, then the pull-out. */
async function dive(page: Page, report: Record<string, unknown>): Promise<void> {
  const [x, y, z] = await page.evaluate(() => {
    const b = (window as unknown as Hooks).__bird
    b.fly(true, 'follow')
    const e = b.eagle()
    return [Number(e.x), Number(e.y), Number(e.z)]
  })
  await page.evaluate(([px, py, pz]) => {
    const b = (window as unknown as Hooks).__bird
    b.place(px!, py!, pz!, 0.6)
    b.input({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: false })
  }, [x, y + 450, z])
  await page.waitForTimeout(1500)
  // A glide and a gentle turn first: the wingtip ribbons stream behind, then fade in a burst of wingbeats.
  report.glide = await capture(page, 'capture-glide', 12, 0.5, (e, t) => `${t.toFixed(1)} s  flap ${Number(e.flap).toFixed(2)}  ${Number(e.airspeed).toFixed(0)} m/s`, async (i) => {
    if (i === 3) await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0.8, pitch: -0.1, flap: 0, brake: 0, dive: false }))
    if (i === 8) await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0, pitch: 0, flap: 1, brake: 0, dive: false }))
  })
  await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: false }))
  await page.waitForTimeout(800)
  report.dive = await capture(page, 'capture-dive', 20, 0.5, (e, t) => `${t.toFixed(1)} s  dive ${Number(e.dive).toFixed(2)}  ${Number(e.airspeed).toFixed(0)} m/s`, async (i) => {
    if (i === 0) await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0, pitch: -0.3, flap: 0, brake: 0, dive: true }))
    if (i === 14) await page.evaluate(() => (window as unknown as Hooks).__bird.input({ turn: 0.3, pitch: 0.4, flap: 0, brake: 0, dive: false }))
  })
  await page.evaluate(() => {
    const b = (window as unknown as Hooks).__bird
    b.input(null)
    b.fly(false)
  })
}


mkdirSync(OUT, { recursive: true })
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, flags.get('built') === 'true')
const browser = await chromium.launch({ args: [...webgpuArgs(), '--disable-lcd-text', '--force-color-profile=srgb', '--hide-scrollbars'] })
const report: Record<string, unknown> = { tier }
const errors: string[] = []
try {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  if (['strips', 'flaps', 'landing', 'ground', 'walk', 'gait', 'takeoff', 'feathers', 'flutter'].some((k) => only.has(k))) {
    await open(page, origin, VIEW_POSE, errors)
    if (only.has('strips')) await strips(page)
    if (only.has('flaps')) await flapSheets(page)
    if (only.has('landing')) await landingSheets(page)
    if (only.has('ground')) await groundSheets(page)
    if (only.has('walk')) await walkSheets(page)
    if (only.has('gait')) await gaitSheets(page)
    if (only.has('takeoff')) await takeoffSheets(page)
    if (only.has('feathers')) await featherSheets(page)
    if (only.has('flutter')) await flutterSheets(page)
  }
  if (only.has('captures')) {
    await open(page, origin, FLIGHT_POSE, errors)
    await captures(page, report)
  }
  if (only.has('dive')) {
    await open(page, origin, FLIGHT_POSE, errors)
    await dive(page, report)
  }
  if (only.has('flight') || only.has('cost')) {
    await open(page, origin, FLIGHT_POSE, errors)
    if (only.has('flight')) {
      await flight(page, 'follow', report)
      await open(page, origin, FLIGHT_POSE, errors)
      await flight(page, 'back', report)
    }
    if (only.has('cost')) {
      await open(page, origin, FLIGHT_POSE, errors)
      await cost(page, report)
    }
  }
  const stats = await page.evaluate(() => (window as unknown as Hooks).__sceneStats?.() ?? {})
  report.gpuErrors = stats.gpuErrors ?? 'not reported'
  report.consoleErrors = errors
  await context.close()
} finally {
  await browser.close()
  stopServer(server)
}
writeFileSync(join(OUT, 'review.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify({ cost: report.cost, gpuErrors: report.gpuErrors, consoleErrors: errors }, null, 2))
if (iteration) {
  const keep = join(OUT, 'iterations')
  mkdirSync(keep, { recursive: true })
  for (const name of ['flaps-side.png', 'flaps-timeline.png', 'landing-side-vs-frames.png', 'ground-side-vs-frames.png', 'takeoff-side-vs-frames.png', 'capture-crag.png', 'capture-ground.png', 'capture-pylon.png', 'capture-train.png', 'capture-dive.png']) {
    if (existsSync(join(OUT, name))) copyFileSync(join(OUT, name), join(keep, `${iteration}-${name}`))
  }
}
