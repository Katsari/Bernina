/**
 * Slice review captures: the three paintover views on High and Ultra at
 * 1920 by 1080, the slice views (Alp Grüm, Lagh da Palü, the Palü glacier),
 * and one view per place along the line at noon and golden hour on High.
 *
 *   npm run slice-review -- --label=before [--sets=paintover,slice,line] [--tiers=high,ultra] [--only=palu-vista,station]
 *
 * Output: `renders/phase7/<label>/<name>.png` and `frames.json` with the GPU
 * time of each shot. `npm run sheet` or `--sheet` then builds the side by side
 * sheets in `renders/phase7/`.
 */
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { webgpuArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'
import { toWorld } from '../app/engine/geo'
import { loadWorldData } from '../app/engine/world-data'
import { flightPreset, flightStart } from '../app/engine/flight/presets'
import { hourToDial } from '../app/engine/weather/clock'
import { lightOfHour, newHourLight } from '../app/engine/lighting/hour-light'
import { ATLAS_METRES, DepthAtlas } from '../app/engine/water/depth-atlas'
import { atlasOptions, lakeSurfaces } from '../app/engine/water/lakes'
import { Vector3 } from 'three'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const label = flags.get('label') ?? 'run'
const outDir = resolve(ROOT, 'renders/phase7', label)
mkdirSync(outDir, { recursive: true })
const sets = (flags.get('sets') ?? 'paintover,slice,line').split(',')
const tiers = (flags.get('tiers') ?? 'high,ultra').split(',') as Tier[]
const only = flags.get('only')?.split(',')
const SETTLE_MS = 60_000
const RESOLVE_MS = 2000
const GOLDEN = 20
const NOON = 13.4
const NIGHT = 22.9

type Tier = 'high' | 'ultra'

const data = await loadWorldData(async (file) => {
  const buffer = readFileSync(resolve(ROOT, `public${file}`))
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}, { x: 0, z: 0 })
const groundAt = (x: number, z: number) => data.field.sampleHeight(x, z)

interface Pose { x: number; z: number; above: number; heading: number; pitch: number }

/** Heading as the flyer reads it: forward is (-sin h, -cos h) in world XZ. */
function headingToward(dx: number, dz: number): number {
  return Math.atan2(-dx, -dz)
}

function poseLooking(lat: number, lon: number, above: number, lookLat: number, lookLon: number, pitch: number): Pose {
  const eye = toWorld(lat, lon)
  const at = toWorld(lookLat, lookLon)
  return { x: eye.x, z: eye.z, above, heading: headingToward(at.x - eye.x, at.z - eye.z), pitch }
}

/** Like `?pose=`: the eye over (lat, lon), looking at the ground at (lookLat, lookLon). */
function poseAtGround(lat: number, lon: number, above: number, lookLat: number, lookLon: number, tilt = 0): Pose {
  const eye = toWorld(lat, lon)
  const at = toWorld(lookLat, lookLon)
  const drop = groundAt(eye.x, eye.z) + above - groundAt(at.x, at.z)
  const pose = poseLooking(lat, lon, above, lookLat, lookLon, 0)
  return { ...pose, pitch: -Math.atan2(drop, Math.hypot(at.x - eye.x, at.z - eye.z)) - tilt }
}

function presetPose(key: string): Pose {
  const start = flightStart(flightPreset(key), groundAt)
  return { x: start.x, z: start.z, above: start.y - groundAt(start.x, start.z), heading: start.heading, pitch: start.pitch }
}

/** A view of a station from 420 m out on its lower side and 160 m up, looking at the station. */
function stationPose(name: string): Pose {
  const station = data.line.stations.find((s) => s.name.startsWith(name))
  if (!station) throw new Error(`no station ${name}: ${data.line.stations.map((s) => s.name).join(', ')}`)
  const p = data.line.pointAtChainage(station.chainage, new Vector3())
  const t = data.line.tangentAtChainage(station.chainage, new Vector3())
  const left = { x: t.z, z: -t.x }
  const out = 420
  const side = groundAt(p.x + left.x * out, p.z + left.z * out) < groundAt(p.x - left.x * out, p.z - left.z * out) ? 1 : -1
  // Off the perpendicular by a third, so the line runs into the frame instead of across it.
  const x = p.x + (left.x * side + t.x * 0.35) * out
  const z = p.z + (left.z * side + t.z * 0.35) * out
  const above = 160
  const drop = groundAt(x, z) + above - p.y
  return { x, z, above, heading: headingToward(p.x - x, p.z - z), pitch: -Math.atan2(drop, out) }
}

interface Shot {
  name: string
  hour: number
  /** Clear when left out. */
  weather?: string
  tiers: Tier[]
  width: number
  height: number
  place: (page: Page) => Promise<void>
}

async function teleport(page: Page, pose: Pose): Promise<void> {
  await page.evaluate((p) => {
    const w = window as unknown as BerninaWindow
    w.__cameras.set('fly')
    w.__flyer.teleport(p.x, -1000, p.z, p.heading, p.pitch)
    const ground = w.__flyer.state().ground ?? 0
    w.__flyer.teleport(p.x, ground + p.above, p.z, p.heading, p.pitch)
    w.__flyer.hold()
  }, pose)
}

// The open track on the slope above Lagh da Palü, north of Alp Grüm.
const NIGHT_CHAINAGE = 26742
const nightAt = data.line.pointAtChainage(NIGHT_CHAINAGE, new Vector3())

/** True for a Bernina Express: three Allegra cars and four panorama coaches. */
const EXPRESS_CARS = 7

/** Rides the first panorama coach of a Bernina Express on the slope above Lagh da Palü, looking ahead out of the left window. */
async function placeNight(page: Page): Promise<void> {
  await page.evaluate(({ at, cars }) => {
    const w = window as unknown as BerninaWindow
    let unit = -1
    for (let t = 0; t < 24 * 3600 && unit < 0; t += 5) {
      w.__trains.setTime(t)
      w.__trains.state().trains.forEach((train, i) => {
        const car = train.active ? w.__trains.car(i, 3) : null
        if (unit < 0 && car && w.__trains.car(i, cars - 1) && Math.hypot(car.x - at.x, car.z - at.z) < 50) unit = i
      })
    }
    w.__trains.hold(true)
    w.__cameras.seat(3, unit)
  }, { at: { x: nightAt.x, z: nightAt.z }, cars: EXPRESS_CARS })
  // Paintover 2's layout: the window band on the left, the seats and ceiling lights on the right.
  await page.evaluate(() => (window as unknown as BerninaWindow).__cameras.look('ahead-left'))
}

/** On the meadow 15 m from a train standing at Pontresina, looking along its panorama cars. */
async function placeStation(page: Page): Promise<void> {
  await page.evaluate((side) => {
    const w = window as unknown as BerninaWindow
    let found = -1
    let unit = 0
    for (let t = 6 * 3600; t < 20 * 3600 && found < 0; t += 30) {
      w.__trains.setTime(t)
      const trains = w.__trains.state().trains
      trains.forEach((train, i) => {
        if (found < 0 && train.active && train.stoppedAt.startsWith('Pontresina') && w.__trains.car(i, 6)) {
          found = t
          unit = i
        }
      })
    }
    w.__trains.setTime(found + 20)
    w.__trains.hold(true)
    const a = w.__trains.car(unit, 4)!
    const b = w.__trains.car(unit, 5)!
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1
    const along = { x: (b.x - a.x) / len, z: (b.z - a.z) / len }
    const normal = { x: along.z * side, z: -along.x * side }
    const x = a.x + normal.x * 15 - along.x * 14
    const z = a.z + normal.z * 15 - along.z * 14
    const lookX = a.x + along.x * 22
    const lookZ = a.z + along.z * 22
    w.__cameras.set('fly')
    w.__flyer.teleport(x, -1000, z, Math.atan2(-(lookX - x), -(lookZ - z)), -0.04)
    const ground = w.__flyer.state().ground ?? 0
    w.__flyer.teleport(x, ground + 1.7, z, Math.atan2(-(lookX - x), -(lookZ - z)), -0.04)
    w.__flyer.hold()
  }, Number(flags.get('side') ?? '1'))
}

const BIG = { width: 1920, height: 1080 }
const SMALL = { width: 960, height: 540 }
const shots: Shot[] = []
if (sets.includes('paintover')) {
  shots.push(
    { name: 'palu-vista', hour: GOLDEN, tiers, ...BIG, place: (page) => teleport(page, poseAtGround(46.3712, 10.0352, 380, 46.3790, 10.0080, 0.08)) },
    { name: 'night-panorama', hour: NIGHT, tiers, ...BIG, place: placeNight },
    { name: 'station', hour: NOON, tiers, ...BIG, place: placeStation },
  )
}
if (sets.includes('slice')) {
  shots.push(
    { name: 'slice-alpgrum', hour: NOON, tiers, ...SMALL, place: (page) => teleport(page, presetPose('alpgrum')) },
    { name: 'slice-laghdapalu', hour: NOON, tiers, ...SMALL, place: (page) => teleport(page, poseLooking(46.3712, 10.0300, 45, 46.3760, 10.0190, -0.12)) },
    { name: 'slice-laghdapalu-night', hour: NIGHT, tiers, ...SMALL, place: (page) => teleport(page, poseLooking(46.3712, 10.0300, 45, 46.3760, 10.0190, -0.12)) },
    { name: 'slice-paluglacier', hour: NOON, tiers, ...SMALL, place: (page) => teleport(page, poseLooking(46.3790, 10.0160, 260, 46.3880, 9.9960, -0.05)) },
  )
}
if (sets.includes('ropes')) {
  // 150 m beside the first Diavolezza pylon, looking up the ropes to the third, the clouds behind them.
  const eye = { x: -1722, z: -8782 }
  shots.push({ name: 'ropes', hour: NOON, tiers, ...SMALL, place: (page) => teleport(page, { ...eye, above: 2, heading: headingToward(-2503 - eye.x, -7316 - eye.z), pitch: 0.3 }) })
}
if (sets.includes('night')) {
  // Full night, the right end of the time slider: the Alp Grüm slope, the loop and the ridges past Cavaglia.
  for (const weather of ['clear', 'overcast', 'rain']) {
    shots.push({ name: `night-${weather}`, hour: 22.25, weather, tiers: ['high'], ...SMALL, place: (page) => teleport(page, presetPose('alpgrum')) })
  }
}
if (sets.includes('rays')) {
  // Toward the sun or moon, so the god rays are on screen: over Ospizio Bernina, and 3 m under Lago Bianco's deepest open water.
  const toward = (hour: number) => {
    const light = lightOfHour(hour, newHourLight())
    return headingToward(light.key.x, light.key.z)
  }
  const ospizio = presetPose('lagobianco')
  const atlas = new DepthAtlas(data.lakes.metres('coords'), data.lakes.raw.offsets as Int32Array, lakeSurfaces(data.lakes), atlasOptions(data.lakes))
  atlas.fillDepth(data.field)
  /** 3 m under a lake's open water farthest from its shore. */
  const underLake = (name: string) => {
    const rect = atlas.rects[atlas.rectOf(data.lakes.header.names.indexOf(name))]!
    let deep = { i: 0, j: 0, d: -Infinity }
    for (let j = 1; j < rect.h - 1; j++) for (let i = 1; i < rect.w - 1; i++) {
      const d = atlas.shore[(rect.v + j) * atlas.width + rect.u + i]!
      if (d > deep.d) deep = { i, j, d }
    }
    return { x: rect.x0 + deep.i * ATLAS_METRES, y: rect.surface - 3, z: rect.z0 + deep.j * ATLAS_METRES }
  }
  const atDepth = (lake: string, hour: number) => async (page: Page) => {
    await page.evaluate((p) => {
      const w = window as unknown as BerninaWindow
      w.__cameras.set('fly')
      w.__flyer.teleport(p.x, p.y, p.z, p.heading, 0.6)
      w.__flyer.hold()
    }, { ...underLake(lake), heading: toward(hour) })
  }
  for (const [time, hour, weather] of [['golden', GOLDEN, 'clear'], ['noon', NOON, 'clear'], ['night', 22.25, 'rain']] as const) {
    shots.push({ name: `rays-sky-${time}-${weather}`, hour, weather, tiers: ['high'], ...SMALL, place: (page) => teleport(page, { ...ospizio, above: 40, heading: toward(hour), pitch: 0.12 }) })
  }
  for (const [lake, key] of [['Lago Bianco', 'bianco'], ['Lagh da Palü', 'palu']] as const) {
    shots.push({ name: `rays-underwater-${key}-noon`, hour: NOON, tiers: ['high'], ...SMALL, place: atDepth(lake, NOON) })
    shots.push({ name: `rays-underwater-${key}-golden`, hour: GOLDEN, tiers: ['high'], ...SMALL, place: atDepth(lake, GOLDEN) })
  }
}
if (sets.includes('horizon')) {
  // High over Diavolezza, looking down the length of the map, where the far terrain ring meets the horizon.
  for (const [name, lookX, lookZ] of [['north', -12834, -15439], ['south', 13254, 15592]] as const) {
    const eye = { x: -3036, z: -6049 }
    shots.push({ name: `horizon-${name}`, hour: NOON, tiers: ['high'], ...SMALL, place: (page) => teleport(page, { ...eye, above: 600, heading: headingToward(lookX - eye.x, lookZ - eye.z), pitch: -0.04 }) })
  }
}
if (sets.includes('line')) {
  const line: [string, () => Pose][] = [
    ['stmoritz', () => stationPose('St. Moritz')],
    ['pontresina', () => stationPose('Pontresina')],
    ['morteratsch', () => presetPose('morteratsch')],
    ['ospizio', () => presetPose('lagobianco')],
    ['alpgrum', () => presetPose('alpgrum')],
    ['poschiavo', () => presetPose('poschiavo')],
    ['brusio', () => presetPose('brusio')],
    ['tirano', () => stationPose('Tirano')],
  ]
  for (const [name, pose] of line) {
    for (const [time, hour] of [['noon', NOON], ['golden', GOLDEN]] as const) {
      const p = pose()
      shots.push({ name: `line-${name}-${time}`, hour, tiers: ['high'], ...SMALL, place: (page) => teleport(page, p) })
    }
  }
}

interface BerninaWindow {
  __sceneReady?: boolean
  __engine: { mask(name: string, masked: boolean): number; unsettled(): string[]; measure(frames: number): Promise<{ passes: Record<string, number>; frameMs: number; meanFrameMs: number }> }
  __flyer: { teleport(x: number, y: number, z: number, heading: number, pitch?: number): void; hold(): void; state(): Record<string, number> }
  __weather: { set(weather: string): void; time(dayTime: number): void }
  __trains: {
    setTime(seconds: number): void
    hold(on: boolean): void
    state(): { trains: { direction: number; stoppedAt: string; active: boolean; x: number; z: number }[] }
    car(train: number, car: number): { x: number; y: number; z: number } | null
  }
  __cameras: { set(name: string): void; seat(car: number, unit?: number): void; look(direction: string): void; probe(): { variant?: string } }
}

async function run(): Promise<void> {
  const port = Number(process.env.SHOTS_PORT ?? 0) || (await findFreePort())
  const origin = `http://127.0.0.1:${port}`
  let server: ChildProcess | null = null
  if (!(await isServingBernina(origin))) server = await startServer(port, origin, true)
  process.once('exit', () => stopServer(server))
  const file = resolve(outDir, 'frames.json')
  const report: Record<string, unknown> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars'] })
  try {
    for (const tier of tiers) {
      const todo = shots.filter((s) => s.tiers.includes(tier) && (!only || only.includes(s.name)))
      if (todo.length === 0) continue
      const groups = new Map<string, Shot[]>()
      for (const shot of todo) {
        const key = `${shot.width}x${shot.height},${shot.weather ?? 'clear'}`
        groups.set(key, [...(groups.get(key) ?? []), shot])
      }
      for (const group of groups.values()) {
        const size = { width: group[0]!.width, height: group[0]!.height }
        const weather = group[0]!.weather ?? 'clear'
        const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1 })
        context.setDefaultTimeout(180_000)
        const page = await context.newPage()
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(e.message))
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
        await page.goto(`${origin}/?tier=${tier}&shot=1&preset=alpgrum&weather=${weather}${flags.has('query') ? `&${flags.get('query')}` : ''}`)
        await page.waitForFunction(() => (window as unknown as BerninaWindow).__sceneReady === true)
        await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas.stage__canvas { visibility: visible !important; }' })
        for (const shot of group) {
          await page.evaluate((dial) => (window as unknown as BerninaWindow).__weather.time(dial), hourToDial(shot.hour))
          await shot.place(page)
          // `--mask=a,b` hides those meshes by name, to find what draws a fault.
          for (const name of flags.get('mask')?.split(',') ?? []) {
            const hidden = await page.evaluate((n) => (window as unknown as BerninaWindow).__engine.mask(n, true), name)
            console.log(`masked ${name}: ${hidden} meshes`)
          }
          await page.waitForTimeout(500)
          const settled = await page.waitForFunction(() => (window as unknown as BerninaWindow).__engine.unsettled().length === 0, null, { timeout: SETTLE_MS, polling: 500 }).then(() => true, () => false)
          await page.waitForTimeout(RESOLVE_MS)
          const name = `${shot.name}-${tier}`
          await page.screenshot({ path: resolve(outDir, `${name}.png`) })
          const measured = await page.evaluate(() => (window as unknown as BerninaWindow).__engine.measure(30))
          report[name] = { settled, frameMs: measured.frameMs, meanFrameMs: measured.meanFrameMs }
          const waiting = settled ? '' : ` (waiting on ${await page.evaluate(() => (window as unknown as BerninaWindow).__engine.unsettled().join(', '))})`
          console.log(name, settled ? 'settled' : 'NOT settled', `GPU ${measured.frameMs.toFixed(1)} ms${waiting}`)
        }
        if (errors.length > 0) console.log('page errors:', errors.slice(0, 5))
        await context.close()
      }
    }
  } finally {
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`)
    await browser.close()
    stopServer(server)
  }
}

await run()
