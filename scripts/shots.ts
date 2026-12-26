/**
 * Renders screenshot PNGs with Playwright, plus a JSON of renderer numbers.
 *
 * `npm run shots -- <preset> [--time=noon] [--weather=clear] [--cam=fly|train|ride|cinematic]
 *  [--theme=dark|light|both] [--step=step4] [--shot=1] [--size=1600x900] [--no-png]
 *  [--reload] [--frames=2] [--uncapped] [--measure=120] [--device=pixel7] [--scale=0.667]
 *  [--season=summer|autumn|winter] [--introAt=12] [--quality=ultra --ultra=shadows+ao+tone] [--tier=ultra] [--no-hud]`
 * `npm run shots -- model --model=fixtures/cube --view=front|side|threequarter`
 * `npm run shots -- --sheet=review|file.json [--no-hud]`: a contact sheet, each frame with its own place, time and weather.
 * `npm run shots -- --motion=train,fly [--seconds=20] [--record=frames|video] [--fps=10]`: motion captures.
 *
 * Multi-valued flags take comma-separated lists; `--all-models` reads the manifest.
 */
import { webgpuArgs } from './lib/gl-args'
import type { ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib'
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright'
import { findFreePort, isServingBernina, startServer, stopServer } from './lib/serve'
import { readSheet, type SheetSpec } from './lib/sheet-spec'
import { MOTION_KINDS, recordMotion, type MotionKind, type MotionRecord } from './lib/motion'
import { tileSheet } from './lib/contact-sheet'

/** Serialised callbacks run in Chromium, so the DOM types stay out of this Node process. */
declare const window: {
  __sceneReady?: boolean
  __sceneStats?: () => Record<string, number | string>
  __readyResources?: string[]
  __sceneSettled?: boolean
  __flyAcross?: (seconds: number) => Promise<unknown>
  __setShot?: (search: string) => void
  __measureFrames?: (seconds: number) => Promise<{ frames: number; longestFrameMs: number; longestRenderMs: number }>
  __engine?: { unsettled(): string[]; measure(frames: number): Promise<{ frameMs: number; meanFrameMs: number; passes: Record<string, number>; width: number; height: number; timestamps: boolean; settings: { tier: string } }> }
}

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const WIDTH = 1600
const HEIGHT = 900
/** A settled world under SwiftShader on a loaded machine can take two minutes. */
const READY_TIMEOUT_MS = 240_000

/** Hides everything over the canvas: the HUD, the menus and the photo flash. */
const HIDE_HUD_CSS = '.stage > :not(.stage__canvas) { display: none !important; }'

/** Every URL pins quality and render scale with `shot=`, so a couple of presented frames is enough. */
const SETTLE_MS = 350

/** Must match `WORLD_PRESETS` and `WORLD_VIEWS` in `app/engine-webgl/presets.ts`. */
const WORLD_PRESET_NAMES = new Set(['alpgrum', 'poschiavo', 'brusio', 'diavolezza', 'ospizio', 'lagobianco', 'morteratsch', 'cavaglia', 'poschiavoslope'])
const WORLD_VIEW_NAMES = ['aerial', 'track', 'station', 'ground', 'high', 'village']

function worldViews(views: string[]): string[] {
  const picked = views.filter((view) => WORLD_VIEW_NAMES.includes(view))
  return picked.length > 0 ? picked : ['aerial']
}

const PRESET_STEPS: Record<string, string> = {
  placeholder: 'step1',
  model: 'step3',
  lagobianco: 'step7',
  alpgrum: 'step7',
  poschiavo: 'step7',
  brusio: 'step7',
  morteratsch: 'step7',
}

type Theme = 'dark' | 'light'

interface Shot {
  preset: string
  time: string
  weather: string
  cam: string
  shot: number
  theme: Theme
  debug: boolean
  model: string
  view: string
  train: string
  quality: string
  look: string
  phone: boolean
  /** Place in a contact sheet, from 1; it leads the file name so the sheet keeps the spec's order. */
  order?: number
  /** `lat,lon,above,lookLat,lookLon`, a camera of the sheet frame's own. */
  pose?: string
  /** Look numbers set for this frame, `?lookSet=` (`painterly/look/overrides.ts`). */
  lookSet?: string
}

interface Args {
  presets: string[]
  times: string[]
  weathers: string[]
  cams: string[]
  models: string[]
  views: string[]
  qualities: string[]
  looks: string[]
  viewsGiven: boolean
  themes: Theme[]
  shot: number
  step: string
  debug: boolean
  skipExisting: boolean
  onlyChanged: boolean
  built: boolean
  /** Seconds for the scripted flight across the map after the shot, or 0 for none. */
  fly: number
  train: string
  width: number
  height: number
  png: boolean
  reload: boolean
  /** Seconds of frames to time after the shot with `--frames=`, or 0 for none. */
  frames: number
  uncapped: boolean
  /** `--measure=`: frames over which to read the GPU ms per pass after the shot, or 0 for none. */
  measure: number
  /** Playwright's Pixel 7 on its side (839 by 412, pixel ratio 2.625); `--size=` is ignored. */
  phone: boolean
  /** `--sheet=`: the contact sheet to render in place of the presets, or null. */
  sheet: SheetSpec | null
  /** `--motion=`: motion captures to record. */
  motion: MotionKind[]
  /** `--seconds=`: length of each motion capture. */
  seconds: number
  record: MotionRecord
  /** `--fps=`: frames a second a `frames` capture writes. */
  fps: number
  /** `--no-hud`: nothing drawn over the canvas. */
  hideHud: boolean
}

function list(value: string | undefined, fallback: string[]): string[] {
  if (value === undefined) return fallback
  const parts = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length > 0 ? parts : fallback
}

/** Engine-assembled scenes, named here so this script does not import `three`. */
const ASSEMBLIES = ['train/consist']

function manifestModels(): string[] {
  const manifest = JSON.parse(
    readFileSync(join(ROOT, 'scripts/models.manifest.json'), 'utf8'),
  ) as { models: { out: string; fixture?: boolean }[] }
  return [
    ...manifest.models.filter((entry) => !entry.fixture).map((entry) => entry.out.replace(/\.glb$/i, '')),
    ...ASSEMBLIES,
  ]
}

function manifestFixtures(): string[] {
  const manifest = JSON.parse(
    readFileSync(join(ROOT, 'scripts/models.manifest.json'), 'utf8'),
  ) as { models: { out: string; fixture?: boolean; mirror?: boolean }[] }
  return manifest.models
    .filter((entry) => entry.fixture)
    .flatMap((entry) => {
      const base = entry.out.replace(/\.glb$/i, '')
      return entry.mirror ? [base, `${base}-left`] : [base]
    })
}

function parseSize(value: string | undefined): { width: number; height: number } {
  const match = /^(\d+)x(\d+)$/.exec(value ?? '')
  if (!match) {
    if (value !== undefined) console.warn(`--size=${value} is not WxH; using ${WIDTH}x${HEIGHT}`)
    return { width: WIDTH, height: HEIGHT }
  }
  return { width: Number(match[1]), height: Number(match[2]) }
}

function parseArgs(argv: string[]): Args {
  // A repeated flag is kept as well as a comma-separated one, so
  // `--model=a --model=b` and `--model=a,b` mean the same thing.
  const positional = argv.filter((a) => !a.startsWith('--'))
  const flags = new Map<string, string>()
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue
    const [key, value = 'true'] = arg.slice(2).split('=')
    const previous = flags.get(key)
    flags.set(key, previous === undefined ? value : `${previous},${value}`)
  }

  const presets = list(flags.get('preset'), positional.length > 0 ? positional : ['placeholder'])
  const firstPreset = presets[0]!
  const themeFlag = flags.get('theme') ?? 'dark'
  const themes: Theme[] =
    themeFlag === 'both' ? ['dark', 'light'] : [themeFlag === 'light' ? 'light' : 'dark']

  const models = flags.get('all-models') ? manifestModels() : list(flags.get('model'), ['cube'])
  if (presets.includes('model') && !flags.get('all-models')) {
    const known = new Set([...manifestModels(), ...manifestFixtures()])
    for (const model of models) {
      if (known.has(model)) continue
      console.error(
        `no such model: ${model}\nValid names:\n  ${[...known].sort().join('\n  ')}`,
      )
      process.exit(1)
    }
  }

  const motion = list(flags.get('motion'), []).filter((kind): kind is MotionKind => (MOTION_KINDS as readonly string[]).includes(kind))
  const sheetName = flags.get('sheet')
  return {
    presets,
    sheet: sheetName ? readSheet(sheetName) : null,
    motion,
    seconds: Number(flags.get('seconds') ?? 20) || 20,
    record: flags.get('record') === 'video' ? 'video' : 'frames',
    fps: Number(flags.get('fps') ?? 10) || 10,
    hideHud: flags.get('no-hud') === 'true',
    times: list(flags.get('time'), ['noon']),
    weathers: list(flags.get('weather'), ['clear']),
    cams: list(flags.get('cam'), ['fly']),
    models,
    views: list(flags.get('view'), ['threequarter']),
    qualities: list(flags.get('quality'), ['']),
    looks: list(flags.get('look'), ['']),
    viewsGiven: flags.get('view') !== undefined,
    themes,
    shot: Number(flags.get('shot') ?? 1),
    step: flags.get('step') ?? (sheetName ? 'sheet' : motion.length > 0 && positional.length === 0 ? 'motion' : PRESET_STEPS[firstPreset] ?? firstPreset),
    debug: flags.get('debug') === 'true',
    skipExisting: flags.get('skip-existing') === 'true',
    onlyChanged: flags.get('only-changed') === 'true',
    built: flags.get('built') === 'true',
    fly: Number(flags.get('fly') ?? 0) || 0,
    ...parseSize(flags.get('size')),
    png: flags.get('no-png') !== 'true',
    reload: flags.get('reload') === 'true',
    frames: Number(flags.get('frames') ?? 0) || 0,
    uncapped: flags.get('uncapped') === 'true',
    measure: Number(flags.get('measure') ?? 0) || 0,
    phone: flags.get('device') === 'pixel7',
    // Timetable seconds and camera distance from the train; without them the
    // engine starts a train where the preset looks, which is also fixed.
    // `scale=` rides along: a pinned render scale, as a phone at a lower
    // pixel ratio would draw.
    // `detail=0` turns the swissALTI3D patches off, `town=0` the streets and props, `reflect=0` the lake reflection, `aa=0` the canvas MSAA,
    // `life=0` the animals, birds and people, `landmarks=0` the landmarks and `ground=0` the ground shape, `roads=0` the main roads, `stones=0` the scree stones, `windfx=0` the wind curls and speed streaks, for before and after shots.
    // `paint=1..6` and `paintHalf=0|1` override the tier's Kuwahara samples a ray and half-size painting.
    // `peaks=1` shows the peak name boards, which pinned shots leave out.
    // `lifeAt=` holds the people's clock at that second.
    // `introAt=` holds the first flight at that second, and `season=` picks
    // summer, autumn or winter.
    train:
      ['trainTime', 'trainView', 'scale', 'aa', 'detail', 'introAt', 'town', 'life', 'lifeAt', 'peaks', 'reflect', 'cableAt', 'cabin', 'unit', 'car', 'landmarks', 'ground', 'roads', 'stones', 'windfx', 'paint', 'paintHalf']
        .filter((key) => flags.get(key) !== undefined)
        .map((key) => `&${key}=${Number(flags.get(key))}`)
        .join('') + (/^(summer|autumn|winter)$/.test(flags.get('season') ?? '') ? `&season=${flags.get('season')}` : '') +
      // `--pose=lat,lon,above,lookLat,lookLon` starts the flight camera there
      // instead of at the preset, for a place no preset shows.
      (/^[-\d.]+(,[-\d.]+){4}$/.test(flags.get('pose') ?? '') ? `&pose=${flags.get('pose')}` : '') +
      // `--sceneOff=clouds,lakeReflection` leaves those scene passes out, to read their cost by difference.
      (/^[a-zA-Z]+(,[a-zA-Z]+)*$/.test(flags.get('sceneOff') ?? '') ? `&sceneOff=${flags.get('sceneOff')}` : '') +
      // `--tier=ultra` draws with the Ultra tier's render graph; review renders otherwise pin High.
      (flags.get('tier') === 'ultra' ? '&tier=ultra' : '') +
      // `--ultra=shadows+ao` picks Ultra's effects for `--quality=ultra`; `none` turns all off.
      (/^[a-z]+(\+[a-z]+)*$/.test(flags.get('ultra') ?? '') ? `&ultra=${flags.get('ultra')!.replace(/\+/g, ',')}` : ''),
  }
}

