// Run with `npm run test:buildings`.
import { createHash } from 'node:crypto'
import { Box3, Frustum, Matrix4, MeshBasicNodeMaterial, PerspectiveCamera, Scene, Vector3, type BufferAttribute, type InstancedBufferAttribute, type Mesh, type WebGPURenderer } from 'three/webgpu'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { FOUNDATION, stationSpots } from '../../app/engine/buildings/layout'
import { planLife, type LifePlan } from '../../app/engine/buildings/props'
import { buildPropModel, PROP } from '../../app/engine/buildings/prop-models'
import { StreetCover, planStreets, type Stretch } from '../../app/engine/buildings/streets'
import { BuildingsSystem, SHADOW_REACH, layOutBuildings } from '../../app/engine/systems/buildings'
import { StreetMeshes } from '../../app/engine/systems/buildings/streets'
import { LANDMARK_HASHES } from '../../app/engine/buildings/landmark-models'
import { SURF_ATTRIBUTE } from '../../app/engine/materials/nodes/houses'
import { PLACE_ATTRIBUTE } from '../../app/engine/materials/nodes/lib/placed'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { TIERS } from '../../app/engine/render/settings'
import { EngineEvents } from '../../app/engine/systems/events'
import { GroundLayers } from '../../app/engine/systems/ground'
import { Streamer } from '../../app/engine/systems/streaming'
import type { FrameContext, SystemContext } from '../../app/engine/systems/system'
import { ROAD_FLAG } from '../../app/engine/roads/network'
import { onRibbons, resnap } from '../../app/engine/water/rivers'
import { regionAt, WALL } from '../../app/engine/buildings/styles'
import { keepTrackClear, SHED, TRACK_KEEP_OUT, TRAIN_HALF_WIDTH, type TrackShed } from '../../app/engine/buildings/track-clear'
import { fromWorld, toWorld } from '../../app/engine/geo'
import { lineTimetable, TrackFrame, chainageOfArc } from '../../app/engine/train/layout'
import { loadWorldData } from '../../app/engine/world-data'
import { placeVillageLights } from '../../app/engine/buildings/village-lights'
import { buildHouse } from '../../app/engine/buildings/house-model'
import { HouseMesh } from '../../app/engine/buildings/house-mesh'
import { SURF, wallPieces } from '../../app/engine/buildings/house-kit'
import { NEAR_REACH } from '../../app/engine/systems/buildings/near-houses'

declare global {
  // The scripts build has no DOM types; `SystemContext.canvas` only needs the name here.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface HTMLCanvasElement {}
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

/** Overlap allowed between two buildings, in metres of penetration. */
const TOLERANCE = 0.05
/** A footprint within 0.25 m of a rectangle is that rectangle (`RECT_MATCH` in `scripts/vectors.py`), plus 0.1 m quantisation. */
const OUTSIDE = 0.35

const data = await loadWorldData(fetchBytes)
/** Half-width of the open track's bed that a street may only cross, in metres. */
const TRACK_BED = 2.4
/** Longest run on the track bed that is a level crossing, not a street along the track, in metres. */
const LEVEL_CROSSING_RUN = 12
/** A stretch inside another for longer than this many of their half-widths summed, and `DUPLICATE_MIN` metres, lies on top of it. */
const DUPLICATE_WIDTHS = 3
const DUPLICATE_MIN = 10
/** Shortest stretch, and shortest with both ends or one end loose, in metres. */
const SCRAP_ANY = 6
const SCRAP_OPEN = 14
const SCRAP_DEAD_END = 7.5
const field = data.field
const packed = data.buildings
const loopFrame = new TrackFrame(data.line, lineTimetable(data.line))
const sheds = new Map<number, TrackShed>()
const clearing = keepTrackClear(packed, data.line, loopFrame, LANDMARK_HASHES, sheds)
const { layout: buildings, landmarks } = layOutBuildings(packed, field, data.buildingHeights, sheds)
const count = packed.header.count
const centres = packed.metres('centres')
const size = packed.metres('size')
const angle = packed.metres('angle')
const hashes = packed.raw.idHash as Int32Array

interface Box {
  x: number
  z: number
  ux: number
  uz: number
  hw: number
  hd: number
}

function partBox(i: number): Box {
  return { x: centres[i * 2]!, z: centres[i * 2 + 1]!, ux: Math.cos(angle[i]!), uz: Math.sin(angle[i]!), hw: size[i * 2]! / 2, hd: size[i * 2 + 1]! / 2 }
}

function placedBox(set: { place: Float32Array; size: Float32Array }, i: number): Box {
  const o = i * 4
  const a = set.place[o + 3]!
  return { x: set.place[o]!, z: set.place[o + 2]!, ux: Math.cos(a), uz: Math.sin(a), hw: set.size[o]! / 2, hd: set.size[o + 2]! / 2 }
}

function penetration(a: Box, b: Box): number {
  let least = Infinity
  for (const [ax, az] of [[a.ux, a.uz], [-a.uz, a.ux], [b.ux, b.uz], [-b.uz, b.ux]] as const) {
    const reach = (r: Box) => Math.abs(r.ux * ax + r.uz * az) * r.hw + Math.abs(-r.uz * ax + r.ux * az) * r.hd
    const gap = Math.abs((b.x - a.x) * ax + (b.z - a.z) * az)
    least = Math.min(least, reach(a) + reach(b) - gap)
  }
  return least
}

function* neighbours(boxes: Box[], owner: (i: number) => number): Generator<[number, number]> {
  const cell = 40
  const grid = new Map<string, number[]>()
  boxes.forEach((b, i) => {
    const key = `${Math.floor(b.x / cell)},${Math.floor(b.z / cell)}`
    const list = grid.get(key)
    if (list) list.push(i)
    else grid.set(key, [i])
  })
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!
    const cx = Math.floor(b.x / cell)
    const cz = Math.floor(b.z / cell)
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const j of grid.get(`${cx + dx},${cz + dz}`) ?? []) {
          if (j > i && owner(i) !== owner(j)) yield [i, j]
        }
      }
    }
  }
}

const parts = Array.from({ length: count }, (_, i) => partBox(i))
let wallWorst = 0
let wallBad = 0
let wallPair = ''
for (const [i, j] of neighbours(parts, (k) => hashes[k]!)) {
  const p = penetration(parts[i]!, parts[j]!)
  if (p > TOLERANCE) wallBad++
  if (p > wallWorst) [wallWorst, wallPair] = [p, `parts ${i} and ${j}, hashes ${hashes[i]} and ${hashes[j]}`]
}
check('no two buildings share ground', wallBad === 0, `${wallBad} pairs, worst ${wallWorst.toFixed(2)} m (${wallPair})`)

// Roofs of parts only: a church tower stands inside its own church.
const roofs = Array.from({ length: count }, (_, i) => placedBox(buildings.roofs, i))
let roofWorst = 0
let roofBad = 0
let roofPair = ''
for (const [i, j] of neighbours(roofs, (k) => hashes[k]!)) {
  const p = penetration(roofs[i]!, roofs[j]!)
  if (p > TOLERANCE) roofBad++
  if (p > roofWorst) [roofWorst, roofPair] = [p, `parts ${i} and ${j}`]
}
check('no two buildings share roof, seen from above', roofBad === 0, `${roofBad} pairs, worst ${roofWorst.toFixed(2)} m (${roofPair})`)

