/**
 * The species sheet: every code-made tree and shrub where it really grows on
 * the line, seen close up and from far, at noon, clear, High tier, 1920 by
 * 1080 on the machine's GPU. Finds each plant with the game's own placement
 * (the one with the most open ground round it near the presets' views),
 * stands the camera on its open side, and writes one PNG per plant and view
 * plus a labelled contact sheet.
 *
 *   npm run species-sheet -- [--label=species] [--built] [--only=spruce,larch] [--views=close] [--close=1.15]
 *
 * Output: `artifacts/species/<label>/`, with `sheet.png`.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { webgpuArgs } from './lib/gl-args'
import { findFreePort, startServer, stopServer } from './lib/serve'
import { loadWorldData } from '../app/engine/world-data'
import { FootprintIndex } from '../app/engine/foliage/footprints'
import { villageMask } from '../app/engine/foliage/village'
import { createSite, generateCell, SHRUBS, SPECIES, TREES, VARIANTS } from '../app/engine/foliage/placement'
import { BROADLEAF_KINDS, broadleafKind, SHRUB_KINDS, shrubKind, treeShapes, TREE_GROUPS, TREE_NEAR_GROUP } from '../app/engine/foliage/plants'
import { FLIGHT_PRESETS, flightStart } from '../app/engine/flight/presets'
import { hourToDial } from '../app/engine/weather/clock'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const flags = new Map(process.argv.slice(2).map((a) => {
  const text = a.replace(/^--/, '')
  const at = text.indexOf('=')
  return at < 0 ? [text, 'true'] as const : [text.slice(0, at), text.slice(at + 1)] as const
}))
const label = flags.get('label') ?? 'species'
const only = flags.get('only')?.split(',')
const onlyViews = flags.get('views')?.split(',')
/** Close view distance over tree height. */
const closeShare = Number(flags.get('close') ?? 1.15)
const outDir = resolve(ROOT, 'artifacts/species', label)
mkdirSync(outDir, { recursive: true })

