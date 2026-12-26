/**
 * Offline music renders in headless Chromium: `app/engine/systems/audio/offline.ts` is
 * bundled on its own and run on a blank page, so no server or WebGL is needed.
 * The bundle is built from a path string, so the Node type check never reads
 * the browser code.
 */
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')
export const OFFLINE_MODULE = resolve(ROOT, 'app/engine/systems/audio/offline.ts')
export const SCORE_MODULE = resolve(ROOT, 'app/engine/systems/audio/music/index.ts')
export const WORKLET_MODULE = resolve(ROOT, 'app/engine/systems/audio/music/worklet.ts')

/** The inputs of `MusicInputs` in `app/engine/systems/audio/score.ts`, loosely typed on this side. */
export type Inputs = Record<string, number | boolean>
export interface Spec {
  seconds: number
  sampleRate?: number
  seed?: number
  sleepy?: boolean
  keys: { at: number; inputs: Inputs }[]
  pcm?: boolean
  score?: { opening?: boolean }
  mix?: { effects: number; ambience: Inputs }
}
export interface Result {
  sampleRate: number
  errors: string[]
  peak: number
  nan: number
  windows: number[]
  steps: number[]
  oscillatorsMax: number
  oscillatorsMade: number
  trace: Record<string, unknown>[]
  notes: number[]
  pcm?: string
  renderMs: number
  loudness: { music: number; mix: number }
  musicWindows: number[]
}

declare const globalThis: { renderMusic(spec: Spec): Promise<Result>; renderScore(spec: Spec): Promise<Result>; workletUrl: string }

/**
 * `render` plays today's native score, or with `musicModule` another `Music`
 * class with the same constructor, such as an older one to compare levels.
 * `renderScore` plays the composed score in its AudioWorklet, loaded from a
 * blob URL of its own bundle.
 */
export async function musicPage(musicModule?: string): Promise<{ render(spec: Spec): Promise<Result>; renderScore(spec: Spec): Promise<Result>; close(): Promise<void> }> {
  const entry = [
    `import { renderMusic } from ${JSON.stringify(OFFLINE_MODULE)}`,
    `import { ScoreMusic } from ${JSON.stringify(SCORE_MODULE)}`,
    musicModule ? `import { Music } from ${JSON.stringify(musicModule)}` : '',
    `globalThis.renderMusic = (spec) => renderMusic(spec${musicModule ? ', Music' : ''})`,
    `globalThis.renderScore = (spec) => renderMusic(spec, undefined, (context, destination, sleepy, lead, seed, score) => ScoreMusic.create(context, destination, { url: globalThis.workletUrl, sleepy, lead, seed, ...score }))`,
  ].join('\n')
  const common = { bundle: true, write: false, target: 'es2022', logLevel: 'error' } as const
  const bundle = await build({ ...common, stdin: { contents: entry, resolveDir: ROOT, loader: 'ts' }, format: 'iife' })
  const worklet = await build({ ...common, entryPoints: [WORKLET_MODULE], format: 'esm' })
  const browser: Browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
  const page: Page = await browser.newPage()
  page.on('pageerror', (error) => console.error('page error:', String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') console.error('page:', message.text())
  })
  // AudioWorklet needs a secure context, which about:blank is not, so an https page is faked.
  await page.route('https://music.bernina.test/**', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>music</title>' }))
  await page.goto('https://music.bernina.test/')
  await page.evaluate((code) => {
    globalThis.workletUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
  }, worklet.outputFiles[0]!.text)
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
  return {
    render: (spec) => page.evaluate((s) => globalThis.renderMusic(s), spec),
    renderScore: (spec) => page.evaluate((s) => globalThis.renderScore(s), spec),
    close: () => browser.close(),
  }
}

/** Writes 16-bit mono PCM, base64 as `renderMusic` returns it, as a WAV file. */
export function writeWav(path: string, pcm: string, sampleRate: number): void {
  const data = Buffer.from(pcm, 'base64')
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  writeFileSync(path, Buffer.concat([header, data]))
}

/** Music and silence spans from a render's once-a-second trace, in seconds. */
export function spans(trace: Record<string, unknown>[]): { kind: 'music' | 'silence'; from: number; to: number }[] {
  const out: { kind: 'music' | 'silence'; from: number; to: number }[] = []
  for (const row of trace) {
    const kind = row.episode as 'music' | 'silence'
    const t = row.t as number
    const last = out[out.length - 1]
    if (last && last.kind === kind) last.to = t
    else out.push({ kind, from: t, to: t })
  }
  return out
}

/**
 * Whether a phone's gate cut the music off in the rests: every half second
 * from `settle` + 1 s into a rest to its end is exactly zero. Returns the rests
 * long enough to show a cut, in seconds, and whether all of them were cut.
 */
export function cutInRests(result: Result, settle: number): { rests: number[]; cut: boolean } {
  const rests = spans(result.trace).filter((s) => s.kind === 'silence' && s.from > 1 && s.to - s.from >= settle + 2)
  const cut = rests.every((s) => result.windows.slice(Math.ceil(2 * (s.from + settle + 1)), Math.floor(2 * s.to)).every((w) => w === 0))
  return { rests: rests.map((s) => Math.round(s.to - s.from + 1)), cut }
}

const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity)

/**
 * Level and hygiene of a render: RMS while music plays, the loudest half
 * second, silence level, and the worst slope jump against the level around
 * it (a click is a jump far above what the notes make).
 */
export function measure(result: Result): { musicRms: number; loudest: number; silenceRms: number; peak: number; nan: number; worstJump: number; worstJumpAt: number } {
  const playing = new Set<number>()
  for (const row of result.trace) if ((row.envelope as number) > 0.5 || row.concert !== 'none') playing.add(Math.floor(row.t as number))
  const silent = new Set<number>()
  // A second counts as silent from 8 s into a silence: the fade and the echo tail are over by then.
  for (const s of spans(result.trace)) if (s.kind === 'silence') for (let t = Math.ceil(s.from + 8); t <= s.to; t++) silent.add(t)
  let sum = 0
  let n = 0
  let loudest = 0
  let quiet = 0
  let q = 0
  result.windows.forEach((w, i) => {
    const second = Math.floor(i / 2)
    if (playing.has(second)) {
      sum += w * w
      n++
    }
    if (silent.has(second) && result.trace.every((r) => Math.floor(r.t as number) !== second || r.concert === 'none')) {
      quiet += w * w
      q++
    }
    loudest = Math.max(loudest, w)
  })
  let worstJump = 0
  let worstJumpAt = 0
  result.steps.forEach((jump, i) => {
    const level = result.windows[Math.floor(i / 10)] ?? 0
    const ratio = jump / Math.max(level, 1e-4)
    if (ratio > worstJump) {
      worstJump = ratio
      worstJumpAt = i / 20
    }
  })
  return { musicRms: n ? Math.sqrt(sum / n) : 0, loudest, silenceRms: q ? Math.sqrt(quiet / q) : 0, peak: result.peak, nan: result.nan, worstJump, worstJumpAt }
}

export { db }