const trackSamples: number[] = []
{
  const p = new Vector3()
  for (let s = 0; s <= data.line.length; s += 0.5) {
    if (data.line.kindAt(chainageOfArc(data.line, s)) === 'tunnel') continue
    data.line.pointAt(s, p)
    trackSamples.push(p.x, p.z)
    if (loopFrame.lateral(s, -1) !== 0) {
      loopFrame.point(s, -1, p)
      trackSamples.push(p.x, p.z)
    }
  }
}
const sampleGrid = new Map<string, number[]>()
for (let k = 0; k < trackSamples.length; k += 2) {
  const key = `${Math.floor(trackSamples[k]! / 20)},${Math.floor(trackSamples[k + 1]! / 20)}`
  const list = sampleGrid.get(key)
  if (list) list.push(k)
  else sampleGrid.set(key, [k])
}
function trackGap(b: Box): number {
  let best = Infinity
  const r = Math.hypot(b.hw, b.hd) + TRACK_KEEP_OUT
  for (let cz = Math.floor((b.z - r) / 20); cz <= Math.floor((b.z + r) / 20); cz++) {
    for (let cx = Math.floor((b.x - r) / 20); cx <= Math.floor((b.x + r) / 20); cx++) {
      for (const k of sampleGrid.get(`${cx},${cz}`) ?? []) {
        const dx = trackSamples[k]! - b.x
        const dz = trackSamples[k + 1]! - b.z
        const u = Math.abs(dx * b.ux + dz * b.uz) - b.hw
        const v = Math.abs(-dx * b.uz + dz * b.ux) - b.hd
        best = Math.min(best, Math.hypot(Math.max(0, u), Math.max(0, v)))
      }
    }
  }
  return best
}
const where = (b: Box) => {
  const g = fromWorld(b.x, 0, b.z)
  return `${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}`
}
// Sampling every 0.5 m can miss a corner by up to 0.25 m.
const KEEP_OUT_TOLERANCE = 0.26
let wallsOnTrack = 0
let roofsOnTrack = 0
let trackWorst = Infinity
let trackWorstPart = ''
for (let i = 0; i < count; i++) {
  if (buildings.landmarkOf[i]! >= 0 || size[i * 2]! < 0.1 || sheds.has(i)) continue
  const gap = trackGap(parts[i]!)
  if (gap < TRACK_KEEP_OUT - KEEP_OUT_TOLERANCE) wallsOnTrack++
  if (gap < trackWorst) [trackWorst, trackWorstPart] = [gap, `part ${i} at ${where(parts[i]!)}`]
  if (trackGap(roofs[i]!) < TRACK_KEEP_OUT - KEEP_OUT_TOLERANCE) roofsOnTrack++
}
check(`no wall within ${TRACK_KEEP_OUT.toFixed(1)} m of a track or loop centre`, wallsOnTrack === 0, `${wallsOnTrack} parts, nearest ${trackWorst.toFixed(2)} m (${trackWorstPart})`)
check('no roof over the track keep-out', roofsOnTrack === 0, `${roofsOnTrack} roofs`)
let marksOnTrack = 0
let markWorst = ''
for (const g of landmarks.groundBoxes()) {
  const gap = trackGap(g.box)
  if (gap < TRACK_KEEP_OUT - KEEP_OUT_TOLERANCE) {
    marksOnTrack++
    markWorst = `${g.landmark} way ${g.osm} ${gap.toFixed(2)} m`
  }
}
check('no landmark footprint or yard within the keep-out', marksOnTrack === 0, markWorst)

// The line through a building: every part it runs through is a shed whose
// doorways and side walls stay clear of the train, and nowhere else does the
// track, open or in a tunnel, pass through a building's walls.
const ospizioShed = [...sheds.keys()].map((i) => hashes[i]! >>> 0)
check('the track runs through the shed south of Ospizio Bernina (OSM way 223460305)', data.line.passages.length === 1 && sheds.size >= 1 && ospizioShed.every((h) => h === 540249415), `${data.line.passages.length} passages, parts ${[...sheds.keys()].join(', ')}`)
let shedBad = ''
for (const [i, shed] of sheds) {
  const b = parts[i]!
  const o = i * 4
  const base = buildings.walls.place[o + 1]!
  const eaves = base + buildings.walls.size[o + 1]!
  if (eaves < shed.railY + SHED.eavesOverRail - 0.01) shedBad = `part ${i} eaves ${(eaves - shed.railY).toFixed(2)} m over the rail`
  // Walls along the track keep the train's sweep clear; walls across it get a doorway.
  for (const [nu, nv, half] of [[1, 0, b.hw], [-1, 0, b.hw], [0, 1, b.hd], [0, -1, b.hd]] as const) {
    const across = Math.abs(shed.du * nu + shed.dv * nv)
    const offset = half - (shed.u * nu + shed.v * nv)
    if (across < 0.3 && Math.abs(offset) < TRAIN_HALF_WIDTH + 0.5) shedBad = `part ${i} side wall ${Math.abs(offset).toFixed(2)} m from the track`
  }
  if (SHED.doorHalfWidth < TRAIN_HALF_WIDTH + 0.5 || SHED.doorHeight < 4.8) shedBad = 'doorway smaller than the train'
}
check('every shed over the line is tall enough, with doorways wider than the train and side walls clear of it', shedBad === '', shedBad)
const throughLine = new Vector3()
const partCells = new Map<string, number[]>()
for (let i = 0; i < count; i++) {
  if (size[i * 2]! < 0.1 || sheds.has(i) || buildings.landmarkOf[i]! >= 0) continue
  const key = `${Math.floor(parts[i]!.x / 50)},${Math.floor(parts[i]!.z / 50)}`
  const list = partCells.get(key)
  if (list) list.push(i)
  else partCells.set(key, [i])
}
let cut = 0
let cutAt = ''
for (let s = 0; s < data.line.chainageLength; s += 1) {
  data.line.pointAtChainage(s, throughLine)
  const tunnel = data.line.kindAt(s) === 'tunnel'
  const near: number[] = []
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) near.push(...(partCells.get(`${Math.floor(throughLine.x / 50) + cx},${Math.floor(throughLine.z / 50) + cz}`) ?? []))
  for (const i of near) {
    const b = parts[i]!
    const dx = throughLine.x - b.x
    const dz = throughLine.z - b.z
    if (Math.abs(dx * b.ux + dz * b.uz) > b.hw || Math.abs(-dx * b.uz + dz * b.ux) > b.hd) continue
    // Over a tunnel the building must stand clear above the tube's crown.
    const base = buildings.walls.place[i * 4 + 1]!
    if (tunnel && base > throughLine.y + 6.5) continue
    cut++
    cutAt = `part ${i} at chainage ${s.toFixed(0)} ${tunnel ? 'tunnel' : 'open'}`
  }
}
check('the track passes through no building except a shed over it, open or in a tunnel', cut === 0, `${cut} metres${cutAt ? `, last ${cutAt}` : ''}`)
console.log(`     track keep-out: ${clearing.trimmed.length} parts cut back, ${clearing.removed.length} removed`)
for (const i of clearing.removed) console.log(`       removed part ${i} (way hash ${hashes[i]}) at ${where(partBox(i))}`)