const data = await loadWorldData(async (file) => {
  const buffer = readFileSync(`public${file}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}, { x: 0, z: 0 })
const field = data.field
const footprints = new FootprintIndex(data.buildings, field.size * field.metresPerPixel)
const village = data.buildings ? villageMask(data.buildings.metres('centres'), data.buildings.metres('size'), field.size, field.metresPerPixel) : undefined
const site = createSite(field, data.forest, data.glacier, data.lakes, data.line, (x, z) => footprints.covers(x, z), data.rivers, data.atlas, village, data.ribbons)

interface Plant { name: string; x: number; y: number; z: number; height: number; open: number; heading: number }

/** Every plant of a layer in the cells round the presets' views, with its name and height. */
function gather(layer: typeof TREES, nameOf: (kind: number) => string | null, heightOf: (kind: number) => number): Plant[] {
  const found: Plant[] = []
  const seen = new Set<string>()
  for (const preset of FLIGHT_PRESETS) {
    const start = flightStart(preset, (x, z) => field.sampleHeight(x, z))
    for (const at of [start, { x: start.lookX, z: start.lookZ }]) {
      const cx0 = Math.floor((at.x + field.half) / layer.cellSize)
      const cz0 = Math.floor((at.z + field.half) / layer.cellSize)
      for (let cz = cz0 - 3; cz <= cz0 + 3; cz++) {
        for (let cx = cx0 - 3; cx <= cx0 + 3; cx++) {
          if (seen.has(`${cx},${cz}`)) continue
          seen.add(`${cx},${cz}`)
          const cell = generateCell(layer, site, cx, cz, 1)
          for (let i = 0; i < cell.count; i++) {
            const name = nameOf(cell.kinds[i]!)
            if (!name) continue
            const packed = cell.instances[i * 4 + 3]!
            const scale = packed - Math.floor(packed / 4) * 4
            found.push({ name, x: cell.instances[i * 4]!, y: cell.instances[i * 4 + 1]!, z: cell.instances[i * 4 + 2]!, height: heightOf(cell.kinds[i]!) * scale, open: 0, heading: 0 })
          }
        }
      }
    }
  }
  return found
}

/** The plant of `name` with the most open ground round it, and the heading from its open side toward it. */
function pick(all: Plant[], name: string, reach: number): Plant | null {
  const bucket = new Map<string, Plant[]>()
  const key = (x: number, z: number) => `${Math.floor(x / 20)},${Math.floor(z / 20)}`
  for (const p of all) {
    const list = bucket.get(key(p.x, p.z)) ?? []
    list.push(p)
    bucket.set(key(p.x, p.z), list)
  }
  const near = (x: number, z: number, r: number, not: Plant) => {
    let n = 0
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const q of bucket.get(`${Math.floor(x / 20) + dx},${Math.floor(z / 20) + dz}`) ?? []) if (q !== not && Math.hypot(q.x - x, q.z - z) < r) n++
    }
    return n
  }
  let best: Plant | null = null
  for (const p of all) {
    if (p.name !== name) continue
    const d = Math.max(reach, p.height * 1.7)
    // The side from which the camera sees the plant clear: no other plant by the camera or between.
    for (let a = 0; a < 16; a++) {
      const angle = (a / 16) * Math.PI * 2
      const cx = p.x + Math.cos(angle) * d
      const cz = p.z + Math.sin(angle) * d
      let blocked = 0
      for (let t = 0.25; t <= 1; t += 0.25) blocked += near(p.x + (cx - p.x) * t, p.z + (cz - p.z) * t, 4, p)
      const ground = field.sampleHeight(cx, cz) - p.y
      const open = -blocked - Math.abs(ground) * 0.3 - near(p.x, p.z, 6, p) * 0.5
      if (!best || open > best.open) best = { ...p, open, heading: Math.atan2(-(p.x - cx), -(p.z - cz)) }
    }
  }
  return best
}

const plants: { plant: Plant; close: number; far: number }[] = []
const treeHeight = (kind: number) => {
  const species = Math.floor(kind / VARIANTS)
  return treeShapes(TREE_GROUPS[TREE_NEAR_GROUP + species]!)[(kind % VARIANTS) % treeShapes(TREE_GROUPS[TREE_NEAR_GROUP + species]!).length]!.height
}
const trees = gather(TREES, (kind) => {
  const species = Math.floor(kind / VARIANTS)
  return species === 3 ? broadleafKind(kind % VARIANTS) : SPECIES[species] ?? null
}, treeHeight)
for (const name of [...SPECIES.slice(0, 3), ...BROADLEAF_KINDS]) {
  if (only && !only.includes(name)) continue
  const plant = pick(trees, name, 12)
  if (plant) plants.push({ plant, close: Math.max(12, plant.height * closeShare), far: 450 })
  else console.log(`no ${name} found near the presets`)
}
const shrubs = gather(SHRUBS, (kind) => shrubKind(kind), (kind) => treeShapes('shrubnear')[kind % treeShapes('shrubnear').length]!.height)
for (const name of SHRUB_KINDS) {
  if (only && !only.includes(name)) continue
  const plant = pick(shrubs, name, 2.5)
  if (plant) plants.push({ plant, close: Math.max(2.5, plant.height * 2.5), far: 60 })
  else console.log(`no ${name} found near the presets`)
}

interface SheetWindow {
  __sceneReady?: boolean
  __engine: { unsettled(): string[] }
  __flyer: { teleport(x: number, y: number, z: number, heading: number, pitch?: number): void; hold(): void; state(): Record<string, number> }
  __weather: { set(weather: string): void; time(dayTime: number): void }
}

async function shoot(page: Page, file: string, plant: Plant, distance: number, above: number): Promise<void> {
  // The flyer looks along (-sin h, -cos h), so the camera stands that far back from the plant.
  const x = plant.x + Math.sin(plant.heading) * distance
  const z = plant.z + Math.cos(plant.heading) * distance
  const ground = field.sampleHeight(x, z)
  const eyeY = ground + above
  const lookY = plant.y + plant.height * 0.45
  const pitch = Math.atan2(lookY - eyeY, distance)
  await page.evaluate(([x, y, z, heading, pitch]) => {
    const w = window as unknown as SheetWindow
    w.__flyer.teleport(x!, y!, z!, heading!, pitch!)
    w.__flyer.hold()
  }, [x, eyeY, z, plant.heading, pitch])
  await page.waitForFunction(() => (window as unknown as SheetWindow).__engine.unsettled().length === 0, null, { timeout: 90_000, polling: 500 }).catch(() => console.log(`${file} NOT settled`))
  await page.waitForTimeout(1500)
  await page.screenshot({ path: file })
}

const port = await findFreePort()
const origin = `http://127.0.0.1:${port}`
const server = await startServer(port, origin, flags.has('built'))
process.once('exit', () => stopServer(server))
const browser = await chromium.launch({ args: [...webgpuArgs(), '--hide-scrollbars'] })
const tiles: string[] = []
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
  page.setDefaultTimeout(180_000)
  await page.goto(`${origin}/?tier=high&preset=lagobianco&life=0`)
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await page.waitForFunction(() => (window as unknown as SheetWindow).__sceneReady === true)
      break
    } catch (error) {
      if (!/destroyed|navigat/i.test(String(error))) throw error
      await page.waitForLoadState('load')
    }
  }
  await page.addStyleTag({ content: '.stage > :not(canvas) { visibility: hidden !important; }' })
  await page.evaluate((dial) => {
    const w = window as unknown as SheetWindow
    w.__weather.set('clear')
    w.__weather.time(dial)
  }, hourToDial(12))
  for (const { plant, close, far } of plants) {
    for (const [view, distance, above] of [['close', close, Math.max(1.2, plant.height * (plant.height > 5 ? 0.4 : 1.1))], ['far', far, far * 0.08]] as const) {
      if (onlyViews && !onlyViews.includes(view)) continue
      const file = resolve(outDir, `${plant.name}-${view}.png`)
      await shoot(page, file, plant, distance, above)
      tiles.push('-label', `${plant.name} ${view} ${distance.toFixed(0)} m`, file)
      console.log(`${plant.name} ${view}: ${plant.height.toFixed(1)} m plant at ${plant.x.toFixed(0)}, ${plant.z.toFixed(0)}, ${distance.toFixed(0)} m`)
    }
  }
} finally {
  await browser.close()
  stopServer(server)
}
const montage = spawnSync('montage', [...tiles, '-tile', '4x', '-geometry', '640x360+4+4', '-pointsize', '16', '-background', '#1c1c1c', '-fill', '#eeeeee',
  '-title', `Bernina species: ${label}`, '-depth', '8', resolve(outDir, 'sheet.png')], { stdio: 'inherit' })
if (montage.status !== 0) process.exit(1)
console.log(`sheet: ${resolve(outDir, 'sheet.png')}`)
