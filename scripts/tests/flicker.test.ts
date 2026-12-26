/**
 * Frame-to-frame flicker, with the world held still: a house wall in
 * Poschiavo seen from across the street and the seats inside a panorama
 * coach on High. Nothing moves, so any pixel that changes from one frame to
 * the next is the temporal upscaler's own shimmer along edges.
 *
 * Then the clouds on every quality level (Low, Medium, High, Ultra): fair
 * cumulus over the Bernina pass, held still, held while the other tier's
 * render graph is drawn each frame (as its warming does), and left running
 * so the clouds drift; and their shadows on the ground from above. A running
 * world counts only flicker, not the drift (`jitterOf`).
 *
 *   npm run build
 *   npm run test:flicker -- [--dev] [--frames=10] [--save=dir] [--query=paintHalf=1]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { chromium, type Page } from 'playwright'
import { PNG } from 'pngjs'
import { webgpuArgs } from '../lib/gl-args'
import { findFreePort, startServer, stopServer } from '../lib/serve'
import { loadWorldData } from '../../app/engine/world-data'
import { toWorld } from '../../app/engine/geo'
import { flickerOf, jitterOf, sharpnessOf, shimmerIn, type Flicker } from './flicker-measure'

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const FRAMES = Number(flags.get('frames') ?? 10)
const SAVE = flags.get('save') ?? ''
/** More URL parameters, such as `paintHalf=1&ao=0`, to split a cause. */
const QUERY = flags.get('query') ?? ''
/**
 * Per view: most of it that may shimmer, in per cent of pixels whose value
 * changes by more than `flickerOf`'s threshold across the held frames, and
 * the least sharpness of the seats or the facade. three.js's TAAU measured
 * 6.8 % and 2.67 in the coach, 3.4 % and 5.18 at the wall. The wall's
 * sharpness is a share of the same wall drawn at full scale, since the
 * house model decides how much detail there is to keep: the old box kept
 * 0.77 of it, the near model built in code 0.83.
 */
const GATES: Record<'coach' | 'wall', Gate> = {
  coach: { shimmer: 2, box: [850, 480, 650, 520], sharpness: 2.8 },
  wall: { shimmer: 0.8, box: [250, 80, 1400, 640], sharpness: 0 },
}
const WALL_SHARPNESS_SHARE = 0.8

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

