/**
 * Scripted camera checks in Chromium, written to `renders/step7/`, or to `renders/<name>/`
 * with `--step=<name>`. `SHOTS_GPU=1` renders on the GPU.
 *
 * `npm run cameras -- [keys] [touch] [ride] [exits] [entry] [cable] [cover] [cinematic] [--built]` (all when none is named)
 */
import type { ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, devices, type Browser, type CDPSession, type Page } from 'playwright'
import { Vector3 } from 'three'
import { fromWorld, toWorld } from '../app/engine/geo'
import { arcOfChainage, lineTimetable, TrackFrame, UNIT_CARS } from '../app/engine/train/layout'
import { newPosition, ROUND_TRIP, SEARCH_FROM, trainAt } from '../app/engine/train/timetable'
import { loadWorldData } from '../app/engine/world-data'
import { glArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'

interface Probe {
  mode: string
  cabin?: number
  phase?: string
  inside?: boolean
  local?: [number, number, number]
  seatEye?: [number, number, number]
  localForward?: [number, number, number]
  drawnOffset?: number
  side?: number
  lean?: number
  hidden?: boolean
  margin?: number
  radius?: number
  distance?: number
  spot?: number
  fov?: number
  trainDistance?: number
  cabinDistance?: number
  inTrain?: boolean
  inCabin?: boolean
  overGround?: number
}

declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __sceneStats?: () => Record<string, number | string>
  __cameras?: {
    mode(): string
    set(name: string): void
    look(direction: string): void
    probe(): Probe
    advance(seconds: number, step: number): Probe[]
    trainsVisible(on: boolean): void
    ride(): void
    seat(coach: number): void
    select(name: string): void
    cabin(index: number): void
  }
  __cablecars?: { cabins(): { x: number; y: number; z: number; dirX: number; dirZ: number }[] }
  __flyer?: {
    state(): { x: number; y: number; z: number; speed: number }
    teleport(x: number, y: number, z: number, heading: number, pitch?: number): void
  }
  __trains?: { time(): number; setTime(seconds: number): void }
  __ahead?: (range: number) => { near: number; hits: { name: string; distance: number }[] }
  addEventListener(type: string, fn: (event: unknown) => void): void
}
declare const document: {
  querySelector(selector: string): { getBoundingClientRect(): { x: number; y: number; width: number; height: number }; textContent: string | null } | null
  querySelectorAll(selector: string): ArrayLike<{ getBoundingClientRect(): { x: number; y: number; width: number; height: number }; textContent: string | null; getAttribute(name: string): string | null }>
}
declare function getComputedStyle(element: unknown): { display: string; opacity: string; visibility: string }
declare const innerWidth: number
type Bitmap = { width: number; height: number }
declare function createImageBitmap(blob: Blob): Promise<Bitmap>
declare const OffscreenCanvas: new (
  width: number,
  height: number,
) => { getContext(kind: '2d'): { drawImage(image: Bitmap, x: number, y: number): void; getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } | null }
declare function requestAnimationFrame(callback: () => void): number

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const STEP_DIR = process.argv.find((a) => a.startsWith('--step='))?.slice('--step='.length) ?? 'step7'
const OUT = join(ROOT, 'renders', STEP_DIR)
const TIMEOUT = 120_000
/** Most the coach leans in a curve, from `app/engine-webgl/cameras/index.ts`, in radians. */
const LEAN_MAX = (2 * Math.PI) / 180
/** Most the seat view turns between two 0.1 s steps, in radians. */
const LEAN_STEP = (0.2 * Math.PI) / 180
const LEAN_JERK = (0.05 * Math.PI) / 180
const COVER_LIMIT = 0.15
const INTERIOR_NEAR = 0.05

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(join(ROOT, 'public', path))
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const data = await loadWorldData(fetchBytes)
const line = data.line
const table = lineTimetable(line)
const frame = new TrackFrame(line, table)

function stationArc(name: string): number {
  const station = line.stations.find((s) => s.name === name)
  if (!station) throw new Error(`no station ${name}`)
  return arcOfChainage(line, station.chainage)
}

function downTimeAt(arc: number, from = SEARCH_FROM): number {
  const p = newPosition()
  for (let t = from; t < from + ROUND_TRIP; t += 0.5) {
    trainAt(table, 0, t, p)
    if (p.direction > 0 && p.middle >= arc) return t
  }
  throw new Error(`train 0 never reaches arc ${arc}`)
}

function spiralSpan(): { start: number; end: number } {
  const centre = toWorld(46.2542175, 10.1278742)
  const p = newPosition()
  const v = new Vector3()
  let start = -1
  let end = -1
  // The circle's radius is about 55 m; a car within 110 m of its middle is on it or entering it.
  for (let t = SEARCH_FROM; t < SEARCH_FROM + ROUND_TRIP / 2; t += 0.5) {
    trainAt(table, 0, t, p)
    let on = false
    for (const car of UNIT_CARS[0]!) {
      frame.point(p.middle + car.front, 1, v)
      if (Math.hypot(v.x - centre.x, v.z - centre.z) < 110) on = true
    }
    if (on && start < 0) start = t
    if (on) end = t
  }
  return { start, end }
}

async function open(page: Page, origin: string, query: string): Promise<void> {
  await page.goto(`${origin}/?${query}`, { waitUntil: 'load', timeout: TIMEOUT })
  await page.waitForFunction(() => window.__sceneReady === true && !!window.__cameras, null, { timeout: TIMEOUT })
  await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: TIMEOUT })
}

async function frames(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
}

const mode = (page: Page) => page.evaluate(() => window.__cameras!.mode())

