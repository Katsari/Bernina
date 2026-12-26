/**
 * Ultra colour check: flies a few seconds on the built site with the GPU and
 * reads back the Ultra half-float scene target, its bloom mip levels and the
 * AO target every frame. Fails on any NaN, infinite or negative colour, alpha
 * outside 0 to 1, or a lone pixel far brighter than its neighbours: the
 * bloom's mipmaps spread any of them into large blobs.
 *
 * Run with `npm run test:ultra` after `npm run build`.
 */
import { chromium } from 'playwright'
import { findFreePort, startServer, stopServer } from './lib/serve'

interface Scan {
  nonFinite: number
  negative: number
  min: number
  lone: number
  alphaOut: number
  max: number
}

/** The page's globals this check reads; the scripts' TypeScript has no DOM library. */
interface UltraPage {
  __sceneSettled?: boolean
  __flyAcross?: (seconds: number) => Promise<unknown>
  __ultraScan?: () => { scene: Scan; ao: Scan | null; mips: { nonFinite: number; max: number }[] } | null
  requestAnimationFrame(callback: () => void): number
}

const VIEWS = [
  { preset: 'poschiavo', time: 'golden', weather: 'clear' },
  { preset: 'alpgrum', time: 'night', weather: 'clear' },
]
const FLIGHT_S = 5

const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, true)
const browser = await chromium.launch({ args: ['--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu'] })
let failures = 0
try {
  for (const view of VIEWS) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
    await page.goto(`${origin}/?preset=${view.preset}&time=${view.time}&weather=${view.weather}&shot=1&cam=fly&quality=ultra&ultra=shadows,ao,tone`)
    await page.waitForFunction(() => (globalThis as unknown as UltraPage).__sceneSettled === true, null, { timeout: 300000 })
    const result = await page.evaluate(async (seconds) => {
      const w = globalThis as unknown as UltraPage
      const total = { frames: 0, nonFinite: 0, negative: 0, min: 0, lone: 0, alphaOut: 0, aoBad: 0, mipBad: 0, max: 0 }
      let done = false
      void w.__flyAcross!(seconds).then(() => (done = true))
      while (!done) {
        await new Promise<void>((r) => w.requestAnimationFrame(() => r()))
        const scan = w.__ultraScan?.()
        if (!scan) continue
        const s = scan.scene
        total.frames++
        total.nonFinite += s.nonFinite
        total.negative += s.negative
        total.min = Math.min(total.min, s.min)
        total.lone += s.lone
        total.alphaOut += s.alphaOut
        total.max = Math.max(total.max, s.max)
        total.aoBad += scan.ao ? scan.ao.nonFinite : 0
        for (const mip of scan.mips) if (mip.nonFinite !== 0 || mip.max > s.max * 1.02 + 1e-3) total.mipBad++
      }
      return total
    }, FLIGHT_S)
    const ok =
      result.frames > 0 &&
      result.nonFinite + result.negative + result.lone + result.alphaOut + result.aoBad + result.mipBad === 0
    if (!ok) failures++
    console.log(
      `${ok ? 'ok  ' : 'FAIL'} Ultra ${view.preset} ${view.time}: ${result.frames} frames, ${result.nonFinite} non-finite, ` +
        `${result.negative} negative (lowest ${result.min.toFixed(3)}), ${result.lone} lone bright, ${result.alphaOut} alpha outside 0 to 1, ` +
        `${result.aoBad} bad AO, ${result.mipBad} bad mip levels, brightest ${result.max.toFixed(2)}`,
    )
    await page.close()
  }
} finally {
  await browser.close()
  stopServer(server)
}
console.log(failures === 0 ? 'all passed' : `${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
