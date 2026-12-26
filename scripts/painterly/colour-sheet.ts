/**
 * The colour sheet: every pose in `colour-poses.json` at the colour
 * script's eight keys, clear weather, High tier, HUD hidden, on the built
 * site. One world load; the camera moves with `__setShot` and the clock
 * with `__weather.time`, and everything that moves is held still, so two
 * runs show the same frames.
 *
 *   npx tsx scripts/painterly/colour-sheet.ts --out=<dir> [--size=800x450] [--keys=noon,golden] [--before=<dir>]
 *
 * Writes `<pose>-<order>-<key>.png` and `sheet.png` (a row per pose, a
 * column per key) into `--out`. With `--before=`, each row of the sheet is
 * followed by the same frames from that folder, before on top.
 * `--measure` also writes `measure.json`: the GPU ms of the frame and of
 * each render graph pass per frame, from 120 frames of timestamp queries.
 * `--weathers=clear,fog,...` shoots those weathers at `--hour=` (13 when
 * left out) instead of the keys, as `<pose>-w<order>-<weather>.png`.
 * `--hours=10,12,16` with `--weathers=` shoots each weather at each of
 * those hours, as `<pose>-w<order>-<weather>-<hour>.png`.
 * `--site=<folder>` serves another build, such as another worktree's
 * `.output/public`, to measure it against this one. `--query=windfx=0`
 * adds to every shot's query string.
 * `--season=autumn|winter` shoots that season instead of summer.
 */
import type { ChildProcess } from 'node:child_process'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { webgpuArgs } from '../lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from '../lib/serve'
import { hourToDial } from '../../app/engine/weather/clock'
import { COLOR_KEYS } from '../../app/engine/lighting/color-script'
import { WEATHERS } from '../../app/engine/weather/director'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')
const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))

interface ColourPose {
  name: string
  /** `lat,lon,above,lookLat,lookLon`, as `?pose=` takes it. */
  pose: string
}

const poses = (JSON.parse(readFileSync(resolve(ROOT, flags.get('poses') ?? 'scripts/painterly/colour-poses.json'), 'utf8')) as { poses: ColourPose[] }).poses
  .filter((p) => !flags.has('only') || flags.get('only')!.split(',').includes(p.name))
const wanted = flags.get('keys')?.split(',')
const wantedWeathers = flags.get('weathers')?.split(',')
const weatherHours = flags.get('hours')?.split(',').map(Number)
const weatherHour = Number(flags.get('hour') ?? 13)
const extraQuery = flags.has('query') ? `&${flags.get('query')}` : ''

/** One column of the sheet: a colour key in clear weather, or a weather at `--hour`. */
interface Column {
  name: string
  order: number
  hour: number
  weather: string
  /** File name part after the pose. */
  file: string
}

const columns: Column[] = wantedWeathers
  ? WEATHERS.flatMap((weather, k) => {
      if (!wantedWeathers.includes(weather)) return []
      if (!weatherHours) return [{ name: weather, order: k + 1, hour: weatherHour, weather, file: `w${k + 1}-${weather}` }]
      return weatherHours.map((hour) => ({ name: weather, order: k + 1, hour, weather, file: `w${k + 1}-${weather}-${hour}` }))
    })
  : COLOR_KEYS.filter((key) => !wanted || wanted.includes(key.name)).map((key) => ({ name: key.name, order: key.order, hour: key.hour, weather: 'clear', file: `${key.order}-${key.name}` }))
const [width, height] = (flags.get('size') ?? '800x450').split('x').map(Number) as [number, number]
const outDir = resolve(flags.get('out') ?? 'artifacts/colour-sheet')
const beforeDir = flags.get('before') ? resolve(flags.get('before')!) : null
mkdirSync(outDir, { recursive: true })

/** The temporal resolve and the eye's exposure need this long after a jump in time. */
const RESOLVE_MS = 2500
const READY_MS = 240_000

interface ShotWindow {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __setShot?: (search: string) => void
  __weather: { time(dayTime: number): void }
  __engine: { freeze(on: boolean): void; unsettled(): string[]; measure(frames: number): Promise<{ frameMs: number; passes: Record<string, number> }> }
}

const fileOf = (dir: string, pose: string, column: Column): string => resolve(dir, `${pose}-${column.file}.png`)

