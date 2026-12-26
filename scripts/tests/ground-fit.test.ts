// Run with `npm run test:ground-fit`. Samples every road, street and the whole
// open track and fails where any drawn terrain surface stands above the ribbon:
// the chunk levels a ribbon is drawn over and the detail patches at both spacings.
import { readFileSync } from 'node:fs'
import { planStreets, raiseOverGround, STREET_DISTANCE, STREET_LIFT } from '../../app/engine/buildings/streets'
import { ROAD_FLAG } from '../../app/engine/roads/network'
import { shapedPixels } from '../../app/engine/systems/terrain/detail'
import { BALLAST_SLOPE_RUN, BALLAST_TOP_V, BED_HALF } from '../../app/engine/track/ballast'
import { passingLoops } from '../../app/engine/track/loops'
import { LEVEL_DENSITY, levelHeights, SLOPE_REACH, RibbonIndex, ROAD_COARSEST, roadRibbonPoints, STREET_COARSEST, STREET_POINT_STEP, streetRibbonPoints, trackRibbonPoints } from '../../app/engine/terrain/ribbons'
import { LocalChunkBuilder } from '../../app/engine/terrain/builder'
import { DETAIL_STEPS } from '../../app/engine/terrain/detail-build'
import type { DetailIndex } from '../../app/engine/terrain/detail-field'
import { CHUNK_PIXELS, drawnLevelHeight, LOD_STEPS } from '../../app/engine/terrain/chunk-build'
import { loadWorldData } from '../../app/engine/world-data'
import { patchHeight as patchHeightOf } from './patch-surface'

/** Ground up to this far over a ribbon is hidden by its polygon offset, in metres. */
const TOLERANCE = 0.02
/** On the coarse levels, drawn from 1.2 km out, where 5 cm is a twentieth of a pixel. */
const LEVEL_TOLERANCE = 0.05
/** Chunk levels a ribbon is ever drawn over: roads reach 6 km and the eighth level starts past 11 km; streets reach 2.7 km at most and the quarter level starts past 3.5 km. */
const RIBBON_LODS = [0, 1, 2] as const
const STREET_LODS = [0, 1] as const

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
console.log(`world loaded in ${((performance.now() - started) / 1000).toFixed(1)} s`)

/** Ribbon samples: x, z and the ribbon surface height, grouped by kind. */
class Samples {
  x: number[] = []
  z: number[] = []
  y: number[] = []
  add(x: number, z: number, y: number): void {
    this.x.push(x)
    this.z.push(z)
    this.y.push(y)
  }
}

const roads = new Samples()
for (const piece of data.roads.pieces) {
  for (let i = 0; i + 1 < piece.n; i++) {
    const f = piece.flags[i]!
    if (f & (ROAD_FLAG.bridge | ROAD_FLAG.tunnel | ROAD_FLAG.passage)) continue
    const j = i + 1
    const along = Math.hypot(piece.x[j]! - piece.x[i]!, piece.z[j]! - piece.z[i]!)
    const steps = Math.max(1, Math.ceil(along))
    for (let s = 0; s < steps; s++) {
      const t = s / steps
      const lerp = (a: Float32Array) => a[i]! + (a[j]! - a[i]!) * t
      const h = lerp(piece.half)
      const e = h + lerp(piece.shoulder)
      const nx = lerp(piece.tz)
      const nz = -lerp(piece.tx)
      const y = lerp(piece.y)
      const across = Math.max(2, Math.ceil((2 * e) / 0.5))
      for (let a = 0; a <= across; a++) {
        const o = -e + (2 * e * a) / across
        const drop = Math.abs(o) <= h ? 0 : (0.03 * (Math.abs(o) - h)) / Math.max(e - h, 1e-3)
        roads.add(lerp(piece.x) + nx * o, lerp(piece.z) + nz * o, y - drop)
      }
    }
  }
}

