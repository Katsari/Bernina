/**
 * The look-dev capture: the colour script's 8 time keys by 4 views (the
 * vista over Lago Bianco from Ospizio Bernina, the valley floor at Cavaglia,
 * a train close-up and the opening view above Cadera; `--views=bianco`
 * adds the angle of the Lago Bianco reference photo, which the sheet then shows
 * beside the vista), clear weather, High tier, 1920 by 1080 on the
 * machine's GPU, with the HUD hidden. Writes one PNG per shot, the GPU ms
 * per pass of each shot, and one labelled contact sheet with a row per key.
 *
 *   npm run look-dev -- --label=before [--built] [--keys=noon,golden] [--views=vista] [--weather=fog] [--no-main]
 *
 * Output: `artifacts/look-dev/<label>/`, with `sheet.png` and `passes.json`.
 * `--sheet-only` rebuilds the sheet of all keys and views from the PNGs there,
 * after a run that captured only some of them.
 * `--built` serves `.output/public` instead of the dev server.
 *
 * Beside each WebGPU view the sheet shows a baseline capture at the same view
 * and hour. The baseline build is
 * the `.output/public` of the worktree that has `main` checked out, driven
 * through its own `__setShot` hook; its shots are kept per main commit in
 * `artifacts/look-dev/main-<commit>/` and taken again only when missing.
 * `--no-main` leaves the column out.
 */