/** The sheet's frames as shots, in its order, on the first theme. */
function sheetShots(args: Args, sheet: SheetSpec): Shot[] {
  return sheet.frames.map((frame, k) => ({
    preset: frame.preset,
    time: frame.time,
    weather: frame.weather,
    cam: frame.cam ?? args.cams[0]!,
    shot: args.shot,
    theme: args.themes[0]!,
    debug: false,
    model: '',
    view: '',
    train: args.train,
    quality: args.qualities[0]!,
    look: '',
    phone: args.phone,
    order: k + 1,
    pose: frame.pose,
    lookSet: frame.lookSet,
  }))
}

function expand(args: Args): Shot[] {
  if (args.sheet) return sheetShots(args, args.sheet)
  // Motion captures alone render no stills.
  if (args.motion.length > 0 && !process.argv.slice(2).some((a) => !a.startsWith('--'))) return []
  const shots: Shot[] = []
  for (const theme of args.themes) {
    for (const preset of args.presets) {
      const models = preset === 'model' ? args.models : ['']
      const views = preset === 'model' ? args.views : WORLD_PRESET_NAMES.has(preset) ? worldViews(args.views) : ['']
      for (const model of models) {
        for (const view of views) {
          for (const time of args.times) {
            for (const weather of args.weathers) {
              for (const cam of args.cams) for (const quality of args.qualities) for (const look of args.looks) {
                // A world camera starts where the flight preset says, so the view is left out of the name
                // unless `--view=` gave the cameras the flight starts from.
                const flying = preset !== 'model' && !(cam === 'fly' && args.viewsGiven && WORLD_PRESET_NAMES.has(preset))
                if (flying && view !== views[0]) continue
                shots.push({
                  preset,
                  time,
                  weather,
                  cam,
                  shot: args.shot,
                  theme,
                  debug: args.debug,
                  model,
                  view: flying ? '' : view,
                  train: args.train,
                  quality,
                  look,
                  phone: args.phone,
                })
              }
            }
          }
        }
      }
    }
  }
  return shots
}

