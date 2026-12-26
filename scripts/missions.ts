/** In-page postcard checks and renders, written to `renders/step11/`. `npm run missions -- [--built]` */
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, firefox, type Browser, type BrowserType, type Page } from 'playwright'
import { SPOTS } from '../app/engine/missions/spots'
import { glArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'

interface Check {
  spot: string | null
  counts: boolean
  missing: string
  train: boolean
  ibex: boolean
  dog: boolean
  distance: number
  angle: number
  nearest: string | null
}

declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __missions?: {
    spots(): { id: string; subject: string; time?: string; weather?: string; camera?: string }[]
    stage(id: string): void
    check(): Check
    earned(): string[]
    reset(): void
  }
  __animals?: {
    placed(): boolean
    ibex(): { x: number; y: number; z: number; mode: number }[]
    dog(): { x: number; y: number; z: number; mode: number; clock: number; barks: number }
    setDogClock(seconds: number): void
    restClock(station: 0 | 1): number
  }
  __cameras?: { mode(): string; probe(): { local?: [number, number, number] } }
  __flyer?: { teleport(x: number, y: number, z: number, heading: number, pitch?: number): void; hold(): void }
}
declare function requestAnimationFrame(callback: () => void): number

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const OUT = join(ROOT, 'renders/step11')
const TIMEOUT = 180_000
const VIEWPORT = { width: 1600, height: 900 }

/** The page preset to open for each spot: the flight preset nearest it, so its tiles come first. */
const PRESET: Record<string, string> = {
  'brusio-spiral': 'brusio',
  'alp-grum-loop': 'alpgrum',
  'lago-bianco': 'lagobianco',
  morteratsch: 'morteratsch',
  'poschiavo-night': 'poschiavo',
  'ospizio-snow': 'lagobianco',
  'lago-di-poschiavo': 'poschiavo',
  'ibex-herd': 'morteratsch',
  'bernese-dog': 'morteratsch',
  'tirano-dawn': 'brusio',
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function open(page: Page, origin: string, query: string): Promise<void> {
  await page.goto(`${origin}/?${query}`, { waitUntil: 'load', timeout: TIMEOUT })
  await page.waitForFunction(() => window.__sceneReady === true && !!window.__missions, null, { timeout: TIMEOUT })
  await page.waitForFunction(() => window.__sceneSettled === true && window.__animals!.placed(), null, { timeout: TIMEOUT, polling: 250 })
  await page.evaluate("document.querySelector('.hint__close')?.click()")
}

async function frames(page: Page, count = 2): Promise<void> {
  for (let i = 0; i < count; i++) await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())))
}

async function shoot(page: Page): Promise<string> {
  await page.keyboard.press('KeyP')
  await page.waitForSelector('.photo__image', { timeout: 30_000 })
  await page.waitForFunction("document.querySelector('.photo__image')?.complete === true")
  return (await page.textContent('.photo__caption')) ?? ''
}

async function closePhoto(page: Page): Promise<void> {
  await page.click('.photo__button:not(.photo__button--main)')
  await page.waitForSelector('.photo', { state: 'detached' })
}

interface Row {
  what: string
  ok: boolean
  got: string
}