async function keys(browser: Browser, origin: string): Promise<string[]> {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  const page = await context.newPage()
  const results: { key: string; expect: string; ok: boolean; got: string }[] = []
  const check = (key: string, expect: string, ok: boolean, got: unknown) => results.push({ key, expect, ok, got: String(got) })
  await open(page, origin, 'preset=brusio&shot=1&trainTime=5889&trainView=100')

  const hint = (await page.textContent('.hint')) ?? ''
  for (const label of ['Drag', 'Wheel', 'Esc', 'W / S', 'A / D', 'Space, E / Shift, Q', 'Arrows', '1 to 5', 'C', 'F', 'R', 'H', 'M', '?', '`', 'P', 'J']) {
    check(`hint lists ${label}`, 'present', hint.includes(label), '')
  }

  const cycle: string[] = []
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('KeyC')
    await sleep(200)
    cycle.push(await mode(page))
  }
  check('C', 'train, ride, cinematic, fly', cycle.join(',') === 'train,ride,cinematic,fly', cycle.join(','))

  await page.keyboard.press('KeyF')
  await sleep(300)
  const following = await page.evaluate(() => document.querySelector('.hud')?.textContent ?? '')
  check('F', 'Camera row reads Flight, following', following.includes('following'), following.replace(/\s+/g, ' '))
  await sleep(2500)
  await page.keyboard.down('ArrowLeft')
  await sleep(400)
  await page.keyboard.up('ArrowLeft')
  await sleep(300)
  const released = await page.evaluate(() => document.querySelector('.hud')?.textContent ?? '')
  check('Arrow key after F', 'following ends', !released.includes('following'), released.replace(/\s+/g, ' '))

  // The eye eases to 5 m outside the window, then cuts to the seat, so it never eases through the
  // wall. A string, because tsx wraps named inner functions in a `__name` helper the page lacks.
  const entry = page.evaluate(`new Promise((done) => {
    const eyes = []
    const started = performance.now()
    const step = () => {
      const probe = window.__cameras.probe()
      if (probe.mode === 'ride' && probe.local && probe.seatEye) eyes.push([...probe.local, ...probe.seatEye])
      const last = eyes[eyes.length - 1]
      const seated = last && Math.hypot(last[0] - last[3], last[1] - last[4], last[2] - last[5]) < 1e-3
      if (seated || performance.now() - started > 30000) done(eyes)
      else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })`) as Promise<[number, number, number, number, number, number][]>
  await page.keyboard.press('KeyR')
  const eyes = await entry
  check('R near a train', 'ride', (await mode(page)) === 'ride', await mode(page))
  const seatedAt = eyes.findIndex(([x, y, z, sx, sy, sz]) => Math.hypot(x - sx, y - sy, z - sz) < 1e-3)
  const lastEased = seatedAt > 0 ? eyes[seatedAt - 1]! : null
  const seat = eyes[seatedAt] ?? [0, 0, 0, 0.94, 1.77, 0]
  const side = Math.sign(seat[3]) || 1
  const approach = [side * (Math.abs(seat[3]) + 5), seat[4] + 0.3, seat[5]] as const
  const miss = lastEased ? Math.hypot(lastEased[0] - approach[0], lastEased[1] - approach[1], lastEased[2] - approach[2]) : NaN
  // Reported, not checked: from the far side the ease arcs low over the roof.
  let clearance = Infinity
  for (const [x, y, z] of eyes.slice(0, Math.max(seatedAt, 0))) {
    if (Math.abs(z) > 8) continue
    clearance = Math.min(clearance, Math.max(Math.abs(x) - 1.2, y - 2.85))
  }
  check(
    'R eases to 5 m outside the window, then cuts to the seat',
    'last eased eye within 0.5 m of the approach point, the next frame seated',
    seatedAt > 0 && miss < 0.5,
    `${seatedAt} eased frames, last one ${miss.toFixed(2)} m from the approach point, closest to the coach body ${clearance.toFixed(2)} m outside it`,
  )
  const seated = await page.evaluate(() => window.__cameras!.probe())
  const at = seated.seatEye ?? [NaN, NaN, NaN]
  check('R ends in the seat', 'eye at the seat', Math.hypot(seated.local![0] - at[0], seated.local![1] - at[1], seated.local![2] - at[2]) < 1e-3, JSON.stringify(seated.local))
  await page.keyboard.press('KeyR')
  await page.waitForFunction(() => window.__cameras!.mode() === 'fly', null, { timeout: 30_000 }).catch(() => {})
  const out = await page.evaluate(() => window.__flyer!.state())
  check('R again', 'eases out to fly above the train', (await mode(page)) === 'fly', `${await mode(page)} at y ${out.y.toFixed(0)}`)
  await sleep(500)
  const held = await page.evaluate(() => window.__flyer!.state())
  await page.keyboard.down('KeyW')
  await sleep(700)
  await page.keyboard.up('KeyW')
  const moved = await page.evaluate(() => window.__flyer!.state())
  check(
    'W after getting off',
    'the flyer holds beside the train, W sets it going',
    Math.hypot(held.x - out.x, held.y - out.y, held.z - out.z) < 0.1 && Math.hypot(moved.x - held.x, moved.y - held.y, moved.z - held.z) > 1,
    `${Math.hypot(held.x - out.x, held.y - out.y, held.z - out.z).toFixed(2)} m while held, then ${Math.hypot(moved.x - held.x, moved.y - held.y, moved.z - held.z).toFixed(1)} m`,
  )

  for (let k = 1; k <= 5; k++) {
    const before = await page.evaluate(() => window.__flyer!.state())
    await page.keyboard.press(`Digit${k}`)
    await sleep(300)
    const after = await page.evaluate(() => window.__flyer!.state())
    check(String(k), 'jumps to a preset', Math.hypot(after.x - before.x, after.z - before.z) > 100, `${Math.round(Math.hypot(after.x - before.x, after.z - before.z))} m`)
  }
  await page.keyboard.press('KeyC')
  await page.keyboard.press('Digit4')
  await sleep(300)
  check('4 from the train camera', 'fly', (await mode(page)) === 'fly', await mode(page))

  await page.evaluate(() => window.__flyer!.teleport(0, 3000, 0, 0))
  await sleep(300)
  await page.keyboard.press('KeyR')
  await sleep(400)
  const notice = await page.evaluate(() => {
    const el = document.querySelector('.notice')
    return { text: el?.textContent ?? '', opacity: el ? getComputedStyle(el).opacity : '' }
  })
  check('R far from a train', 'stays in fly, shows a notice', (await mode(page)) === 'fly' && notice.text.includes('150 m'), `${notice.text} (opacity ${notice.opacity})`)

  const shown = () => page.evaluate(() => getComputedStyle(document.querySelector('.stage__hud')).display)
  // H cycles minimal, pilot, hidden, so the third press hides and the fourth brings it back.
  await page.keyboard.press('KeyH')
  await sleep(100)
  const pilot = await shown()
  await page.keyboard.press('KeyH')
  await sleep(100)
  const hidden = await shown()
  await page.keyboard.press('KeyH')
  await sleep(100)
  check('H', 'cycles pilot, hidden, then minimal', pilot !== 'none' && hidden === 'none' && (await shown()) !== 'none', `${pilot}, ${hidden}, then ${await shown()}`)

  // The button's state, not the menu's display: that stays until the closing transition ends.
  const menu = () => page.getAttribute('[aria-label="Menu"]', 'aria-expanded').then((open) => (open === 'true' ? 'open' : 'closed'))
  await page.click('[aria-label="Menu"]')
  await sleep(100)
  const menuOpen = await menu()
  await page.keyboard.press('Escape')
  await sleep(100)
  check('Menu, then Esc', 'opens, then closes the menu', menuOpen === 'open' && (await menu()) === 'closed', `${menuOpen} then ${await menu()}`)

  // Strings, since the page's `document` is not the one declared above.
  const locked = () => page.evaluate('document.pointerLockElement === document.querySelector("canvas")') as Promise<boolean>
  const lockByClick = async () => {
    const at = (await page.evaluate(`(() => {
      const canvas = document.querySelector('canvas')
      for (let y = 0.5; y < 0.95; y += 0.05) for (let x = 0.3; x < 0.8; x += 0.05) {
        const px = innerWidth * x, py = innerHeight * y
        if (document.elementFromPoint(px, py) === canvas) return [px, py]
      }
      return null
    })()`)) as [number, number] | null
    if (at) await page.mouse.click(at[0], at[1])
    await sleep(200)
    return locked()
  }
  const journal = () => page.evaluate(() => getComputedStyle(document.querySelector('#hud-journal')).display)
  // The cursor is free by default; the lock needs the menu's mouse steering switch.
  check('a click with the default free cursor', 'no lock', !(await lockByClick()), '')
  await page.click('[aria-label="Menu"]')
  await sleep(100)
  await page.click('#menu-tab-settings')
  await page.click('.menu__capture')
  await page.keyboard.press('Escape')
  await sleep(100)
  const lockedAtStart = await lockByClick()
  await page.keyboard.press('KeyJ')
  await sleep(200)
  const journalRelease = { open: (await journal()) !== 'none', locked: await locked() }
  await page.keyboard.press('KeyJ')
  await sleep(200)
  const journalBack = { open: (await journal()) !== 'none', locked: await locked() }
  check(
    'J with the pointer locked',
    'opening releases the lock, J again closes it and locks again',
    lockedAtStart && journalRelease.open && !journalRelease.locked && !journalBack.open && journalBack.locked,
    `locked by a click ${lockedAtStart}; open ${JSON.stringify(journalRelease)}; closed ${JSON.stringify(journalBack)}`,
  )
  const photoShown = () => page.evaluate(() => document.querySelector('.photo') !== null)
  await page.keyboard.press('KeyP')
  await page.waitForSelector('.photo', { timeout: 30_000 }).catch(() => {})
  await sleep(200)
  const photoRelease = { open: await photoShown(), locked: await locked() }
  await page.keyboard.press('KeyP')
  await sleep(200)
  const photoBack = { open: await photoShown(), locked: await locked() }
  check(
    'P with the pointer locked',
    'the photo modal releases the lock, P closes it and locks again',
    photoRelease.open && !photoRelease.locked && !photoBack.open && photoBack.locked,
    `open ${JSON.stringify(photoRelease)}; closed ${JSON.stringify(photoBack)}`,
  )
  await page.keyboard.press('KeyJ')
  await sleep(200)
  await page.keyboard.press('Escape')
  await sleep(200)
  const escaped = { open: (await journal()) !== 'none', locked: await locked() }
  const clicked = await lockByClick()
  check(
    'J, then Esc',
    'closes the journal without a lock, the next canvas click locks',
    !escaped.open && !escaped.locked && clicked,
    `after Esc ${JSON.stringify(escaped)}; after a click locked ${clicked}`,
  )
  // Losing the lock pauses, as the Escape that releases it would.
  await page.evaluate('document.exitPointerLock()')
  await page.waitForSelector('.pause__resume', { timeout: 5000 }).catch(() => {})
  const pausedOnRelease = (await page.$('.pause__resume')) !== null
  await page.click('.pause__resume').catch(() => {})
  await page.waitForSelector('.pause__resume', { state: 'detached', timeout: 5000 }).catch(() => {})
  const resumed = (await page.$('.pause__resume')) === null
  check('the lock released', 'pauses, Resume plays again', pausedOnRelease && resumed, `paused ${pausedOnRelease}, then resumed ${resumed}`)

  // The attribute, not the computed visibility: that follows a CSS transition,
  // which headless Chromium only advances as fast as it draws frames.
  const hintOn = () => page.getAttribute('.hint', 'aria-hidden').then((hidden) => (hidden === 'true' ? 'hidden' : 'visible'))
  await page.keyboard.press('Slash')
  await sleep(200)
  const first = await hintOn()
  await page.keyboard.press('Slash')
  await sleep(200)
  const second = await hintOn()
  check('?', 'toggles the controls hint', first !== second, `${first} then ${second}`)

  await page.keyboard.press('Backquote')
  await sleep(300)
  check('`', 'debug overlay', (await page.$('.debug')) !== null || (await page.content()).includes('Draw calls'), '')

  if ((await hintOn()) !== 'visible') await page.keyboard.press('Slash')
  await sleep(11_500)
  check('hint fade', 'hidden ten seconds after opening', (await hintOn()) === 'hidden', await hintOn())

  await page.keyboard.press('Digit4')
  await sleep(300)
  for (const key of ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'Space', 'ShiftLeft', 'KeyQ', 'KeyE']) {
    const before = await page.evaluate(() => window.__flyer!.state())
    await page.keyboard.down(key)
    await sleep(700)
    await page.keyboard.up(key)
    const after = await page.evaluate(() => window.__flyer!.state())
    check(key, 'moves the flyer', Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z) > 1, `${Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z).toFixed(1)} m`)
  }
  await context.close()

  writeFileSync(join(OUT, 'keys.json'), `${JSON.stringify(results, null, 2)}\n`)
  const failed = results.filter((r) => !r.ok)
  return [`keys: ${failed.length === 0 ? 'ok' : 'FAIL'}, ${results.length - failed.length} of ${results.length}` + failed.map((f) => `\n  FAIL ${f.key}: ${f.got}`).join('')]
}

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
  async up(id: number) {
    this.points.delete(id)
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: this.list() })
  }
  /** Both fingers down in one event and up in one event, as a real two-finger tap lands. */
  async twoFingerTap(x1: number, y1: number, x2: number, y2: number) {
    const points = [
      { x: x1, y: y1, id: 2, radiusX: 8, radiusY: 8, force: 1 },
      { x: x2, y: y2, id: 3, radiusX: 8, radiusY: 8, force: 1 },
    ]
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points })
    await sleep(60)
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(400)
  }
  async tap(x: number, y: number) {
    await this.down(1, x, y)
    await sleep(60)
    await this.up(1)
    await sleep(250)
  }
}

