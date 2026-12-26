// Run with `npm run test:dry`. Only the placement cells near water are generated.
import { readFileSync } from 'node:fs'
import type { BufferAttribute } from 'three'
import { buildDogRoute, placeChamois, placeIbex } from '../../app/engine/animals/placement'
import { placeCowHerds, placeEagles } from '../../app/engine/animals/wild-placement'
import { layOutBuildings } from '../../app/engine/systems/buildings'
import { stationSpots } from '../../app/engine/buildings/layout'
import { planLife } from '../../app/engine/buildings/props'
import { PROP } from '../../app/engine/buildings/props'
import { planStreets, StreetCover } from '../../app/engine/buildings/streets'
import { CABLE_LINES, planLine } from '../../app/engine/cablecars/layout'
import { clearStationParts } from '../../app/engine/cablecars/stations'
import {
  BOULDERS, createSite, LakeIndex, MEADOW, MEADOW_HIGH, MEADOW_LOW, SHRUBS, TREES, generateCell, type LayerSpec,
} from '../../app/engine/foliage/placement'
import { SHORE_STONES, WHALEBACKS } from '../../app/engine/foliage/shore'
import { villageMask } from '../../app/engine/foliage/village'
import { placeGliders, placeHikers, placeStaff } from '../../app/engine/life/placement'
import { postPlacements, railPlacements } from '../../app/engine/roads/furniture'
import { Traffic, VEHICLES } from '../../app/engine/roads/traffic'
import { fenceSegments, planFences } from '../../app/engine/systems/track/fences'
import { loopChainages } from '../../app/engine/train/layout'
import { WORLD } from '../../app/engine/geo'
import { keepHousesDry, trimRoadParts } from '../../app/engine/buildings/keep-dry'
import { resnap } from '../../app/engine/water/rivers'
import { loadWorldData } from '../../app/engine/world-data'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const started = performance.now()
const data = await loadWorldData(fetchBytes)
const field = data.field
// The page trims the house parts under the roads and the cable car stations before building them.
const parts = data.buildings!
trimRoadParts(parts.metres('centres'), parts.metres('size'), parts.metres('height'), data.roads.trims)
if (parts.raw.flags) clearStationParts(parts.metres('centres'), parts.metres('size'), parts.metres('height'), parts.raw.flags as Uint8Array)
// And, as the page does, narrows the rivers between the houses and clears the parts still in the water.
{
  const lakes = new LakeIndex(data.lakes, data.field)
  const cleared = keepHousesDry(parts.metres('centres'), parts.metres('size'), parts.metres('height'), parts.metres('angle'), data.ribbons, (x, z) => lakes.contains(x, z, 0))
  for (const ribbon of data.ribbons) resnap(ribbon, data.field)
  console.log(`     ${cleared} house parts cleared from the water`)
}
const { layout: buildings, landmarks } = layOutBuildings(parts, field)
const stretches = planStreets(data.streets!)
const cover = new StreetCover(stretches)
const village = villageMask(parts.metres('centres'), parts.metres('size'), field.size, field.metresPerPixel)
const site = createSite(
  field, data.forest, data.glacier, data.lakes, data.line,
  (x, z) => buildings.topAt(x, z) > -Infinity || cover.covers(x, z),
  data.rivers, data.atlas, village, data.ribbons,
)
console.log(`world loaded in ${((performance.now() - started) / 1000).toFixed(1)} s`)

/** A bridge deck stands at least this far over the river under it, in metres. */
const DECK = 1

interface Segment { ax: number; az: number; bx: number; bz: number; halfA: number; halfB: number; y: number }
const RIVER_CELL = 40
const riverCells = new Map<number, Segment[]>()
const riverKey = (cx: number, cz: number) => cx * 100003 + cz
for (const ribbon of data.ribbons) {
  const position = ribbon.geometry.getAttribute('position') as BufferAttribute
  const c = ribbon.centres
  const n = ribbon.widths.length
  for (let s = 0; s < n; s++) {
    const ax = c[s * 2]!
    const az = c[s * 2 + 1]!
    const joined = s + 1 < n && ribbon.next[s] === 1
    const bx = joined ? c[s * 2 + 2]! : ax
    const bz = joined ? c[s * 2 + 3]! : az
    const halfA = ribbon.widths[s]! / 2
    const halfB = joined ? ribbon.widths[s + 1]! / 2 : halfA
    const seg = { ax, az, bx, bz, halfA, halfB, y: position.getY(s * 2) }
    const reach = Math.max(halfA, halfB) + 1
    for (let cz = Math.floor((Math.min(az, bz) - reach) / RIVER_CELL); cz <= Math.floor((Math.max(az, bz) + reach) / RIVER_CELL); cz++) {
      for (let cx = Math.floor((Math.min(ax, bx) - reach) / RIVER_CELL); cx <= Math.floor((Math.max(ax, bx) + reach) / RIVER_CELL); cx++) {
        const key = riverKey(cx, cz)
        const list = riverCells.get(key)
        if (list) list.push(seg)
        else riverCells.set(key, [seg])
      }
    }
  }
}