const track = new Samples()
const sideAt = passingLoops(data.line).sideAt
{
  const line = data.line
  const p = line.points
  for (let k = 0; k + 1 < line.chainages.length; k++) {
    if (line.kinds[k] !== 0 || line.kinds[k + 1] !== 0) continue
    const length = Math.hypot(p[k * 3 + 3]! - p[k * 3]!, p[k * 3 + 5]! - p[k * 3 + 2]!)
    if (length < 1e-6) continue
    const rx = -(p[k * 3 + 5]! - p[k * 3 + 2]!) / length
    const rz = (p[k * 3 + 3]! - p[k * 3]!) / length
    const steps = Math.max(1, Math.ceil(length))
    for (let s = 0; s < steps; s++) {
      const t = s / steps
      const x = p[k * 3]! + (p[k * 3 + 3]! - p[k * 3]!) * t
      const y = p[k * 3 + 1]! + (p[k * 3 + 4]! - p[k * 3 + 1]!) * t
      const z = p[k * 3 + 2]! + (p[k * 3 + 5]! - p[k * 3 + 2]!) * t
      const side = sideAt(line.chainages[k]! + (line.chainages[k + 1]! - line.chainages[k]!) * t)
      const left = -BED_HALF + Math.min(side, 0)
      const right = BED_HALF + Math.max(side, 0)
      // The lower slope is buried in the bed on purpose, so the check stops where the ground may meet it.
      for (let o = left - SLOPE_REACH; o <= right + SLOPE_REACH + 1e-6; o += 0.3) {
        const slope = Math.max(0, left - o, o - right) / BALLAST_SLOPE_RUN
        track.add(x + rx * o, z + rz * o, y + BALLAST_TOP_V - slope * 0.5)
      }
    }
  }
}

{
  let worst = 0
  for (let s = 0; s < track.x.length; s += 97) worst = Math.max(worst, Math.abs(drawnLevelHeight(field, 1, track.x[s]!, track.z[s]!) - field.sampleHeight(track.x[s]!, track.z[s]!)))
  check('the full chunk level matches sampleHeight', worst < 1e-3, `max diff ${worst.toFixed(4)} m`)
}
console.log(`${roads.x.length} road samples, ${track.x.length} track samples`)

// The coarse levels as the chunk worker draws them: lowered under the same points the terrain system sends it.
const ribbons = new RibbonIndex(field, CHUNK_PIXELS)
ribbons.add(roadRibbonPoints(data.roads, LEVEL_DENSITY), ROAD_COARSEST)
ribbons.add(trackRibbonPoints(data.line, sideAt, LEVEL_DENSITY), ROAD_COARSEST)
const stretches = planStreets(data.streets!)
ribbons.add(streetRibbonPoints(stretches, STREET_POINT_STEP), STREET_COARSEST)

const index = JSON.parse(readFileSync('public/data/detail/index.json', 'utf8')) as DetailIndex
const builder = new LocalChunkBuilder(field, { forest: data.forest, glacier: data.glacier }, { x: -0.45, y: 0.8, z: 0.35 })
const shore = data.shore
builder.detailShape(
  shapedPixels(field.size, [...data.corridor.tiles, ...shore.lakes, ...shore.rivers, ...data.roadCorridor.shaped], [...shore.fixed, ...shore.channel]),
)
const tp = index.tilePixels
const n = index.perPixel
const hasDetail = new Set(index.tiles.map(([tr, tc]) => tr * index.grid + tc))
for (const t of hasDetail) {
  const tr = Math.floor(t / index.grid)
  const tc = t % index.grid
  builder.detailData(t, await fetchBytes(`/data/detail/r${tr}c${tc}.png`), index.encoding, index.samples)
}

/** Drawn patch height at (x, z) with full relief, from the patch's own triangles. */
function patchHeight(pos: ArrayLike<number>, step: number, tr: number, tc: number, x: number, z: number): number {
  return patchHeightOf(field, tp, n, pos, step, tr, tc, x, z)
}

/** Built patch positions by tile and level, the few most recent kept. */
const patchCache = new Map<number, ArrayLike<number>>()
async function patchPositions(t: number, level: number): Promise<ArrayLike<number>> {
  const key = t * 2 + level
  const hit = patchCache.get(key)
  if (hit) return hit
  const arrays = await builder.buildDetail({ tr: Math.floor(t / index.grid), tc: t % index.grid, level, perPixel: n, tilePixels: tp, centreX: 0, centreZ: 0 })
  patchCache.set(key, arrays.position)
  if (patchCache.size > 24) patchCache.delete(patchCache.keys().next().value!)
  return arrays.position
}