const PHONE = { width: 839, height: 412 }

async function touch(browser: Browser, origin: string): Promise<string[]> {
  const pixel = devices['Pixel 7']!
  const context = await browser.newContext({ ...pixel, viewport: PHONE, screen: { width: PHONE.width, height: PHONE.height } })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const fingers = new Fingers(cdp)
  const results: { what: string; ok: boolean; got: string }[] = []
  const check = (what: string, ok: boolean, got: unknown) => results.push({ what, ok, got: String(got) })
  await open(page, origin, 'preset=brusio&shot=1&trainTime=5889&trainView=100')
  // The hint would cover the canvas for the gesture; it is checked on the desktop.
  await page.evaluate(() => {
    const close = document.querySelector('.hint__close') as unknown as { click(): void } | null
    close?.click()
  })
  await sleep(1200)

  const boxes = await page.evaluate(() => {
    const out: { name: string; x: number; y: number; width: number; height: number }[] = []
    const items = document.querySelectorAll('.touch__button, .menu__toggle, .hint__reopen')
    for (let i = 0; i < items.length; i++) {
      const box = items[i]!.getBoundingClientRect()
      out.push({ name: items[i]!.getAttribute('aria-label') ?? items[i]!.textContent?.trim() ?? '', x: box.x, y: box.y, width: box.width, height: box.height })
    }
    return { out, width: innerWidth }
  })
  for (const box of boxes.out) {
    check(`${box.name}: at least 48 px`, box.width >= 48 && box.height >= 48, `${box.width.toFixed(0)} by ${box.height.toFixed(0)}`)
    check(`${box.name}: outside the joystick half`, box.x >= boxes.width / 2, `left edge at ${box.x.toFixed(0)} of ${boxes.width}`)
  }
  await page.screenshot({ path: join(OUT, 'touch-landscape.png') })

  const centre = (b: { x: number; y: number; width: number; height: number }) => [b.x + b.width / 2, b.y + b.height / 2] as const
  const byName = (name: string) => boxes.out.find((b) => b.name === name)!

  await fingers.tap(...centre(byName('Next camera')))
  check('Camera button', (await mode(page)) === 'train', await mode(page))

  await page.evaluate(() => {
    const log: string[] = []
    ;(window as unknown as { __touchLog: string[] }).__touchLog = log
    const canvas = document.querySelector('canvas') as unknown as { addEventListener(t: string, f: (e: { type: string; timeStamp: number; changedTouches: { length: number }; touches: { length: number } }) => void): void }
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
      canvas.addEventListener(type, (e) => log.push(`${e.type} ${e.timeStamp.toFixed(0)} changed ${e.changedTouches.length} down ${e.touches.length}`))
    }
  })
  await fingers.twoFingerTap(560, 200, 640, 230)
  check('Two-finger tap', (await mode(page)) === 'ride', `${await mode(page)}: ${(await page.evaluate(() => (window as unknown as { __touchLog: string[] }).__touchLog)).join('; ')}`)
  await fingers.twoFingerTap(560, 200, 640, 230)
  await fingers.twoFingerTap(560, 200, 640, 230)
  check('Two more two-finger taps', (await mode(page)) === 'fly', await mode(page))

  await fingers.tap(...centre(byName('Follow the nearest train')))
  const pressed = await page.evaluate(() => document.querySelector('[aria-label="Follow the nearest train"]') as unknown as { getAttribute(n: string): string })
  check('Follow button', (await page.getAttribute('[aria-label="Follow the nearest train"]', 'aria-pressed')) === 'true', pressed ? 'pressed' : '')
  await sleep(2500)
  await fingers.tap(...centre(byName('Ride the nearest train')))
  check('Ride button', (await mode(page)) === 'ride', await mode(page))
  await page.waitForFunction(() => {
    const local = window.__cameras!.probe().local
    return !!local && Math.abs(Math.abs(local[0]) - 0.62) < 1e-3
  }, null, { timeout: 30_000 }).catch(() => {})
  await page.screenshot({ path: join(OUT, 'touch-ride.png') })
  await fingers.tap(...centre(byName('Ride the nearest train')))
  await page.waitForFunction(() => window.__cameras!.mode() === 'fly', null, { timeout: 30_000 }).catch(() => {})
  check('Ride button again', (await mode(page)) === 'fly', await mode(page))

  const before = await page.evaluate(() => window.__flyer!.state())
  await fingers.tap(...centre(byName('Places')))
  const place = await page.evaluate(() => {
    const items = document.querySelectorAll('.touch__place')
    const box = items[2]!.getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, height: box.height }
  })
  check('Places list: rows at least 48 px', place.height >= 48, place.height)
  await fingers.tap(place.x, place.y)
  const after = await page.evaluate(() => window.__flyer!.state())
  check('Places: Poschiavo valley', Math.hypot(after.x - before.x, after.z - before.z) > 1000, `${Math.round(Math.hypot(after.x - before.x, after.z - before.z))} m`)

  await fingers.tap(...centre(byName('Menu')))
  const menu = await page.evaluate(() => getComputedStyle(document.querySelector('#hud-menu')).display)
  check('Menu button', menu !== 'none', menu)
  const low = await page.evaluate(() => {
    const box = document.querySelectorAll('.menu__choice')[0]!.getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, height: box.height }
  })
  await fingers.tap(low.x, low.y)
  const quality = await page.evaluate(() => window.__sceneStats!().quality)
  check('Menu: quality Low', quality === 'low' && low.height >= 48, `${quality}, ${low.height} px`)
  await page.screenshot({ path: join(OUT, 'touch-menu.png') })
  await fingers.tap(...centre(byName('Menu')))

  await fingers.tap(...centre(byName('Show the controls')))
  const hint = await page.getAttribute('.hint', 'aria-hidden')
  check('? button', hint === 'false', `aria-hidden ${hint}`)

  await page.setViewportSize({ width: PHONE.height, height: PHONE.width })
  await sleep(400)
  const upright = await page.evaluate(() => ({ rotate: document.querySelector('.rotate') !== null, dock: getComputedStyle(document.querySelector('.dock')).display }))
  check('Portrait plays: no rotate hint, dock shown', !upright.rotate && upright.dock !== 'none', JSON.stringify(upright))
  await page.screenshot({ path: join(OUT, 'touch-portrait.png') })
  await context.close()

  writeFileSync(join(OUT, 'touch.json'), `${JSON.stringify({ device: 'Playwright Pixel 7, landscape 839 by 412, CDP Input.dispatchTouchEvent', results }, null, 2)}\n`)
  const failed = results.filter((r) => !r.ok)
  return [`touch: ${failed.length === 0 ? 'ok' : 'FAIL'}, ${results.length - failed.length} of ${results.length}` + failed.map((f) => `\n  FAIL ${f.what}: ${f.got}`).join('')]
}