import type { ChildProcess } from 'node:child_process'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { webgpuArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'
import { fromWorld, toWorld } from '../app/engine/geo'
import { loadWorldData } from '../app/engine/world-data'
import { TrainFleet } from '../app/engine/train/fleet'
import { FootprintIndex } from '../app/engine/foliage/footprints'
import { BOULDERS, createSite, generateCell, TREES } from '../app/engine/foliage/placement'
import { WHALEBACKS } from '../app/engine/foliage/shore'
import { flightPreset, flightStart } from '../app/engine/flight/presets'
import { hourToDial } from '../app/engine/weather/clock'
import { COLOR_KEYS } from '../app/engine/lighting/color-script'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const label = flags.get('label') ?? 'run'
/** `--weather=fog` and the rest: the weather of every shot; clear by default. */
const weather = flags.get('weather') ?? 'clear'
const outDir = resolve(ROOT, 'artifacts/look-dev', label)
mkdirSync(outDir, { recursive: true })
/** Frames the temporal resolve needs to settle after a jump, and the frames measured for GPU time. */
const RESOLVE_MS = 1500
const MEASURE_FRAMES = 60
const SETTLE_MS = 90_000
const WIDTH = 1920
const HEIGHT = 1080

interface Pose {
  x: number
  z: number
  /** Metres above the ground under the eye. */
  above: number
  heading: number
  pitch: number
}

/** Heading as the flyer reads it: forward is (-sin h, -cos h) in world XZ. */
function headingToward(dx: number, dz: number): number {
  return Math.atan2(-dx, -dz)
}

function poseLooking(lat: number, lon: number, above: number, lookLat: number, lookLon: number, pitch: number): Pose {
  const eye = toWorld(lat, lon)
  const at = toWorld(lookLat, lookLon)
  return { x: eye.x, z: eye.z, above, heading: headingToward(at.x - eye.x, at.z - eye.z), pitch }
}

const VIEWS: Record<Exclude<ViewName, 'train' | 'meadow' | 'forest' | 'boulders'>, Pose> & Partial<Record<ViewName, Pose>> = {
  // Above Ospizio Bernina station, looking south down Lago Bianco to the dam and Val Poschiavo beyond.
  vista: poseLooking(46.4178, 10.0169, 240, 46.39884, 10.02419, -0.18),
  // On the open plain north-east of Cavaglia (world metres, the one clearing of the forest mask there), looking up at Alp Grüm.
  valley: { x: 2991, z: -680, above: 12, heading: headingToward(2272 - 2991, -1968 + 680), pitch: 0.1 },
  cadera: { x: 0, z: 0, above: 0, heading: 0, pitch: 0 },
  // East slope 250 m back from Lago Bianco looking toward Piz Cambrena (matches reference vista angle).
  bianco: { x: 1720, z: -5586, above: 150, heading: headingToward(-1208 - 1720, -3561 + 5586), pitch: -0.2 },
  // On Lago Bianco's east shore, 3 m up, the same way across the water: the stony bank and the turf behind it up close.
  shore: { x: 1540, z: -5462, above: 3, heading: headingToward(-1208 - 1720, -3561 + 5586), pitch: -0.12 },
  // Below the west face of Piz Lagalb, about 750 m out, looking up at its bare rock, ledges and gullies.
  rockface: poseLooking(46.4245, 10.0205, 60, 46.4287, 10.0283, 0.1),
}
type ViewName = 'vista' | 'valley' | 'train' | 'cadera' | 'bianco' | 'shore' | 'rockface' | 'meadow' | 'forest' | 'boulders'
/** The views every sheet shows; `bianco`, `shore`, `rockface` and the vegetation close-ups are taken only when `--views` names them. */
const VIEW_NAMES: ViewName[] = ['vista', 'valley', 'train', 'cadera']
const ALL_VIEWS: ViewName[] = [...VIEW_NAMES, 'bianco', 'shore', 'rockface', 'meadow', 'forest', 'boulders']
/** Reference photos of Lago Bianco at midday, shown beside the vista in these rows. */
const PHOTOS: Partial<Record<string, string>> = {
  noon: 'assets/reference/look/lago-bianco/lago-bianco-vista.png',
  afternoon: 'assets/reference/look/lago-bianco/lago-bianco-train.png',
}

// The train close-up: the first unit on the open slope above Cadera, where the Cadera start places it.
const data = await loadWorldData(async (file) => {
  const buffer = readFileSync(resolve(ROOT, `public${file}`))
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}, { x: 0, z: 0 })
{
  // The game's opening view above Cadera, looking down Val Poschiavo to its valley fog and lake, the train on the slope below.
  const start = flightStart(flightPreset('cadera'), (x, z) => data.field.sampleHeight(x, z))
  VIEWS.cadera = { x: start.x, z: start.z, above: start.y - data.field.sampleHeight(start.x, start.z), heading: start.heading, pitch: start.pitch }
}
/** The point of the line nearest (x, z), world metres. */
function nearestOnLine(x: number, z: number): { x: number; z: number } {
  const { points, chainages } = data.line
  let best = { x: 0, z: 0, d: Infinity }
  for (let i = 0; i < chainages.length; i++) {
    const d = Math.hypot(points[i * 3]! - x, points[i * 3 + 2]! - z)
    if (d < best.d) best = { x: points[i * 3]!, z: points[i * 3 + 2]!, d }
  }
  return best
}

/** The middle of the densest field of boulders and whalebacks within 400 m of the line, with no tree within 30 m of it. */
function rockField(): { x: number; z: number } {
  const footprints = new FootprintIndex(data.buildings, data.field.size * data.field.metresPerPixel)
  const site = createSite(data.field, data.forest, data.glacier, data.lakes, data.line, (x, z) => footprints.covers(x, z), data.rivers, data.atlas)
  const { points, chainages } = data.line
  const half = data.field.half
  let best = { x: 0, z: 0, count: -1 }
  const seen = new Set<string>()
  for (let i = 0; i < chainages.length; i += 30) {
    for (const spec of [BOULDERS, WHALEBACKS]) {
      const cx0 = Math.floor((points[i * 3]! + half) / spec.cellSize)
      const cz0 = Math.floor((points[i * 3 + 2]! + half) / spec.cellSize)
      for (let cz = cz0 - 2; cz <= cz0 + 2; cz++) for (let cx = cx0 - 2; cx <= cx0 + 2; cx++) {
        const k = `${spec.name},${cx},${cz}`
        if (seen.has(k)) continue
        seen.add(k)
        const cell = generateCell(spec, site, cx, cz, 1)
        if (cell.count <= best.count) continue
        let x = 0
        let z = 0
        for (let j = 0; j < cell.count; j++) {
          x += cell.instances[j * 4]! / cell.count
          z += cell.instances[j * 4 + 2]! / cell.count
        }
        const tree = generateCell(TREES, site, Math.floor((x + half) / TREES.cellSize), Math.floor((z + half) / TREES.cellSize), 1)
        let clear = true
        for (let j = 0; j < tree.count && clear; j++) clear = Math.hypot(tree.instances[j * 4]! - x, tree.instances[j * 4 + 2]! - z) > 30
        if (clear) best = { x, z, count: cell.count }
      }
    }
  }
  console.log(`rock field: ${best.count} rocks round ${best.x.toFixed(0)}, ${best.z.toFixed(0)}`)
  return best
}

/**
 * The vegetation close-ups, found with the game's placement (world metres):
 * the thickest hay meadow by the line below Bernina Suot, looking across it
 * to the track; the densest forest beside the line above Pontresina, from
 * the track bed into its edge; the densest open rock field by the line,
 * from its track side.
 */
const CLOSE_UPS = {
  meadow: { at: { x: -2941, z: -9757 }, back: 12, above: 1.6, pitch: -0.06, toTrack: true },
  forest: { at: { x: -9271, z: -15855 }, back: 0, above: 5, pitch: 0.02, toTrack: false },
  boulders: { at: rockField(), back: 16, above: 3, pitch: -0.18, toTrack: false },
}
/** Where each close-up's eye stands and what it looks at, world metres. */
const closeUpEyes: Partial<Record<ViewName, { x: number; z: number; lookX: number; lookZ: number; above: number }>> = {}
for (const [name, view] of Object.entries(CLOSE_UPS) as [ViewName, (typeof CLOSE_UPS)['meadow']][]) {
  const track = nearestOnLine(view.at.x, view.at.z)
  const away = Math.hypot(view.at.x - track.x, view.at.z - track.z) || 1
  const ux = (view.at.x - track.x) / away
  const uz = (view.at.z - track.z) / away
  // The meadow eye stands in the meadow, past its middle, and looks back to the track; the others stand toward the track and look away from it.
  const eye = view.toTrack ? { x: view.at.x + ux * view.back, z: view.at.z + uz * view.back } : view.back === 0 ? track : { x: view.at.x - ux * view.back, z: view.at.z - uz * view.back }
  const look = view.toTrack ? track : view.at
  closeUpEyes[name] = { x: eye.x, z: eye.z, lookX: look.x, lookZ: look.z, above: view.above }
  VIEWS[name] = { x: eye.x, z: eye.z, above: view.above, heading: headingToward(look.x - eye.x, look.z - eye.z), pitch: view.pitch }
}

const TRAIN_ARC = 38_500
const trainTime = TrainFleet.timeOnArc(data.line, TRAIN_ARC, -1)
const trainSide = (() => {
  const { chainages, points } = data.line
  let i = 0
  while (i < chainages.length - 2 && chainages[i]! < TRAIN_ARC) i++
  const a = Math.max(0, i - 4)
  const b = Math.min(chainages.length - 1, i + 4)
  const dx = points[b * 3]! - points[a * 3]!
  const dz = points[b * 3 + 2]! - points[a * 3 + 2]!
  const length = Math.hypot(dx, dz) || 1
  // The side toward the valley, so the train stands against the slope with the valley behind the eye.
  return { x: dz / length, z: -dx / length }
})()
/** Metres from the car's middle to the eye, sideways and up. */
const TRAIN_OFFSET = 24
const TRAIN_RISE = 5

const keyNames = flags.get('keys')?.split(',')
const keys = COLOR_KEYS.filter((key) => !keyNames || keyNames.includes(key.name))
const viewNames = flags.get('views')?.split(',')
const views = viewNames ? ALL_VIEWS.filter((view) => viewNames.includes(view)) : VIEW_NAMES

async function place(page: Page, view: ViewName): Promise<void> {
  if (view === 'train') {
    await page.evaluate(({ time, side, offset, rise }) => {
      const w = window as unknown as BerninaWindow
      w.__trains.setTime(time)
      w.__trains.hold(true)
      const car = w.__trains.state().trains[0]!
      const x = car.x + side.x * offset
      const z = car.z + side.z * offset
      w.__flyer.teleport(x, car.y + rise, z, Math.atan2(-(car.x - x), -(car.z - z)), -0.12)
      w.__flyer.hold()
    }, { time: trainTime, side: trainSide, offset: TRAIN_OFFSET, rise: TRAIN_RISE })
    return
  }
  const pose = VIEWS[view]!
  if (view === 'cadera') {
    await page.evaluate((time) => {
      const w = window as unknown as BerninaWindow
      w.__trains.setTime(time)
      w.__trains.hold(true)
    }, trainTime)
  }
  await page.evaluate((p) => {
    const w = window as unknown as BerninaWindow
    // Teleport raises the eye to the floor, which gives the ground height to stand above.
    w.__flyer.teleport(p.x, -1000, p.z, p.heading, p.pitch)
    const ground = w.__flyer.state().ground ?? 0
    w.__flyer.teleport(p.x, ground + p.above, p.z, p.heading, p.pitch)
    w.__flyer.hold()
  }, pose)
}

interface BerninaWindow {
  __sceneReady?: boolean
  __sceneStats(): Record<string, number | string>
  __engine: { unsettled(): string[]; measure(frames: number): Promise<{ passes: Record<string, number>; frameMs: number; meanFrameMs: number }> }
  __flyer: { teleport(x: number, y: number, z: number, heading: number, pitch?: number): void; hold(): void; state(): Record<string, number> }
  __weather: { set(weather: string): void; time(dayTime: number): void }
  __trains: { setTime(seconds: number): void; hold(on: boolean): void; state(): { trains: { x: number; y: number; z: number }[] } }
}

async function capture(): Promise<void> {
  const port = Number(process.env.SHOTS_PORT ?? 0) || (await findFreePort())
  const origin = `http://127.0.0.1:${port}`
  let server: ChildProcess | null = null
  if (!(await isServingBernina(origin))) server = await startServer(port, origin, flags.has('built'))
  process.once('exit', () => stopServer(server))

  const report: Record<string, { hour: number; passes: Record<string, number>; frameMs: number; meanFrameMs: number; settled: boolean }> = {}
  const browser = await chromium.launch({ args: [...webgpuArgs(), '--disable-gpu-vsync', '--disable-frame-rate-limit', '--hide-scrollbars'] })
  try {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })
    context.setDefaultTimeout(180_000)
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    await page.goto(`${origin}/?tier=high&preset=lagobianco&life=0`)
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await page.waitForFunction(() => (window as unknown as BerninaWindow).__sceneReady === true)
        break
      } catch (error) {
        // The dev server reloads the page once when it first bundles three/webgpu.
        if (!/destroyed|navigat/i.test(String(error))) throw error
        await page.waitForLoadState('load')
      }
    }
    // Everything but the canvas hidden, toasts and badges outside the stage too.
    await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas.stage__canvas { visibility: visible !important; }' })
    await page.evaluate((w) => (window as unknown as BerninaWindow).__weather.set(w), weather)
    for (const key of keys) {
      for (const view of views) {
        await page.evaluate((dial) => (window as unknown as BerninaWindow).__weather.time(dial), hourToDial(key.hour))
        await place(page, view)
        const settled = await page.waitForFunction(() => (window as unknown as BerninaWindow).__engine.unsettled().length === 0, null, { timeout: SETTLE_MS, polling: 500 }).then(() => true, () => false)
        await page.waitForTimeout(RESOLVE_MS)
        const name = `${key.order}-${key.name}-${view}`
        await page.screenshot({ path: resolve(outDir, `${name}.png`) })
        const measured = await page.evaluate((frames) => (window as unknown as BerninaWindow).__engine.measure(frames), MEASURE_FRAMES)
        report[name] = { hour: key.hour, passes: measured.passes, frameMs: measured.frameMs, meanFrameMs: measured.meanFrameMs, settled }
        console.log(name, settled ? 'settled' : 'NOT settled', `GPU ${measured.frameMs.toFixed(2)} ms`, JSON.stringify(measured.passes))
      }
    }
    // A run of some keys or views adds to the shots an earlier run measured.
    const file = resolve(outDir, 'passes.json')
    const earlier = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { shots: typeof report }).shots : {}
    writeFileSync(file, `${JSON.stringify({ errors: errors.slice(0, 20), shots: { ...earlier, ...report } }, null, 2)}\n`)
    if (errors.length > 0) console.log('page errors:', errors.slice(0, 5))
    await context.close()
  } finally {
    await browser.close()
    stopServer(server)
  }
}

