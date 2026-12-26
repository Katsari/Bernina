/**
 * Checks the built site as an installable, offline app in Chromium: the manifest and
 * installability, the service worker taking the page, an offline reload that reaches the first
 * frame, and a new version applied on the loading screen at the next start.
 *
 * `npm run build`, then `npm run test:pwa`. Serves `.output/public` itself so it can publish a
 * changed worker halfway through.
 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { glArgs } from '../lib/gl-args'
import { findFreePort } from '../lib/serve'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')
const SITE = join(ROOT, '.output/public')
const READY_TIMEOUT_MS = 240_000

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.glb': 'model/gltf-binary',
  '.bin': 'application/octet-stream',
}

/** The browser APIs the page-side checks use; this program is typed without the DOM. */
interface Registration {
  waiting: object | null
  update(): Promise<void>
}
interface BrowserSide {
  navigator: {
    serviceWorker: {
      ready: Promise<Registration>
      controller: object | null
      getRegistration(): Promise<Registration | undefined>
      addEventListener(type: string, listener: () => void, options: { once: boolean }): void
    }
  }
  caches: { keys(): Promise<string[]>; open(name: string): Promise<{ keys(): Promise<unknown[]> }> }
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

if (!existsSync(join(SITE, 'sw.js'))) {
  console.error('No built service worker. Run `npm run build` first.')
  process.exit(1)
}

/** Appended to sw.js once the test publishes a "new version". */
let workerSuffix = ''
let navigations = 0

const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url ?? '/', 'http://x').pathname)
  let file = join(SITE, path)
  if (!file.startsWith(SITE) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(SITE, path === '/' ? 'index.html' : '200.html')
    if (request.headers['sec-fetch-mode'] === 'navigate') navigations++
  }
  const type = TYPES[extname(file)] ?? 'application/octet-stream'
  if (path === '/sw.js') {
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' })
    response.end(readFileSync(file, 'utf8') + workerSuffix)
    return
  }
  response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' })
  createReadStream(file).pipe(response)
})

async function waitForReady(page: Page, label: string): Promise<boolean> {
  try {
    await page.waitForFunction(() => (window as unknown as { __sceneReady?: boolean }).__sceneReady === true, null, {
      timeout: READY_TIMEOUT_MS,
      polling: 500,
    })
    check(label, true)
    return true
  } catch {
    check(label, false, 'no first frame')
    return false
  }
}

const port = await findFreePort()
await new Promise<void>((done) => server.listen(port, '127.0.0.1', done))
const origin = `http://localhost:${port}`
const browser = await chromium.launch({ args: glArgs() })

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
  const page = await context.newPage()
  const failed: string[] = []
  page.on('requestfailed', (r) => failed.push(r.url()))

  await page.goto(origin)
  check('the loading screen is in the page before any script runs', (await page.locator('#bernina-loading').count()) === 1)
  if (!(await waitForReady(page, 'first visit reaches the first frame'))) throw new Error('stop')

  const cdp = await context.newCDPSession(page)
  const manifest = (await cdp.send('Page.getAppManifest')) as { errors: { message: string }[]; url: string }
  check('the manifest parses with no errors', manifest.errors.length === 0, manifest.errors.map((e) => e.message).join('; '))
  const installability = (await cdp.send('Page.getInstallabilityErrors')) as { installabilityErrors: { errorId: string }[] }
  // Chromium reports a missing worker until it has registered, so this is read again below.

  const controlled = await page.evaluate(async () => {
    const { navigator } = globalThis as unknown as BrowserSide
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((done) => navigator.serviceWorker.addEventListener('controllerchange', done, { once: true }))
    }
    return navigator.serviceWorker.controller !== null
  })
  check('the service worker registers after the first frame and takes the page', controlled)
  const again = (await cdp.send('Page.getInstallabilityErrors')) as { installabilityErrors: { errorId: string }[] }
  check(
    'Chromium finds the app installable',
    again.installabilityErrors.length === 0,
    again.installabilityErrors.map((e) => e.errorId).join(', ') || `(before the worker: ${installability.installabilityErrors.map((e) => e.errorId).join(', ') || 'none'})`,
  )
  const cached = await page.evaluate(async () => {
    const { caches } = globalThis as unknown as BrowserSide
    const out: Record<string, number> = {}
    for (const name of await caches.keys()) out[name] = (await (await caches.open(name)).keys()).length
    return out
  })
  console.log('     caches', JSON.stringify(cached))

  await context.setOffline(true)
  failed.length = 0
  await page.reload()
  check('offline: the loading screen paints from the cache', (await page.locator('#bernina-loading').count()) === 1)
  await waitForReady(page, 'offline: the reload reaches the first frame')
  await page.waitForTimeout(8000)
  const ownFailures = failed.filter((url) => url.startsWith(origin) && !url.includes('/data/detail/'))
  check('offline: no request to the site failed, besides streamed detail tiles', ownFailures.length === 0, ownFailures.slice(0, 5).join(' '))
  await context.setOffline(false)

  // A new version: the running game keeps its worker; the next start swaps it on the loading screen.
  workerSuffix = '\n// next version\n'
  const waiting = await page.evaluate(async () => {
    const { navigator } = globalThis as unknown as BrowserSide
    const registration = await navigator.serviceWorker.getRegistration()
    await registration?.update()
    for (let i = 0; i < 100 && !registration?.waiting; i++) await new Promise((r) => setTimeout(r, 200))
    return !!registration?.waiting
  })
  check('a new worker installs and waits while the game runs', waiting)
  const readyBefore = await page.evaluate(() => (window as unknown as { __sceneReady?: boolean }).__sceneReady === true)
  check('the running game was not reloaded by the update', readyBefore)

  const before = navigations
  await page.reload()
  await page.waitForLoadState('load')
  await waitForReady(page, 'after the update the game reaches the first frame')
  const swapped = await page.evaluate(async () => {
    const { navigator } = globalThis as unknown as BrowserSide
    const registration = await navigator.serviceWorker.getRegistration()
    return !registration?.waiting && !!navigator.serviceWorker.controller
  })
  check('the next start applies the new worker', swapped, `navigations served by the network: ${navigations - before}`)
  await context.close()
} catch (error) {
  if (!(error instanceof Error && error.message === 'stop')) {
    failures++
    console.error(error)
  }
} finally {
  await browser.close()
  server.close()
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll PWA checks pass.')
process.exit(failures ? 1 : 0)