const cacheDir = '.cache/overpass'
const cacheFiles = existsSync(cacheDir) ? readdirSync(cacheDir).filter((f) => /^buildings.*\.json$/.test(f)) : []
const insideRing = (ring: number[][], x: number, z: number) => {
  let hit = false
  for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
    const [xa, za] = ring[a]!
    const [xb, zb] = ring[b]!
    if (za! > z !== zb! > z && x < ((xb! - xa!) * (z - za!)) / (zb! - za!) + xa!) hit = !hit
  }
  return hit
}
const ringEdgeDistance = (ring: number[][], x: number, z: number) => {
  let best = Infinity
  for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
    const [xa, za] = ring[a]!
    const [xb, zb] = ring[b]!
    const dx = xb! - xa!
    const dz = zb! - za!
    const t = Math.max(0, Math.min(1, ((x - xa!) * dx + (z - za!) * dz) / (dx * dx + dz * dz || 1)))
    best = Math.min(best, Math.hypot(x - xa! - t * dx, z - za! - t * dz))
  }
  return best
}
const rings = new Map<number, number[][]>()
if (cacheFiles.length === 0) {
  console.log('skip parts inside their footprints: no Overpass cache in .cache/overpass')
} else {
  for (const file of cacheFiles) {
    const raw = JSON.parse(readFileSync(`${cacheDir}/${file}`, 'utf8')) as { elements: { type: string; id: number; tags?: Record<string, string>; geometry?: { lat: number; lon: number }[] }[] }
    for (const e of raw.elements) {
      if (e.type !== 'way' || !e.geometry || !e.tags?.building) continue
      const hash = parseInt(createHash('sha1').update(String(e.id)).digest('hex').slice(0, 8), 16) & 0x7fffffff
      if (rings.has(hash)) continue
      rings.set(hash, e.geometry.map((g) => {
        const w = toWorld(g.lat, g.lon, 0)
        return [w.x, w.z]
      }))
    }
  }
  let unmatched = 0
  let outside = 0
  let worst = 0
  let worstPart = ''
  for (let i = 0; i < count; i++) {
    const ring = rings.get(hashes[i]! >>> 0)
    if (!ring) {
      unmatched++
      continue
    }
    const b = parts[i]!
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      const x = b.x + b.ux * su * b.hw - b.uz * sv * b.hd
      const z = b.z + b.uz * su * b.hw + b.ux * sv * b.hd
      if (insideRing(ring, x, z)) continue
      const d = ringEdgeDistance(ring, x, z)
      if (d > worst) [worst, worstPart] = [d, `part ${i}, hash ${hashes[i]}`]
      if (d > OUTSIDE) outside++
    }
  }
  check('every part matched to an OSM footprint', unmatched === 0, `${unmatched} unmatched`)
  check('every part inside its footprint', outside === 0, `${outside} corners outside by more than ${OUTSIDE} m, worst ${worst.toFixed(2)} m (${worstPart})`)
}

const walls = buildings.walls
const underLandmark = (i: number) => buildings.landmarkOf[i]! >= 0
let buried = 0
let buriedWorst = Infinity
let footingWorst = 0
for (let i = 0; i < count; i++) {
  if (underLandmark(i) || size[i * 2]! < 0.1) continue
  const b = parts[i]!
  const base = walls.place[i * 4 + 1]!
  const eaves = base + walls.size[i * 4 + 1]!
  let high = -Infinity
  let low = Infinity
  for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    const g = field.sampleHeight(b.x + b.ux * su * b.hw - b.uz * sv * b.hd, b.z + b.uz * su * b.hw + b.ux * sv * b.hd)
    high = Math.max(high, g)
    low = Math.min(low, g)
  }
  const exposed = eaves - high
  if (exposed < 2) buried++
  buriedWorst = Math.min(buriedWorst, exposed)
  footingWorst = Math.max(footingWorst, low - base)
}
check('no house buried in its slope: eaves 2 m or more over the uphill corner', buried === 0, `${buried} parts, least ${buriedWorst.toFixed(1)} m`)
check('every wall reaches below its lowest corner', footingWorst <= FOUNDATION + 1e-3 && footingWorst > 0, `${footingWorst.toFixed(2)} m`)

const ENGADIN = new Set<number>([WALL.engadin])
const SOUTH = new Set<number>([WALL.southPlaster, WALL.southStone])
const towns: [string, number, number, 'engadin' | 'south', number][] = [
  ['Pontresina', 46.4955, 9.9036, 'engadin', 400],
  ['St. Moritz', 46.4983, 9.8393, 'engadin', 400],
  ['Poschiavo', 46.3246, 10.0582, 'south', 400],
  ['Brusio', 46.2592, 10.1251, 'south', 300],
  ['Cadera', 46.3446, 10.0483, 'south', 250],
]
for (const [name, lat, lon, region, radius] of towns) {
  const at = toWorld(lat, lon, 0)
  check(`${name} is in the ${region} region`, regionAt(at.x, at.z) === region)
  let own = 0
  let other = 0
  for (let i = 0; i < count; i++) {
    if (Math.hypot(centres[i * 2]! - at.x, centres[i * 2 + 1]! - at.z) > radius) continue
    const wall = buildings.styles[i]!.wall
    if ((region === 'engadin' ? ENGADIN : SOUTH).has(wall)) own++
    if ((region === 'engadin' ? SOUTH : ENGADIN).has(wall)) other++
  }
  check(`${name}: houses in the ${region} style`, own > 0 && other === 0, `${own} ${region}, ${other} of the other region`)
}
const southStyles = new Set(buildings.styles.map((s) => s.wall))
check('every wall style in use', Object.values(WALL).every((w) => southStyles.has(w)), [...southStyles].sort().join(' '))

const stretches = planStreets(data.streets)
const cover = new StreetCover(stretches)
check('streets loaded', stretches.length > 1000, `${stretches.length} stretches`)

function quadPenetration(q: number[][], b: Box): number {
  const axes: [number, number][] = [[b.ux, b.uz], [-b.uz, b.ux]]
  for (let k = 0; k < 4; k++) {
    const [x0, z0] = q[k]!
    const [x1, z1] = q[(k + 1) % 4]!
    const l = Math.hypot(x1! - x0!, z1! - z0!)
    if (l > 1e-6) axes.push([-(z1! - z0!) / l, (x1! - x0!) / l])
  }
  let least = Infinity
  for (const [ax, az] of axes) {
    let qmin = Infinity
    let qmax = -Infinity
    for (const [x, z] of q) {
      const p = x! * ax + z! * az
      qmin = Math.min(qmin, p)
      qmax = Math.max(qmax, p)
    }
    const c = b.x * ax + b.z * az
    const r = Math.abs(b.ux * ax + b.uz * az) * b.hw + Math.abs(-b.uz * ax + b.ux * az) * b.hd
    least = Math.min(least, Math.min(qmax - (c - r), c + r - qmin))
  }
  return least
}

const partCell = 30
const partGrid = new Map<string, number[]>()
parts.forEach((b, i) => {
  const r = Math.hypot(b.hw, b.hd)
  for (let cz = Math.floor((b.z - r) / partCell); cz <= Math.floor((b.z + r) / partCell); cz++) {
    for (let cx = Math.floor((b.x - r) / partCell); cx <= Math.floor((b.x + r) / partCell); cx++) {
      const key = `${cx},${cz}`
      const list = partGrid.get(key)
      if (list) list.push(i)
      else partGrid.set(key, [i])
    }
  }
})

let onHouse = 0
let onHouseWorst = 0
let onHouseAt = ''
for (const s of stretches) {
  for (let k = 0; k + 1 < s.half.length; k++) {
    const q = [
      [s.left[k * 2]!, s.left[k * 2 + 1]!],
      [s.left[k * 2 + 2]!, s.left[k * 2 + 3]!],
      [s.right[k * 2 + 2]!, s.right[k * 2 + 3]!],
      [s.right[k * 2]!, s.right[k * 2 + 1]!],
    ]
    const near = new Set<number>()
    for (const [x, z] of q) for (const i of partGrid.get(`${Math.floor(x! / partCell)},${Math.floor(z! / partCell)}`) ?? []) near.add(i)
    for (const i of near) {
      const p = quadPenetration(q, parts[i]!)
      if (p > TOLERANCE) onHouse++
      if (p > onHouseWorst) [onHouseWorst, onHouseAt] = [p, `part ${i} near ${q[0]!.map((v) => v!.toFixed(0)).join(', ')}`]
    }
  }
}
check('no house footprint on a street', onHouse === 0, `${onHouse} ribbon quads, worst ${onHouseWorst.toFixed(2)} m (${onHouseAt})`)

