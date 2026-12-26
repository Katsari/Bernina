/**
 * GPU cost of each part of the scene on the built site, by difference, as
 * `paint-cost.ts` does for the paint: the same frozen frame drawn with one
 * part left out, each variant the median GPU time of `--samples` frames.
 * A part is either a set of the scene's top-level groups, hidden from every
 * camera so its shadow draws go too, or render settings from the URL
 * (`ao=0`, `shadows=N`, `aa=none`, `sceneOff=`). Draw calls and triangles
 * per part come from the same difference.
 *
 *   npm run build
 *   npx tsx scripts/painterly/scene-cost.ts
 *     [--size=1920x1080] [--samples=60] [--rounds=2] [--poses=noon,golden,snow]
 *     [--variants=terrain,...] [--extra=&scale=0.8] [--serve=dir] [--out=file.json]
 *     [--grab=dir --against=variant] [--names] [--draws]
 *
 * `--grab=dir` saves each pose's frame to `dir/full` and the same pose with
 * the `--against=variant` part left out to `dir/<variant>`, for
 * `look-diff.ts`; the `probe` variant swaps in every material's
 * `userData.probe`. `--names` prints the scene's top-level groups with their visible meshes
 * and shadow casters and stops; `--draws` prints each pose's draws by camera
 * and group. The scene is found through three.js's devtools hook.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Page } from 'playwright'
import { webgpuArgs } from '../lib/gl-args'
import { findFreePort, startServer, stopServer } from '../lib/serve'

interface SceneLike {
  isScene?: boolean
  name: string
  type: string
  visible: boolean
  children: SceneLike[]
  backgroundNode?: unknown
  castShadow?: boolean
  isMesh?: boolean
  traverseVisible(visit: (o: SceneLike) => void): void
}

declare const window: {
  __sceneReady?: boolean
  __sceneSettled?: boolean
  __setShot?: (search: string) => void
  __scenes?: SceneLike[]
  __scene?: SceneLike
  __hidden?: { group: SceneLike; visible: boolean }[]
  __sky?: unknown
  __THREE_DEVTOOLS__?: EventTarget
  __engine?: {
    freeze(on: boolean): void
    measure(frames: number, samples: number): Promise<{ frameMedianMs: number; frameMs: number; meanFrameMs: number; samples: number; width: number; height: number }>
    drawList(): Promise<{ camera: string; object: string; material: string; draws: number; triangles: number }[]>
  }
}

const ROOT = resolve(import.meta.dirname, '../..')
const READY_TIMEOUT_MS = 240_000
const WARM_MS = 2500
const HIDE_HUD_CSS = '.stage > :not(.stage__canvas) { display: none !important; }'

const POSES: Record<string, string> = {
  noon: 'preset=poschiavo&time=noon&weather=clear&cam=fly&shot=1&pose=46.3192,10.0655,70,46.3248,10.0585',
  golden: 'preset=morteratsch&time=golden&weather=clear&cam=fly&shot=1',
  snow: 'preset=diavolezza&time=noon&weather=snow&cam=train&shot=1',
}

/**
 * Each variant leaves out top-level groups whose names start with one of
 * `hide` (`sky` is the scene's background), and adds `search` to the URL.
 */
const VARIANTS: Record<string, { hide?: string[]; search?: string; probe?: boolean }> = {
  full: {},
  probe: { probe: true },
  terrain: { hide: ['terrain'] },
  foliage: { hide: ['foliage'] },
  buildings: { hide: ['buildings', 'landmarks', 'streets', 'props', 'near-houses'] },
  track: { hide: ['railway', 'track', 'tunnels'] },
  water: { hide: ['water', 'river-banks', 'waterfalls', 'river-mist'] },
  other: { hide: ['roads', 'trains', 'life', 'cablecars'] },
  grass: { hide: ['~grass', '~flowers'] },
  shrubs: { hide: ['~shrubs'] },
  trees: { hide: ['~tree-'] },
  impostors: { hide: ['~foliage-impostor'] },
  boulders: { hide: ['~boulder'] },
  waterfalls: { hide: ['waterfalls'] },
  weather: { hide: ['weather'] },
  sky: { hide: ['sky'] },
  shadows2: { search: '&shadows=2' },
  shadows1: { search: '&shadows=1' },
  shadows0: { search: '&shadows=0' },
  ao: { search: '&ao=0' },
  atmosphere: { search: '&sceneOff=atmosphere' },
  clouds: { search: '&sceneOff=clouds' },
  resolve: { search: '&aa=none' },
}

const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const [width, height] = (flags.get('size') ?? '1920x1080').split('x').map(Number) as [number, number]
const samples = Number(flags.get('samples') ?? 60)
const poses = (flags.get('poses') ?? Object.keys(POSES).join(',')).split(',')
const variants = (flags.get('variants') ?? Object.keys(VARIANTS).filter((v) => v !== 'full').join(',')).split(',')
const rounds = Number(flags.get('rounds') ?? 2)
const extra = flags.get('extra') ?? ''