function baseName(shot: Shot): string {
  const suffix =
    shot.train.replace(/[&=]/g, (c) => (c === '&' ? '-' : '')) +
    (shot.quality ? `-${shot.quality}` : '') +
    (shot.look ? `-look-${shot.look}` : '') +
    (shot.debug ? '-debug' : '') +
    (shot.phone ? '-pixel7' : '')
  // A model name can carry one folder, `fixtures/cube`, which cannot go in a file name.
  const modelLabel = shot.model.replace('/', '-')
  if (shot.preset === 'model') return `model-${modelLabel}-${shot.view}-${shot.theme}${suffix}-${shot.shot}`
  if (shot.order !== undefined) return `${String(shot.order).padStart(2, '0')}-${shot.preset}-${shot.time}-${shot.weather}${shot.pose ? '-pose' : ''}${suffix}`
  return shot.view
    ? `${shot.preset}-${shot.view}-${shot.time}-${shot.weather}-${shot.cam}-${shot.theme}${suffix}-${shot.shot}`
    : `${shot.preset}-${shot.time}-${shot.weather}-${shot.cam}-${shot.theme}${suffix}-${shot.shot}`
}

function shotUrl(origin: string, shot: Shot): string {
  const modelParams =
    shot.preset === 'model' ? `&model=${shot.model}&view=${shot.view}` : shot.view ? `&view=${shot.view}` : ''
  return (
    `${origin}/?preset=${shot.preset}&time=${shot.time}` +
    `&weather=${shot.weather}&cam=${shot.cam}&shot=${shot.shot}${modelParams}${shot.train}` +
    (shot.quality ? `&quality=${shot.quality}` : '') +
    (shot.look ? `&look=${shot.look}` : '') +
    (shot.pose ? `&pose=${shot.pose}` : '') +
    (shot.lookSet ? `&lookSet=${encodeURIComponent(shot.lookSet)}` : '')
  )
}