function outside(px: number, pz: number, s: Segment): number {
  const dx = s.bx - s.ax
  const dz = s.bz - s.az
  const l2 = dx * dx + dz * dz
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - s.ax) * dx + (pz - s.az) * dz) / l2)) : 0
  return Math.hypot(px - s.ax - t * dx, pz - s.az - t * dz) - (s.halfA + (s.halfB - s.halfA) * t)
}

function riverUnder(x: number, z: number, r: number): number {
  let surface = NaN
  const c0x = Math.floor((x - r) / RIVER_CELL)
  const c1x = Math.floor((x + r) / RIVER_CELL)
  const c0z = Math.floor((z - r) / RIVER_CELL)
  const c1z = Math.floor((z + r) / RIVER_CELL)
  for (let cz = c0z; cz <= c1z; cz++) {
    for (let cx = c0x; cx <= c1x; cx++) {
      for (const s of riverCells.get(riverKey(cx, cz)) ?? []) {
        if (outside(x, z, s) < r && !(s.y <= surface)) surface = s.y
      }
    }
  }
  return surface
}

type Wet = 'lake' | 'river' | null

function wet(x: number, z: number, r: number, y = NaN, exceptRocky = false): Wet {
  if (site.lakes.contains(x, z, r, exceptRocky)) return 'lake'
  const surface = riverUnder(x, z, r)
  if (Number.isNaN(surface)) return null
  if (!Number.isNaN(y) && y >= surface + DECK) return null
  riverNote = Number.isNaN(y) ? '' : ` ${(y - surface).toFixed(1)} m over it`
  return 'river'
}
let riverNote = ''

function rectWet(x: number, z: number, ux: number, uz: number, hw: number, hd: number): Wet {
  const nu = Math.max(1, Math.ceil((hw * 2) / 1.5))
  const nv = Math.max(1, Math.ceil((hd * 2) / 1.5))
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      const u = -hw + (2 * hw * i) / nu
      const v = -hd + (2 * hd * j) / nv
      const w = wet(x + ux * u - uz * v, z + uz * u + ux * v, 0)
      if (w) return w
    }
  }
  return null
}

/** Places listed per failing kind; `DRY_WHERE=n` lists more. */
const WHERE = Number(process.env.DRY_WHERE ?? 3)
interface Tally { count: number; lake: number; river: number; where: string[] }
const tallies = new Map<string, Tally>()
function tally(kind: string, x: number, z: number, w: Wet): void {
  let t = tallies.get(kind)
  if (!t) tallies.set(kind, (t = { count: 0, lake: 0, river: 0, where: [] }))
  t.count++
  if (!w) return
  t[w]++
  if (t.where.length < WHERE) t.where.push(`${w} at ${x.toFixed(0)},${z.toFixed(0)}${w === 'river' ? riverNote : ''}`)
}

function cellsNearWater(cell: number, reach: number): [number, number][] {
  const half = field.half
  const keys = new Set<number>()
  const columns = Math.ceil((half * 2) / cell) + 1
  const add = (x0: number, z0: number, x1: number, z1: number) => {
    for (let cz = Math.floor((z0 - reach + half) / cell); cz <= Math.floor((z1 + reach + half) / cell); cz++) {
      for (let cx = Math.floor((x0 - reach + half) / cell); cx <= Math.floor((x1 + reach + half) / cell); cx++) keys.add(cz * columns + cx)
    }
  }
  const coords = data.lakes.metres('coords')
  const offsets = data.lakes.raw.offsets as Int32Array
  for (let p = 0; p + 1 < offsets.length; p++) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
    for (let v = offsets[p]!; v < offsets[p + 1]!; v++) {
      x0 = Math.min(x0, coords[v * 2]!)
      x1 = Math.max(x1, coords[v * 2]!)
      z0 = Math.min(z0, coords[v * 2 + 1]!)
      z1 = Math.max(z1, coords[v * 2 + 1]!)
    }
    add(x0, z0, x1, z1)
  }
  for (const ribbon of data.ribbons) {
    for (let s = 0; s < ribbon.widths.length; s++) add(ribbon.centres[s * 2]!, ribbon.centres[s * 2 + 1]!, ribbon.centres[s * 2]!, ribbon.centres[s * 2 + 1]!)
  }
  return [...keys].map((k) => [k % columns, Math.floor(k / columns)])
}