/** The worktree with `main` checked out, its commit and its built site; null when there is none or it was never built. */
function findMain(): { commit: string; site: string } | null {
  const listing = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).stdout ?? ''
  for (const block of listing.split('\n\n')) {
    if (!block.includes('branch refs/heads/main')) continue
    const path = /^worktree (.+)$/m.exec(block)?.[1]
    const commit = /^HEAD ([0-9a-f]+)$/m.exec(block)?.[1]
    if (!path || !commit) return null
    const site = resolve(path, '.output/public')
    return existsSync(resolve(site, 'index.html')) ? { commit: commit.slice(0, 7), site } : null
  }
  return null
}

/** Main's `?pose=`: latitude, longitude, metres above the floor, and the ground point looked at. */
function mainPose(x: number, z: number, above: number, lookX: number, lookZ: number): string {
  const eye = fromWorld(x, 0, z)
  const look = fromWorld(lookX, 0, lookZ)
  return [eye.lat, eye.lon, above, look.lat, look.lon].map((n) => n.toFixed(6)).join(',')
}

const MAIN_VIEWS: Record<ViewName, string> = {
  vista: 'pose=46.4178,10.0169,240,46.39884,10.02419',
  valley: `pose=${mainPose(2991, -680, 12, 2272, -1968)}`,
  // Main's own train close-up: the camera this many metres from the middle car of the train the clock places.
  train: `preset=cadera&trainTime=${trainTime.toFixed(1)}&trainView=${TRAIN_OFFSET}`,
  cadera: `preset=cadera&trainTime=${trainTime.toFixed(1)}`,
  bianco: `pose=${mainPose(1720, -5586, 150, 1182, -5286)}`,
  shore: `pose=${mainPose(1540, -5462, 3, 1002, -5162)}`,
  ...Object.fromEntries(Object.entries(closeUpEyes).map(([name, e]) => [name, `pose=${mainPose(e.x, e.z, e.above, e.lookX, e.lookZ)}`])),
} as Record<ViewName, string>