/** R rides a cable car cabin only within range, the nearest one, follows it, and R again gets off. */
async function cable(browser: Browser, origin: string): Promise<string[]> {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  const page = await context.newPage()
  const results: { what: string; ok: boolean; got: string }[] = []
  const check = (what: string, ok: boolean, got: unknown) => results.push({ what, ok, got: String(got) })
  // Over the Diavolezza valley station, with the train far off, so only a cabin can be in reach.
  await open(page, origin, 'pose=46.437,9.985,120,46.43,9.978&shot=1&trainTime=100')
  const beside = (index: number, metres: number) =>
    page.evaluate(([i, m]) => {
      const c = window.__cablecars!.cabins()[i]!
      // Beside the body's middle, about 6 m under the rope, on the line's right.
      window.__flyer!.teleport(c.x - c.dirZ * m, c.y - 6, c.z + c.dirX * m, 0, 0)
    }, [index, metres] as const)
  const probe = () => page.evaluate(() => window.__cameras!.probe())

  await beside(0, 260)
  await frames(page)
  await page.keyboard.press('KeyR')
  await sleep(400)
  const notice = await page.evaluate(() => document.querySelector('.notice')?.textContent ?? '')
  check('R 260 m from a cabin stays in flight', (await mode(page)) === 'fly' && notice.includes('cable car'), `${await mode(page)}: ${notice}`)

  await beside(1, 60)
  await frames(page)
  await page.keyboard.press('KeyR')
  await page.waitForFunction(() => window.__cameras!.probe().phase === 'seated', null, { timeout: 15_000 }).catch(() => {})
  const seated = await probe()
  check('R 60 m from cabin 1 rides it', seated.mode === 'ride' && seated.cabin === 1 && seated.inside === true, JSON.stringify(seated))
  const rows = await page.evaluate(() => window.__cameras!.advance(20, 0.1))
  const eye = rows[0]?.local ?? [0, 0, 0]
  const drift = Math.max(...rows.map((r) => (r.local ? Math.hypot(r.local[0] - eye[0], r.local[1] - eye[1], r.local[2] - eye[2]) : Infinity)))
  check('20 s on: still in cabin 1, the eye rides with it', rows.every((r) => r.mode === 'ride' && r.cabin === 1 && r.inside) && drift < 0.01, `drift ${drift.toFixed(4)} m`)
  await page.keyboard.press('KeyR')
  await page.waitForFunction(() => window.__cameras!.mode() === 'fly', null, { timeout: 15_000 }).catch(() => {})
  const off = await probe()
  const offText = `${off.mode}, ${off.cabinDistance?.toFixed(1)} m from the cabin, ${off.overGround?.toFixed(1)} m over the ground${off.inCabin ? ', inside it' : ''}`
  check('R again: flying close beside the cabin, over the ground, outside it', off.mode === 'fly' && (off.cabinDistance ?? Infinity) <= 30 && (off.overGround ?? 0) >= 2 && !off.inCabin, offText)
  await sleep(1000)
  const still = await probe()
  check('a second later, still beside it', Math.abs((still.cabinDistance ?? Infinity) - (off.cabinDistance ?? 0)) < 15, `${still.cabinDistance?.toFixed(1)} m from the cabin`)

  await page.evaluate(() => window.__cameras!.cabin(1))
  await page.evaluate(() => window.__cameras!.select('fly'))
  await page.waitForFunction(() => window.__cameras!.mode() === 'fly', null, { timeout: 15_000 }).catch(() => {})
  const menuOff = await probe()
  check('Menu, Camera, Flight from a cabin: beside it, outside it', menuOff.mode === 'fly' && (menuOff.cabinDistance ?? Infinity) <= 30 && !menuOff.inCabin, `${menuOff.mode}, ${menuOff.cabinDistance?.toFixed(1)} m from the cabin`)

  await beside(2, 80)
  await frames(page)
  await page.evaluate(() => window.__cameras!.ride())
  await page.waitForFunction(() => window.__cameras!.probe().phase === 'seated', null, { timeout: 15_000 }).catch(() => {})
  const lagalb = await probe()
  check('Lagalb: the nearest cabin, 2, is the one ridden', lagalb.mode === 'ride' && lagalb.cabin === 2, JSON.stringify({ mode: lagalb.mode, cabin: lagalb.cabin }))
  await page.screenshot({ path: join(OUT, 'cable-ride.png'), scale: 'css' })
  await context.close()
  const failed = results.filter((r) => !r.ok)
  return [`cable: ${failed.length === 0 ? 'ok' : 'FAIL'}, ${results.length - failed.length} of ${results.length}` + results.map((r) => `\n  ${r.ok ? 'ok  ' : 'FAIL'} ${r.what}: ${r.got}`).join('')]
}