function meadowBand(cx: number, cz: number): boolean {
  const size = MEADOW.cellSize
  let low = Infinity
  let high = -Infinity
  for (const u of [0, 0.5, 1]) {
    for (const v of [0, 0.5, 1]) {
      const e = field.sampleHeight(-field.half + (cx + u) * size, -field.half + (cz + v) * size) + WORLD.elevationOffset
      low = Math.min(low, e)
      high = Math.max(high, e)
    }
  }
  return high > MEADOW_LOW - 60 && low < MEADOW_HIGH + 60
}

function sweepLayer(spec: LayerSpec, name: (kind: number) => string, radius: (kind: number, scale: number) => number, exceptRocky = false): void {
  const t = performance.now()
  const cells = cellsNearWater(spec.cellSize, 30)
  for (const [cx, cz] of cells) {
    if (spec === MEADOW && !meadowBand(cx, cz)) continue
    const cell = generateCell(spec, site, cx, cz, 1)
    for (let i = 0; i < cell.count; i++) {
      const x = cell.instances[i * 4]!
      const z = cell.instances[i * 4 + 2]!
      const scale = cell.instances[i * 4 + 3]! % 4
      const kind = cell.kinds[i]!
      tally(name(kind), x, z, wet(x, z, radius(kind, scale), NaN, exceptRocky))
    }
  }
  console.log(`     ${spec.name}: ${cells.length} cells near water in ${((performance.now() - t) / 1000).toFixed(1)} s`)
}

// A trunk and its root flare; the crown may lean out over the water.
sweepLayer(TREES, () => 'tree', (_, scale) => 0.6 * scale)
sweepLayer(SHRUBS, () => 'shrub', (_, scale) => 0.5 * scale)
sweepLayer(MEADOW, (kind) => (kind === 0 ? 'grass tuft' : 'flower'), () => 0.2)
// Rocks by their centre: they may reach into the water.
sweepLayer(BOULDERS, () => 'boulder', () => 0)
sweepLayer(SHORE_STONES, () => 'shore stone', () => 0, true)
sweepLayer(WHALEBACKS, () => 'whaleback', () => 0, true)

{
  const centres = buildings.parts.centres
  const size = buildings.parts.size
  const angle = buildings.parts.angle
  for (let i = 0; i < buildings.count; i++) {
    const w = size[i * 2]!
    const d = size[i * 2 + 1]!
    if (w < 0.1 && d < 0.1) continue
    const x = centres[i * 2]!
    const z = centres[i * 2 + 1]!
    tally('house', x, z, rectWet(x, z, Math.cos(angle[i]!), Math.sin(angle[i]!), w / 2, d / 2))
  }
  for (const g of landmarks.groundBoxes()) {
    tally(g.yard ? 'landmark yard' : 'landmark', g.box.x, g.box.z, rectWet(g.box.x, g.box.z, g.box.ux, g.box.uz, g.box.hw, g.box.hd))
  }
}

{
  const plan = planLife({
    field,
    ...buildings.parts,
    styles: buildings.styles,
    walls: buildings.wallFrames(),
    build: buildings.walls.extra.aBuild!.data,
    facade: buildings.walls.extra.aFacade!.data,
    count: buildings.count,
    stretches,
    cover,
    stations: stationSpots(buildings, data.line.stations),
    forest: (x, z) => data.forest.coverage(x, z),
    water: (x, z, margin) => site.lakes.contains(x, z, margin) || site.rivers?.near(x, z, margin) === true,
  })
  const RECIPE = 12
  const NAMES = new Map(Object.entries(PROP).map(([name, value]) => [value as number, `village ${name}`]))
  for (let k = 0; k < plan.kinds.length / 2; k++) {
    const o = k * RECIPE
    const b = plan.boxes
    const name = NAMES.get(plan.kinds[k * 2]!) ?? 'village prop'
    if (b[o] === 0) {
      const a = b[o + 5]!
      tally(name, b[o + 1]!, b[o + 2]!, rectWet(b[o + 1]!, b[o + 2]!, Math.cos(a), Math.sin(a), b[o + 3]! / 2, b[o + 4]! / 2))
    } else if (b[o] === 1) {
      const [x0, z0, x1, z1] = [b[o + 1]!, b[o + 2]!, b[o + 3]!, b[o + 4]!]
      const l = Math.hypot(x1 - x0, z1 - z0) || 1
      tally(name, (x0 + x1) / 2, (z0 + z1) / 2, rectWet((x0 + x1) / 2, (z0 + z1) / 2, (x1 - x0) / l, (z1 - z0) / l, l / 2, 0.1))
    }
  }
  for (let f = 0; f < plan.flags.length; f += 5) tally('flag pole', plan.flags[f]!, plan.flags[f + 1]!, wet(plan.flags[f]!, plan.flags[f + 1]!, 0.2))
}