const villages: [string, number, number, number][] = [
  ['Pontresina', 46.4955, 9.9036, 350],
  ['Poschiavo', 46.3246, 10.0582, 350],
  ['Brusio', 46.2592, 10.1251, 250],
  ['Cadera', 46.3446, 10.0483, 200],
  ['Le Prese', 46.2955, 10.0795, 250],
]

function cellsOf(s: Stretch): Set<string> {
  const cells = new Set<string>()
  for (let k = 0; k < s.half.length; k++) {
    for (const e of [s.left, s.centre, s.right]) cells.add(`${Math.floor(e[k * 2]! / 2)},${Math.floor(e[k * 2 + 1]! / 2)}`)
  }
  return cells
}

// The main roads through the villages are road bodies of their own (`roads/`), part of the same network.
const roadStretches = data.roads.pieces.map((p) => {
  const centre = new Float32Array(p.n * 2)
  const left = new Float32Array(p.n * 2)
  const right = new Float32Array(p.n * 2)
  for (let i = 0; i < p.n; i++) {
    centre.set([p.x[i]!, p.z[i]!], i * 2)
    left.set([p.x[i]! + p.tz[i]! * p.half[i]!, p.z[i]! - p.tx[i]! * p.half[i]!], i * 2)
    right.set([p.x[i]! - p.tz[i]! * p.half[i]!, p.z[i]! + p.tx[i]! * p.half[i]!], i * 2)
  }
  return { centre, left, right, half: p.half } as unknown as Stretch
})

/** A house counts as reached when the village's main street network passes this close to its walls, in metres. */
const REACHED = 25
for (const [name, lat, lon, radius] of villages) {
  const at = toWorld(lat, lon, 0)
  const inside = (x: number, z: number) => Math.hypot(x - at.x, z - at.z) < radius
  // Streets out to 300 m past the village count, since two lanes of a hamlet often meet only outside it.
  const local = [...stretches, ...roadStretches].filter((s) => {
    for (let k = 0; k < s.half.length; k++) if (Math.hypot(s.centre[k * 2]! - at.x, s.centre[k * 2 + 1]! - at.z) < radius + 300) return true
    return false
  })
  const parent = local.map((_, k) => k)
  const find = (k: number): number => (parent[k] === k ? k : (parent[k] = find(parent[k]!)))
  const owner = new Map<string, number>()
  local.forEach((s, k) => {
    for (const c of cellsOf(s)) {
      const o = owner.get(c)
      if (o === undefined) owner.set(c, k)
      else parent[find(k)] = find(o)
    }
  })
  const sizes = new Map<number, number>()
  local.forEach((_, k) => sizes.set(find(k), (sizes.get(find(k)) ?? 0) + 1))
  const main = [...sizes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1
  let houses = 0
  let reached = 0
  for (let i = 0; i < count; i++) {
    const b = parts[i]!
    if (!inside(b.x, b.z)) continue
    houses++
    const r = Math.hypot(b.hw, b.hd) + REACHED
    let hit = false
    for (let k = 0; k < local.length && !hit; k++) {
      if (find(k) !== main) continue
      const s = local[k]!
      for (let v = 0; v < s.half.length; v++) {
        if (Math.hypot(s.centre[v * 2]! - b.x, s.centre[v * 2 + 1]! - b.z) < r) {
          hit = true
          break
        }
      }
    }
    if (hit) reached++
  }
  const share = houses ? reached / houses : 0
  check(
    `${name}: one street network reaches its houses`,
    // A scattered hamlet may have a farm track OSM does not join to the rest.
    share >= (houses > 50 ? 0.9 : 0.75),
    `${reached} of ${houses} parts (${(share * 100).toFixed(0)} %), ${local.length} stretches in ${sizes.size} networks`,
  )
}

const streets = new StreetMeshes(stretches, cover, field, new MeshBasicNodeMaterial())
const poschiavo = toWorld(46.3246, 10.0582, 0)
streets.update(poschiavo.x, poschiavo.z)
const inReach = streets.meshes.filter((m) => m.visible).length
check('streets near Poschiavo are at most twelve draw calls all round', inReach >= 1 && inReach <= 12, `${inReach} of ${streets.meshes.length} built`)
let underGround = 0
let raised = 0
let streetVertices = 0
let facingDown = 0
for (const m of streets.meshes) {
  const p = m.geometry.getAttribute('position').array as Float32Array
  const n = m.geometry.getAttribute('normal').array as Float32Array
  for (let v = 1; v < n.length; v += 3) if (n[v]! < 0.2) facingDown++
  streetVertices += p.length / 3
  for (let v = 0; v < p.length; v += 3) {
    const g = field.sampleHeight(p[v]!, p[v + 2]!)
    if (p[v + 1]! < g) underGround++
    if (p[v + 1]! - g > 0.5) raised++
  }
}
check('street ribbons face up, so they are not culled from above', facingDown === 0, `${facingDown} vertices`)
check('street ribbons lie on the ground',underGround === 0, `${underGround} of ${streetVertices} vertices under it, ${raised} over 0.5 m up on bridge decks`)

{
  for (const ribbon of data.ribbons) resnap(ribbon, field)
  const roadCells = new Map<number, number[]>()
  const cellOf = (x: number, z: number) => Math.floor(x / 40) * 100003 + Math.floor(z / 40)
  data.roads.pieces.forEach((piece, p) => {
    for (let k = 0; k + 1 < piece.n; k++) {
      if (piece.flags[k]! & (ROAD_FLAG.bridge | ROAD_FLAG.tunnel)) continue
      const key = cellOf((piece.x[k]! + piece.x[k + 1]!) / 2, (piece.z[k]! + piece.z[k + 1]!) / 2)
      const list = roadCells.get(key)
      if (list) list.push(p, k)
      else roadCells.set(key, [p, k])
    }
  })
  const pastRoad = (x: number, z: number): number => {
    let best = Infinity
    const cx = Math.floor(x / 40)
    const cz = Math.floor(z / 40)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = roadCells.get((cx + dx) * 100003 + cz + dz)
        for (let e = 0; list && e < list.length; e += 2) {
          const piece = data.roads.pieces[list[e]!]!
          const k = list[e + 1]!
          const ax = piece.x[k]!
          const az = piece.z[k]!
          const sx = piece.x[k + 1]! - ax
          const sz = piece.z[k + 1]! - az
          const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / (sx * sx + sz * sz || 1)))
          const d = Math.hypot(x - ax - t * sx, z - az - t * sz) - (piece.half[k]! + piece.shoulder[k]!)
          if (d < best) best = d
        }
      }
    }
    return best
  }
  const trackCells = new Map<number, number[]>()
  const P = data.line.points
  for (let k = 0; k + 1 < data.line.chainages.length; k++) {
    if (data.line.kinds[k] !== 0 || data.line.kinds[k + 1] !== 0) continue
    const key = cellOf(P[k * 3]!, P[k * 3 + 2]!)
    const list = trackCells.get(key)
    if (list) list.push(k)
    else trackCells.set(key, [k])
  }
  const onTrack = (x: number, z: number): boolean => {
    const cx = Math.floor(x / 40)
    const cz = Math.floor(z / 40)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const k of trackCells.get((cx + dx) * 100003 + cz + dz) ?? []) {
          const ax = P[k * 3]!
          const az = P[k * 3 + 2]!
          const sx = P[k * 3 + 3]! - ax
          const sz = P[k * 3 + 5]! - az
          const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / (sx * sx + sz * sz || 1)))
          if (Math.hypot(x - ax - t * sx, z - az - t * sz) < TRACK_BED) return true
        }
      }
    }
    return false
  }
  const stretchCells = new Map<number, number[]>()
  stretches.forEach((st, i) => {
    const seen = new Set<number>()
    for (let k = 0; k < st.half.length; k++) {
      const key = cellOf(st.centre[k * 2]!, st.centre[k * 2 + 1]!)
      if (seen.has(key)) continue
      seen.add(key)
      const list = stretchCells.get(key)
      if (list) list.push(i)
      else stretchCells.set(key, [i])
    }
  })
  const pastStretch = (i: number, x: number, z: number): number => {
    const st = stretches[i]!
    let best = Infinity
    for (let k = 0; k + 1 < st.half.length; k++) {
      const ax = st.centre[k * 2]!
      const az = st.centre[k * 2 + 1]!
      const sx = st.centre[k * 2 + 2]! - ax
      const sz = st.centre[k * 2 + 3]! - az
      const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / (sx * sx + sz * sz || 1)))
      const d = Math.hypot(x - ax - t * sx, z - az - t * sz) - (st.half[k]! + (st.half[k + 1]! - st.half[k]!) * t)
      if (d < best) best = d
    }
    return best
  }
  const nearStretches = (x: number, z: number): Set<number> => {
    const out = new Set<number>()
    const cx = Math.floor(x / 40)
    const cz = Math.floor(z / 40)
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const i of stretchCells.get((cx + dx) * 100003 + cz + dz) ?? []) out.add(i)
    return out
  }

  let onRoad = 0
  let onRoadAt = ''
  let onWater = 0
  let onWaterAt = ''
  let alongTrack = 0
  let alongTrackAt = ''
  let duplicate = 0
  let duplicateAt = ''
  let badJoin = 0
  let badJoinAt = ''
  let scraps = 0
  let scrapAt = ''
  let samples = 0
  stretches.forEach((st, i) => {
    const n = st.half.length
    const length = st.along[n - 1]!
    let trackRun = 0
    const inside = new Map<number, number>()
    for (let k = 0; k + 1 < n; k++) {
      const seg = st.along[k + 1]! - st.along[k]!
      const steps = Math.max(1, Math.ceil(seg))
      for (let a = 0; a < steps; a++) {
        const t = a / steps
        const x = st.centre[k * 2]! + (st.centre[k * 2 + 2]! - st.centre[k * 2]!) * t
        const z = st.centre[k * 2 + 1]! + (st.centre[k * 2 + 3]! - st.centre[k * 2 + 1]!) * t
        const step = seg / steps
        samples++
        if (st.bridge) continue
        // The verge is drawn from the same numbers; 0.3 m for the pipeline's rounding.
        if (pastRoad(x, z) < -0.3) {
          onRoad++
          onRoadAt ||= `${x.toFixed(0)},${z.toFixed(0)}`
        }
        if (!st.ford && onRibbons(data.ribbons, x, z)) {
          onWater++
          onWaterAt ||= `${x.toFixed(0)},${z.toFixed(0)}`
        }
        if (onTrack(x, z)) {
          trackRun += step
          if (trackRun > LEVEL_CROSSING_RUN) {
            alongTrack++
            alongTrackAt ||= `${x.toFixed(0)},${z.toFixed(0)}`
            trackRun = -Infinity
          }
        } else if (trackRun > 0) trackRun = 0
        for (const j of nearStretches(x, z)) {
          if (j === i || stretches[j]!.bridge || j < i) continue
          if (pastStretch(j, x, z) < -0.2) inside.set(j, (inside.get(j) ?? 0) + step)
        }
      }
    }
    for (const [j, metres] of inside) {
      const limit = Math.max(DUPLICATE_MIN, DUPLICATE_WIDTHS * (Math.max(...st.half) + Math.max(...stretches[j]!.half)))
      if (metres > limit) {
        duplicate++
        duplicateAt ||= `${st.centre[0]!.toFixed(0)},${st.centre[1]!.toFixed(0)} inside ${j}`
        break
      }
    }
    for (const [joined, k] of [[st.joinedStart, 0], [st.joinedEnd, n - 1]] as const) {
      if (!joined) continue
      const d = pastRoad(st.centre[k * 2]!, st.centre[k * 2 + 1]!)
      if (d < -0.3 || d > 1.5) {
        badJoin++
        badJoinAt ||= `${st.centre[k * 2]!.toFixed(0)},${st.centre[k * 2 + 1]!.toFixed(0)} ${d.toFixed(2)} m`
      }
    }
    const loose = (st.openStart ? 1 : 0) + (st.openEnd ? 1 : 0)
    if ((loose === 2 && length < SCRAP_OPEN) || (loose === 1 && length < SCRAP_DEAD_END) || length < SCRAP_ANY) {
      scraps++
      scrapAt ||= `${st.centre[0]!.toFixed(0)},${st.centre[1]!.toFixed(0)} ${length.toFixed(1)} m`
    }
  })
  check('streets stay off the main roads except where they join them', onRoad === 0, `${onRoad} of ${samples} metres on a road${onRoadAt ? ` (first ${onRoadAt})` : ''}`)
  check('streets stay out of rivers and streams except on bridges and fords', onWater === 0, `${onWater} metres in the water${onWaterAt ? ` (first ${onWaterAt})` : ''}`)
  check('streets cross the open track only at level crossings', alongTrack === 0, `${alongTrack} runs of over ${LEVEL_CROSSING_RUN} m on the track bed${alongTrackAt ? ` (first ${alongTrackAt})` : ''}`)
  check('no street runs on top of another', duplicate === 0, `${duplicate} stretches${duplicateAt ? ` (first ${duplicateAt})` : ''}`)
  check('every joined street end lies on a main road\'s verge', badJoin === 0, `${badJoin} of ${stretches.filter((st) => st.joinedStart || st.joinedEnd).length} joined stretches off it${badJoinAt ? ` (first ${badJoinAt})` : ''}`)
  check('no scrap of street is left in open ground', scraps === 0, `${scraps} stretches${scrapAt ? ` (first ${scrapAt})` : ''}`)
}