interface MainWindow {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __setShot?: (search: string) => void
}

/** Main at every key and view not yet in its folder; returns the folder. */
async function captureMain(main: { commit: string; site: string }): Promise<string> {
  const dir = resolve(ROOT, 'artifacts/look-dev', `main-${main.commit}${weather === 'clear' ? '' : `-${weather}`}`)
  mkdirSync(dir, { recursive: true })
  const wanted = keys.flatMap((key) => views.map((view) => ({ key, view, file: resolve(dir, `${key.order}-${key.name}-${view}.png`) }))).filter((shot) => !existsSync(shot.file))
  if (wanted.length === 0) return dir
  const port = await findFreePort()
  const origin = `http://127.0.0.1:${port}`
  const server = await startServer(port, origin, true, main.site)
  const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars'] })
  try {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })
    page.setDefaultTimeout(180_000)
    let loaded = false
    for (const shot of wanted) {
      const search = `?shot=1&quality=high&weather=${weather}&time=${hourToDial(shot.key.hour).toFixed(4)}&${MAIN_VIEWS[shot.view]}`
      if (!loaded) {
        await page.goto(`${origin}/${search}`)
        loaded = true
      } else {
        await page.evaluate((next) => (window as unknown as MainWindow).__setShot?.(next), search)
      }
      await page.waitForFunction(() => (window as unknown as MainWindow).__sceneReady === true)
      const settled = await page.waitForFunction(() => (window as unknown as MainWindow).__sceneSettled === true, null, { timeout: SETTLE_MS }).then(() => true, () => false)
      // Everything but the canvas hidden, toasts and badges outside the stage too.
    await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas.stage__canvas { visibility: visible !important; }' })
      await page.waitForTimeout(RESOLVE_MS)
      await page.screenshot({ path: shot.file })
      console.log(`main ${shot.key.name} ${shot.view}`, settled ? 'settled' : 'NOT settled')
    }
  } finally {
    await browser.close()
    stopServer(server)
  }
  return dir
}