{
  for (const lamp of data.roads.lamps) tally('street lamp', lamp.x, lamp.z, wet(lamp.x, lamp.z, 0.2, lamp.y))
  for (const p of postPlacements(data.roads)) tally('road post', p.x, p.z, wet(p.x, p.z, 0.15, p.y))
  for (const p of railPlacements(data.roads)) tally('guard rail', p.x, p.z, wet(p.x, p.z, 0.15, p.y))
  const traffic = new Traffic(data.roads)
  const halfWidth = Math.max(...VEHICLES.map((v) => v.width)) / 2
  for (const loop of traffic.loops) {
    for (let k = 0; k < loop.n; k += 2) {
      if (loop.hidden[k]) continue
      tally('car lane', loop.x[k]!, loop.z[k]!, wet(loop.x[k]!, loop.z[k]!, halfWidth, loop.y[k]!))
    }
  }
}

{
  const klass = data.streets!.raw.klass as Uint8Array
  const classes = stretches.map((_, i) => data.streets!.header.classes[klass[i]!]!)
  const parties = placeHikers(site, stretches, classes)
  for (const party of parties) {
    const s = stretches[party.stretch]!
    for (let k = 0; k < s.along.length; k++) {
      const x = s.centre[k * 2]!
      const z = s.centre[k * 2 + 1]!
      tally('hiker path', x, z, s.bridge ? null : wet(x, z, 0.3))
    }
  }
  for (const g of placeGliders(site, data.line)) {
    tally('glider launch', g.launch.x, g.launch.z, wet(g.launch.x, g.launch.z, 3))
    tally('glider landing', g.landing.x, g.landing.z, wet(g.landing.x, g.landing.z, 3))
  }
  for (const s of placeStaff(site, data.line)) tally('station staff', s.x, s.z, wet(s.x, s.z, 0.3))
}

{
  const ibex = placeIbex(site)
  for (let i = 0; i < ibex.length; i += 3) tally('ibex', ibex[i]!, ibex[i + 1]!, wet(ibex[i]!, ibex[i + 1]!, 0.7))
  const chamois = placeChamois(site)
  for (let i = 0; i < chamois.length; i += 3) tally('chamois', chamois[i]!, chamois[i + 1]!, wet(chamois[i]!, chamois[i + 1]!, 0.6))
  const dog = buildDogRoute(site, data.line)
  for (let i = 0; i < dog.length; i += 2) tally('dog route', dog[i]!, dog[i + 1]!, wet(dog[i]!, dog[i + 1]!, 0.4))
  for (const herd of placeCowHerds(site)) {
    for (let i = 0; i < herd.cows.length; i += 3) tally('cow', herd.cows[i]!, herd.cows[i + 1]!, wet(herd.cows[i]!, herd.cows[i + 1]!, 1.2))
  }
  for (const perch of placeEagles(site, data.line).perches) tally('eagle perch', perch.x, perch.z, wet(perch.x, perch.z, 0.5))
}

{
  for (const line of CABLE_LINES) {
    const plan = planLine(line, (x, z) => field.sampleHeight(x, z))
    for (const s of plan.supports) tally(`cable car ${s.kind}`, s.x, s.z, wet(s.x, s.z, 3))
  }
  for (const run of planFences(data.line, site, loopChainages(data.line)).runs) {
    for (const s of fenceSegments(data.line, site.field, run)) {
      const l = Math.hypot(s.x1 - s.x0, s.z1 - s.z0) || 1
      tally('pasture fence', (s.x0 + s.x1) / 2, (s.z0 + s.z1) / 2, rectWet((s.x0 + s.x1) / 2, (s.z0 + s.z1) / 2, (s.x1 - s.x0) / l, (s.z1 - s.z0) / l, l / 2, 0.1))
    }
  }
}

for (const [kind, t] of [...tallies].sort((a, b) => a[0].localeCompare(b[0]))) {
  check(`${kind}: none in a lake or river`, t.lake + t.river === 0, `${t.count} checked, ${t.lake} in lakes, ${t.river} in rivers${t.where.length ? ': ' + t.where.join('; ') : ''}`)
}
check('every kind was found', tallies.size >= 25, `${tallies.size} kinds`)
console.log(`done in ${((performance.now() - started) / 1000).toFixed(1)} s`)
if (failures > 0) {
  console.log(`${failures} failure(s)`)
  process.exit(1)
}
console.log('dry: all checks passed')
