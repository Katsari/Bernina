/**
 * The golden eagle landed on village roofs in the built game, clear noon:
 * flown low over a village until a roof of the wanted kind is offered,
 * landed on, and drawn from the standing camera, with a close-up of the
 * feet cut from the same frame.
 *
 * - `ridge`: the ridge of a steep gable roof (Poschiavo by default).
 * - `flat`: a flat or gentle roof where the eagle lands anywhere with room.
 *
 *   SHOTS_GPU=1 \
 *     npx tsx scripts/bird-roof-shots.ts --built [--only=ridge,flat] [--out=b8]
 *
 * Output: `renders/<out>/roof-<kind>.png`, `roof-<kind>-feet.png` and
 * `roof-shots.json`.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { toWorld } from '../app/engine/geo'
import { webgpuArgs } from './lib/gl-args'
import { findFreePort, startServer, stopServer } from './lib/serve'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const only = (flags.get('only') ?? 'ridge,flat').split(',') as ('ridge' | 'flat')[]
const tier = flags.get('tier') ?? 'high'
const OUT = join(ROOT, 'renders', flags.get('out') ?? 'b8')
/** Added to each file name, as `-before`, so a second run keeps the first's files. */
const suffix = flags.get('suffix') ?? ''
const WIDTH = 1920
const HEIGHT = 1080
/** Village middles, lat and lon: Poschiavo's old town for the steep stone and plaster roofs, Pontresina for the gentle Engadin roofs. */
const TOWNS = {
  ridge: (flags.get('ridge-at') ?? '46.3246,10.0590').split(',').map(Number) as [number, number],
  flat: (flags.get('flat-at') ?? '46.4952,9.9030').split(',').map(Number) as [number, number],
}

/** With `--under-floor`, a ridge is kept only where flight's floor stands over the landed eagle (a chimney or a taller part beside it), where a camera kept above that floor would look down from over the roof. */
const underFloor = flags.get('under-floor') === 'true'
const TRIES = 8

interface Spot { kind: string; x: number; y: number; z: number; approach: number; carrier: number; ridge: boolean }
interface Hooks {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __sceneStats?: () => Record<string, number | string>
  __bird: {
    state(): { plumage: boolean }
    fly(on: boolean, view?: string): void
    input(input: { turn: number; pitch: number; flap: number; brake: number; dive: boolean } | null): void
    eagle(): Record<string, number | string | boolean>
    place(x: number, y: number, z: number, heading: number): void
    spots(reach?: number): Spot[]
    land(spot?: Spot): boolean
    orbit(yaw: number, pitch: number): void
  }
}