/** The drawn ground with every patch at `level`: the patch's own triangles where there is one, else the full chunk level. */
const patchSurfaces = DETAIL_STEPS.map((step, level) => (x: number, z: number): number => {
  const tc = Math.floor(field.pixelX(x) / tp)
  const tr = Math.floor(field.pixelZ(z) / tp)
  const t = tr * index.grid + tc
  const positions = hasDetail.has(t) ? patchCache.get(t * 2 + level) : undefined
  if (!positions) return field.sampleHeight(x, z)
  const h = patchHeight(positions, step, tr, tc, x, z)
  return h === -Infinity ? field.sampleHeight(x, z) : h
})

function toleranceOf(key: string): number {
  return key === 'lod1' || key === 'lod2' ? LEVEL_TOLERANCE : TOLERANCE
}

interface Worst {
  over: number
  count: number
  x: number
  z: number
  /** Failing samples by 200 m cell: count and worst. */
  cells: Map<number, { count: number; over: number; x: number; z: number }>
}

const CELL = 200
const VERBOSE = process.argv.includes('--verbose')

/** Highest drawn ground over the ribbon per surface, keyed `lod0` to `lod2`, `detail1`, `detail2`. */
async function measure(
  samples: Samples,
  draped?: (surface: (x: number, z: number) => number, s: number) => number,
  lods: readonly number[] = RIBBON_LODS,
): Promise<Map<string, Worst>> {
  const fine = (x: number, z: number) => field.sampleHeight(x, z)
  const ribbon = (surface: (x: number, z: number) => number, s: number) => (draped ? draped(surface, s) : samples.y[s]!)
  const result = new Map<string, Worst>()
  const note = (key: string, over: number, x: number, z: number) => {
    let w = result.get(key)
    if (!w) result.set(key, (w = { over: -Infinity, count: 0, x: 0, z: 0, cells: new Map() }))
    if (over > toleranceOf(key)) {
      w.count++
      const cell = Math.floor(x / CELL) * 100000 + Math.floor(z / CELL)
      const c = w.cells.get(cell)
      if (!c) w.cells.set(cell, { count: 1, over, x, z })
      else {
        c.count++
        if (over > c.over) Object.assign(c, { over, x, z })
      }
    }
    if (over > w.over) Object.assign(w, { over, x, z })
  }
  const byTile = new Map<number, number[]>()
  const byChunk = new Map<number, number[]>()
  const chunks = field.size / CHUNK_PIXELS
  for (let s = 0; s < samples.x.length; s++) {
    const x = samples.x[s]!
    const z = samples.z[s]!
    const cx = Math.min(Math.max(Math.floor(field.pixelX(x) / CHUNK_PIXELS), 0), chunks - 1)
    const cy = Math.min(Math.max(Math.floor(field.pixelZ(z) / CHUNK_PIXELS), 0), chunks - 1)
    const chunk = byChunk.get(cy * chunks + cx)
    if (chunk) chunk.push(s)
    else byChunk.set(cy * chunks + cx, [s])
    const tc = Math.floor(field.pixelX(x) / tp)
    const tr = Math.floor(field.pixelZ(z) / tp)
    const t = tr * index.grid + tc
    if (!hasDetail.has(t)) continue
    const list = byTile.get(t)
    if (list) list.push(s)
    else byTile.set(t, [s])
  }
  for (const [key, list] of byChunk) {
    const cx = key % chunks
    const cy = Math.floor(key / chunks)
    for (const lod of lods) {
      const step = LOD_STEPS[lod]!
      const level = step > 1 ? levelHeights(field, ribbons, cx, cy, step, CHUNK_PIXELS) : null
      for (const s of list) {
        const x = samples.x[s]!
        const z = samples.z[s]!
        note(`lod${lod}`, drawnLevelHeight(field, step, x, z, level) - ribbon(fine, s), x, z)
      }
    }
  }
  for (const [t, list] of byTile) {
    const tr = Math.floor(t / index.grid)
    const tc = t % index.grid
    for (let level = 0; level < DETAIL_STEPS.length; level++) {
      // The patches round this one too, since a street draped across a tile edge reads them.
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const u = (tr + dr) * index.grid + tc + dc
          if (hasDetail.has(u)) await patchPositions(u, level)
        }
      }
      await patchPositions(t, level)
      const step = DETAIL_STEPS[level]!
      const patch = patchSurfaces[level]!
      for (const s of list) {
        const x = samples.x[s]!
        const z = samples.z[s]!
        note(`detail${step}`, patch(x, z) - ribbon(patch, s), x, z)
      }
    }
  }
  return result
}

