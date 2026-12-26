/**
 * Grabs one frozen pose with stages left out, one PNG per variant, to find
 * which stage gives a look: each variant is the pose's URL plus its own
 * query (`paintOff=`, `sceneOff=`, or any other override).
 *
 *   npm run build
 *   npx tsx scripts/painterly/stage-grab.ts --out=dir --pose='preset=...' [--size=1920x1080]
 *     [--variant=name:query ...]
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright'
import { webgpuArgs } from '../lib/gl-args'
import { findFreePort, startServer, stopServer } from '../lib/serve'

declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __setShot?: (search: string) => void
  __engine?: { freeze(on: boolean): void }
}

const READY_TIMEOUT_MS = 240_000
const WARM_MS = 2500
const HIDE_HUD_CSS = '.stage > :not(.stage__canvas) { display: none !important; }'

const args = process.argv.slice(2)
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const out = flag('out') ?? 'renders/stage-grab'
const pose = flag('pose') ?? 'preset=morteratsch&time=golden&weather=clear&cam=fly&shot=1'
const [width, height] = (flag('size') ?? '1920x1080').split('x').map(Number) as [number, number]
const variants = args.filter((a) => a.startsWith('--variant=')).map((a) => {
  const text = a.slice('--variant='.length)
  const at = text.indexOf(':')
  return { name: text.slice(0, at), query: text.slice(at + 1) }
})
if (variants.length === 0) variants.push({ name: 'full', query: '' })

async function settle(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: READY_TIMEOUT_MS })
  await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: READY_TIMEOUT_MS })
}

mkdirSync(out, { recursive: true })
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, true, flag('serve') ?? '.output/public')
const browser = await chromium.launch({ args: [...webgpuArgs(), '--disable-lcd-text', '--force-color-profile=srgb', '--hide-scrollbars'] })
try {
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })).newPage()
  page.on('pageerror', (error) => console.error(`page error: ${String(error)}`))
  await page.goto(`${origin}/?${pose}`, { waitUntil: 'load', timeout: READY_TIMEOUT_MS })
  await settle(page)
  await page.addStyleTag({ content: HIDE_HUD_CSS })
  await page.evaluate(() => window.__engine!.freeze(true))
  for (const { name, query } of variants) {
    await page.evaluate((next) => window.__setShot!(next), `?${pose}${query ? `&${query}` : ''}`)
    await settle(page)
    await page.waitForTimeout(WARM_MS)
    await page.screenshot({ path: join(out, `${name}.png`), type: 'png' })
    console.log(`${name}: ${query || '(full)'}`)
  }
} finally {
  await browser.close()
  stopServer(server)
}