function modifiedTime(path: string): number | null {
  try {
    return statSync(path).mtimeMs
  } catch {
    return null
  }
}

/** Why the shot can be skipped, or null to render it. `--only-changed` applies to the `model` preset only. */
function skipReason(args: Args, shot: Shot, png: string): string | null {
  const rendered = modifiedTime(png)
  if (rendered === null) return null
  if (args.skipExisting) return 'exists'
  if (args.onlyChanged && shot.preset === 'model') {
    const source = modifiedTime(join(ROOT, 'public/models', `${shot.model}.glb`))
    if (source !== null && rendered > source) return 'unchanged'
  }
  return null
}

interface ShotResult {
  base: string
  ok: boolean
  reason: string
  seconds: number
}

interface PageState {
  loaded: string
  overlay: boolean
}

/** A world shot moves the loaded world with `window.__setShot`: loading the 42 km world again is most of a shot's cost. */
async function capture(
  page: Page,
  pageState: PageState,
  errors: string[],
  shot: Shot,
  outDir: string,
  origin: string,
  bodies: Map<string, Promise<Buffer | null>>,
  served: 'built' | 'dev',
  args: Args,
): Promise<ShotResult> {
  const started = Date.now()
  const base = baseName(shot)
  errors.length = 0

  const url = shotUrl(origin, shot)
  const world = WORLD_PRESET_NAMES.has(shot.preset)
  const move =
    !args.reload &&
    world &&
    pageState.loaded !== '' &&
    (await page.evaluate(() => typeof window.__setShot === 'function'))
  let firstFrame: FirstFrame | null = null
  let movedFrom: string | undefined
  if (move) {
    movedFrom = pageState.loaded
    await page.evaluate((search) => window.__setShot!(search), new URL(url).search)
    await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: READY_TIMEOUT_MS })
  } else {
    bodies.clear()
    await page.goto(url, { waitUntil: 'load', timeout: READY_TIMEOUT_MS })
    pageState.loaded = url
    pageState.overlay = false
    await page.waitForFunction(() => window.__sceneReady === true, null, {
      timeout: READY_TIMEOUT_MS,
    })
    firstFrame = await measureFirstFrame(page, bodies, served)
    if (args.hideHud) await page.addStyleTag({ content: HIDE_HUD_CSS })
  }
  // A world shot streams the rest of its data after the first frame, and a
  // moved one streams the cells and levels around its new camera; the
  // picture is taken once all of it is in. Other presets never set the flag
  // and are not waited on.
  if ((firstFrame || move) && world) {
    try {
      await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: READY_TIMEOUT_MS })
    } catch (error) {
      const unsettled = await page.evaluate(() => window.__engine?.unsettled() ?? []).catch(() => ['(page did not answer)'])
      throw new Error(`world never settled; still loading: ${unsettled.join(', ') || 'none named'}`, { cause: error })
    }
  }
  await page.waitForTimeout(SETTLE_MS)

  // The backtick toggles the overlay, so a moved page that already shows it
  // must not be pressed again.
  if (shot.debug !== pageState.overlay) {
    await page.keyboard.press('Backquote')
    pageState.overlay = shot.debug
    await page.waitForTimeout(500)
  }

  if (args.png) await page.screenshot({ path: join(outDir, `${base}.png`), type: 'png' })

  const stats = await page.evaluate(() => window.__sceneStats?.() ?? {})
  // Timed after the stats and the picture, so it changes neither. The mean
  // is the probe's span over its frame count, which is what a frame costs
  // when nothing moves.
  let frames: Record<string, number> | undefined
  if (args.frames > 0) {
    const measured = await page.evaluate((seconds) => window.__measureFrames?.(seconds) ?? null, args.frames)
    if (measured) {
      frames = {
        seconds: args.frames,
        frames: measured.frames,
        meanFrameMs: Math.round(((args.frames * 1000) / Math.max(measured.frames, 1)) * 100) / 100,
        longestFrameMs: Math.round(measured.longestFrameMs * 100) / 100,
        longestRenderMs: Math.round(measured.longestRenderMs * 100) / 100,
      }
    }
  }
  let gpu: Record<string, unknown> | undefined
  if (args.measure > 0) {
    const read = await page.evaluate((count) => window.__engine?.measure(count) ?? null, args.measure)
    if (read) {
      const round = (ms: number): number => Math.round(ms * 1000) / 1000
      gpu = {
        tier: read.settings.tier,
        width: read.width,
        height: read.height,
        timestamps: read.timestamps,
        meanFrameMs: round(read.meanFrameMs),
        gpuFrameMs: round(read.frameMs),
        passes: Object.fromEntries(Object.entries(read.passes).map(([name, ms]) => [name, round(ms)])),
      }
    }
  }
  const flight =
    args.fly > 0
      ? await page.evaluate((seconds) => window.__flyAcross?.(seconds) ?? null, args.fly)
      : undefined
  const consoleErrors = [...errors]
  writeFileSync(
    join(outDir, `${base}.json`),
    `${JSON.stringify({ url, movedFrom, theme: shot.theme, ...stats, frames, gpu, firstFrame, flight, consoleErrors }, null, 2)}\n`,
  )

  const seconds = (Date.now() - started) / 1000
  return {
    base,
    ok: consoleErrors.length === 0,
    reason: consoleErrors.length > 0 ? `${consoleErrors.length} console error(s)` : '',
    seconds,
  }
}