/** Timetable seconds when train 0's first coach is well inside a span of `spans` at least `least` metres long. */
function timeInSpan(spans: readonly { start: number; end: number }[], least: number): { time: number; lat: number; lon: number } {
  const p = newPosition()
  const car = UNIT_CARS[0]![0]!
  const v = new Vector3()
  for (let t = SEARCH_FROM; t < SEARCH_FROM + ROUND_TRIP; t += 1) {
    trainAt(table, 0, t, p)
    if (!p.active || p.speed < 1) continue
    const arc = p.middle + (p.facing * (car.front + car.rear)) / 2
    for (const span of spans) {
      const a = arcOfChainage(line, span.start)
      const b = arcOfChainage(line, span.end)
      if (b - a < least || arc < a + least / 3 || arc > b - least / 3) continue
      frame.point(arc, p.direction, v)
      const geo = fromWorld(v.x, v.y, v.z)
      return { time: t, lat: geo.lat, lon: geo.lon }
    }
  }
  throw new Error('no train in such a span')
}

/** Every way off a train ride ends close beside the train, over the ground and outside it; a tunnel ride ends outside the mouth. */
async function exits(browser: Browser, origin: string): Promise<string[]> {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  const page = await context.newPage()
  const results: { what: string; ok: boolean; got: string }[] = []
  const check = (what: string, ok: boolean, got: unknown) => {
    results.push({ what, ok, got: String(got) })
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${got}`)
  }
  const probe = () => page.evaluate(() => window.__cameras!.probe())
  const describe = (p: Probe) => `${p.mode}, ${p.trainDistance?.toFixed(1)} m from the nearest car, ${p.overGround?.toFixed(1)} m over the ground${p.inTrain ? ', inside a train' : ''}`
  const seated = () =>
    page.waitForFunction(() => {
      const p = window.__cameras!.probe()
      return p.mode === 'ride' && !!p.local && Math.abs(p.local[1] - 1.77) < 0.2
    }, null, { timeout: 30_000 }).catch(() => {})
  const flying = () => page.waitForFunction(() => window.__cameras!.mode() === 'fly', null, { timeout: 30_000 }).catch(() => {})

  const tunnel = timeInSpan(line.tunnels, 300)
  const bridge = timeInSpan(line.bridges, 60)
  const places = [
    { name: 'open track', query: 'preset=brusio&shot=1&trainTime=5889&trainView=100', inTunnel: false },
    { name: 'bridge', query: `pose=${bridge.lat},${bridge.lon},60,${bridge.lat + 0.001},${bridge.lon}&shot=1&trainTime=${bridge.time}`, inTunnel: false },
    { name: 'tunnel', query: `pose=${tunnel.lat},${tunnel.lon},60,${tunnel.lat + 0.001},${tunnel.lon}&shot=1&trainTime=${tunnel.time}`, inTunnel: true },
  ]
  for (const place of places) {
    console.log(`exits: ${place.name}, ${place.query}`)
    await open(page, origin, place.query)
    for (const route of ['R', 'Menu, Camera, Flight']) {
      await page.evaluate(() => window.__cameras!.seat(0))
      await seated()
      if (route === 'R') await page.keyboard.press('KeyR')
      else await page.evaluate(() => window.__cameras!.select('fly'))
      await flying()
      const out = await probe()
      const near = place.inTunnel || (out.trainDistance ?? Infinity) <= 30
      check(`${place.name}, ${route}: flying close beside the train, over the ground, outside it`, out.mode === 'fly' && near && (out.overGround ?? 0) >= 2 && !out.inTrain, describe(out))
      await sleep(1000)
      const later = await probe()
      check(`${place.name}, ${route}: a second later, still there`, Math.abs((later.trainDistance ?? 0) - (out.trainDistance ?? 0)) < 2 && !later.inTrain, describe(later))
      await page.keyboard.down('KeyW')
      await sleep(800)
      await page.keyboard.up('KeyW')
      const flown = await page.evaluate(() => window.__flyer!.state())
      const sound = [flown.x, flown.y, flown.z, flown.speed].every(Number.isFinite) && flown.speed > 1
      check(`${place.name}, ${route}: flies off with a sound place and speed`, sound, `${[flown.x, flown.y, flown.z].map((v) => v.toFixed(1)).join(' ')}, ${flown.speed.toFixed(1)} m/s`)
    }
  }
  await context.close()
  const failed = results.filter((r) => !r.ok)
  return [`exits: ${failed.length === 0 ? 'ok' : 'FAIL'}, ${results.length - failed.length} of ${results.length}` + results.map((r) => `\n  ${r.ok ? 'ok  ' : 'FAIL'} ${r.what}: ${r.got}`).join('')]
}

/** Timetable seconds when train 0 runs toward tunnel `index` with its front `before` metres from the mouth. */
function timeBeforeTunnel(index: number, before: number): { time: number; lat: number; lon: number } {
  const mouth = arcOfChainage(line, line.tunnels[index]!.start)
  const lead = Math.max(...UNIT_CARS[0]!.map((c) => Math.abs(c.front)))
  const p = newPosition()
  const v = new Vector3()
  for (let t = SEARCH_FROM; t < SEARCH_FROM + ROUND_TRIP; t += 0.5) {
    trainAt(table, 0, t, p)
    if (!p.active || p.direction < 0 || p.speed < 3) continue
    const front = p.middle + lead
    if (front > mouth - before && front < mouth - before + 20) {
      frame.point(p.middle, p.direction, v)
      const geo = fromWorld(v.x, v.y, v.z)
      return { time: t, lat: geo.lat, lon: geo.lon }
    }
  }
  throw new Error(`no train runs into tunnel ${index}`)
}

/** Riding into a tunnel and looking ahead, the first seconds inside show only the tube, the track, the portal and trains. */
async function entry(browser: Browser, origin: string): Promise<string[]> {
  const context = await browser.newContext({ viewport: { width: 800, height: 450 } })
  const page = await context.newPage()
  const results: { what: string; ok: boolean; got: string }[] = []
  const allowed = /^(tunnel|track|catenary|train)/
  // Charnadura by St. Moritz, and the tunnel under Alp Grum.
  for (const index of [0, 4]) {
    const name = line.tunnels[index]!.name || `tunnel ${index}`
    const at = timeBeforeTunnel(index, 150)
    await open(page, origin, `pose=${at.lat},${at.lon},40,${at.lat + 0.001},${at.lon}&trainTime=${at.time}`)
    await page.evaluate((t) => window.__trains!.setTime(t), at.time)
    await page.evaluate(() => window.__cameras!.seat(0))
    await page.evaluate(() => window.__cameras!.look('forward'))
    const inside = await page
      .waitForFunction(() => window.__ahead!(1).near < 1, null, { timeout: 60_000, polling: 100 })
      .then(() => true)
      .catch(() => false)
    const seen = (await page.evaluate(`new Promise((resolve) => {
      const seen = {}
      const start = performance.now()
      function tick() {
        for (const h of window.__ahead(25).hits) seen[h.name] = Math.min(seen[h.name] ?? 99, Math.round(h.distance * 10) / 10)
        if (performance.now() - start < 6000) requestAnimationFrame(tick)
        else resolve(seen)
      }
      tick()
    })`)) as Record<string, number>
    const stray = Object.entries(seen).filter(([n]) => !allowed.test(n))
    const ok = inside && stray.length === 0 && Object.keys(seen).some((n) => n.startsWith('tunnel-'))
    const got = `${inside ? '' : 'never went in; '}ahead: ${Object.entries(seen).map(([n, d]) => `${n} ${d} m`).join(', ')}`
    results.push({ what: `${name}: the first 6 s inside`, ok, got })
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}`)
  }
  await context.close()
  const failed = results.filter((r) => !r.ok)
  return [`entry: ${failed.length === 0 ? 'ok' : 'FAIL'}, ${results.length - failed.length} of ${results.length}` + results.map((r) => `\n  ${r.ok ? 'ok  ' : 'FAIL'} ${r.what}: ${r.got}`).join('')]
}

