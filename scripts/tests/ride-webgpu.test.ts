/**
 * The trains, the track and the cable cars on each quality level, Low,
 * Medium, High and Ultra, on the machine's GPU. Each level starts a fresh
 * page, so what the start builds is built for that tier, as on a player's
 * machine. On each: no mesh draws without its vertex attributes, the track
 * is drawn, walks through every car of trains holding every interior type,
 * across every gangway, show no black blocks and always a floor under the
 * eye, a panorama coach seen from outside shows no black blocks, and the
 * shaded side of a cable car cabin reads as soft shade, not black.
 *
 *   npm run build
 *   npm run test:ride -- [--dev] [--levels=high,ultra]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { chromium, type Page } from 'playwright'
import { PNG } from 'pngjs'
import { Vector3 } from 'three'
import { webgpuArgs } from '../lib/gl-args'
import { findFreePort, startServer, stopServer } from '../lib/serve'
import { loadWorldData } from '../../app/engine/world-data'
import { CABLE_SPECS } from '../../app/engine/cablecars/layout'
import { carPlan, VARIANTS, type Variant } from '../../app/engine/train/interiors/plans'

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
type Level = 'low' | 'medium' | 'high' | 'ultra'
const LEVELS = (flags.get('levels') ?? 'low,medium,high,ultra').split(',') as Level[]

const WIDTH = 1280
const HEIGHT = 720
/** The HUD's buttons stand in this many pixels at the right edge; they are left out of the scans. */
const HUD_RIGHT = 110
/** A block of this many pixels square whose every channel is at most `DARK` (0 to 255) reads as a black box. */
const BLOCK = 16
const DARK = 10
/** Share of the view's height down to where a panorama coach's body ends and its bogies begin, from 7 m. */
const BODY_BOTTOM = 0.7
/** Seconds of walking between two looks; about 1.7 m. */
const WALK_STEP_S = 1.5
/** Metres from a car's end wall within which the floor under the eye is checked. */
const FLOOR_CHECK_M = 2.5
/** Share of the view straight down that must be the car's own floor or the gangway's. */
const MIN_FLOOR_SHARE = 0.9
/** Share of the strip in the middle of a track view that the track must cover. */
const MIN_TRACK_SHARE = 0.15
/** The shaded side of a cabin, mean sRGB value, at least this and at least this share of the lit side. */
const MIN_SHADE = 75
const MIN_SHADE_RATIO = 0.35