async function spots(browser: Browser, origin: string, rows: Row[], only: string | null): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT, acceptDownloads: true })
  const page = await context.newPage()
  page.on('console', (m) => {
    if (m.type() === 'error') rows.push({ what: 'console error', ok: false, got: m.text() })
  })
  // An empty journal to start from; localStorage lasts across the loads below.
  await open(page, origin, 'preset=lagobianco&shot=1')
  await page.evaluate(() => window.__missions!.reset())
  for (const want of SPOTS.filter((s) => !only || s.id === only)) {
    const id = want.id
    const started = performance.now()
    const query = new URLSearchParams({ preset: PRESET[id]!, shot: '1' })
    if (want.time) query.set('time', want.time)
    if (want.weather) query.set('weather', want.weather)
    await open(page, origin, query.toString())
    await page.evaluate((spotId) => window.__missions!.stage(spotId), id)
    if (want.camera === 'ride') {
      await page.waitForFunction(() => {
        const local = window.__cameras!.probe().local
        return window.__cameras!.mode() === 'ride' && !!local && Math.abs(Math.abs(local[0]) - 0.62) < 1e-3
      }, null, { timeout: 30_000 }).catch(() => {})
    }
    // Two 5 Hz ticks, so the frame outline and the animals have seen the new pose.
    await sleep(600)
    await frames(page)
    const check = await page.evaluate(() => window.__missions!.check())
    const caption = await shoot(page)
    const earned = await page.evaluate(() => window.__missions!.earned())
    const animal = want.subject === 'ibex' ? 'animal-ibex' : want.subject === 'dog' ? 'animal-dog' : ''
    const ok = check.counts && earned.includes(id) && (!animal || earned.includes(animal))
    rows.push({
      what: `${id}: earned`,
      ok,
      got: `${caption} | spot ${check.spot ?? 'none, nearest ' + check.nearest}, ${check.distance.toFixed(0)} m, ${check.angle.toFixed(1)} deg, train ${check.train}, ibex ${check.ibex}, dog ${check.dog}${check.missing ? ', missing: ' + check.missing : ''}, ${((performance.now() - started) / 1000).toFixed(0)} s`,
    })
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${id}  ${caption}`)
    await page.screenshot({ path: join(OUT, `spot-${id}.png`) })
    if (want !== SPOTS[SPOTS.length - 1] && !only) await closePhoto(page)
  }
  return page
}

async function download(page: Page, rows: Row[], browserName: string): Promise<void> {
  const [event] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), page.click('.photo__button--main')])
  const target = join(OUT, `download-${browserName}-${event.suggestedFilename()}`)
  await event.saveAs(target)
  const bytes = existsSync(target) ? statSync(target).size : 0
  rows.push({ what: `${browserName}: modal download`, ok: event.suggestedFilename().endsWith('.jpg') && bytes > 10_000, got: `${event.suggestedFilename()}, ${bytes} bytes` })
}

async function journal(page: Page, rows: Row[]): Promise<void> {
  await page.screenshot({ path: join(OUT, 'modal.png') })
  await closePhoto(page)
  await page.keyboard.press('KeyJ')
  await page.waitForSelector('#hud-journal', { state: 'visible' })
  const filled = await page.$$eval('.journal__item--earned img.journal__thumb', (els) => els.length)
  const total = await page.$$eval('.journal__item', (els) => els.length)
  rows.push({ what: 'journal filled', ok: filled === 12 && total === 12, got: `${filled} of ${total} squares with a photo` })
  await page.screenshot({ path: join(OUT, 'journal.png') })
  await page.keyboard.press('KeyJ')
}

async function animals(page: Page, origin: string, rows: Row[]): Promise<void> {
  await open(page, origin, 'preset=morteratsch&shot=1&time=noon')
  await page.keyboard.press('KeyH')
  // The first herd, on Piz Albris; the others are kilometres away.
  const all = await page.evaluate(() => window.__animals!.ibex())
  const herd = all.filter((a) => Math.hypot(a.x - all[0]!.x, a.z - all[0]!.z) < 400)
  const cx = herd.reduce((s, a) => s + a.x, 0) / herd.length
  const cz = herd.reduce((s, a) => s + a.z, 0) / herd.length
  // Just outside the 15 m at which the ibex walks off.
  const middle = herd.reduce((b, a) => (Math.hypot(a.x - cx, a.z - cz) < Math.hypot(b.x - cx, b.z - cz) ? a : b))
  const eye = { x: middle.x + 16, y: middle.y + 1.6, z: middle.z }
  await page.evaluate(([x, y, z, ty]) => {
    window.__flyer!.teleport(x, y, z, Math.PI / 2, Math.atan2(ty + 0.7 - y, 16))
    window.__flyer!.hold()
  }, [eye.x, eye.y, eye.z, middle.y])
  await sleep(2500)
  const near = herd.filter((a) => Math.hypot(a.x - eye.x, a.y - eye.y, a.z - eye.z) < 58).length
  const modes = (await page.evaluate(() => window.__animals!.ibex().map((a) => a.mode))).slice(0, herd.length)
  rows.push({ what: 'ibex under 60 m watch or walk off', ok: near > 0 && modes.filter((m) => m === 1 || m === 2).length >= near, got: `${near} under 58 m watching or walking off, modes ${modes.join('')}` })
  await page.screenshot({ path: join(OUT, 'ibex-herd.png') })

  await open(page, origin, 'preset=morteratsch&shot=1&time=morning')
  await page.keyboard.press('KeyH')
  // Inside 40 m, so the dog barks and comes.
  const leg = await page.evaluate(() => window.__animals!.restClock(1)) - 60
  const ahead = await page.evaluate((t) => {
    window.__animals!.setDogClock(t)
    return window.__animals!.dog()
  }, leg / 2 + 6)
  const dog = await page.evaluate((t) => {
    window.__animals!.setDogClock(t)
    return window.__animals!.dog()
  }, leg / 2)
  await page.evaluate(([x, y, z, dx, dy, dz]) => {
    const heading = Math.atan2(-(dx - x), -(dz - z))
    window.__flyer!.teleport(x, y + 1.6, z, heading, Math.atan2(dy + 0.4 - (y + 1.6), Math.hypot(dx - x, dz - z)))
    window.__flyer!.hold()
  }, [ahead.x, ahead.y, ahead.z, dog.x, dog.y, dog.z])
  await sleep(2500)
  const after = await page.evaluate(() => window.__animals!.dog())
  const moved = Math.hypot(after.x - dog.x, after.z - dog.z)
  rows.push({ what: 'dog greets under 40 m', ok: after.mode === 1 && after.barks === 1 && moved > 2, got: `mode ${after.mode}, moved ${moved.toFixed(1)} m, barks ${after.barks}` })
  await page.screenshot({ path: join(OUT, 'dog.png') })
}

async function main() {
  const argv = process.argv.slice(2)
  const built = argv.includes('--built')
  // `--only=<spot>` runs one spot and nothing else, for working on its pose;
  // `--only=animals` renders the two animal close-ups alone.
  const only = argv.find((a) => a.startsWith('--only='))?.slice(7) ?? null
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
  const rows: Row[] = []
  try {
    const browser = await chromium.launch({ args: glArgs() })
    try {
      if (only === 'animals') {
        const context = await browser.newContext({ viewport: VIEWPORT })
        await animals(await context.newPage(), origin, rows)
      }
      const page = only === 'animals' ? null : await spots(browser, origin, rows, only)
      if (page && !only) {
        await download(page, rows, 'chromium')
        await journal(page, rows)
        await animals(page, origin, rows)
      }
    } finally {
      await browser.close()
    }
    if (!only) await firefoxDownload(origin, rows)
  } finally {
    stopServer(server)
  }
  if (!only) writeFileSync(join(OUT, 'missions.json'), `${JSON.stringify(rows, null, 2)}\n`)
  const failed = rows.filter((r) => !r.ok)
  for (const row of rows) console.log(`${row.ok ? 'ok  ' : 'FAIL'} ${row.what}  ${row.got}`)
  console.log(`\n${failed.length === 0 ? 'all passed' : `${failed.length} failed`}`)
  if (failed.length > 0) process.exit(1)
}

async function firefoxDownload(origin: string, rows: Row[]): Promise<void> {
  const type: BrowserType = firefox
  if (!existsSync(type.executablePath())) {
    console.log('Firefox: not installed for Playwright, download check skipped.')
    rows.push({ what: 'firefox: modal download', ok: true, got: 'skipped: Playwright Firefox is not installed' })
    return
  }
  const browser = await type.launch()
  try {
    const context = await browser.newContext({ viewport: VIEWPORT, acceptDownloads: true })
    const page = await context.newPage()
    await open(page, origin, 'preset=lagobianco&shot=1')
    await shoot(page)
    await download(page, rows, 'firefox')
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