for (const name of [...poses, ...variants]) {
  if (!(name in POSES) && !(name in VARIANTS)) throw new Error(`unknown pose or variant: ${name}`)
}

/** Runs in the page before any script: keeps every scene three.js makes. */
function install(): void {
  const hook = new EventTarget()
  const scenes: SceneLike[] = []
  hook.addEventListener('observe', (event) => {
    const o = (event as CustomEvent<SceneLike>).detail
    if (o.isScene) scenes.push(o)
  })
  window.__THREE_DEVTOOLS__ = hook
  window.__scenes = scenes
}

async function settle(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: READY_TIMEOUT_MS })
  await page.waitForFunction(() => window.__sceneSettled === true, null, { timeout: READY_TIMEOUT_MS })
}

/** Shows everything hidden before, then hides the groups `prefixes` name. */
async function hide(page: Page, prefixes: string[], probe = false): Promise<number> {
  return page.evaluate(({ names, probe }) => {
    window.__scene ??= window.__scenes!.find((s) => s.backgroundNode)!
    const scene = window.__scene
    for (const h of window.__hidden ?? []) h.group.visible = h.visible
    if (window.__sky) scene.backgroundNode = window.__sky
    window.__hidden = []
    window.__sky = undefined
    // A plain loop: a named function here would carry esbuild's `__name`, which the page lacks.
    type Swappable = SceneLike & { material?: { userData?: { probe?: { userData: { real?: unknown } }; real?: unknown } } }
    const stack: Swappable[] = [scene]
    while (stack.length > 0) {
      const o = stack.pop()!
      stack.push(...o.children)
      const m = o.material
      if (!m?.userData) continue
      if (probe && m.userData.probe) {
        m.userData.probe.userData.real = m
        o.material = m.userData.probe as typeof m
      } else if (!probe && m.userData.real) {
        o.material = m.userData.real as typeof m
      }
    }
    if (names.includes('sky')) {
      window.__sky = scene.backgroundNode
      scene.backgroundNode = null
    }
    for (const group of scene.children) {
      if (!names.some((n) => group.name === n || group.name.startsWith(`${n}-`))) continue
      window.__hidden.push({ group, visible: group.visible })
      group.visible = false
    }
    // `~name` hides meshes anywhere below the scene whose name starts with `name`.
    const meshes = names.filter((n) => n.startsWith('~')).map((n) => n.slice(1))
    if (meshes.length > 0) {
      const below: SceneLike[] = [scene]
      while (below.length > 0) {
        const o = below.pop()!
        below.push(...o.children)
        if (o.isMesh && o.visible && meshes.some((n) => o.name.startsWith(n))) {
          window.__hidden.push({ group: o, visible: true })
          o.visible = false
        }
      }
    }
    return window.__hidden.length
  }, { names: prefixes, probe })
}

function search(pose: string, variant: string): string {
  return `?${POSES[pose]}${VARIANTS[variant]!.search ?? ''}${extra}`
}

interface Row {
  pose: string
  variant: string
  round: number
  step: number
  medianMs: number
  wallMs: number
  drawCalls: number
  triangles: number
}