const STEP = 0.1
const FRAME_EVERY = 10

async function ride(browser: Browser, origin: string): Promise<string[]> {
  const span = spiralSpan()
  const start = span.start - 10
  const end = span.end + 10
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  const page = await context.newPage()
  await open(page, origin, `preset=brusio&cam=ride&shot=1&trainTime=${start}&trainView=60`)
  await page.keyboard.press('KeyH')
  let worstEye = 0
  let worstTurn = 0
  let worstStep = 0
  let worstJerk = 0
  let lastStep = -1
  let worstLean = 0
  let previous: [number, number, number] | null = null
  let worstDrawn = 0
  let leastGap = Infinity
  let steps = 0
  let firstForward: [number, number, number] | null = null
  let side = 0
  const shots: string[] = []
  for (let t = start, k = 0; t < end; t += FRAME_EVERY, k++) {
    const rows = await page.evaluate(([s, step]) => window.__cameras!.advance(s, step), [FRAME_EVERY, STEP] as const)
    for (const row of rows) {
      if (row.mode !== 'ride' || !row.local || !row.localForward) throw new Error(`left the seat at step ${steps}: ${row.mode}`)
      steps++
      side ||= Math.sign(row.local[0])
      const [x, y, z] = row.local
      const seatAt = row.seatEye ?? [x, y, z]
      worstEye = Math.max(worstEye, Math.hypot(x - seatAt[0], y - seatAt[1], z - seatAt[2]))
      firstForward ??= row.localForward
      const f = row.localForward
      worstTurn = Math.max(worstTurn, Math.acos(Math.min(1, f[0] * firstForward[0] + f[1] * firstForward[1] + f[2] * firstForward[2])))
      if (previous) {
        const turn = Math.acos(Math.min(1, f[0] * previous[0] + f[1] * previous[1] + f[2] * previous[2]))
        worstStep = Math.max(worstStep, turn)
        if (lastStep >= 0) worstJerk = Math.max(worstJerk, Math.abs(turn - lastStep))
        lastStep = turn
      }
      previous = f
      worstLean = Math.max(worstLean, Math.abs(row.lean ?? 0))
      worstDrawn = Math.max(worstDrawn, row.drawnOffset ?? Infinity)
      leastGap = Math.min(leastGap, 1.2 - Math.abs(x), y - (seatAt[1] - 1.15), 2.85 - y)
    }
    await frames(page)
    const name = `ride-${String(k).padStart(2, '0')}.png`
    await page.screenshot({ path: join(OUT, name), scale: 'css' })
    shots.push(name)
  }
  await context.close()
  const result = {
    trainTime: { start, end, spiralFirstCar: span.start, spiralLastCar: span.end },
    steps,
    stepSeconds: STEP,
    eyeFromSeatMaxMetres: worstEye,
    viewTurnInCoachMaxDegrees: (worstTurn * 180) / Math.PI,
    viewTurnPerStepMaxDegrees: (worstStep * 180) / Math.PI,
    viewTurnStepChangeMaxDegrees: (worstJerk * 180) / Math.PI,
    leanMaxDegrees: (worstLean * 180) / Math.PI,
    windowSide: side,
    coachFrameVsDrawnInstanceMaxMetres: worstDrawn,
    leastGapEyeToShellMetres: leastGap,
    interiorNearPlaneMetres: INTERIOR_NEAR,
    frames: shots,
  }
  writeFileSync(join(OUT, 'ride.json'), `${JSON.stringify(result, null, 2)}\n`)
  // The view turns in the coach only by the lean, which moves it up to twice
  // its largest angle between the two sides of an S-bend.
  const ok = worstEye < 1e-3 && worstTurn <= 2 * LEAN_MAX + 1e-6 && worstStep < LEAN_STEP && worstJerk < LEAN_JERK && worstDrawn < 0.01 && leastGap > INTERIOR_NEAR
  return [
    `ride: ${ok ? 'ok' : 'FAIL'}, ${steps} steps over ${(end - start).toFixed(0)} s of train time, eye off the seat at most ${(worstEye * 1000).toFixed(3)} mm, ` +
      `view turned in the coach ${((worstTurn * 180) / Math.PI).toFixed(2)} deg (lean up to ${((worstLean * 180) / Math.PI).toFixed(2)}), ` +
      `at most ${((worstStep * 180) / Math.PI).toFixed(4)} deg per step, changing by at most ${((worstJerk * 180) / Math.PI).toFixed(4)} deg, seat frame vs drawn coach ${(worstDrawn * 1000).toFixed(2)} mm, ` +
      `least gap eye to shell ${leastGap.toFixed(2)} m, ${shots.length} frames`,
  ]
}

