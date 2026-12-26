/**
 * The golden eagle's review sheets: the built game at a mountain view, clear
 * noon, with one posed eagle in front of the camera through `window.__bird`.
 * For each tier it writes two turntables of eight angles (gliding and
 * perched), the pose sheet of the named poses, close-ups of the head, the
 * follow distance and far away, the back view from a camera over the
 * eagle's shoulders, the reference frames beside the pose sheet,
 * and the eagle's GPU cost at the follow distance (shown against hidden).
 *
 *   SHOTS_GPU=1 \
 *     npm run bird-review -- --built [--tiers=high,ultra] [--only=stand,poses,turntable,closeups,back,cost] [--out=b4]
 *     [--weather=clear|overcast]
 *
 * `--only=colours` sets each body colour region beside the same region of a
 * photo at the same size (`colourReview`).
 *
 * `--only=outline` writes the blueprint review instead: perched and alert
 * from the side, front, back and three-quarter with the blueprint outline
 * drawn over each (orange; projected from the camera's field of view,
 * without perspective), the same at the follow distance and at each
 * simpler level, and each part beside a crop of its photo.
 *
 * Output: `renders/<out>/<tier>/`, `renders/b4/` unless `--out` says otherwise.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { PNG } from 'pngjs'
import { buildEagleMesh } from '../app/engine/bird/model'
import { POSES, POSE_LABELS, type PoseName } from '../app/engine/bird/pose'
import { loadBlueprint, poseEagle, type BlueprintView } from './lib/bird-blueprint'
import { webgpuArgs } from './lib/gl-args'
import { findFreePort, startServer, stopServer } from './lib/serve'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const tiers = (flags.get('tiers') ?? 'high,ultra').split(',')
const only = new Set((flags.get('only') ?? 'stand,poses,turntable,closeups,back,cost').split(','))
const outName = flags.get('out') ?? 'b4'
const preset = flags.get('preset') ?? 'morteratsch'
const weather = flags.get('weather') ?? 'clear'
/**
 * The camera near the Bernina pass looking north toward Piz Languard: nearly
 * level, so a side view of the bird is not seen from above, and with the noon
 * sun behind it, so the bird is lit from the front as in the reference photos.
 * Lat, lon, metres above ground, look lat, look lon.
 */
const VIEW_POSE = flags.get('pose') ?? '46.40,9.975,300,46.4847,9.9533'
const refs = flags.get('refs') ?? resolve('assets/reference/golden-eagle')
/** With `--iteration=NN`, the main sheets are also copied to `renders/<out>/iterations/` under that number, so each round can be looked back on. */
const iteration = flags.get('iteration')
const WIDTH = 1920
const HEIGHT = 1080
/** Square cut from the middle of the frame for each sheet cell, pixels. */
const CELL = 820
/** Frames the temporal resolve needs to settle after the bird appears, as a wait in ms. */
const SETTLE_MS = 1600

/** The nine frames of the reference sheet, then standing and walking, each from the reference's angle: turned toward the camera and seen a little from below. */
const SHEET: { pose: PoseName; angle: number; below?: number; pitch?: number; lift?: number }[] = [
  { pose: 'perched', angle: 15, below: -5 },
  { pose: 'takeOff', angle: 20, below: 0 },
  { pose: 'flapping', angle: 20, below: 10 },
  { pose: 'glide', angle: 60, below: 26 },
  { pose: 'lookDown', angle: 50, below: 22 },
  { pose: 'soar', angle: 55, below: 28 },
  { pose: 'dive', angle: -90, below: 10 },
  { pose: 'preLand', angle: 55, below: 5 },
  { pose: 'landing', angle: 60, below: 5 },
  { pose: 'standing', angle: 20, below: -5 },
  { pose: 'walking', angle: 5, below: -5 },
]

/** The page's hooks this script reads. Cast inline at each use: the callbacks run in the page, and no global type is redeclared. */
interface Hooks {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __sceneStats?: () => Record<string, number | string>
  __bird: {
    show(options: Record<string, unknown>): void
    hide(): void
    state(): { shown: boolean; lod: number; triangles: number; plumage: boolean; fovDeg: number }
  }
  __engine: { measure(frames: number): Promise<{ frameMs: number; passes: Record<string, number>; meanFrameMs: number; drawCalls: number; triangles: number }> }
}
function montage(files: string[], labels: string[], out: string, columns: number, tile: number): void {
  const args = ['-background', '#1b1d22', '-fill', '#e8e4da', '-font', 'DejaVu-Sans', '-pointsize', '22']
  files.forEach((file, i) => args.push('-label', labels[i]!, file))
  args.push('-tile', `${columns}x`, '-geometry', `${tile}x${tile}+6+6`, out)
  const run = spawnSync('montage', args, { stdio: 'inherit' })
  if (run.status !== 0) throw new Error(`montage failed for ${out}`)
}

