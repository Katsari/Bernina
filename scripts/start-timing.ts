/**
 * How long the game takes to show, split into downloads, geometry and world
 * building, shader and pipeline compiles and the first frame, over a few
 * cold starts on the machine's GPU. Each start opens a fresh browser
 * context, so nothing comes from the HTTP cache, and first waits for other
 * load on the machine to drop.
 *
 *   npm run start-timing -- [--runs=3] [--dev] [--query=?tier=ultra]
 */
import { chromium } from 'playwright'
import { webgpuArgs } from './lib/gl-args'
import { describeLoad, measureQuietly } from './lib/load-gate'
import { formatStartSplit, startSplit, type SceneStats, type StartSplit } from './lib/start-split'
import { findFreePort, startServer, stopServer } from './lib/serve'

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const RUNS = Math.max(1, Number(flags.get('runs') ?? 3))
/** Added to the page's URL, to time a start with other options. */
const QUERY = flags.get('query') ?? ''

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2)
}

const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, !flags.has('dev'))
const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars'] })
const splits: StartSplit[] = []
try {
  for (let run = 1; run <= RUNS; run++) {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
    const page = await context.newPage()
    const measured = await measureQuietly(async () => {
      await page.goto(`${origin}/${QUERY}`)
      await page.waitForFunction('window.__sceneReady === true || String(window.__sceneStats?.().loadError ?? "") !== ""', null, { polling: 100, timeout: 120_000 })
      return (await page.evaluate('window.__sceneStats()')) as SceneStats
    })
    await context.close()
    const stats = measured.value
    if (stats.loadError) throw new Error(`start ${run}: ${stats.loadError}`)
    const split = startSplit(stats)
    splits.push(split)
    console.log(`start ${run} of ${RUNS}, ${stats.adapter}, ${describeLoad(measured.during)}${measured.quiet ? '' : ', INCONCLUSIVE: other load passed the gate'}`)
    console.log(formatStartSplit(split))
  }
} finally {
  await browser.close()
  stopServer(server)
}
if (splits.length > 1) {
  console.log(`median of ${splits.length} starts: shown at ${median(splits.map((s) => s.readyMs))} ms`)
  splits[0]!.steps.forEach(([name], k) => console.log(`  ${String(median(splits.map((s) => s.steps[k]![1]))).padStart(6)} ms  ${name}`))
  console.log(`  downloads busy ${median(splits.map((s) => s.downloadBusyMs))} ms, compiles on the main thread ${median(splits.map((s) => s.compileMs)).toFixed(0)} ms, precompile draws ${median(splits.map((s) => s.precompileMs)).toFixed(0)} ms`)
}