function report(kind: string, result: Map<string, Worst>, total: number): void {
  for (const [key, w] of [...result].sort()) {
    check(
      `${kind} over ${key}: no drawn ground above the ribbon`,
      w.count === 0,
      `${w.count} of ${total} samples over ${toleranceOf(key)} m in ${w.cells.size} places, worst ${w.over.toFixed(3)} m at x ${w.x.toFixed(0)} z ${w.z.toFixed(0)}`,
    )
    const worst = [...w.cells.values()].sort((a, b) => b.over - a.over).slice(0, VERBOSE ? 12 : 3)
    for (const c of worst) console.log(`       ${c.over.toFixed(2)} m, ${c.count} samples, at x ${c.x.toFixed(0)} z ${c.z.toFixed(0)}`)
  }
}

report('roads', await measure(roads), roads.x.length)
report('track', await measure(track), track.x.length)

// Streets are draped on the ground at their vertices and raised where it bulges
// between them, as `StreetMeshes` does. Each surface is checked against streets
// draped on that same surface; the chunk levels against streets draped at full detail.
{
  interface StreetMesh {
    ground: Float32Array
    index: Uint32Array
  }
  const meshes: StreetMesh[] = []
  const streets = new Samples()
  const owner: number[] = []
  const triangle: number[] = []
  const weight: number[] = []
  for (const s of stretches) {
    if (s.bridge) continue
    const count = s.half.length
    const widest = Math.max(...s.half)
    const across = widest > 3 ? 5 : widest > 1.5 ? 3 : 2
    const ground = new Float32Array(count * across * 2)
    for (let k = 0; k < count; k++) {
      for (let j = 0; j < across; j++) {
        const f = j / (across - 1)
        const v = k * across + j
        ground[v * 2] = s.left[k * 2]! + (s.right[k * 2]! - s.left[k * 2]!) * f
        ground[v * 2 + 1] = s.left[k * 2 + 1]! + (s.right[k * 2 + 1]! - s.left[k * 2 + 1]!) * f
      }
    }
    const index: number[] = []
    for (let k = 0; k + 1 < count; k++) {
      for (let j = 0; j + 1 < across; j++) {
        const a = k * across + j
        index.push(a, a + 1, a + across, a + 1, a + across + 1, a + across)
      }
    }
    const m = meshes.length
    meshes.push({ ground, index: Uint32Array.from(index) })
    for (let t = 0; t < index.length; t += 3) {
      for (const [wp, wq] of [[1 / 3, 1 / 3], [0.5, 0.5], [0, 0.5], [0.5, 0], [0.25, 0.5], [0.5, 0.25], [0.25, 0.25]] as const) {
        const wr = 1 - wp - wq
        const [p, q, r] = [index[t]!, index[t + 1]!, index[t + 2]!]
        streets.add(ground[p * 2]! * wp + ground[q * 2]! * wq + ground[r * 2]! * wr, ground[p * 2 + 1]! * wp + ground[q * 2 + 1]! * wq + ground[r * 2 + 1]! * wr, 0)
        owner.push(m)
        triangle.push(t)
        weight.push(wp, wq)
      }
    }
  }
  let cached: { surface: (x: number, z: number) => number; mesh: number; position: Float32Array } | null = null
  const draped = (surface: (x: number, z: number) => number, s: number): number => {
    const m = owner[s]!
    const mesh = meshes[m]!
    if (!cached || cached.surface !== surface || cached.mesh !== m) {
      const vertices = mesh.ground.length / 2
      const position = new Float32Array(vertices * 3)
      for (let v = 0; v < vertices; v++) {
        const x = mesh.ground[v * 2]!
        const z = mesh.ground[v * 2 + 1]!
        position.set([x, surface(x, z) + STREET_LIFT, z], v * 3)
      }
      raiseOverGround(position, mesh.index, surface, STREET_LIFT)
      cached = { surface, mesh: m, position }
    }
    const t = triangle[s]!
    const wp = weight[s * 2]!
    const wq = weight[s * 2 + 1]!
    const y = (v: number) => cached!.position[mesh.index[t + v]! * 3 + 1]!
    return y(0) * wp + y(1) * wq + y(2) * (1 - wp - wq)
  }
  console.log(`${streets.x.length} street samples, streets drawn to ${STREET_DISTANCE} m`)
  report('streets', await measure(streets, draped, STREET_LODS), streets.x.length)
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
