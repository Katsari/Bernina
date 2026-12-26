/**
 * One evidence pass: the threejs-qa-release canvas inspector on every named
 * test state of `app/engine/test-states.ts`, desktop 1920 by 1080, on the
 * machine's GPU, against `nuxt dev` (the hooks exist only there).
 *
 *   npm run evidence -- --run-id=baseline-1 [--states=slice-vista,slice-night]
 *
 * Writes `artifacts/<run-id>/desktop-<state>.{json,png}`, each report with a
 * `frames` block (3 s of frames, vsync off), and `artifacts/evidence.json`,
 * the manifest `check_evidence.py --manifest` reads.
 * Set `QA_INSPECTOR` to the path of `inspect-threejs-canvas.mjs`.
 */
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { isTestState, TEST_STATE_NAMES, TEST_STATES } from '../app/engine/test-states'
import { glArgs } from './lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'

declare const window: {
  __measureFrames?(seconds: number): Promise<unknown>
  __sceneStats?(): unknown
}

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const INSPECTOR = process.env.QA_INSPECTOR
if (!INSPECTOR) {
  throw new Error('Set QA_INSPECTOR to the path of inspect-threejs-canvas.mjs before running npm run evidence.')
}

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const runId = flags.get('run-id') ?? `pass-${Date.now()}`
const states = (flags.get('states') ?? TEST_STATE_NAMES.join(',')).split(',')
for (const state of states) if (!isTestState(state)) throw new Error(`unknown state ${state}; known: ${TEST_STATE_NAMES.join(', ')}`)
const [width, height] = (flags.get('size') ?? '1920x1080').split('x').map(Number) as [number, number]

type Report = Record<string, unknown> & { result: { ok: boolean } | null }
const { inspectPage } = (await import(pathToFileURL(INSPECTOR).href)) as {
  inspectPage(page: unknown, args: Record<string, unknown>): Promise<Report>
}

const outRel = `artifacts/${runId}`
const outDir = resolve(ROOT, outRel)
mkdirSync(outDir, { recursive: true })

const port = Number(process.env.SHOTS_PORT ?? 0) || (await findFreePort())
const origin = `http://127.0.0.1:${port}`
let server: ChildProcess | null = null
if (!(await isServingBernina(origin))) server = await startServer(port, origin, false)
process.once('exit', () => stopServer(server))

process.env.SHOTS_GPU = '1'
const browser = await chromium.launch({
  args: [...glArgs(), '--disable-lcd-text', '--force-color-profile=srgb', '--hide-scrollbars', '--disable-gpu-vsync', '--disable-frame-rate-limit'],
})
const captures: { mode: string; state: string; report: string }[] = []
let failed = 0
try {
  for (const state of states) {
    if (!isTestState(state)) continue
    const search = TEST_STATES[state]
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })
    // The first dev-server visit compiles the app on demand.
    context.setDefaultTimeout(180_000)
    const page = await context.newPage()
    const report = await inspectPage(page, {
      url: `${origin}/?${search}`,
      out: outDir,
      state,
      runId,
      seed: 7,
      wait: 500,
      timeoutMs: 180_000,
    })
    report.frames = await page.evaluate(() => window.__measureFrames?.(3) ?? null).catch(() => null)
    report.sceneStats = await page.evaluate(() => window.__sceneStats?.() ?? null).catch(() => null)
    const file = `${outRel}/desktop-${state}.json`
    writeFileSync(resolve(ROOT, file), `${JSON.stringify(report, null, 2)}\n`)
    captures.push({ mode: 'desktop', state, report: file })
    const ok = report.result?.ok === true
    if (!ok) failed++
    console.log(`${state}: ${ok ? 'ok' : 'FAILED'} ${JSON.stringify((report.result as Record<string, unknown> | null)?.metrics ?? report.result)}`)
    await context.close()
  }
} finally {
  await browser.close()
  stopServer(server)
}
const manifestPath = resolve(ROOT, 'artifacts/evidence.json')
// A partial rerun of the same run replaces only the states it captured.
const previous = existsSync(manifestPath) ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as { runId: string; captures: typeof captures }) : null
const kept = previous?.runId === runId ? previous.captures.filter((c) => !states.includes(c.state)) : []
writeFileSync(manifestPath, `${JSON.stringify({ version: 1, runId, captures: [...kept, ...captures] }, null, 2)}\n`)
process.exitCode = failed > 0 ? 1 : 0
