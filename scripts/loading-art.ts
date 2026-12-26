/**
 * The loading screen's skyline, traced from the heightmap, and with `--frames` its rendered frames.
 * The skyline uses the flight camera's own pose and field of view, so the two line up.
 *
 * `npm run loading-art`, or `npm run build` then `npm run loading-art -- --frames`.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { flightStart, type FlightPreset } from '../app/engine/flight/presets'
import { fromWorld, toWorld, WORLD } from '../app/engine/geo'
import { openWorld, streamRest } from '../app/engine/world-data'
import { glArgs } from './lib/gl-args'
import { findFreePort, startServer, stopServer } from './lib/serve'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const TEMPLATE = join(ROOT, 'app/spa-loading-template.html')
const FRAMES_DIR = join(ROOT, 'public/loading')
const RENDERS = join(ROOT, 'renders/loading')

const EYE = { lat: 46.3722, lon: 10.0465, altitude: 2800 }
/** Degrees clockwise from north. */
const BEARING = 281
/** Degrees, negative looking down. */
const PITCH = -7
const WIDTH = 1920
const HEIGHT = 1080
/** The flight camera's vertical field of view, `FLY_FOV` in `engine/cameras/index.ts`. */
const FOV_DEGREES = 60
const COLUMN = 4
/** Distance bands in metres, far first, the order the layers are drawn in. */
const BANDS: [number, number][] = [
  [4500, 60000],
  [1500, 4500],
  [150, 1500],
]
/** Largest error, in pixels, a simplified skyline may have. */
const TOLERANCE = 1.2
const TIMES = ['morning', 'golden', 'night'] as const
/** WebP quality of the frames, lowered in steps until a frame fits `MAX_FRAME_BYTES`. */
const QUALITY = 88
const MAX_FRAME_BYTES = 120 * 1024

function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(join(ROOT, 'public', path))
  return Promise.resolve(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer)
}

function simplify(points: [number, number][], tolerance: number): [number, number][] {
  if (points.length < 3) return points
  const [ax, ay] = points[0]!
  const [bx, by] = points[points.length - 1]!
  const length = Math.hypot(bx - ax, by - ay) || 1
  let worst = 0
  let at = 0
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i]!
    const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / length
    if (d > worst) {
      worst = d
      at = i
    }
  }
  if (worst <= tolerance) return [points[0]!, points[points.length - 1]!]
  return [...simplify(points.slice(0, at + 1), tolerance).slice(0, -1), ...simplify(points.slice(at), tolerance)]
}

/** A pose always looks at the ground, so the pitch comes from where the ground meets the line of sight. */
function aimedView(ground: (x: number, z: number) => number): FlightPreset {
  const eye = toWorld(EYE.lat, EYE.lon)
  const eyeY = EYE.altitude - WORLD.elevationOffset
  const above = Math.round(eyeY - ground(eye.x, eye.z))
  const b = (BEARING * Math.PI) / 180
  const slope = Math.tan((PITCH * Math.PI) / 180)
  let d = 500
  while (d < 30000 && ground(eye.x + Math.sin(b) * d, eye.z - Math.cos(b) * d) < eyeY + d * slope) d += 10
  const look = fromWorld(eye.x + Math.sin(b) * d, 0, eye.z - Math.cos(b) * d)
  const round = (v: number) => Math.round(v * 1e5) / 1e5
  return { key: 'pose', label: 'Alp Grüm', lat: EYE.lat, lon: EYE.lon, above, lookLat: round(look.lat), lookLon: round(look.lon), lookAbove: 0, station: '' }
}