async function open(page: Page, origin: string, lat: number, lon: number, errors: string[]): Promise<void> {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(String(e)))
  const pose = `${lat - 0.004},${lon},200,${lat},${lon}`
  await page.goto(`${origin}/?time=noon&weather=clear&cam=fly&shot=1&quality=${tier}&life=0&pose=${pose}`, { waitUntil: 'load', timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__sceneReady === true, null, { timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__sceneSettled === true, null, { timeout: 180_000 })
  await page.waitForFunction(() => (window as unknown as Hooks).__bird.state().plumage, null, { timeout: 60_000 })
}

/** Flies passes over the village at (x, z) until a roof spot of the wanted kind, not within 6 m of one in `skip`, is on offer; returns it, or null. */
async function findRoof(page: Page, x: number, z: number, ridge: boolean, skip: readonly Spot[]): Promise<Spot | null> {
  await page.evaluate(([px, pz]) => {
    const b = (window as unknown as Hooks).__bird
    b.fly(true, 'follow')
    b.place(px!, 5000, pz!, 0)
  }, [x, z])
  await page.waitForTimeout(300)
  const floor = await page.evaluate(() => {
    const e = (window as unknown as Hooks).__bird.eagle()
    return Number(e.y) - Number(e.aboveGround)
  })
  // The landing checks read the ground cover, built a piece a frame the first time the eagle flies.
  for (let k = 0; k < 60; k++) {
    if (await page.evaluate(() => (window as unknown as Hooks).__bird.eagle().ready)) break
    await page.waitForTimeout(500)
  }
  for (const back of [70, 110, 40]) {
    for (let k = 0; k < 12; k++) {
      const heading = (k * Math.PI) / 6 + (back === 110 ? Math.PI / 12 : 0)
      const sx = x - Math.sin(heading) * back
      const sz = z - Math.cos(heading) * back
      await page.evaluate(([px, py, pz, h]) => {
        const b = (window as unknown as Hooks).__bird
        b.place(px!, py!, pz!, h!)
        b.input({ turn: 0, pitch: -0.1, flap: 0, brake: 0, dive: false })
      }, [sx, floor + 24, sz, heading])
      for (let t = 0; t < 14; t++) {
        await page.waitForTimeout(200)
        const offered = await page.evaluate(() => {
          const b = (window as unknown as Hooks).__bird
          return b.eagle().offered ? b.spots(10)[0] ?? null : null
        })
        if (offered && offered.kind === 'roof' && offered.ridge === ridge && !skip.some((k) => Math.hypot(offered.x - k.x, offered.z - k.z) < 6)) {
          await page.evaluate(() => (window as unknown as Hooks).__bird.input(null))
          return offered
        }
      }
    }
  }
  return null
}

function cut(file: string, out: string): void {
  // The standing camera looks at the eagle's middle from 1.6 m; the feet are under the middle of the frame.
  const r = spawnSync('convert', [file, '-crop', '560x420+680+460', '+repage', '-resize', '200%', out], { stdio: 'inherit' })
  if (r.status !== 0) throw new Error(`convert failed on ${file}`)
}

mkdirSync(OUT, { recursive: true })
const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, flags.get('built') === 'true')
const browser = await chromium.launch({ args: [...webgpuArgs(), '--disable-lcd-text', '--force-color-profile=srgb', '--hide-scrollbars'] })
const report: Record<string, unknown> = { tier }
const errors: string[] = []
try {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  for (const kind of only) {
    const [lat, lon] = TOWNS[kind]
    await open(page, origin, lat, lon, errors)
    const centre = toWorld(lat, lon)
    const skip: Spot[] = []
    let standing: Record<string, number | string | boolean> | null = null
    for (let attempt = 0; attempt < TRIES && !standing; attempt++) {
      const spot = await findRoof(page, centre.x, centre.z, kind === 'ridge', skip)
      report[`${kind}-spot`] = spot
      if (!spot) break
      skip.push(spot)
      if (!(await page.evaluate(() => (window as unknown as Hooks).__bird.land()))) continue
      for (let k = 0; k < 100; k++) {
        if ((await page.evaluate(() => (window as unknown as Hooks).__bird.eagle().mode)) === 'ground') break
        await page.waitForTimeout(200)
      }
      await page.waitForTimeout(2500)
      const now = await page.evaluate(() => (window as unknown as Hooks).__bird.eagle())
      if (now.mode !== 'ground' || (underFloor && kind === 'ridge' && Number(now.aboveGround) > -0.2)) continue
      standing = now
    }
    report[`${kind}-standing`] = standing
    if (!standing) {
      console.log(`no ${kind} roof landed on`)
      continue
    }
    // Side on to the eagle, a little from above, so both feet and the roof under them show.
    const heading = (Number(standing.heading) * Math.PI) / 180
    await page.evaluate(([yaw, pitch]) => (window as unknown as Hooks).__bird.orbit(yaw!, pitch!), [heading + Math.PI / 2, kind === 'ridge' ? 0.12 : 0.5])
    await page.waitForTimeout(1800)
    const file = join(OUT, `roof-${kind}${suffix}.png`)
    await page.screenshot({ path: file })
    cut(file, join(OUT, `roof-${kind}${suffix}-feet.png`))
    await page.evaluate(() => {
      const b = (window as unknown as Hooks).__bird
      b.fly(false)
    })
  }
  const stats = await page.evaluate(() => (window as unknown as Hooks).__sceneStats?.() ?? {})
  report.gpuErrors = stats.gpuErrors ?? 'not reported'
  report.consoleErrors = errors
  await context.close()
} finally {
  await browser.close()
  stopServer(server)
}
writeFileSync(join(OUT, `roof-shots${suffix}.json`),  JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