const plan: LifePlan = planLife({
  field,
  ...buildings.parts,
  styles: buildings.styles,
  walls: buildings.wallFrames(),
  build: buildings.walls.extra.aBuild!.data,
  facade: buildings.walls.extra.aFacade!.data,
  count,
  stretches,
  cover,
  stations: stationSpots(buildings, data.line.stations),
  forest: (x, z) => data.forest.coverage(x, z),
})
console.log(`signs of life: ${JSON.stringify(plan.counts)}`)

/** Floats per recipe in `LifePlan.boxes`, and where a box stands; null for window boxes, which hang on walls. */
const RECIPE = 12
function propAt(k: number): [number, number] | null {
  const o = k * RECIPE
  const mode = plan.boxes[o]!
  if (mode === 0) return [plan.boxes[o + 1]!, plan.boxes[o + 2]!]
  if (mode === 1) return [(plan.boxes[o + 1]! + plan.boxes[o + 3]!) / 2, (plan.boxes[o + 2]! + plan.boxes[o + 4]!) / 2]
  return null
}
function inPart(x: number, z: number): boolean {
  for (const i of partGrid.get(`${Math.floor(x / partCell)},${Math.floor(z / partCell)}`) ?? []) {
    const b = parts[i]!
    const dx = x - b.x
    const dz = z - b.z
    if (Math.abs(dx * b.ux + dz * b.uz) < b.hw - 0.05 && Math.abs(-dx * b.uz + dz * b.ux) < b.hd - 0.05) return true
  }
  return false
}
const boxCount = plan.kinds.length / 2
let propsInHouse = 0
let propsOnStreet = 0
const inHouseKinds: Record<number, number> = {}
const onStreetKinds: Record<number, number> = {}
for (let k = 0; k < boxCount; k++) {
  const p = propAt(k)
  if (!p) continue
  const kind = plan.kinds[k * 2]!
  if (inPart(p[0], p[1])) {
    propsInHouse++
    inHouseKinds[kind] = (inHouseKinds[kind] ?? 0) + 1
  }
  if (cover.covers(p[0], p[1])) {
    propsOnStreet++
    onStreetKinds[kind] = (onStreetKinds[kind] ?? 0) + 1
  }
}
check('no prop inside a house', propsInHouse === 0, `${propsInHouse} of ${boxCount}, by kind ${JSON.stringify(inHouseKinds)}`)
check('props off the streets', propsOnStreet <= boxCount * 0.005, `${propsOnStreet} of ${boxCount} on a street cell, by kind ${JSON.stringify(onStreetKinds)}`)
check('fences along the pasture tracks', plan.counts.fencePosts > 2000, `${plan.counts.fencePosts} posts`)
check('benches at stations and viewpoints', plan.counts.benches > 40, `${plan.counts.benches}`)
check(
  'village streets get lamps, fountains, hiking signposts and walls',
  plan.counts.lamps > 1000 && plan.counts.fountains >= 20 && plan.counts.fountains <= 600 && plan.counts.signposts > 50 && plan.counts.wallSegments > 1000,
  `${plan.counts.lamps} lamps, ${plan.counts.fountains} fountains, ${plan.counts.signposts} signposts, ${plan.counts.wallSegments} wall segments`,
)
{
  let worst = ''
  for (const [name, id] of Object.entries(PROP)) {
    const d = buildPropModel(id).finish()
    const tris = d.indices.length / 3
    const finite = d.positions.every(Number.isFinite)
    if (!finite || tris === 0 || tris > 400) worst += `${name} ${tris}${finite ? '' : ' not finite'}; `
  }
  check('every prop model is built, finite, at most 400 triangles', worst === '', worst || `${Object.keys(PROP).length} models`)
}