/** Brotli quality 5 size, the measure `check-budget.mjs` uses. */
function brotliSize(body: Buffer): number {
  return brotliCompressSync(body, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.length },
  }).length
}

export interface FirstFrame {
  /** 'built' when served from `.output/public`; under 'dev' the JS is unbundled and its size means nothing. */
  served: 'built' | 'dev'
  files: number
  rawBytes: number
  brotliBytes: number
  dataBrotliBytes: number
  urls: string[]
}

/** What the page fetched before `__sceneReady`, measured from the response bodies. */
async function measureFirstFrame(
  page: Page,
  bodies: Map<string, Promise<Buffer | null>>,
  served: 'built' | 'dev',
): Promise<FirstFrame | null> {
  const urls = await page.evaluate(() => window.__readyResources ?? null)
  if (!urls) return null
  let rawBytes = 0
  let brotliBytes = 0
  let dataBrotliBytes = 0
  const counted: string[] = []
  for (const url of new Set(urls)) {
    const body = await bodies.get(url)
    if (!body) continue
    const size = brotliSize(body)
    rawBytes += body.length
    brotliBytes += size
    const path = new URL(url).pathname
    if (/^\/(data|models|draco)\//.test(path)) dataBrotliBytes += size
    counted.push(path)
  }
  return { served, files: counted.length, rawBytes, brotliBytes, dataBrotliBytes, urls: counted }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const outDir = resolve(ROOT, 'renders', args.step)
  mkdirSync(outDir, { recursive: true })

  const shots = expand(args)
  console.log(`${shots.length} shot(s)${args.motion.length > 0 ? ` and ${args.motion.length} motion capture(s)` : ''} into renders/${args.step}/`)

  // SHOTS_PORT reuses a server you already have open. Without it the script
  // takes a free port, so it can never grab another project's server.
  const explicitPort = Number(process.env.SHOTS_PORT ?? 0)
  const port = explicitPort || (await findFreePort())
  const origin = `http://127.0.0.1:${port}`

  let server: ChildProcess | null = null
  if (await isServingBernina(origin)) {
    console.log(`Reusing the server already on ${origin}.`)
  } else {
    server = await startServer(port, origin, args.built)
    // Ctrl-C and an uncaught throw must not leave the server behind either.
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        stopServer(server)
        process.exit(1)
      })
    }
    process.once('exit', () => stopServer(server))
  }

  const browser: Browser = await chromium.launch({
    args: [
      // The game at `/` draws only on WebGPU; without these flags it shows the no-WebGPU notice and never becomes ready.
      ...webgpuArgs(),
      '--disable-lcd-text',
      '--force-color-profile=srgb',
      '--hide-scrollbars',
      // Headless Chromium on a GPU presents at 60 Hz, so every frame under
      // budget reads 16.7 ms. Without the cap the mean frame time is the
      // frame's real cost.
      ...(args.uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
    ],
  })

  const results: ShotResult[] = []
  const skipped: string[] = []
  const batchStarted = Date.now()

  try {
    // One context per theme. `colorScheme` is a context setting, and a context
    // is the expensive half of a page, so the loop is ordered to open two at
    // most however many shots are asked for.
    for (const theme of args.themes) {
      const themeShots = shots.filter((shot) => shot.theme === theme)
      const pending = themeShots.filter((shot) => {
        // Under `--no-png` the JSON is the shot's output, so it decides the skip.
        const reason = skipReason(args, shot, join(outDir, `${baseName(shot)}.${args.png ? 'png' : 'json'}`))
        if (reason) skipped.push(`${baseName(shot)} (${reason})`)
        return !reason
      })
      if (pending.length === 0) continue

      const device: BrowserContextOptions = args.phone
        ? { ...devices['Pixel 7']!, viewport: { width: 839, height: 412 } }
        : { viewport: { width: args.width, height: args.height }, deviceScaleFactor: 1 }
      const context = await browser.newContext({
        ...device,
        colorScheme: theme,
        reducedMotion: 'no-preference',
      })
      const page = await context.newPage()
      // Collected into one array that `capture` clears per shot, so an error
      // from the shot before can never be written into this shot's JSON.
      const errors: string[] = []
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text())
      })
      page.on('pageerror', (error) => errors.push(String(error)))
      // Routing every request turns Playwright's HTTP cache off, so each shot
      // fetches its first frame from the network and the byte count is real.
      await page.route('**/*', (route) => route.continue())
      const bodies = new Map<string, Promise<Buffer | null>>()
      const pageState: PageState = { loaded: '', overlay: false }
      page.on('response', (response) => {
        bodies.set(response.url(), response.body().catch(() => null))
      })

      for (const shot of pending) {
        const index = results.length + 1
        let result: ShotResult
        try {
          result = await capture(page, pageState, errors, shot, outDir, origin, bodies, args.built ? 'built' : 'dev', args)
        } catch (error) {
          // The page may be half-way through a move; the next shot reloads.
          pageState.loaded = ''
          result = {
            base: baseName(shot),
            ok: false,
            reason: error instanceof Error ? error.message : String(error),
            seconds: 0,
          }
        }
        results.push(result)
        console.log(
          `[${index}/${shots.length - skipped.length}] ${result.ok ? 'ok  ' : 'FAIL'} ` +
            `${result.base}  ${result.seconds.toFixed(1)}s` +
            (result.reason ? `  ${result.reason}` : ''),
        )
      }

      await context.close()
    }
    for (const kind of args.motion) {
      const started = Date.now()
      try {
        const files = await recordMotion(browser, kind, {
          origin,
          outDir,
          time: args.times[0]!,
          weather: args.weathers[0]!,
          seconds: args.seconds,
          record: args.record,
          fps: args.fps,
          width: args.width,
          height: args.height,
          css: args.hideHud ? HIDE_HUD_CSS : '',
          query: args.train + (args.qualities[0] ? `&quality=${args.qualities[0]}` : ''),
          readyTimeoutMs: READY_TIMEOUT_MS,
        })
        results.push({ base: `motion-${kind}`, ok: files.length > 0, reason: files.length > 0 ? '' : 'nothing recorded', seconds: (Date.now() - started) / 1000 })
        console.log(`motion ${kind}: ${files.length} file(s), first ${files[0] ?? 'none'}`)
      } catch (error) {
        results.push({ base: `motion-${kind}`, ok: false, reason: error instanceof Error ? error.message : String(error), seconds: (Date.now() - started) / 1000 })
      }
    }
  } finally {
    await browser.close()
    stopServer(server)
  }

  const total = (Date.now() - batchStarted) / 1000
  const failures = results.filter((result) => !result.ok)
  console.log(
    `\n${results.length} shot(s) in ${total.toFixed(1)}s` +
      (results.length > 0 ? `, ${(total / results.length).toFixed(1)}s each` : '') +
      (skipped.length > 0 ? `, ${skipped.length} skipped` : ''),
  )
  if (skipped.length > 0 && skipped.length <= 10) {
    for (const line of skipped) console.log(`  skipped ${line}`)
  }

  if (args.sheet && args.png) {
    const pngs = shots.map((shot) => join(outDir, `${baseName(shot)}.png`)).filter((path) => modifiedTime(path) !== null)
    if (pngs.length > 0) {
      tileSheet(pngs, join(outDir, 'sheet.png'), 400, args.sheet.columns)
      console.log(`contact sheet: renders/${args.step}/sheet.png`)
    }
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} shot(s) failed:`)
    for (const failure of failures) console.error(`  ${failure.base}: ${failure.reason}`)
    process.exit(1)
  }
  console.log('Done.')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