async function traceSkyline(): Promise<{ svg: string; view: FlightPreset }> {
  const focus = { x: 0, z: 0 }
  const data = await openWorld(fetchBytes, focus)
  await streamRest(fetchBytes, data, focus)
  const ground = (x: number, z: number) => data.field.sampleHeight(x, z)
  const view = aimedView(ground)
  const eye = flightStart(view, ground)
  const pose = [view.lat, view.lon, view.above, view.lookLat, view.lookLon].join(',')
  console.log(`eye ${(eye.y + WORLD.elevationOffset).toFixed(0)} m, ${view.above} m above the ground, pitch ${((eye.pitch * 180) / Math.PI).toFixed(1)} degrees, pose ${pose}`)
  // The camera's axes for Euler angles (pitch, heading, 0) in YXZ order, as the flight camera sets them.
  const [sh, ch, sp, cp] = [Math.sin(eye.heading), Math.cos(eye.heading), Math.sin(eye.pitch), Math.cos(eye.pitch)]
  const forward = [-cp * sh, sp, -cp * ch]
  const right = [ch, 0, -sh]
  const up = [sp * sh, cp, sp * ch]
  const focal = HEIGHT / 2 / Math.tan((FOV_DEGREES * Math.PI) / 360)
  const columns = WIDTH / COLUMN + 1
  const highest = BANDS.map(() => new Float64Array(columns).fill(HEIGHT + 20))
  const half = data.field.half

  // Rays fan out a little past the widest view the screen shows.
  for (let a = -55; a <= 55; a += 0.03) {
    const bearing = eye.heading + (a * Math.PI) / 180
    const dx = -Math.sin(bearing)
    const dz = -Math.cos(bearing)
    for (let d = 150; d < 60000; d += Math.max(8, d * 0.003)) {
      const x = eye.x + dx * d
      const z = eye.z + dz * d
      if (Math.abs(x) > half || Math.abs(z) > half) break
      const vx = x - eye.x
      const vy = ground(x, z) - eye.y
      const vz = z - eye.z
      const depth = vx * forward[0]! + vy * forward[1]! + vz * forward[2]!
      if (depth <= 0) continue
      const px = WIDTH / 2 + (focal * (vx * right[0]! + vz * right[2]!)) / depth
      const py = HEIGHT / 2 - (focal * (vx * up[0]! + vy * up[1]! + vz * up[2]!)) / depth
      const column = Math.round(px / COLUMN)
      if (column < 0 || column >= columns) continue
      BANDS.forEach(([near, far], band) => {
        if (d >= near && d < far && py < highest[band]![column]!) highest[band]![column] = py
      })
    }
  }

  const svg = highest
    .map((row, band) => {
      const points = simplify(
        Array.from(row, (py, column): [number, number] => [column * COLUMN, Math.min(HEIGHT + 20, Math.max(-20, py))]),
        TOLERANCE,
      )
      const d = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${Math.round(y)}`).join('') + `V${HEIGHT}H0Z`
      return `<path class="h${band + 1}" d="${d}"/>`
    })
    .join('')
  return { svg, view }
}

function replaceBetween(text: string, open: string, close: string, value: string): string {
  const a = text.indexOf(open)
  const b = text.indexOf(close)
  if (a < 0 || b < a) throw new Error(`${open} ... ${close} not found in ${TEMPLATE}`)
  return text.slice(0, a + open.length) + value + text.slice(b)
}

async function renderFrames(view: FlightPreset): Promise<Record<string, { src: string; ph: string }>> {
  mkdirSync(FRAMES_DIR, { recursive: true })
  mkdirSync(RENDERS, { recursive: true })
  const port = await findFreePort()
  const origin = `http://127.0.0.1:${port}`
  const server = await startServer(port, origin, true)
  const browser = await chromium.launch({ args: glArgs() })
  const frames: Record<string, { src: string; ph: string }> = {}
  try {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })
    const pose = [view.lat, view.lon, view.above, view.lookLat, view.lookLon].join(',')
    for (const time of TIMES) {
      await page.goto(`${origin}/?pose=${pose}&time=${time}&weather=clear&quality=ultra&windfx=0&shot=1`, { waitUntil: 'load', timeout: 180_000 })
      await page.waitForFunction('window.__sceneSettled === true', null, { timeout: 180_000 })
      await page.addStyleTag({ content: '.stage__hud { display: none !important }' })
      await page.waitForTimeout(1500)
      const png = join(RENDERS, `${time}.png`)
      await page.screenshot({ path: png })
      const webp = join(FRAMES_DIR, `${time}.webp`)
      for (let quality = QUALITY; quality >= 60; quality -= 4) {
        execFileSync('convert', [png, '-strip', '-quality', String(quality), '-define', 'webp:method=6', webp])
        if (readFileSync(webp).length <= MAX_FRAME_BYTES) break
      }
      const tiny = execFileSync('convert', [png, '-resize', '32x18', '-strip', '-quality', '40', 'webp:-'])
      frames[time] = { src: `/loading/${time}.webp`, ph: `data:image/webp;base64,${tiny.toString('base64')}` }
      console.log(`${time}: ${Math.round(readFileSync(webp).length / 1024)} KB, placeholder ${tiny.length} bytes`)
    }
  } finally {
    await browser.close()
    stopServer(server)
  }
  return frames
}

let template = readFileSync(TEMPLATE, 'utf8')
const { svg, view } = await traceSkyline()
template = replaceBetween(template, '<!-- loading-art:skyline -->', '<!-- /loading-art:skyline -->', svg)
console.log(`skyline: ${svg.length} bytes`)
if (process.argv.includes('--frames')) {
  const frames = await renderFrames(view)
  template = replaceBetween(template, '/* loading-art:frames */', '/* /loading-art:frames */', JSON.stringify(frames))
}
writeFileSync(TEMPLATE, template)