const flowerAt: [number, number][] = []
const woodAt: [number, number][] = []
for (let k = 0; k < boxCount; k++) {
  const kind = plan.kinds[k * 2]!
  if (kind === 1) {
    const i = plan.boxes[k * RECIPE + 1]!
    flowerAt.push([centres[i * 2]!, centres[i * 2 + 1]!])
  }
  if (kind === 2) woodAt.push([plan.boxes[k * RECIPE + 1]!, plan.boxes[k * RECIPE + 2]!])
}
for (const [name, lat, lon, radius] of villages) {
  const at = toWorld(lat, lon, 0)
  const near = (list: [number, number][]) => list.filter(([x, z]) => Math.hypot(x - at.x, z - at.z) < radius).length
  let flags = 0
  for (let k = 0; k < plan.flags.length / 5; k++) if (Math.hypot(plan.flags[k * 5]! - at.x, plan.flags[k * 5 + 1]! - at.z) < radius) flags++
  let houses = 0
  for (let i = 0; i < count; i++) if (Math.hypot(centres[i * 2]! - at.x, centres[i * 2 + 1]! - at.z) < radius) houses++
  const flowers = near(flowerAt)
  const wood = near(woodAt)
  check(
    `${name}: window boxes, wood stacks and flags in plausible numbers`,
    flowers >= houses * 0.1 && flowers <= houses * 3 && wood >= 2 && wood <= houses && flags <= Math.max(3, houses * 0.1),
    `${houses} parts, ${flowers} window boxes, ${wood} wood stacks, ${flags} flags`,
  )
}

const ground = landmarks.groundBoxes()
const LANDMARK_NAMES = [
  'Ospizio Bernina',
  'Alp Grüm',
  'San Vittore, Poschiavo',
  'Hotel Albrici, Poschiavo',
  'Madonna di Tirano',
  'St. Moritz station',
  'Pontresina station',
  'Tirano RhB station',
  'Morteratsch station',
]
for (const name of LANDMARK_NAMES) {
  const own = new Set(ground.filter((g) => g.landmark === name && !g.yard).map((g) => g.hash))
  const under: number[] = []
  for (let i = 0; i < count; i++) if (own.has(hashes[i]! >>> 0)) under.push(i)
  const everyWayFound = [...own].every((h) => under.some((i) => hashes[i]! >>> 0 === h))
  const hidden = under.every((i) => walls.size[i * 4] === 0 && buildings.roofs.size[i * 4] === 0 && underLandmark(i))
  check(`${name}: built on its OSM footprints, generated parts hidden`, own.size > 0 && everyWayFound && hidden, `${own.size} ways, ${under.length} parts`)
}
check('every landmark part is one of the named landmarks', ground.every((g) => LANDMARK_NAMES.includes(g.landmark)), `${landmarks.count} landmarks`)

const boxCorners = (b: Box) =>
  ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([su, sv]) => [b.x + b.ux * su * b.hw - b.uz * sv * b.hd, b.z + b.uz * su * b.hw + b.ux * sv * b.hd] as const)
if (rings.size > 0) {
  let worst = 0
  let worstAt = ''
  for (const g of ground) {
    if (g.yard) continue
    const ring = rings.get(g.hash)
    if (!ring) {
      worst = Infinity
      worstAt = `${g.landmark}: way ${g.osm} not in the cache`
      continue
    }
    for (const [x, z] of boxCorners(g.box)) {
      const d = insideRing(ring, x, z) ? 0 : ringEdgeDistance(ring, x, z)
      if (d > worst) [worst, worstAt] = [d, `${g.landmark}, way ${g.osm}`]
    }
  }
  check('every landmark stands inside its OSM footprint', worst <= OUTSIDE, `worst ${worst.toFixed(2)} m outside (${worstAt})`)
}

{
  let bad = 0
  let worst = 0
  let worstAt = ''
  for (const g of ground) {
    const reach = Math.hypot(g.box.hw, g.box.hd) + 60
    for (let i = 0; i < count; i++) {
      if (underLandmark(i)) continue
      if (Math.abs(centres[i * 2]! - g.box.x) > reach || Math.abs(centres[i * 2 + 1]! - g.box.z) > reach) continue
      const p = penetration(g.box, parts[i]!)
      if (p > TOLERANCE) bad++
      if (p > worst) [worst, worstAt] = [p, `${g.landmark}${g.yard ? ' yard' : ''} and part ${i}`]
    }
    for (const h of ground) {
      if (h.landmark === g.landmark) continue
      const p = penetration(g.box, h.box)
      if (p > TOLERANCE) bad++
      if (p > worst) [worst, worstAt] = [p, `${g.landmark} and ${h.landmark}`]
    }
  }
  check('no landmark overlaps another building', bad === 0, `${bad} overlaps, worst ${worst.toFixed(2)} m (${worstAt})`)
}

{
  let onStreet = 0
  let worstAt = ''
  for (const g of ground) {
    if (!g.yard) continue
    for (const s of stretches) {
      for (let k = 0; k + 1 < s.half.length; k++) {
        const x = s.left[k * 2]!
        const z = s.left[k * 2 + 1]!
        if (Math.abs(x - g.box.x) > 80 || Math.abs(z - g.box.z) > 80) continue
        const q = [[x, z], [s.left[k * 2 + 2]!, s.left[k * 2 + 3]!], [s.right[k * 2 + 2]!, s.right[k * 2 + 3]!], [s.right[k * 2]!, s.right[k * 2 + 1]!]]
        if (quadPenetration(q, g.box) > TOLERANCE) {
          onStreet++
          worstAt = g.landmark
        }
      }
    }
  }
  check('no landmark terrace or yard on a street', onStreet === 0, `${onStreet} ribbon quads (${worstAt})`)
}