const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, true, flags.get('serve') ?? '.output/public')
const browser = await chromium.launch({
  args: [...webgpuArgs(), '--disable-lcd-text', '--force-color-profile=srgb', '--hide-scrollbars', '--disable-gpu-vsync', '--disable-frame-rate-limit'],
})
const rows: Row[] = []
try {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })
  await context.addInitScript(install)
  const page = await context.newPage()
  page.on('pageerror', (error) => console.error(`page error: ${String(error)}`))
  for (const pose of poses) {
    await page.goto(`${origin}/${search(pose, 'full')}`, { waitUntil: 'load', timeout: READY_TIMEOUT_MS })
    await settle(page)
    await page.addStyleTag({ content: HIDE_HUD_CSS })
    await page.evaluate(() => window.__engine!.freeze(true))
    await page.waitForTimeout(WARM_MS)
    if (flags.has('names')) {
      const groups = await page.evaluate(() => {
        const scene = window.__scenes!.find((s) => s.backgroundNode)!
        return scene.children.map((g) => {
          let meshes = 0
          let casters = 0
          g.traverseVisible((o) => {
            if (o.isMesh) meshes++
            if (o.isMesh && o.castShadow) casters++
          })
          return `${g.name || g.type} visible ${g.visible} meshes ${meshes} casters ${casters}`
        })
      })
      console.log(`${pose}:\n  ${groups.join('\n  ')}`)
      continue
    }
    const grab = flags.get('grab')
    if (grab) {
      // The usual frame into `grab/full`, and the same pose with the `--against` variant into `grab/<variant>`.
      const against = flags.get('against') ?? 'probe'
      let shown = search(pose, 'full')
      for (const variant of ['full', against]) {
        const next = search(pose, variant)
        if (next !== shown) {
          await page.evaluate((s) => window.__setShot!(s), next)
          await settle(page)
          shown = next
        }
        await hide(page, VARIANTS[variant]!.hide ?? [], VARIANTS[variant]!.probe)
        await page.waitForTimeout(WARM_MS * 2)
        mkdirSync(join(grab, variant), { recursive: true })
        await page.screenshot({ path: join(grab, variant, `${pose}.png`), type: 'png' })
      }
      continue
    }
    if (flags.has('draws')) {
      const lines = await page.evaluate(() => window.__engine!.drawList())
      const byCamera = new Map<string, number>()
      for (const l of lines) byCamera.set(l.camera, (byCamera.get(l.camera) ?? 0) + l.draws)
      console.log(`${pose} draws by camera: ${[...byCamera].map(([c, n]) => `${c} ${n}`).join(', ')}`)
      // Meshes by family (`terrain-detail-16-22` is `terrain-detail`) and camera kind, most triangles first.
      const families = new Map<string, { draws: number; triangles: number }>()
      for (const l of lines) {
        const key = `${l.camera.startsWith('Perspective') ? 'view' : l.camera.startsWith('Orthographic 4 ') ? 'quad' : 'shadow'} ${l.object.replace(/[-\d]+$/, '')}`
        const f = families.get(key) ?? { draws: 0, triangles: 0 }
        f.draws += l.draws
        f.triangles += l.triangles
        families.set(key, f)
      }
      for (const [key, f] of [...families].sort((a, b) => b[1].triangles - a[1].triangles).slice(0, 30)) console.log(`  ${String(f.triangles).padStart(8)} tris ${String(f.draws).padStart(3)} draws ${key}`)
      continue
    }
    let current = search(pose, 'full')
    for (let round = 0; round < rounds; round++) {
      const order = ['full', ...variants.flatMap((v) => [v, 'full'])]
      for (const [step, variant] of order.entries()) {
        const next = search(pose, variant)
        if (next !== current) {
          await page.evaluate((s) => window.__setShot!(s), next)
          await settle(page)
          current = next
        }
        const hidden = await hide(page, VARIANTS[variant]!.hide ?? [], VARIANTS[variant]!.probe)
        if (VARIANTS[variant]!.hide && hidden === 0) console.warn(`${pose} ${variant}: no group found`)
        await page.waitForTimeout(WARM_MS)
        const read = await page.evaluate((n) => window.__engine!.measure(n, n), samples)
        const draws = await page.evaluate(() => window.__engine!.drawList())
        const row: Row = {
          pose, variant, round, step, medianMs: read.frameMedianMs, wallMs: read.meanFrameMs,
          drawCalls: draws.reduce((a, l) => a + l.draws, 0),
          triangles: draws.reduce((a, l) => a + l.triangles, 0),
        }
        rows.push(row)
        console.log(`${pose.padEnd(7)} ${round} ${variant.padEnd(10)} median ${row.medianMs.toFixed(2)} ms, wall ${row.wallMs.toFixed(2)}, draws ${row.drawCalls}, tris ${row.triangles} (${read.width}x${read.height})`)
      }
    }
  }
} finally {
  await browser.close()
  stopServer(server)
}

function median(values: number[]): number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (sorted.length === 0) return Number.NaN
  const middle = sorted.length / 2
  return sorted.length % 2 ? sorted[Math.floor(middle)]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

type Report = Record<string, { ms: number; draws: number; tris: number }>
const report: Record<string, Report> = {}
for (const pose of poses) {
  const mine = rows.filter((r) => r.pose === pose)
  if (mine.length === 0) continue
  const around = (row: Row, key: 'medianMs' | 'drawCalls' | 'triangles'): number => {
    const sides = mine.filter((r) => r.round === row.round && r.variant === 'full' && Math.abs(r.step - row.step) === 1)
    return sides.reduce((a, r) => a + r[key], 0) / sides.length
  }
  const saving = (variant: string, key: 'medianMs' | 'drawCalls' | 'triangles'): number =>
    median(mine.filter((r) => r.variant === variant).map((r) => around(r, key) - r[key]))
  const full = mine.filter((r) => r.variant === 'full')
  report[pose] = {
    frame: { ms: median(full.map((r) => r.medianMs)), draws: median(full.map((r) => r.drawCalls)), tris: median(full.map((r) => r.triangles)) },
    ...Object.fromEntries(variants.map((v) => [v, { ms: saving(v, 'medianMs'), draws: saving(v, 'drawCalls'), tris: saving(v, 'triangles') }])),
  }
}
if (Object.keys(report).length > 0) {
  console.log('\nms, draw calls and triangles saved by leaving each part out, median over rounds:')
  for (const [pose, parts] of Object.entries(report)) {
    console.log(pose)
    for (const [part, v] of Object.entries(parts)) console.log(`  ${part.padEnd(11)} ${v.ms.toFixed(2).padStart(6)} ms ${String(Math.round(v.draws)).padStart(5)} draws ${String(Math.round(v.tris)).padStart(9)} tris`)
  }
}
const out = flags.get('out')
if (out) writeFileSync(resolve(ROOT, out), `${JSON.stringify({ width, height, samples, rounds, extra, rows, report }, null, 2)}\n`)