/** Writes `left` and `right` side by side at the same height. */
function besides(left: string, right: string, out: string, height: number): void {
  const run = spawnSync('convert', [left, '-resize', `x${height}`, right, '-resize', `x${height}`, '-background', '#1b1d22', '+append', out], { stdio: 'inherit' })
  if (run.status !== 0) throw new Error(`convert failed for ${out}`)
}

/**
 * The longest thin dark line in a back-view frame, in pixels: pixels much
 * darker (by 22 of 255 in luma) than the pixels 4 above and below, or 4 to
 * either side, followed along the row and the column. A dark area, such as a
 * wing in shade, is not thin and does not count; the HUD column at the right
 * edge is left out. A run past `DARK_LINE_LIMIT` means a dark line between
 * the feather groups.
 */
const DARK_LINE_LIMIT = 24
function darkestLine(file: string): { longest: number; ok: boolean } {
  const png = PNG.sync.read(readFileSync(file))
  const w = png.width
  const h = png.height
  const luma = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) luma[i] = 0.2126 * png.data[i * 4]! + 0.7152 * png.data[i * 4 + 1]! + 0.0722 * png.data[i * 4 + 2]!
  const thin = new Uint8Array(w * h)
  const right = w - 140
  for (let y = 4; y < h - 4; y++) {
    for (let x = 4; x < right - 4; x++) {
      const l = luma[y * w + x]!
      if (l > 90) continue
      const across = luma[(y - 4) * w + x]! - l > 22 && luma[(y + 4) * w + x]! - l > 22
      const along = luma[y * w + x - 4]! - l > 22 && luma[y * w + x + 4]! - l > 22
      if (across || along) thin[y * w + x] = 1
    }
  }
  let longest = 0
  for (let y = 0; y < h; y++) {
    let run = 0
    for (let x = 0; x < w; x++) run = thin[y * w + x] ? run + 1 : 0, longest = Math.max(longest, run)
  }
  for (let x = 0; x < w; x++) {
    let run = 0
    for (let y = 0; y < h; y++) run = thin[y * w + x] ? run + 1 : 0, longest = Math.max(longest, run)
  }
  const ok = longest <= DARK_LINE_LIMIT
  if (!ok) console.log(`FAIL ${file}: a dark line ${longest} pixels long`)
  return { longest, ok }
}

async function shoot(page: Page, file: string, show: Record<string, unknown>, cell = CELL): Promise<void> {
  await page.evaluate((o) => (window as unknown as Hooks).__bird.show(o), show)
  await page.waitForTimeout(SETTLE_MS)
  await page.screenshot({ path: file, clip: { x: (WIDTH - cell) / 2, y: (HEIGHT - cell) / 2, width: cell, height: cell } })
}