const sheetOnly = flags.has('sheet-only')
if (!sheetOnly) await capture()
const main = flags.has('no-main') ? null : findMain()
if (!flags.has('no-main') && !main) console.log('no built main worktree found; the sheet has no main column')
const mainDir = main ? await captureMain(main) : null
const sheetKeys = sheetOnly ? COLOR_KEYS : keys
const sheetViews = sheetOnly ? VIEW_NAMES : views

/** Local reference photos (git-ignored), shown beside the vista when present. */
const withPhotos = sheetViews.includes('vista') && Object.values(PHOTOS).some((photo) => photo && existsSync(resolve(ROOT, photo)))

// One row per key, one column per view, each tile labelled with its key, hour and view.
const tiles: string[] = []
for (const key of sheetKeys) {
  for (const view of sheetViews) {
    const hour = `${Math.floor(key.hour)}:${String(Math.round((key.hour % 1) * 60)).padStart(2, '0')}`
    tiles.push('-label', `${key.name} ${hour}  ${view}`, resolve(outDir, `${key.order}-${key.name}-${view}.png`))
    if (view === 'vista' && withPhotos) {
      const photo = PHOTOS[key.name]
      tiles.push(...(photo && existsSync(resolve(ROOT, photo)) ? ['-label', 'photo: Lago Bianco', resolve(ROOT, photo)] : ['-label', '', 'null:']))
    }
  }
  if (mainDir) {
    for (const view of sheetViews) tiles.push('-label', `main ${view}`, resolve(mainDir, `${key.order}-${key.name}-${view}.png`))
  }
}
const montage = spawnSync('montage', [
  ...tiles,
  '-tile', `${sheetViews.length * (mainDir ? 2 : 1) + (withPhotos ? 1 : 0)}x`,
  '-geometry', mainDir ? '480x270+3+3' : '640x360+4+4',
  '-pointsize', '16',
  '-background', '#1c1c1c',
  '-fill', '#eeeeee',
  '-title', `Bernina look-dev: ${label}`,
  '-depth', '8',
  resolve(outDir, 'sheet.png'),
], { stdio: 'inherit' })
if (montage.status !== 0) process.exit(1)
console.log(`sheet: ${resolve(outDir, 'sheet.png')}`)