/** Frames that fail a check are kept here, named by level and place. */
const FRAMES = 'artifacts/ride'
mkdirSync(FRAMES, { recursive: true })
function keep(png: PNG, name: string): void {
  writeFileSync(`${FRAMES}/${name.replace(/[^a-z0-9.-]+/gi, '-')}.png`, PNG.sync.write(png))
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const data = await loadWorldData(async (file) => {
  const buffer = readFileSync(`public${file}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}, { x: 0, z: 0 })

/** An open stretch of line near Cadera, clear of tunnels and bridges by 40 m. */
function openChainage(): number {
  const clear = (s: number) => data.line.tunnels.every((t) => s < t.start - 40 || s > t.end + 40) && data.line.bridges.every((b) => s < b.start - 40 || s > b.end + 40)
  for (let s = 38_500; s < 48_000; s += 25) if (clear(s)) return s
  throw new Error('no open stretch of line near Cadera')
}

function facing(x: number, y: number, z: number, tx: number, ty: number, tz: number): [number, number, number, number, number] {
  return [x, y, z, Math.atan2(-(tx - x), -(tz - z)), Math.atan2(ty - y, Math.hypot(tx - x, tz - z))]
}

async function capture(page: Page): Promise<PNG> {
  return PNG.sync.read(await page.screenshot())
}

/** Blocks of `BLOCK` pixels with no channel over `DARK` above row `bottom`, the HUD column left out. */
function darkBlocks(png: PNG, bottom = png.height): number {
  let blocks = 0
  for (let by = 0; by + BLOCK <= bottom; by += BLOCK) {
    for (let bx = 0; bx + BLOCK <= png.width - HUD_RIGHT; bx += BLOCK) {
      let dark = true
      for (let y = by; y < by + BLOCK && dark; y++) {
        for (let x = bx; x < bx + BLOCK; x++) {
          const i = (y * png.width + x) * 4
          if (png.data[i]! > DARK || png.data[i + 1]! > DARK || png.data[i + 2]! > DARK) {
            dark = false
            break
          }
        }
      }
      if (dark) blocks++
    }
  }
  return blocks
}

interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** Pixels of `box` whose colour moves by more than 24 between `a` and `b`, and the mean sRGB value of those in `a`. */
function changed(a: PNG, b: PNG, box: Box): { share: number; mean: number } {
  let count = 0
  let sum = 0
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      const i = (y * a.width + x) * 4
      const d = Math.abs(a.data[i]! - b.data[i]!) + Math.abs(a.data[i + 1]! - b.data[i + 1]!) + Math.abs(a.data[i + 2]! - b.data[i + 2]!)
      if (d <= 24) continue
      count++
      sum += (a.data[i]! + a.data[i + 1]! + a.data[i + 2]!) / 3
    }
  }
  return { share: count / ((box.x1 - box.x0) * (box.y1 - box.y0)), mean: count > 0 ? sum / count : 0 }
}

/**
 * The view with the objects named `names` (and their dashed children) taken
 * out, against the view with them; `behind` is taken out of both.
 */
async function withoutNames(page: Page, names: string[], box: Box, behind: string[] = []): Promise<{ share: number; mean: number }> {
  const mask = (list: string[], on: boolean) => page.evaluate(`${JSON.stringify(list)}.forEach((n) => window.__engine.mask(n, ${on}))`)
  await mask(behind, true)
  if (behind.length > 0) await page.waitForTimeout(400)
  const shown = await capture(page)
  await mask(names, true)
  await page.waitForTimeout(400)
  const hidden = await capture(page)
  await mask([...names, ...behind], false)
  await page.waitForTimeout(300)
  return changed(shown, hidden, box)
}

/** Holds the flyer at `pose` every frame, as the systems would otherwise move it, until the next pose. */
async function hold(page: Page, pose: [number, number, number, number, number]): Promise<void> {
  await page.evaluate(`(() => { const pose = ${JSON.stringify(pose)}; window.__ridePose = pose; const keep = () => { if (window.__ridePose !== pose) return; window.__flyer.teleport(...pose); window.__flyer.hold(); requestAnimationFrame(keep) }; keep() })()`)
  await page.waitForTimeout(1000)
  await page.waitForFunction('window.__engine.unsettled().length === 0', null, { timeout: 90_000, polling: 500 }).catch(() => undefined)
  await page.waitForTimeout(800)
}

/** What lies under a car; taken out for the floor check, so a hole in the floor shows the sky, not grey ballast much like the floor. */
const UNDER_THE_CAR = ['terrain', 'track', 'bridges', 'tunnel', 'grass', 'train', 'roads', 'river', 'lakes']
/** The middle of the view, looking down at the floor. */
const FLOOR_BOX: Box = { x0: 540, y0: 420, x1: 740, y1: 620 }
const SCENE: Box = { x0: 0, y0: 0, x1: WIDTH - HUD_RIGHT, y1: HEIGHT }

async function trackDrawn(page: Page, level: Level): Promise<void> {
  const s = openChainage()
  const p = data.line.pointAtChainage(s, new Vector3())
  const t = data.line.tangentAtChainage(s, new Vector3())
  await hold(page, facing(p.x - t.z * 9, p.y + 5, p.z + t.x * 9, p.x, p.y, p.z))
  const strip: Box = { x0: 340, y0: 300, x1: 840, y1: 420 }
  const track = await withoutNames(page, ['track'], strip)
  check(`${level}: the track is drawn`, track.share > MIN_TRACK_SHARE, `${(track.share * 100).toFixed(0)} % of the middle strip is track at chainage ${s}`)
}

async function cabinShade(page: Page, level: Level): Promise<void> {
  await page.evaluate(`window.__cablecars.setTime(${CABLE_SPECS.diavolezza!.rideSeconds * 0.4}), window.__cablecars.hold(true)`)
  const cabin = ((await page.evaluate('window.__cablecars.cabins()')) as { x: number; y: number; z: number; dirX: number; dirZ: number }[])[0]!
  const middle = { x: cabin.x, y: cabin.y - 6.3, z: cabin.z }
  const sides: { mean: number; share: number }[] = []
  for (const side of [1, -1]) {
    const x = middle.x - cabin.dirZ * 14 * side
    const z = middle.z + cabin.dirX * 14 * side
    await hold(page, facing(x, middle.y - 1, z, middle.x, middle.y, middle.z))
    if (flags.has('keep')) keep(await capture(page), `${level}-cabin-${side > 0 ? 'right' : 'left'}`)
    sides.push(await withoutNames(page, ['cable-cabins'], SCENE))
  }
  const [shade, lit] = sides[0]!.mean < sides[1]!.mean ? [sides[0]!, sides[1]!] : [sides[1]!, sides[0]!]
  check(`${level}: a cabin's shaded side reads soft, not black`, shade.share > 0.02 && shade.mean >= MIN_SHADE && shade.mean >= lit.mean * MIN_SHADE_RATIO, `shade ${shade.mean.toFixed(0)}, lit ${lit.mean.toFixed(0)}, cabin ${(shade.share * 100).toFixed(1)} % of the view`)
  await page.evaluate('window.__ridePose = null, window.__cablecars.hold(false)')
}

/** Units that between them hold every interior variant, each with its cars' variants. */
async function unitsCoveringVariants(page: Page): Promise<{ unit: number; variants: Variant[] }[]> {
  const units = (await page.evaluate(`(() => {
    const out = []
    const units = window.__trains.state().trains.length
    for (let u = 0; u < units; u++) {
      const variants = []
      for (let c = 0; c < 12; c++) {
        window.__cameras.seat(c, u)
        const p = window.__cameras.probe()
        if (p.car !== c || !p.variant) break
        variants.push(p.variant)
      }
      out.push({ unit: u, variants })
    }
    window.__cameras.set('fly')
    return out
  })()`)) as { unit: number; variants: Variant[] }[]
  const chosen: { unit: number; variants: Variant[] }[] = []
  const covered = new Set<Variant>()
  for (const variant of VARIANTS) {
    if (covered.has(variant)) continue
    // The unit that adds the most variants not yet walked.
    const best = units.filter((u) => u.variants.includes(variant)).sort((a, b) => b.variants.filter((v) => !covered.has(v)).length - a.variants.filter((v) => !covered.has(v)).length)[0]
    if (!best) continue
    chosen.push(best)
    for (const v of best.variants) covered.add(v)
  }
  return chosen
}

async function panoramaOutside(page: Page, level: Level, unit: number, car: number): Promise<void> {
  const a = (await page.evaluate(`window.__trains.car(${unit}, ${car})`)) as { x: number; y: number; z: number }
  const b = (await page.evaluate(`window.__trains.car(${unit}, ${car + 1}) ?? window.__trains.car(${unit}, ${car - 1})`)) as { x: number; y: number; z: number }
  const l = Math.hypot(b.x - a.x, b.z - a.z)
  const nx = (b.z - a.z) / l
  const nz = -(b.x - a.x) / l
  for (const [d, up] of [[7, 0.3], [18, 3]] as const) {
    for (const side of [1, -1]) {
      // The car's middle is at rail level; the eye looks at the window band above it.
      await hold(page, facing(a.x + nx * d * side, a.y + 2.3 + up, a.z + nz * d * side, a.x, a.y + 2.3, a.z))
      const frame = await capture(page)
      // The bogies under the body stand in their own shade, as they should; only the body is checked.
      const dark = darkBlocks(frame, Math.round(HEIGHT * BODY_BOTTOM))
      if (dark > 0 || flags.has('keep')) keep(frame, `${level}-panorama-${d}m-${side > 0 ? 'right' : 'left'}`)
      check(`${level}: a panorama coach from ${d} m, ${side > 0 ? 'right' : 'left'}: no black boxes`, dark === 0, `${dark} dark blocks`)
    }
  }
  await page.evaluate('window.__ridePose = null')
}

/**
 * Walks every car of a train: from a car not yet reached, toward the front
 * until a cab or the train's end stops the walk, then back the whole way.
 * Looks ahead at each step, and down at the floor near every car end.
 */
async function walkTrain(page: Page, level: Level, unit: number, variants: Variant[]): Promise<void> {
  const seen = new Set<number>()
  let darkest = { blocks: 0, at: '' }
  const floorMissing: string[] = []
  const look = async (yaw: number, pitch: number) => {
    await page.evaluate(`window.__cameras.lookAngles(${yaw}, ${pitch})`)
    await page.waitForTimeout(350)
  }
  const walkOn = async (yaw: number) => {
    let lastZ = NaN
    let lastCar = -1
    let stuck = 0
    for (let step = 0; step < 200 && stuck < 3; step++) {
      const probe = (await page.evaluate(`window.__cameras.walk(1, 0, ${WALK_STEP_S})`)) as { car: number; variant: string; local: [number, number, number] }
      await page.waitForTimeout(350)
      const z = probe.local[2]
      stuck = probe.car === lastCar && Math.abs(z - lastZ) < 0.05 ? stuck + 1 : 0
      lastZ = z
      lastCar = probe.car
      seen.add(probe.car)
      const at = `car ${probe.car} (${probe.variant}) z ${z.toFixed(1)}`
      const frame = await capture(page)
      const dark = darkBlocks(frame)
      if (dark > 0) keep(frame, `${level}-walk-${unit}-${at}`)
      if (dark > darkest.blocks) darkest = { blocks: dark, at }
      const plan = carPlan(probe.variant as Variant)
      const toEnd = Math.min(Math.abs(z - plan.ends[0].wall), Math.abs(z - plan.ends[1].wall))
      if (toEnd >= FLOOR_CHECK_M && Math.abs(z) <= plan.half - 0.4) continue
      await look(yaw, -60)
      const floor = await withoutNames(page, ['coach'], FLOOR_BOX, UNDER_THE_CAR)
      if (floor.share < MIN_FLOOR_SHARE) {
        floorMissing.push(`${at}: ${(floor.share * 100).toFixed(0)} %`)
        keep(await capture(page), `${level}-floor-${unit}-${at}`)
      }
      await look(yaw, 0)
    }
  }
  for (let start = 0; start < variants.length; start++) {
    if (seen.has(start)) continue
    await page.evaluate(`window.__cameras.seat(${start}, ${unit})`)
    await page.waitForTimeout(2500)
    // Standing looks are in the car's frame: yaw 0 faces the way the train runs, where its first car is.
    await page.evaluate('window.__cameras.walk(1, 0, 0.3)')
    await look(0, 0)
    await walkOn(0)
    await look(180, 0)
    await walkOn(180)
  }
  const train = `unit ${unit}`
  check(`${level}, ${train}: the walks reach every car`, seen.size === variants.length, `${seen.size} of ${variants.length} cars: ${variants.join(', ')}`)
  check(`${level}, ${train}: no black boxes anywhere on the walks`, darkest.blocks === 0, darkest.blocks > 0 ? `${darkest.blocks} dark blocks at ${darkest.at}` : '')
  check(`${level}, ${train}: a floor under the eye at every car end and gangway`, floorMissing.length === 0, floorMissing.slice(0, 6).join('; '))
  await page.evaluate("window.__cameras.set('fly')")
}

const dev = flags.has('dev')
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, !dev)
const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars'] })
try {
  for (const level of LEVELS) {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })
    context.setDefaultTimeout(180_000)
    const page = await context.newPage()
    const missing: string[] = []
    const errors: string[] = []
    page.on('console', (m) => {
      const text = m.text()
      if (/not found on geometry|index count of 0/.test(text)) missing.push(text)
      else if (m.type() === 'error') errors.push(text)
    })
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    // Ultra from the start, as a dedicated GPU starts, so the start's builds are Ultra's.
    await page.goto(`${origin}/?tier=${level === 'ultra' ? 'ultra' : 'high'}&time=noon&weather=clear`)
    await page.waitForFunction('window.__sceneReady === true || String(window.__sceneStats?.().loadError ?? "") !== ""', null, { polling: 200, timeout: 400_000 })
    if (level === 'low' || level === 'medium') await page.evaluate(`window.__engine.setQuality('${level}')`)
    await page.evaluate('window.__trains.hold(true)')
    const stats = (await page.evaluate('window.__sceneStats()')) as Record<string, string | number>
    check(`${level}: starts on ${level === 'ultra' ? 'Ultra' : 'High'}`, stats.loadError === '' && stats.tier === (level === 'ultra' ? 'ultra' : 'high'), `${stats.tier} ${stats.loadError}`)

    await trackDrawn(page, level)
    const walks = await unitsCoveringVariants(page)
    const walked = new Set(walks.flatMap((w) => w.variants))
    check(`${level}: the trains walked hold every interior`, VARIANTS.every((v) => walked.has(v)), `units ${walks.map((w) => `${w.unit} (${w.variants.join(', ')})`).join('; ')}`)
    for (const { unit, variants } of walks) await walkTrain(page, level, unit, variants)
    const panorama = walks.find((w) => w.variants.some((v) => v.startsWith('panorama')))
    if (panorama) await panoramaOutside(page, level, panorama.unit, panorama.variants.findIndex((v) => v.startsWith('panorama')))
    await cabinShade(page, level)

    const after = (await page.evaluate('window.__sceneStats()')) as Record<string, string | number>
    check(`${level}: every mesh drew with its vertex attributes`, missing.length === 0, missing.slice(0, 3).join(' | '))
    check(`${level}: no WebGPU errors and no console errors`, Number(after.gpuErrors) === 0 && errors.length === 0, `${after.gpuErrors} ${after.gpuFirstErrors} ${errors.slice(0, 3).join(' | ')}`)
    await context.close()
  }
} finally {
  await browser.close()
  stopServer(server)
}
if (failures > 0) {
  console.log(`${failures} failed`)
  process.exit(1)
}
console.log('all passed')