function readPublic(file: string): ArrayBuffer {
  const buffer = readFileSync(`public${file}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

/** From (x, y, z) toward a target: the pose `__flyer.teleport` takes. */
function facing(x: number, y: number, z: number, tx: number, ty: number, tz: number): [number, number, number, number, number] {
  return [x, y, z, Math.atan2(-(tx - x), -(tz - z)), Math.atan2(ty - y, Math.hypot(tx - x, tz - z))]
}

/** The widest wall, up to 25 m, of a house near Poschiavo's square that faces the square, seen square on from 16 m out at eye height. */
async function houseWall(): Promise<[number, number, number, number, number]> {
  const square = toWorld(46.3246, 10.0582)
  const data = await loadWorldData(async (file) => readPublic(file), { x: square.x, z: square.z })
  const field = data.field
  const centres = data.buildings.metres('centres')
  const size = data.buildings.metres('size')
  const angle = data.buildings.metres('angle')
  let best = { length: 0, x: 0, z: 0, nx: 0, nz: 0 }
  for (let i = 0; i < angle.length; i++) {
    const x = centres[i * 2]!
    const z = centres[i * 2 + 1]!
    const width = size[i * 2]!
    if (Math.hypot(x - square.x, z - square.z) > 150 || width <= best.length || width > 25) continue
    // The face along the width, on the side toward the square.
    let nx = -Math.sin(angle[i]!)
    let nz = Math.cos(angle[i]!)
    if (nx * (square.x - x) + nz * (square.z - z) < 0) {
      nx = -nx
      nz = -nz
    }
    const hd = size[i * 2 + 1]! / 2
    best = { length: width, x: x + nx * hd, z: z + nz * hd, nx, nz }
  }
  const eyeX = best.x + best.nx * 16
  const eyeZ = best.z + best.nz * 16
  const ground = field.sampleHeight(best.x, best.z)
  return facing(eyeX, Math.max(field.sampleHeight(eyeX, eyeZ), ground) + 2, eyeZ, best.x, ground + 4, best.z)
}

/** Over the Bernina pass looking south down the valley, at noon in clear weather: fair cumulus over the ridges (sky), and the ground under them from 1.2 km up (shadows). */
async function cloudViews(): Promise<Record<'sky' | 'shadows', [number, number, number, number, number]>> {
  const at = toWorld(46.40, 10.03)
  const data = await loadWorldData(async (file) => readPublic(file), { x: at.x, z: at.z })
  const ground = data.field.sampleHeight(at.x, at.z)
  const heading = (200 * Math.PI) / 180
  return { sky: [at.x, ground + 350, at.z, heading, -0.06], shadows: [at.x, ground + 1200, at.z, heading, -0.55] }
}

/**
 * Cloud limits, from the measured runs (fix in brackets): held, shimmer in
 * the top 40 % of a sky view, High 3.6 % (0.6), Ultra 25 % while its warming
 * drew the High graph (0.2); running, `jitterOf` there, High 6.4 % (1.9).
 */
const CLOUD_GATES = { heldSky: 1.5, runningSky: 3, shadows: 1, runningShadows: 1.5 }

async function cloudChecks(page: Page, level: string, views: Awaited<ReturnType<typeof cloudViews>>): Promise<void> {
  await holdPose(page, views.sky)
  const held = shimmerIn(await heldFrames(page, `${level}-clouds`), 0, 0.4)
  check(`${level} clouds held: shimmer at most ${CLOUD_GATES.heldSky} %`, held <= CLOUD_GATES.heldSky, `${held.toFixed(2)} %`)
  const other = shimmerIn(await heldFrames(page, `${level}-clouds-other`, { other: true }), 0, 0.4)
  check(`${level} clouds held with the other tier drawn: shimmer at most ${CLOUD_GATES.heldSky} %`, other <= CLOUD_GATES.heldSky, `${other.toFixed(2)} %`)
  const running = jitterOf(await heldFrames(page, `${level}-clouds-running`, { running: true }), 0, 0.4)
  check(`${level} clouds drifting: flicker at most ${CLOUD_GATES.runningSky} %`, running <= CLOUD_GATES.runningSky, `${running.toFixed(2)} %`)
  await holdPose(page, views.shadows)
  const shadows = shimmerIn(await heldFrames(page, `${level}-shadows`, { other: true }), 0, 1)
  check(`${level} cloud shadows held with the other tier drawn: shimmer at most ${CLOUD_GATES.shadows} %`, shadows <= CLOUD_GATES.shadows, `${shadows.toFixed(2)} %`)
  const drifting = jitterOf(await heldFrames(page, `${level}-shadows-running`, { running: true }), 0, 1)
  check(`${level} cloud shadows drifting: flicker at most ${CLOUD_GATES.runningShadows} %`, drifting <= CLOUD_GATES.runningShadows, `${drifting.toFixed(2)} %`)
}

/** Keeps the fly camera at `pose` every frame until another pose is held. */
async function holdPose(page: Page, pose: [number, number, number, number, number]): Promise<void> {
  await page.evaluate(`(() => {
    window.__cameras.set('fly')
    const pose = ${JSON.stringify(pose)}
    window.__flickerPose = pose
    const keep = () => { if (window.__flickerPose !== pose) return; window.__flyer.teleport(...pose); window.__flyer.hold(); requestAnimationFrame(keep) }
    keep()
  })()`)
  await settle(page)
}

async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(600)
  await page.waitForFunction('window.__engine.unsettled().length === 0', null, { timeout: 90_000, polling: 250 }).catch(() => {})
}

/**
 * Holds the world still with the HUD hidden (or leaves it running), lets the
 * resolve's history fill, then reads `FRAMES` frames; `other` draws the other
 * tier's graph before each.
 */
async function heldFrames(page: Page, name: string, { running = false, other = false } = {}): Promise<PNG[]> {
  await page.addStyleTag({ content: '* { visibility: hidden !important } canvas { visibility: visible !important }' })
  await page.evaluate(`window.__THREE_GAME_TEST_HOOKS__.setPausedForScreenshot(${!running})`)
  await page.waitForTimeout(2500)
  // The first screenshot after a wait can catch a frame from before it.
  await page.screenshot()
  const frames: PNG[] = []
  for (let k = 0; k < FRAMES; k++) {
    if (other) await page.evaluate('new Promise((r) => { window.__engine.drawOtherTier(); requestAnimationFrame(() => requestAnimationFrame(r)) })')
    const shot = await page.screenshot()
    frames.push(PNG.sync.read(shot))
    if (SAVE) writeFileSync(`${SAVE}/${name}-${k}.png`, shot)
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))')
  }
  await page.evaluate('window.__THREE_GAME_TEST_HOOKS__.setPausedForScreenshot(false)')
  return frames
}

/** The shimmer limit, and a box of the view with its least sharpness, so a steadier image never comes from a softer one. */
interface Gate {
  shimmer: number
  box: [number, number, number, number]
  sharpness: number
}

/** Checks the shimmer and, with a sharpness limit, the sharpness; returns the sharpness. */
function report(name: string, frames: PNG[], gate: Gate): number {
  const flicker: Flicker = flickerOf(frames)
  check(`${name}: shimmer on at most ${gate.shimmer} % of pixels`, flicker.shimmerPercent <= gate.shimmer,
    `${flicker.shimmerPercent.toFixed(2)} % over the threshold, mean change ${flicker.meanChange.toFixed(2)} of 255, worst ${flicker.worst}`)
  const sharpness = sharpnessOf(frames[0]!, gate.box)
  if (gate.sharpness > 0) check(`${name}: stays sharp, at least ${gate.sharpness}`, sharpness >= gate.sharpness, sharpness.toFixed(2))
  return sharpness
}

if (SAVE) mkdirSync(SAVE, { recursive: true })
const wall = await houseWall()
const clouds = await cloudViews()
const dev = flags.has('dev')
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, !dev)
const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars'] })
try {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
  context.setDefaultTimeout(180_000)
  const page = await context.newPage()
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  await page.goto(`${origin}/?preset=alpgrum&weather=clear&quality=high&shot=1&time=noon&cam=ride&look=forward${QUERY ? '&' + QUERY : ''}`)
  await page.waitForFunction('window.__sceneReady === true', null, { polling: 100 })
  await settle(page)
  const stats = (await page.evaluate('window.__sceneStats()')) as Record<string, string | number>
  const probe = (await page.evaluate('window.__cameras.probe()')) as { mode: string; variant?: string }
  console.log(`  ${stats.tier}, ${stats.passes}, scene scale ${stats.sceneScale}, riding ${probe.variant ?? probe.mode}, load average ${loadavg().map((v) => v.toFixed(2)).join(' ')}`)
  check('the view is inside a panorama coach on High with TAAU', stats.tier === 'high' && String(stats.passes).includes('temporal-resolve') && probe.mode === 'ride' && String(probe.variant).includes('panorama'), JSON.stringify(probe))
  // A cloud's shadow drifting over the coach or the wall would halve their contrast and read as softness.
  await page.evaluate('window.__weather.cloudless(true)')
  await page.waitForTimeout(1000)
  report('coach', await heldFrames(page, 'coach'), GATES.coach)

  await holdPose(page, wall)
  const wallSharpness = report('house wall', await heldFrames(page, 'wall'), GATES.wall)
  await page.evaluate('window.__weather.cloudless(false)')
  {
    const full = await context.newPage()
    await full.goto(`${origin}/?preset=alpgrum&weather=clear&quality=high&shot=1&time=noon&scale=1&aa=traa${QUERY ? '&' + QUERY : ''}`)
    await full.waitForFunction('window.__sceneReady === true', null, { polling: 100 })
    await full.evaluate('window.__weather.cloudless(true)')
    await holdPose(full, wall)
    const fullSharpness = sharpnessOf((await heldFrames(full, 'wall-full'))[0]!, GATES.wall.box)
    await full.close()
    check(`house wall: keeps at least ${WALL_SHARPNESS_SHARE} of its sharpness at full scale`, wallSharpness >= fullSharpness * WALL_SHARPNESS_SHARE,
      `${wallSharpness.toFixed(2)} of ${fullSharpness.toFixed(2)}, ${(wallSharpness / fullSharpness).toFixed(2)}`)
  }

  for (const level of ['high', 'medium', 'low'] as const) {
    if (level !== 'high') await page.evaluate(`window.__engine.setQuality('${level}')`)
    await cloudChecks(page, level, clouds)
  }
  const ultra = await context.newPage()
  ultra.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  ultra.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  await page.close()
  await ultra.goto(`${origin}/?weather=clear&quality=high&tier=ultra&shot=1&time=noon${QUERY ? '&' + QUERY : ''}`)
  await ultra.waitForFunction('window.__sceneReady === true', null, { polling: 100 })
  const ultraTier = (await ultra.evaluate('window.__sceneStats()')) as Record<string, string | number>
  check('the second page draws Ultra', ultraTier.tier === 'ultra', String(ultraTier.tier))
  await cloudChecks(ultra, 'ultra', clouds)
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
} finally {
  await browser.close()
  stopServer(server)
}
console.log(failures === 0 ? 'flicker: all ok' : `flicker: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