{
  let low = 0
  let lowAt = ''
  const floors = landmarks.floors()
  ground.forEach((g) => {
    if (g.yard) return
    const top = buildings.topAt(g.box.x, g.box.z)
    const landmark = LANDMARK_NAMES.indexOf(g.landmark)
    const floor = Math.min(...floors[landmark]!)
    if (!(top >= floor + 4)) [low, lowAt] = [low + 1, `${g.landmark}: top ${top.toFixed(1)}, floor ${floor.toFixed(1)}`]
  })
  check('the flyer finds a roof over every landmark', low === 0, `${low} boxes (${lowAt})`)
  let buriedLandmarks = 0
  let buriedAt = ''
  ground.forEach((g) => {
    if (g.yard) return
    const floor = Math.max(...floors[LANDMARK_NAMES.indexOf(g.landmark)]!)
    for (const [x, z] of boxCorners(g.box)) {
      if (field.sampleHeight(x, z) > floor + 3.3) [buriedLandmarks, buriedAt] = [buriedLandmarks + 1, g.landmark]
    }
  })
  check('no landmark buried in its slope: at most 3 m dug in', buriedLandmarks === 0, `${buriedLandmarks} corners (${buriedAt})`)
}

{
  let triangles = 0
  for (const child of landmarks.group.children) {
    const geometry = (child as Mesh).geometry
    triangles += (geometry.index ? geometry.index.count : geometry.getAttribute('position').count) / 3
  }
  const perLandmark = triangles / landmarks.count
  check('landmarks stay light: under 12,000 triangles each on average', perLandmark < 12000, `${Math.round(triangles)} triangles in ${landmarks.group.children.length} meshes`)
  check('one mesh per landmark, drawn by the house material', landmarks.group.children.length === landmarks.count, `${landmarks.group.children.length}`)
  const unlit: string[] = []
  for (const child of landmarks.group.children) {
    const surf = (child as Mesh).geometry.getAttribute(SURF_ATTRIBUTE).array
    let lit = 0
    for (let v = 0; v < surf.length; v += 4) if (Math.round(surf[v]!) === SURF.glass && surf[v + 3]! >= 1e6) lit++
    if (lit === 0) unlit.push(child.name)
  }
  check('every landmark has windows lit at night', unlit.length === 0, unlit.join(', ') || `${landmarks.count} landmarks`)
}

// The WebGPU system on the same data, in Node: it lays the town out through the streamer, draws it as
// binned instance sets, and adds the roofs to the floor.
const scene = new Scene()
const camera = new PerspectiveCamera(55, 16 / 9, 2, 60_000)
const uniforms = createFrameUniforms()
uniforms.night.value = 1
const streaming = new Streamer()
const layers = new GroundLayers((x, z) => field.sampleHeight(x, z))
const context: SystemContext = {
  // The system never draws itself here; without a renderer it skips compiling its materials.
  renderer: null as unknown as WebGPURenderer,
  precompile: async () => undefined,
  scene,
  camera,
  canvas: null as unknown as HTMLCanvasElement,
  uniforms,
  events: new EngineEvents(),
  data,
  streaming,
  heightAt: (x, z) => field.sampleHeight(x, z),
  floorAt: (x, z) => layers.floorAt(x, z),
  surfaceAt: (x, z) => layers.surfaceAt(x, z),
  covered: (x, z) => layers.covered(x, z),
  ground: layers,
}
const frameContext: FrameContext = { dt: 1 / 60, time: 0, now: 0, camera, settings: TIERS.high }
const stations = data.line.stations
const k = stations.findIndex((s) => s.name === 'Poschiavo')
const [sx, sy, sz] = stations[k]!.world as [number, number, number]
camera.position.set(sx, sy + 120, sz)
camera.updateMatrixWorld()
const system = new BuildingsSystem({ town: true, landmarks: true, labelView: null })
await system.init(context)
let ticks = 0
for (; ticks < 4000 && !system.settled(); ticks++) {
  system.tick(frameContext)
  for (let f = 0; f < 12; f++) {
    streaming.run()
    system.update(frameContext)
  }
}
const town = scene.getObjectByName('buildings')!
const setNames = ['building-walls', 'building-roofs', 'building-chimneys', 'building-balconies', 'building-windows']
const sets = setNames.map((name) => town.children.find((c) => c.name === name && c.children.length > 0))
check('the system settles with the town laid out', system.settled() && sets.every((set) => set !== undefined), `${ticks} ticks, ${JSON.stringify(system.stats())}`)
check('five instance sets: walls, roofs, chimneys, balconies, lit windows', sets.filter(Boolean).length === 5, setNames.filter((_, i) => !sets[i]).join(', '))
{
  // The materials drop shadow instances past the reach, so a bin with none inside it need not be drawn into any shadow map.
  let lost = 0
  let skipped = 0
  for (const set of sets.slice(0, 4)) {
    for (const mesh of set!.children as Mesh[]) {
      if (!mesh.visible) continue
      const place = mesh.geometry.getAttribute(PLACE_ATTRIBUTE)
      let inReach = false
      for (let i = 0; i < place.count && !inReach; i++) inReach = Math.hypot(place.getX(i) - sx, place.getZ(i) - sz) < SHADOW_REACH.high
      if (inReach && !mesh.castShadow) lost++
      if (!mesh.castShadow) skipped++
    }
  }
  check('house bins with a house in shadow reach cast, and bins past it do not', lost === 0 && skipped > 0, `${lost} lost, ${skipped} bins left out of the shadow maps`)
}
const stats = system.stats()
check('props and streets built round Poschiavo', Number(stats.props) > 10_000 && Number(stats.streetMeshes) >= 1, `${stats.props} props, ${stats.streetMeshes} street meshes`)
{
  let over = 0
  let tested = 0
  // The system moves the parts under the main roads before laying them out, which the heights here predate.
  const trimmed = new Set(data.roads.trims.map((t) => t.part))
  for (let i = 0; i < count; i += 97) {
    if (underLandmark(i) || size[i * 2]! < 3 || trimmed.has(i)) continue
    const x = centres[i * 2]!
    const z = centres[i * 2 + 1]!
    tested++
    if (context.floorAt(x, z) < buildings.tops[i]! - 0.01) over++
  }
  check('the floor stands on the roofs: the flyer keeps above every house', over === 0 && tested > 100, `${over} of ${tested} houses under the floor`)
  const covered = [0, 1, 2, 3].every((i) => context.covered(centres[i * 2]!, centres[i * 2 + 1]!) || size[i * 2]! < 0.1)
  check('houses cover their ground for banks and fences', covered)
}