const COVER_VIEWS = [
  ['brusio', '5889'],
  ['alpgrum', ''],
  ['lagobianco', ''],
] as const

async function differing(page: Page, a: Buffer, b: Buffer): Promise<number> {
  // No named inner functions: tsx wraps those in a `__name` helper that the
  // page does not have.
  return page.evaluate(
    async ([a64, b64]) => {
      const data: Uint8ClampedArray[] = []
      for (const b of [a64, b64]) {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${b}`)).blob())
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!
        context.drawImage(image, 0, 0)
        data.push(context.getImageData(0, 0, image.width, image.height).data)
      }
      const pa = data[0]!
      const pb = data[1]!
      let n = 0
      for (let i = 0; i < pa.length; i += 4) {
        if (Math.abs(pa[i]! - pb[i]!) + Math.abs(pa[i + 1]! - pb[i + 1]!) + Math.abs(pa[i + 2]! - pb[i + 2]!) > 30) n++
      }
      return n / (pa.length / 4)
    },
    [a.toString('base64'), b.toString('base64')] as const,
  )
}

async function cover(browser: Browser, origin: string): Promise<string[]> {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  const page = await context.newPage()
  const rows: { preset: string; trainTime: string; side: number; cars: number; noise: number; file: string }[] = []
  for (const [preset, time] of COVER_VIEWS) {
    await open(page, origin, `preset=${preset}&cam=ride&shot=1${time ? `&trainTime=${time}` : ''}`)
    await page.keyboard.press('KeyH')
    await frames(page)
    const file = `ride-${preset}.png`
    const shown = await page.screenshot({ path: join(OUT, file) })
    // A second shot with the trains still shown: any difference there is
    // noise that is not the trains, and is taken off the count.
    await frames(page)
    const again = await page.screenshot()
    await page.evaluate(() => window.__cameras!.trainsVisible(false))
    await frames(page)
    const hidden = await page.screenshot()
    await page.evaluate(() => window.__cameras!.trainsVisible(true))
    const noise = await differing(page, shown, again)
    const cars = Math.max(0, (await differing(page, shown, hidden)) - noise)
    const side = (await page.evaluate(() => window.__cameras!.probe())).side ?? 0
    rows.push({ preset, trainTime: time, side, cars, noise, file })
  }
  await context.close()
  writeFileSync(join(OUT, 'cover.json'), `${JSON.stringify({ limit: COVER_LIMIT, views: rows }, null, 2)}\n`)
  const ok = rows.every((r) => r.cars < COVER_LIMIT)
  return [`cover: ${ok ? 'ok' : 'FAIL'}, other cars cover ` + rows.map((r) => `${r.preset} ${(r.cars * 100).toFixed(1)} %`).join(', ') + ` of the ride view (limit ${COVER_LIMIT * 100} %)`]
}

async function cinematic(browser: Browser, origin: string): Promise<string[]> {
  const from = stationArc('Ospizio Bernina')
  const to = stationArc('Alp Grüm')
  const start = downTimeAt(from)
  const end = downTimeAt(to + 300, start)
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  const page = await context.newPage()
  await open(page, origin, `preset=lagobianco&cam=cinematic&shot=1&trainTime=${start}&trainView=150`)
  await page.keyboard.press('KeyH')
  let steps = 0
  let under = 0
  let outside = 0
  let leastMargin = Infinity
  let leastRelative = Infinity
  const spots = new Set<number>()
  const perFrame: { t: number; spot: number; hidden: boolean; margin: number; distance: number; fov: number }[] = []
  const shots: string[] = []
  for (let t = start, k = 0; t < end + FRAME_EVERY; t += FRAME_EVERY, k++) {
    const rows = k === 0 ? [] : await page.evaluate(([s, step]) => window.__cameras!.advance(s, step), [FRAME_EVERY, STEP] as const)
    for (const row of rows) {
      steps++
      spots.add(row.spot!)
      // With the whole train in a tunnel the camera frames where it will
      // come out, so its real sphere is not what the frame holds.
      if (row.hidden) {
        under++
        continue
      }
      const margin = row.margin!
      if (margin < 0) outside++
      leastMargin = Math.min(leastMargin, margin)
      leastRelative = Math.min(leastRelative, margin / row.radius!)
    }
    await frames(page)
    const now = await page.evaluate(() => window.__cameras!.probe())
    if (!now.hidden && now.margin! < 0) outside++
    perFrame.push({ t: Math.round(t), spot: now.spot!, hidden: !!now.hidden, margin: Math.round(now.margin! * 10) / 10, distance: Math.round(now.distance!), fov: Math.round(now.fov! * 10) / 10 })
    const name = `cinematic-${String(k).padStart(2, '0')}.png`
    await page.screenshot({ path: join(OUT, name) })
    shots.push(name)
  }
  await context.close()
  await contactSheet(browser, shots, 'cinematic-sheet.png')
  const result = {
    trainTime: { start, end },
    from: 'Ospizio Bernina',
    to: 'Alp Grüm',
    steps,
    stepSeconds: STEP,
    stepsWithWholeTrainInTunnel: under,
    stepsWithTrainPartlyOutOfFrame: outside,
    leastFrustumMarginMetres: leastMargin,
    leastMarginOverRadius: leastRelative,
    spotsUsed: spots.size,
    frames: perFrame.map((f, k) => ({ ...f, file: shots[k] })),
  }
  writeFileSync(join(OUT, 'cinematic.json'), `${JSON.stringify(result, null, 2)}\n`)
  return [
    `cinematic: ${outside === 0 ? 'ok' : 'FAIL'}, ${steps} steps over ${(end - start).toFixed(0)} s, ${under} with the whole train in a tunnel, train partly out of frame in ${outside} of the rest, ` +
      `least frustum margin ${leastMargin.toFixed(1)} m (${(leastRelative * 100).toFixed(0)} % of the radius), ${spots.size} spots, ${shots.length} frames`,
  ]
}

async function contactSheet(browser: Browser, files: string[], name: string): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const cells = files
    .map((file) => `<figure><img src="data:image/png;base64,${readFileSync(join(OUT, file)).toString('base64')}"><figcaption>${file}</figcaption></figure>`)
    .join('')
  await page.setContent(
    `<style>body{margin:0;background:#111;color:#ddd;font:11px sans-serif;display:grid;grid-template-columns:repeat(6,1fr);gap:4px;padding:4px}` +
      `figure{margin:0}img{width:100%;display:block}</style>${cells}`,
  )
  await page.screenshot({ path: join(OUT, name), fullPage: true })
  await page.close()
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
    if (want('keys')) lines.push(...(await keys(browser, origin)))
    if (want('touch')) lines.push(...(await touch(browser, origin)))
    if (want('ride')) lines.push(...(await ride(browser, origin)))
    if (want('exits')) lines.push(...(await exits(browser, origin)))
    if (want('entry')) lines.push(...(await entry(browser, origin)))
    if (want('cable')) lines.push(...(await cable(browser, origin)))
    if (want('cover')) lines.push(...(await cover(browser, origin)))
    if (want('cinematic')) lines.push(...(await cinematic(browser, origin)))
  } finally {
    await browser.close()
    stopServer(server)
  }
  writeFileSync(join(OUT, `cameras-summary-${names.join('-') || 'all'}.txt`), `${lines.join('\n')}\n`)
  console.log('\n' + lines.join('\n'))
  if (lines.some((l) => l.includes('FAIL'))) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