async function review(page: Page, origin: string, tier: string): Promise<Record<string, unknown>> {
  const out = join(ROOT, 'renders', outName, tier)
  const cells = join(out, 'cells')
  mkdirSync(cells, { recursive: true })
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(`${origin}/?preset=${preset}&time=noon&weather=${weather}&cam=fly&shot=1&quality=${tier}&life=0&pose=${VIEW_POSE}`, { waitUntil: 'load', timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__sceneReady === true, null, { timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__sceneSettled === true, null, { timeout: 180_000 })
  const report: Record<string, unknown> = { tier }

  // The plumage is painted beside the game; every sheet waits for it.
  await page.waitForFunction(() => (window as unknown as Hooks).__bird.state().plumage, null, { timeout: 60_000 })
  // The view without the bird, to tell the world's own look from anything the bird changes.
  await page.evaluate(() => (window as unknown as Hooks).__bird.hide())
  await page.waitForTimeout(SETTLE_MS)
  await page.screenshot({ path: join(out, 'plain.png') })

  if (only.has('stand')) {
    // The standing eagle from four sides and the perched one from the front and side, seen from a little below, as a viewer on the ground sees it.
    const files: string[] = []
    const labels: string[] = []
    const views: [string, Record<string, unknown>, string][] = [
      ['side', { pose: 'standing', angle: 0, below: 5 }, 'Standing, side'],
      ['front', { pose: 'standing', angle: -90, below: 5 }, 'Standing, front'],
      ['three-quarter', { pose: 'standing', angle: -45, below: 5 }, 'Standing, three-quarter'],
      ['back', { pose: 'standing', angle: 90, below: 5 }, 'Standing, from behind'],
      ['perched-front', { pose: 'perched', angle: -80, below: 5 }, 'Perched, front'],
      ['perched-side', { pose: 'perched', angle: 15, below: -5 }, 'Perched, side'],
    ]
    for (const [name, show, label] of views) {
      const file = join(cells, `stand-${name}.png`)
      await shoot(page, file, { distance: 1.35, lod: 0, ...show })
      files.push(file)
      labels.push(label)
    }
    montage(files, labels, join(out, 'standing.png'), 3, 560)
  }
  if (only.has('turntable')) {
    for (const pose of ['glide', 'perched'] as const) {
      const files: string[] = []
      const labels: string[] = []
      for (let angle = 0; angle < 360; angle += 45) {
        const file = join(cells, `turn-${pose}-${angle}.png`)
        await shoot(page, file, { pose, angle, distance: pose === 'glide' ? 2.7 : 1.7, lod: 0 })
        files.push(file)
        labels.push(`${angle}°`)
      }
      montage(files, labels, join(out, `turntable-${pose}.png`), 4, 480)
    }
  }
  if (only.has('poses')) {
    const files: string[] = []
    const labels: string[] = []
    for (const [i, view] of SHEET.entries()) {
      const file = join(cells, `pose-${i + 1}-${view.pose}.png`)
      const ground = view.pose === 'perched' || view.pose === 'standing' || view.pose === 'walking'
      // From far with a tight crop, so the picture has as little perspective as the drawn frames: up close the near wingtip looms twice the size of the far one.
      await shoot(page, file, { pose: view.pose, angle: view.angle, below: view.below ?? 0, pitch: view.pitch ?? 0, lift: view.lift ?? 0, distance: ground ? 4.5 : 7, lod: 0 }, ground ? 300 : 340)
      files.push(file)
      labels.push(`${i + 1} ${POSE_LABELS[view.pose]}`)
    }
    const sheet = join(out, 'poses.png')
    montage(files, labels, sheet, 4, 420)
    for (const name of ['animation-frames.jpeg', 'animation-frames-from-behind.jpeg']) {
      const reference = join(refs, name)
      if (existsSync(reference)) besides(sheet, reference, join(out, `poses-vs-${name.replace(/\.jpeg$/, '')}.png`), 1300)
    }
  }
  if (only.has('closeups')) {
    const files: string[] = []
    const labels: string[] = []
    const closeups: [string, Record<string, unknown>, string][] = [
      ['head', { pose: 'standing', angle: 180, distance: 0.24, focus: 'jaw', lod: 0 }, 'Head in profile, near model'],
      ['head-front', { pose: 'perched', angle: -70, distance: 0.55, focus: 'head', lod: 0 }, 'Head from the front, near model'],
      ['head-three-quarter', { pose: 'standing', angle: 145, below: 10, distance: 0.3, focus: 'jaw', lod: 0 }, 'Head three-quarter from below, near model'],
      ['wing', { pose: 'soar', angle: 30, below: -75, distance: 2.6, lod: 0 }, 'Wings from above, near model'],
      ['wing-below', { pose: 'soar', angle: 30, below: 75, distance: 2.6, lod: 0 }, 'Wings from below, near model'],
      ['perched-photo', { pose: 'perched', angle: -55, below: 8, distance: 1.5, lod: 0 }, 'Perched, as in the perched photos'],
      ['feet', { pose: 'standing', angle: -30, below: 8, distance: 0.55, focus: 'toeL3_0', lod: 0 }, 'Feet, near model'],
      ['follow', { pose: 'glide', angle: 90, pitch: -12, distance: 7, lift: -1.2 }, 'Follow distance, by size'],
      ['far', { pose: 'soar', angle: -20, distance: 40 }, 'Far, by size'],
    ]
    for (const [name, show, label] of closeups) {
      const file = join(cells, `close-${name}.png`)
      await shoot(page, file, show)
      const state = await page.evaluate(() => (window as unknown as Hooks).__bird.state())
      files.push(file)
      labels.push(`${label} (level ${state.lod}, ${state.triangles} triangles)`)
    }
    montage(files, labels, join(out, 'closeups.png'), 3, 560)
  }
  if (only.has('back')) {
    // Back-mounted camera looking forward over the head (full frames, uncropped).
    for (const [name, show] of [['back-glide', { pose: 'glide' }], ['back-bank', { pose: 'soar', roll: 28 }], ['back-flap', { pose: 'flapping' }], ['back-beat', { pose: 'flapDown' }]] as const) {
      await page.evaluate((o) => (window as unknown as Hooks).__bird.show(o), { ...show, mount: true, lod: 0 })
      await page.waitForTimeout(SETTLE_MS)
      await page.screenshot({ path: join(out, `${name}.png`) })
      report[`${name}DarkLine`] = darkestLine(join(out, `${name}.png`))
    }
  }
  if (only.has('outline')) await outlineReview(page, out, cells)
  if (only.has('colours')) await colourReview(page, out, cells)
  if (only.has('cost')) {
    // The same view with the bird at the follow distance and without it; the difference is the eagle's cost.
    await page.evaluate(() => (window as unknown as Hooks).__bird.show({ pose: 'glide', angle: 90, pitch: -12, distance: 7, lift: -1.2 }))
    await page.waitForTimeout(2000)
    const shown = await page.evaluate(() => (window as unknown as Hooks).__engine.measure(120))
    const state = await page.evaluate(() => (window as unknown as Hooks).__bird.state())
    await page.evaluate(() => (window as unknown as Hooks).__bird.hide())
    await page.waitForTimeout(2000)
    const hidden = await page.evaluate(() => (window as unknown as Hooks).__engine.measure(120))
    report.cost = {
      level: state.lod,
      triangles: state.triangles,
      gpuMs: { shown: shown.frameMs, hidden: hidden.frameMs, eagle: shown.frameMs - hidden.frameMs },
      passesShown: shown.passes,
      passesHidden: hidden.passes,
      drawCalls: { shown: shown.drawCalls, hidden: hidden.drawCalls },
      meanFrameMs: { shown: shown.meanFrameMs, hidden: hidden.meanFrameMs },
    }
  }
  const stats = await page.evaluate(() => (window as unknown as Hooks).__sceneStats?.() ?? {})
  report.gpuErrors = stats.gpuErrors ?? 'not reported'
  report.consoleErrors = errors
  if (only.has('poses')) {
    const perched = join(cells, 'perched-side.png')
    await shoot(page, perched, { pose: 'standing', angle: 0, below: 12, distance: 1.7, lod: 0 })
    const photo = join(refs, 'perching.png')
    if (existsSync(perched) && existsSync(photo)) besides(perched, photo, join(out, 'perched-vs-photo.png'), 820)
  }
  writeFileSync(join(out, 'review.json'), JSON.stringify(report, null, 2))
  if (iteration) {
    const keep = join(ROOT, 'renders', outName, 'iterations')
    mkdirSync(keep, { recursive: true })
    for (const name of ['standing.png', 'poses-vs-animation-frames.png', 'perched-vs-photo.png', 'closeups.png', 'back-glide.png', 'back-bank.png', 'turntable-perched.png', 'turntable-glide.png']) {
      if (existsSync(join(out, name))) copyFileSync(join(out, name), join(keep, `${iteration}-${tier}-${name}`))
    }
  }
  return report
}

/**
 * Draws `outline` (blueprint metres, origin under the feet) over the square
 * cell `file`: the bird's middle at the cell's centre, `origin` the feet's
 * place in the bird's frame along the view's horizontal (`across`) and up,
 * `pixelsPerMetre` at the bird's distance. `mirror` flips the outline's
 * horizontal for views whose blueprint looks the other way.
 */
function drawOutline(file: string, outline: readonly (readonly [number, number])[], across: number, up: number, pixelsPerMetre: number, cell: number, mirror: boolean): void {
  const c = cell / 2
  const points = outline.map(([u, v]) => `${(c + (across + (mirror ? -u : u)) * pixelsPerMetre).toFixed(1)},${(c - (up + v) * pixelsPerMetre).toFixed(1)}`)
  const run = spawnSync('convert', [file, '-fill', 'none', '-stroke', '#ff8a1c', '-strokewidth', '2', '-draw', `polygon ${points.join(' ')}`, file], { stdio: 'inherit' })
  if (run.status !== 0) throw new Error(`convert failed for ${file}`)
}

/** Every view of the blueprint review; see the header. */
async function outlineReview(page: Page, out: string, cells: string): Promise<void> {
  const outlines = loadBlueprint()
  const mesh = buildEagleMesh(2)
  const OUTLINE_CELL = 420
  const DISTANCE = 2.4
  // Side on the angle shows the beak to the right; front and back face the camera and away; side2 was taken about 18 degrees off the side.
  const views: { pose: 'perched' | 'alert'; name: string; angle: number; outline: BlueprintView | null; label: string }[] = [
    { pose: 'perched', name: 'side', angle: -18, outline: 'side', label: 'Perched, side2' },
    { pose: 'perched', name: 'front', angle: -90, outline: 'front', label: 'Perched, front' },
    { pose: 'perched', name: 'back', angle: 90, outline: 'back', label: 'Perched, back' },
    { pose: 'perched', name: 'three-quarter', angle: -45, outline: null, label: 'Perched, 3/4' },
    { pose: 'alert', name: 'side', angle: 0, outline: 'standing', label: 'Alert, side3' },
    { pose: 'alert', name: 'front', angle: -90, outline: null, label: 'Alert, front' },
    { pose: 'alert', name: 'back', angle: 90, outline: null, label: 'Alert, back' },
    { pose: 'alert', name: 'three-quarter', angle: -45, outline: null, label: 'Alert, 3/4' },
  ]
  const levels: { key: string; lod: number | null; distance: number; label: string }[] = [
    { key: 'near', lod: 0, distance: DISTANCE, label: 'near' },
    { key: 'level1', lod: 1, distance: DISTANCE, label: 'level 1' },
    { key: 'level2', lod: 2, distance: DISTANCE, label: 'level 2' },
    { key: 'follow', lod: null, distance: 7, label: 'follow' },
  ]
  for (const level of levels) {
    const files: string[] = []
    const labels: string[] = []
    for (const view of views) {
      const file = join(cells, `outline-${level.key}-${view.pose}-${view.name}.png`)
      const cell = Math.round(OUTLINE_CELL * DISTANCE / level.distance)
      await shoot(page, file, { pose: view.pose, angle: view.angle, distance: level.distance, lod: level.lod }, cell)
      const state = await page.evaluate(() => (window as unknown as Hooks).__bird.state())
      if (view.outline) {
        const origin = poseEagle(POSES[view.pose], mesh).origin
        const pixelsPerMetre = HEIGHT / (2 * level.distance * Math.tan((state.fovDeg * Math.PI) / 360))
        const across = view.outline === 'front' ? origin[0] : view.outline === 'back' ? -origin[0] : origin[2]
        drawOutline(file, outlines[view.outline], across, origin[1], pixelsPerMetre, cell, view.outline === 'front')
      }
      files.push(file)
      labels.push(`${view.label}, ${level.label}, L${state.lod} ${Math.round(state.triangles / 1000)}k tris`)
    }
    montage(files, labels, join(out, `outline-${level.key}.png`), 4, 480)
  }
  // Each part beside the photo it was made from.
  const parts: [string, Record<string, unknown>, string][] = [
    ['head', { pose: 'alert', angle: 0, distance: 0.3, focus: 'jaw', lod: 0 }, 'head-closeup.png'],
    ['perched', { pose: 'perched', angle: -55, below: 8, distance: 1.5, lod: 0 }, 'perched2.png'],
    ['perched-side', { pose: 'perched', angle: -18, distance: 1.6, lod: 0 }, 'side2.jpeg'],
    ['alert', { pose: 'alert', angle: 0, distance: 1.7, lod: 0 }, 'side3.jpeg'],
    ['legs', { pose: 'perched', angle: -60, below: 5, distance: 0.8, focus: 'tarsusL', lod: 0 }, 'trousers.png'],
    ['legs2', { pose: 'alert', angle: 20, distance: 0.8, focus: 'tarsusL', lod: 0 }, 'trousers2.png'],
    ['wings', { pose: 'soar', angle: 30, below: -75, distance: 2.6, lod: 0 }, 'wings.png'],
    ['wings-below', { pose: 'soar', angle: 30, below: 75, distance: 2.6, lod: 0 }, 'wings-from-below.png'],
    ['flying', { pose: 'soar', angle: 60, below: -60, distance: 3, lod: 0 }, 'flying.png'],
  ]
  for (const [name, show, photo] of parts) {
    const file = join(cells, `part-${name}.png`)
    await shoot(page, file, show)
    const reference = join(refs, photo)
    if (existsSync(reference)) besides(file, reference, join(out, `part-${name}-vs-photo.png`), 820)
  }
}

/**
 * The body's colour regions beside the same region of a photo, each pair at
 * the same size: ours a close-up on the region's joint, the photo cropped to
 * the box `[x, y, width, height]` in its own pixels and scaled to fill the
 * same square. Then the whole views beside their photos.
 */
async function colourReview(page: Page, out: string, cells: string): Promise<void> {
  const SIZE = 400
  const regions: [string, Record<string, unknown>, string, [number, number, number, number]][] = [
    ['crown', { pose: 'alert', angle: 180, distance: 0.32, focus: 'head', lod: 0 }, 'head-closeup.png', [560, 110, 420, 300]],
    ['throat', { pose: 'alert', angle: 180, distance: 0.4, focus: 'neck5', lod: 0 }, 'head-closeup.png', [560, 400, 420, 330]],
    ['nape', { pose: 'alert', angle: 0, distance: 0.5, focus: 'neck4', lod: 0 }, 'side3.jpeg', [850, 140, 190, 200]],
    ['mantle', { pose: 'alert', angle: 0, below: -15, distance: 0.55, focus: 'neck0', lod: 0 }, 'side3.jpeg', [700, 230, 200, 120]],
    ['neck-side', { pose: 'perched', angle: -120, distance: 0.5, focus: 'neck2', lod: 0 }, 'perched.png', [105, 55, 110, 110]],
    ['upper-breast', { pose: 'perched', angle: -120, below: 5, distance: 0.55, focus: 'chest', lod: 0 }, 'perched.png', [95, 140, 125, 125]],
    ['belly', { pose: 'perched', angle: -110, below: 5, distance: 0.55, focus: 'root', lod: 0 }, 'perched.png', [105, 250, 125, 125]],
    ['nape-perched2', { pose: 'perched', angle: -55, distance: 0.5, focus: 'neck3', lod: 0 }, 'perched2.png', [105, 35, 80, 80]],
  ]
  const files: string[] = []
  const labels: string[] = []
  for (const [name, show, photo, [x, y, w, h]] of regions) {
    const ours = join(cells, `colour-${name}.png`)
    await shoot(page, ours, show, SIZE)
    const crop = join(cells, `colour-${name}-photo.png`)
    const run = spawnSync('convert', [join(refs, photo), '-crop', `${w}x${h}+${x}+${y}`, '+repage', '-resize', `${SIZE}x${SIZE}^`, '-gravity', 'center', '-extent', `${SIZE}x${SIZE}`, crop], { stdio: 'inherit' })
    if (run.status !== 0) throw new Error(`convert failed for ${crop}`)
    files.push(ours, crop)
    labels.push(`${name}, ours`, `${name}, ${photo}`)
  }
  montage(files, labels, join(out, 'colours-regions.png'), 4, SIZE)
  const views: [string, Record<string, unknown>, string][] = [
    ['side3', { pose: 'alert', angle: 0, distance: 1.7, lod: 0 }, 'side3.jpeg'],
    ['perched', { pose: 'perched', angle: -120, below: 5, distance: 1.5, lod: 0 }, 'perched.png'],
    ['perched2', { pose: 'perched', angle: -55, below: 8, distance: 1.5, lod: 0 }, 'perched2.png'],
    ['head', { pose: 'alert', angle: 180, distance: 0.3, focus: 'jaw', lod: 0 }, 'head-closeup.png'],
  ]
  for (const [name, show, photo] of views) {
    const file = join(cells, `colour-view-${name}.png`)
    await shoot(page, file, show)
    besides(file, join(refs, photo), join(out, `colours-${name}-vs-photo.png`), 820)
  }
}

const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, flags.get('built') === 'true')
const browser = await chromium.launch({ args: [...webgpuArgs(), '--disable-lcd-text', '--force-color-profile=srgb', '--hide-scrollbars'] })
try {
  for (const tier of tiers) {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })
    const page = await context.newPage()
    const report = await review(page, origin, tier)
    console.log(JSON.stringify(report, null, 2))
    await context.close()
  }
} finally {
  await browser.close()
  stopServer(server)
}