// A straight flight through Poschiavo at 100 m/s, 120 m up, 60 frames and five ticks a
// second. Instance data sent to the GPU in a frame: bins shown for the first time after the
// first frame and bins rewritten.
{
  const FLIGHT_UPLOAD_LIMIT = 2_000_000
  const [ax, , az] = stations[k - 1]!.world as [number, number, number]
  const [bx, , bz] = stations[k + 1]!.world as [number, number, number]
  const length = Math.hypot(bx - ax, bz - az)
  const ux = (bx - ax) / length
  const uz = (bz - az) / length
  const frustum = new Frustum()
  const matrix = new Matrix4()
  const drawn = sets.flatMap((set) => set!.children as Mesh[])
  const versions = new Map<BufferAttribute, number>()
  const attributesOf = (mesh: Mesh) =>
    Object.values(mesh.geometry.attributes).filter((a): a is InstancedBufferAttribute => (a as InstancedBufferAttribute).isInstancedBufferAttribute === true)
  for (const mesh of drawn) for (const a of attributesOf(mesh)) versions.set(a, a.version)
  const seen = new Set<Mesh>()
  const box = new Box3()
  let most = 0
  let mostCalls = 0
  let mostInSet = 0
  const frames = 2400
  for (let f = 0; f < frames; f++) {
    const along = -2000 + (4000 * f) / frames
    camera.position.set(sx + ux * along, sy + 120, sz + uz * along)
    camera.rotation.set(-0.12, Math.atan2(-ux, -uz), 0, 'YXZ')
    camera.updateMatrixWorld()
    if (f % 12 === 0) system.tick(frameContext)
    streaming.run()
    system.update(frameContext)
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    let bytes = 0
    let calls = 0
    for (const mesh of drawn) {
      if (!mesh.visible || !mesh.parent!.visible) continue
      if (!frustum.intersectsBox(box.copy(mesh.geometry.boundingBox!))) continue
      calls++
      const first = !seen.has(mesh)
      seen.add(mesh)
      for (const a of attributesOf(mesh)) {
        if ((first && f > 0) || a.version !== versions.get(a)) bytes += a.array.byteLength
        versions.set(a, a.version)
      }
    }
    most = Math.max(most, bytes)
    mostCalls = Math.max(mostCalls, calls)
    for (const set of sets) mostInSet = Math.max(mostInSet, set!.children.filter((mesh) => mesh.visible).length)
  }
  check(
    `a flight through Poschiavo sends at most ${FLIGHT_UPLOAD_LIMIT / 1e6} MB of building instances in a frame`,
    most <= FLIGHT_UPLOAD_LIMIT,
    `most ${(most / 1e6).toFixed(2)} MB`,
  )
  check('each building set draws at most nine bins on the flight', mostInSet <= 9, `most ${mostInSet} in a set, ${mostCalls} draw calls in view in all`)
}
{
  // Far village lights: none for a lone farm, a few for a village, the same on every call, at the ground.
  const farm = new Float32Array([0, 0, 30, 0, 0, 40])
  const village = new Float32Array(Array.from({ length: 40 }, (_, i) => [1000 + (i % 8) * 20, 2000 + Math.floor(i / 8) * 20]).flat())
  check('far lights: a lone farm stays dark', placeVillageLights(farm, () => 0).count === 0)
  const lights = placeVillageLights(village, () => 100)
  check('far lights: a village of 40 houses shows 1 to 6 lights', lights.count >= 1 && lights.count <= 6, String(lights.count))
  check('far lights: the same pattern every time', placeVillageLights(village, () => 100).positions.every((v, i) => v === lights.positions[i]))
  check('far lights: 3 m over the ground', lights.positions[1] === 103)
}
{
  // Near house models: every part builds, finite, inside its own footprint and roof, and within the triangle budget.
  const tris = new Int32Array(buildings.count)
  let broken = 0
  let outside = 0
  let firstBad = ''
  const kinds = new Set<number>()
  for (let i = 0; i < buildings.count; i++) {
    const x = centres[i * 2]!
    const z = centres[i * 2 + 1]!
    const mesh = new HouseMesh(x, 0, z, 512)
    // Earlier checks run the clean-ups on the shared part arrays; lay the part out again on them, as the system does.
    buildings.place(i)
    try {
      buildHouse(buildings, i, { lit: () => true, platformFace: (packed.raw.flags as Uint8Array)[i]! % 8 === 4 ? 0 : -1 }, mesh, regionAt(x, z))
    } catch (error) {
      broken++
      firstBad ||= `part ${i}: ${String(error)}`
      continue
    }
    const data = mesh.finish()
    tris[i] = data.indices.length / 3
    if (![...data.positions, ...data.surf, ...data.normals].every(Number.isFinite)) {
      broken++
      firstBad ||= `part ${i}: not finite`
      continue
    }
    for (let k = 0; k < data.surf.length; k += 4) kinds.add(data.surf[k]!)
    // Eaves, verges, oriels, canopies and chimney caps reach past the walls, never more than 4 m.
    const reach = Math.hypot(buildings.parts.size[i * 2]!, buildings.parts.size[i * 2 + 1]!) / 2 + 4
    const low = buildings.walls.place[i * 4 + 1]! - 0.1
    const high = buildings.tops[i]! + 1.5
    for (let k = 0; k < data.positions.length; k += 3) {
      const dx = data.positions[k]!
      const y = data.positions[k + 1]!
      const dz = data.positions[k + 2]!
      if (Math.hypot(dx, dz) > reach || y < low || y > high) {
        outside++
        firstBad ||= `part ${i}: vertex at ${dx.toFixed(1)}, ${y.toFixed(1)}, ${dz.toFixed(1)} past ${reach.toFixed(1)} m or out of ${low.toFixed(1)} to ${high.toFixed(1)}`
        break
      }
    }
  }
  check('near houses: every part builds, finite', broken === 0, firstBad)
  check('near houses: every model stays on its footprint, between its base and its top', outside === 0, `${outside} parts; ${firstBad}`)
  const built = Array.from(tris).filter((t) => t > 0).sort((p, q) => p - q)
  const mean = built.reduce((a, b) => a + b, 0) / built.length
  check('near houses: at most 2,500 triangles a house on average and 20,000 for the largest', mean <= 2500 && built[built.length - 1]! <= 20000, `mean ${Math.round(mean)}, median ${built[built.length >> 1]}, largest ${built[built.length - 1]}`)
  check('near houses: glass, sashes, shutters, frames, stone, timber and every roof covering are drawn', [SURF.glass, SURF.sash, SURF.shutter, SURF.paintFrame, SURF.dressed, SURF.rubble, SURF.logs, SURF.boards, SURF.sgraffito, SURF.roof + 1, SURF.roof + 2, SURF.roof + 3, SURF.roof + 4, SURF.roof + 5].every((k) => kinds.has(k)))
  // The busiest circle of the High tier's near reach on the line.
  const reachHigh = NEAR_REACH.high
  let worst = 0
  for (let i = 0; i < buildings.count; i += 7) {
    let sum = 0
    for (let j = 0; j < buildings.count; j++) {
      if ((centres[j * 2]! - centres[i * 2]!) ** 2 + (centres[j * 2 + 1]! - centres[i * 2 + 1]!) ** 2 < reachHigh * reachHigh) sum += tris[j]!
    }
    worst = Math.max(worst, sum)
  }
  check('near houses: at most 600,000 triangles within the High near reach anywhere', worst <= 600000, `busiest ${worst}`)
  const pieces = wallPieces([[0, 0], [10, 0], [10, 6], [5, 9], [0, 6]], [{ a0: 2, a1: 3, v0: 1, v1: 2.5 }, { a0: 4.5, a1: 5.5, v0: 6.5, v1: 7.5 }])
  const area = pieces.reduce((sum, p) => sum + ((p.r0 - p.l0 + p.r1 - p.l1) / 2) * (p.v1 - p.v0), 0)
  // swissBUILDINGS3D: measured eaves set the walls of the Swiss houses.
  const heights = data.buildingHeights
  let kept = 0
  for (let i = 0; i < buildings.count; i++) {
    const eaves = buildings.parts.eavesY?.[i] ?? NaN
    if (!Number.isFinite(eaves) || buildings.walls.size[i * 4]! <= 0 || buildings.landmarkOf[i]! >= 0) continue
    const top = buildings.walls.place[i * 4 + 1]! + buildings.walls.size[i * 4 + 1]!
    if (Math.abs(top - eaves) < 0.05) kept++
  }
  check('swissBUILDINGS3D: loaded for every part, credited', heights !== null && heights.header.count === buildings.count && heights.header.source.includes('swisstopo'))
  // Parts whose measured eaves would sit under their uphill corner or far off our ground keep their own height.
  check('swissBUILDINGS3D: over 2,500 Swiss parts stand at their measured eaves, to within 5 cm', kept > 2500, String(kept))
  check('near houses: a gable wall cut round two windows keeps its area less the holes', Math.abs(area - (75 - 1.5 - 1)) < 1e-6, area.toFixed(4))
}
console.log(`${count} parts, ${system.stats().litWindows} lit windows`)
system.dispose()
check('dispose removes the town', scene.getObjectByName('buildings') === undefined)
console.log(failures === 0 ? 'all buildings checks passed' : `${failures} buildings check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