async function capture(): Promise<void> {
  const port = Number(process.env.SHOTS_PORT ?? 0) || (await findFreePort())
  const origin = `http://127.0.0.1:${port}`
  let server: ChildProcess | null = null
  if (!(await isServingBernina(origin))) server = await startServer(port, origin, true, flags.get('site'))
  process.once('exit', () => stopServer(server))
  const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars'] })
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
    page.setDefaultTimeout(READY_MS)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    let loaded = false
    const measured: Record<string, { frameMs: number; passes: Record<string, number> }> = {}
    let weatherShown = ''
    for (const pose of poses) {
      for (const column of columns) {
        if (column.weather !== weatherShown) {
          const season = /^(autumn|winter)$/.test(flags.get('season') ?? '') ? `&season=${flags.get('season')}` : ''
          const search = `?shot=1&quality=high&weather=${column.weather}&time=noon&life=0&pose=${pose.pose}${season}${extraQuery}`
          if (loaded) await page.evaluate(() => (window as unknown as ShotWindow).__engine.freeze(false))
          if (!loaded) {
            await page.goto(`${origin}/${search}`)
            await page.waitForFunction(() => (window as unknown as ShotWindow).__sceneReady === true)
            await page.addStyleTag({ content: '* { visibility: hidden !important; } canvas.stage__canvas { visibility: visible !important; }' })
            loaded = true
          } else {
            await page.evaluate((s) => (window as unknown as ShotWindow).__setShot!(s), search)
            await page.waitForFunction(() => (window as unknown as ShotWindow).__sceneReady === true)
          }
          const settled = await page.waitForFunction(() => (window as unknown as ShotWindow).__sceneSettled === true, null, { timeout: READY_MS }).then(() => true, () => false)
          if (!settled) console.log(`${pose.name} ${column.weather} NOT settled`)
          await page.evaluate(() => (window as unknown as ShotWindow).__engine.freeze(true))
          weatherShown = column.weather
        }
        await page.evaluate((dial) => (window as unknown as ShotWindow).__weather.time(dial), hourToDial(column.hour))
        await page.waitForTimeout(RESOLVE_MS)
        await page.screenshot({ path: fileOf(outDir, pose.name, column) })
        if (flags.has('measure')) {
          const m = await page.evaluate(() => (window as unknown as ShotWindow).__engine.measure(120))
          measured[`${pose.name}-${column.name}`] = { frameMs: m.frameMs, passes: m.passes }
        }
        console.log(`${pose.name} ${column.name}`)
      }
      // The next pose reloads the shot.
      weatherShown = ''
    }
    await page.evaluate(() => (window as unknown as ShotWindow).__engine.freeze(false))
    if (flags.has('measure')) writeFileSync(resolve(outDir, 'measure.json'), `${JSON.stringify(measured, null, 2)}\n`)
    if (errors.length > 0) console.log('page errors:', errors.slice(0, 5))
  } finally {
    await browser.close()
    stopServer(server)
  }
}

function hourText(hour: number): string {
  return `${Math.floor(hour)}:${String(Math.round((hour % 1) * 60)).padStart(2, '0')}`
}

function sheet(): void {
  const tiles: string[] = []
  for (const pose of poses) {
    const rows = beforeDir ? [['before', beforeDir], ['after', outDir]] as const : [['', outDir]] as const
    for (const [label, dir] of rows) {
      for (const column of columns) {
        const file = fileOf(dir, pose.name, column)
        tiles.push('-label', `${label ? `${label}  ` : ''}${pose.name}  ${column.name} ${hourText(column.hour)}`, existsSync(file) ? file : 'null:')
      }
    }
  }
  const tile = Math.min(width, 480)
  const result = spawnSync('montage', [
    ...tiles,
    '-tile', `${columns.length}x`,
    '-geometry', `${tile}x${Math.round((tile * height) / width)}+3+3`,
    '-pointsize', '14',
    '-background', '#1c1c1c',
    '-fill', '#eeeeee',
    '-depth', '8',
    resolve(outDir, 'sheet.png'),
  ], { stdio: 'inherit' })
  if (result.status !== 0) process.exit(1)
  console.log(`sheet: ${resolve(outDir, 'sheet.png')}`)
}

if (!flags.has('sheet-only')) await capture()
sheet()
