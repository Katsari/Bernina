// Run with `npm run test:terrain`.
import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { presetCamera, WORLD_PRESETS, WORLD_VIEWS } from '../../app/engine-webgl/presets'
import { BufferGeometry, MeshBasicMaterial, type Mesh } from 'three'
import { CASTER_LOD, CHUNK_PIXELS, Terrain } from '../../app/engine/systems/terrain/chunks'
import { SHADOW_CASTER_LAYER } from '../../app/engine/lighting/sun'
import { LocalChunkBuilder } from '../../app/engine/terrain/builder'
import { portalFaces } from '../../app/engine/track/portal-faces'
import { atGalleryEnd } from '../../app/engine/track/tunnel-plan'
import { BED_DEPTH, SHORT_TUNNEL } from '../../app/engine/terrain/corridor'
import { clampAboveTerrain, Heightfield, MIN_CLEARANCE, sampleHeight, splitsOnMain, TILES, tilePath, writeTile } from '../../app/engine/terrain/heightfield'
import { MAX_GRADE } from '../../app/engine/track/line'
import { WORLD } from '../../app/engine/geo'
import { buildFarArrays } from '../../app/engine/terrain/far'
import { openWorld, streamRest } from '../../app/engine/world-data'
import { BRIDGE_HALF_WIDTH, designBridge, UNDER_CLEARANCE } from '../../app/engine/systems/track/bridges'
import { TRAIN_CLEARANCE_HALF_WIDTH } from '../../app/engine/terrain/corridor'
import { LakeIndex } from '../../app/engine/foliage/placement'
import { checkDetail } from './detail-terrain'
import { checkMountainShadows } from './mountain-shadows'
import { resnap } from '../../app/engine/water/rivers'
import { decodePngRgba8 } from '../../app/engine/data/png16'
import { buildChunkArrays, GroundPainter } from '../../app/engine/terrain/chunk-build'
import { TERRAIN_ITEM_SIZE } from '../../app/engine/terrain/attributes'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

/** Deterministic, so a failure can be reproduced. */
function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

const started = performance.now()
const next = random(42)
// Before the first frame only the low-resolution estimate and the four nearest tiles are in.
const data = await openWorld(fetchBytes, { x: 2076, z: -1904 })
{
  const { field } = data
  let bad = 0
  let lowest = Infinity
  const probe = { x: 0, y: 0, z: 0 }
  for (let n = 0; n < 10_000; n++) {
    probe.x = (next() * 2 - 1) * field.half
    probe.z = (next() * 2 - 1) * field.half
    const ground = sampleHeight(probe.x, probe.z)
    // World Y of the DEM runs from -112 m to 3578 m; a hole would read 0 or NaN.
    if (!Number.isFinite(ground) || ground < -200 || ground > 3700) bad++
    probe.y = ground - 50
    clampAboveTerrain(probe)
    lowest = Math.min(lowest, probe.y - ground)
  }
  const tiles = data.tilesLoaded.reduce((sum, v) => sum + v, 0)
  check(
    `first frame (${tiles} tiles plus the estimate): 10,000 heights all real, clamp holds`,
    bad === 0 && lowest >= MIN_CLEARANCE - 1e-9,
    `${bad} bad, lowest clearance ${lowest.toFixed(4)} m`,
  )
}
await streamRest(fetchBytes, data, { x: 2076, z: -1904 })
const { field, line } = data
console.log(`loaded in ${((performance.now() - started) / 1000).toFixed(1)} s`)
const half = field.half

let worst = Infinity
let raised = 0
let moved = 0
const point = { x: 0, y: 0, z: 0 }
for (let n = 0; n < 10_000; n++) {
  point.x = (next() * 2 - 1) * half
  point.z = (next() * 2 - 1) * half
  const ground = sampleHeight(point.x, point.z)
  point.y = ground + (next() * 2 - 1) * 300
  const before = point.y
  if (clampAboveTerrain(point)) raised++
  else if (point.y !== before) moved++
  worst = Math.min(worst, point.y - ground)
}
check(
  '10,000 random points end at least 2 m above sampleHeight',
  worst >= MIN_CLEARANCE - 1e-9,
  `lowest clearance ${worst.toFixed(4)} m, ${raised} raised`,
)
check('a point already clear is never moved', moved === 0)

for (const name of Object.keys(WORLD_PRESETS)) {
  const cameras = (['aerial', 'track'] as const).map((view) => presetCamera(name, view, field, line))
  const path: Vector3[] = [cameras[0]!.position, cameras[1]!.position, cameras[0]!.target]
  const samples: Vector3[] = []
  for (let k = 0; k + 1 < path.length; k++) {
    const a = path[k]!
    const b = path[k + 1]!
    const steps = Math.ceil(a.distanceTo(b) / 2)
    for (let s = 0; s <= steps; s++) samples.push(a.clone().lerp(b, s / steps))
  }
  const centre = cameras[0]!.chainage
  const p = new Vector3()
  for (let s = centre - 1000; s <= centre + 1000; s += 2) {
    line.pointAtChainage(s, p)
    samples.push(p.clone().setY(p.y + 60), p.clone().setY(p.y - 5))
  }
  let lowest = Infinity
  let pathRaised = 0
  for (const q of samples) {
    if (clampAboveTerrain(q)) pathRaised++
    lowest = Math.min(lowest, q.y - sampleHeight(q.x, q.z))
  }
  check(
    `${name}: ${samples.length} path points end at least 2 m above sampleHeight`,
    lowest >= MIN_CLEARANCE - 1e-9,
    `lowest ${lowest.toFixed(4)} m, ${pathRaised} raised`,
  )
}

const terrain = new Terrain(
  field,
  new LocalChunkBuilder(field, { forest: data.forest, glacier: data.glacier }, { x: -0.45, y: 0.8, z: 0.35 }),
  new MeshBasicMaterial(),
)
const grid = field.size / CHUNK_PIXELS
for (const name of Object.keys(WORLD_PRESETS)) {
  for (const view of WORLD_VIEWS) {
    const camera = presetCamera(name, view, field, line)
    const cx = Math.min(grid - 1, Math.floor(field.pixelX(camera.position.x) / CHUNK_PIXELS + 0.5 / CHUNK_PIXELS))
    const cy = Math.min(grid - 1, Math.floor(field.pixelZ(camera.position.z) / CHUNK_PIXELS + 0.5 / CHUNK_PIXELS))
    await terrain.prepare(camera.position)
    const level = terrain.levels()[cy * grid + cx]
    check(`${name} ${view}: the chunk under the camera is drawn at full detail`, level === 0, `level ${level}`)
  }
  const camera = presetCamera(name, 'aerial', field, line)
  await terrain.prepare(camera.position)
  const cx = Math.floor((field.pixelX(camera.target.x) + 0.5) / CHUNK_PIXELS)
  const cy = Math.floor((field.pixelZ(camera.target.z) + 0.5) / CHUNK_PIXELS)
  if (terrain.levels()[cy * grid + cx] !== 0) {
    check(`${name}: target chunk at full detail`, false)
    continue
  }
  const geometry = terrain.chunkGeometry(cx, cy)
  const centre = terrain.chunkCentre(cx, cy)
  const position = geometry.getAttribute('position').array as Float32Array
  let diff = 0
  for (let n = 0; n < 2000; n++) {
    // Stay one pixel inside the chunk so every point has a quad of its own.
    const px = cx * CHUNK_PIXELS + next() * (CHUNK_PIXELS - 2)
    const pz = cy * CHUNK_PIXELS + next() * (CHUNK_PIXELS - 2)
    const k = Math.floor(px) - cx * CHUNK_PIXELS
    const l = Math.floor(pz) - cy * CHUNK_PIXELS
    const fx = px - Math.floor(px)
    const fz = pz - Math.floor(pz)
    const ia = Math.floor(px)
    const ja = Math.floor(pz)
    const main = splitsOnMain(ia, ja, field.at(ia, ja), field.at(ia + 1, ja), field.at(ia, ja + 1), field.at(ia + 1, ja + 1))
    const face = (l * CHUNK_PIXELS + k) * 2 + (main ? (fx >= fz ? 0 : 1) : fx + fz <= 1 ? 0 : 1)
    const x = field.worldX(px) - centre.x
    const z = field.worldZ(pz) - centre.z
    const o = face * 9
    const [ax, ay, az, bx, by, bz, qx, qy, qz] = Array.from(position.subarray(o, o + 9))
    const ux = bx! - ax!, uy = by! - ay!, uz = bz! - az!
    const vx = qx! - ax!, vy = qy! - ay!, vz = qz! - az!
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const drawn = ay! - (nx * (x - ax!) + nz * (z - az!)) / ny
    diff = Math.max(diff, Math.abs(drawn - field.sampleHeight(field.worldX(px), field.worldZ(pz))))
  }
  check(`${name}: sampleHeight matches the drawn full-detail triangles`, diff < 0.01, `max diff ${diff.toFixed(4)} m`)
}

// Chunks drawn finer than the caster level cast from a coarse copy drawn only
// into the shadow maps; every other chunk's caster is the chunk itself.
{
  const disposed = new WeakSet<BufferGeometry>()
  const dispose = BufferGeometry.prototype.dispose
  BufferGeometry.prototype.dispose = function (this: BufferGeometry) {
    disposed.add(this)
    dispose.call(this)
  }
  const casting = new Terrain(
    field,
    new LocalChunkBuilder(field, { forest: data.forest, glacier: data.glacier }, { x: -0.45, y: 0.8, z: 0.35 }),
    new MeshBasicMaterial(),
    new MeshBasicMaterial(),
  )
  const settle = async (at: Vector3) => {
    await casting.prepare(at)
    for (let k = 0; k < 400 && casting.pendingCount() > 0; k++) {
      casting.update(at)
      await new Promise((resolve) => setTimeout(resolve, 0))
      while (casting.frame());
    }
  }
  const inspect = (label: string) => {
    let fine = 0
    let wrong = 0
    let stale = 0
    let fullTriangles = 0
    let fineCasters = 0
    for (let cy = 0; cy < grid; cy++) {
      for (let cx = 0; cx < grid; cx++) {
        const mesh = casting.group.getObjectByName(`terrain-${cx}-${cy}`) as Mesh
        const caster = casting.group.getObjectByName(`terrain-caster-${cx}-${cy}`) as Mesh
        const level = casting.levels()[cy * grid + cx]!
        const triangles = (g: BufferGeometry) => g.getAttribute('position').count / 3
        if (disposed.has(caster.geometry) || disposed.has(mesh.geometry)) stale++
        const ok = !mesh.castShadow && caster.castShadow && caster.visible && caster.layers.mask === 1 << SHADOW_CASTER_LAYER &&
          (level >= CASTER_LOD ? caster.geometry === mesh.geometry : triangles(caster.geometry) * 3 < triangles(mesh.geometry))
        if (!ok) wrong++
        if (level < CASTER_LOD) {
          fine++
          fullTriangles += triangles(mesh.geometry)
          fineCasters += triangles(caster.geometry)
        }
      }
    }
    check(
      `${label}: every chunk casts from its caster, a quarter of the triangles where drawn at full detail, and none holds a freed geometry`,
      fine > 0 && wrong === 0 && stale === 0,
      `${fine} full-detail chunks: ${fullTriangles} triangles drawn, ${fineCasters} cast; all casters ${casting.casterTriangles()}; ${wrong} wrong, ${stale} freed`,
    )
  }
  const cadera = presetCamera('poschiavo', 'aerial', field, line).position.clone()
  await settle(cadera)
  inspect('casters at Poschiavo')
  // Away and back: the full level is freed and rebuilt while the caster level stays.
  await settle(presetCamera(Object.keys(WORLD_PRESETS).find((n) => n !== 'poschiavo' && n !== 'brusio')!, 'aerial', field, line).position.clone())
  await settle(cadera)
  inspect('casters after a trip away and back')
  casting.dispose()
  BufferGeometry.prototype.dispose = dispose
}

check(`track grade never over ${(MAX_GRADE * 100).toFixed(1)} %`, line.maxGrade <= MAX_GRADE, `max ${(line.maxGrade * 100).toFixed(2)} %`)

// In a few places the bench changes faster than any rail grade (a 4 m step on the Montebello
// curve, 9 % across the Cavaglasch bridges), so the worst point is allowed a little more.
{
  const margin = 4
  let total = 0
  let within = 0
  let worst = 0
  let worstAt = 0
  const nearSpan = (k: number) => {
    for (let j = Math.max(0, k - margin); j <= Math.min(line.kinds.length - 1, k + margin); j++) {
      if (line.kinds[j] !== 0) return true
    }
    return false
  }
  for (let k = 0; k < line.chainages.length; k++) {
    const s = line.chainages[k]!
    if (!line.benchSpans.some(([a, b]) => s >= a && s <= b) || nearSpan(k)) continue
    const miss = Math.abs(line.points[k * 3 + 1]! - line.rawGround[k]!)
    total++
    if (miss <= 1.5) within++
    if (miss > worst) {
      worst = miss
      worstAt = s
    }
  }
  check(
    'open track on the 2 m rail bench: within 1.5 m at 98 % of 5 m points, never over 2.5 m',
    total > 10000 && within / total >= 0.98 && worst <= 2.5,
    `${((within / total) * 100).toFixed(1)} % of ${total} within 1.5 m, worst ${worst.toFixed(2)} m at chainage ${worstAt.toFixed(0)}`,
  )
}

const faces = portalFaces(line, field)
const p = new Vector3()
let blocked = 0
let flat = 0
let worstShift = 0
for (const face of faces) {
  line.pointAtChainage(face.chainage - face.inward * 1, p)
  if (sampleHeight(p.x, p.z) > p.y + 0.3) blocked++
  line.pointAtChainage(face.chainage + face.inward * 12, p)
  // Short tunnels get no raised cover on purpose (corridor.ts SHORT_TUNNEL), nor does a mouth that opens into a gallery, whose valley side stands open.
  const length = line.tunnels.find((t) => Math.abs(t.start - face.mapped) < 1 || Math.abs(t.end - face.mapped) < 1)!
  if (length.end - length.start >= SHORT_TUNNEL && !atGalleryEnd(face.mapped) && sampleHeight(p.x, p.z) < p.y + 1) flat++
  worstShift = Math.max(worstShift, Math.abs(face.chainage - face.mapped))
}
check(
  `all ${faces.length} tunnel mouths are open in front and have hill behind`,
  blocked === 0 && flat === 0,
  `${blocked} blocked, ${flat} with no hill behind, faces within ${worstShift.toFixed(1)} m of the mapped portal`,
)

const offsets: number[] = []
for (let s = 0; s <= line.chainageLength; s += 2) {
  if (line.kindAt(s) !== 'open') continue
  if (faces.some((f) => (s - f.mapped) * (f.chainage - s) > 0 || Math.abs(s - f.chainage) < 2)) continue
  line.pointAtChainage(s, p)
  offsets.push(sampleHeight(p.x, p.z) - (p.y - BED_DEPTH))
}
offsets.sort((a, b) => Math.abs(a) - Math.abs(b))
const p99 = Math.abs(offsets[Math.floor(offsets.length * 0.99)]!)
const maxOffset = offsets[offsets.length - 1]!
check(
  'open track sits on the bench: terrain within 0.25 m of the bed at 99 % of 2 m samples',
  p99 < 0.25,
  `p99 ${p99.toFixed(3)} m, worst ${maxOffset.toFixed(2)} m over ${offsets.length} samples`,
)

const pts0 = line.points
function nearestPoint(s: number): number {
  let lo = 0
  let hi = line.chainages.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (line.chainages[mid]! <= s) lo = mid
    else hi = mid
  }
  return s - line.chainages[lo]! < line.chainages[hi]! - s ? lo : hi
}

// Left out: bridges with 5 m of abutment, tunnels, portal approaches, and the Brusio spiral,
// where the lower pass's easing reaches under the upper one.
{
  const count0 = line.chainages.length
  const stacked = new Uint8Array(count0)
  for (let i = 0; i < count0; i++) {
    for (let j = i + 1; j < count0; j++) {
      if (line.chainages[j]! - line.chainages[i]! < 80) continue
      if (Math.hypot(pts0[i * 3]! - pts0[j * 3]!, pts0[i * 3 + 2]! - pts0[j * 3 + 2]!) < 45) stacked[i] = stacked[j] = 1
    }
  }
  const q = new Vector3()
  const t = new Vector3()
  let worst = 0
  let worstAt = 0
  let count = 0
  for (let s = 0; s <= line.chainageLength; s += 2) {
    if (line.kindAt(s) !== 'open') continue
    // The abutments reach 2.5 m under the embankment either end.
    if (line.bridges.some((b) => s > b.start - 5 && s < b.end + 5)) continue
    if (stacked[nearestPoint(s)]) continue
    if (faces.some((f) => (s - f.mapped) * (f.chainage - s) > 0 || Math.abs(s - f.chainage) < 2)) continue
    line.pointAtChainage(s, q)
    line.tangentAtChainage(s, t)
    const l = Math.hypot(t.x, t.z) || 1
    for (const side of [-0.5, 0.5]) {
      const miss = Math.abs(sampleHeight(q.x - (t.z / l) * side, q.z + (t.x / l) * side) - q.y)
      count++
      if (miss > worst) {
        worst = miss
        worstAt = s
      }
    }
  }
  check('open track: the drawn ground under both rails within 1.5 m of the track', worst <= 1.5, `${count} rail samples, worst ${worst.toFixed(2)} m at chainage ${worstAt.toFixed(0)}`)
}

// Copernicus stands up to 37 m over the rails, so the corridor must start from swissALTI3D here.
{
  const raw = new Heightfield(field.size, field.metresPerPixel, new Float32Array(field.size * field.size))
  for (let r = 0; r < TILES.grid; r++) {
    for (let c = 0; c < TILES.grid; c++) await writeTile(raw, r, c, await fetchBytes(tilePath(r, c)))
  }
  const q = new Vector3()
  const gaps: number[] = []
  let worst = 0
  let worstAt = 0
  let cadera = 0
  for (let s = 0; s <= line.chainageLength; s += 5) {
    if (!line.benchSpans.some(([a, b]) => s >= a + 20 && s <= b - 20)) continue
    // 20 m clear of every bridge and tunnel, where the model reads the gully or the hill.
    if ([-20, 0, 20].some((d) => line.kindAt(s + d) !== 'open')) continue
    line.pointAtChainage(s, q)
    const gap = raw.sampleHeight(q.x, q.z) - q.y
    gaps.push(Math.abs(gap))
    if (Math.abs(gap) > worst) {
      worst = Math.abs(gap)
      worstAt = s
    }
    if (s >= 36000 && s <= 42000) cadera = Math.max(cadera, Math.abs(gap))
  }
  gaps.sort((a, b) => a - b)
  const within = gaps.filter((g) => g <= 1.5).length / gaps.length
  const p99 = gaps[Math.floor(gaps.length * 0.99)]!
  check(
    'natural ground at open track on the bench: within 1.5 m at 80 % of 5 m points, p99 under 6 m, worst under 11 m',
    within >= 0.8 && p99 < 6 && worst < 11,
    `${(within * 100).toFixed(1)} % of ${gaps.length} within 1.5 m, p99 ${p99.toFixed(2)} m, worst ${worst.toFixed(2)} m at chainage ${worstAt.toFixed(0)}, worst 36 to 42 km ${cadera.toFixed(2)} m`,
  )
}

let clearance = Infinity
const pts = line.points
for (let i = 0; i < line.chainages.length; i++) {
  const si = line.chainages[i]!
  if (si < 54000 || si > 56000) continue
  for (let j = i + 20; j < line.chainages.length && line.chainages[j]! < 56000; j++) {
    const d = Math.hypot(pts[i * 3]! - pts[j * 3]!, pts[i * 3 + 2]! - pts[j * 3 + 2]!)
    if (d < 5) clearance = Math.min(clearance, Math.abs(pts[i * 3 + 1]! - pts[j * 3 + 1]!))
  }
}
check('Brusio spiral: the upper pass clears the lower by at least 6 m', clearance >= 6, `${clearance.toFixed(1)} m`)

{
  if (!data.far) throw new Error('streamRest did not load the far ring')
  const sun = { x: -0.45, y: 0.8, z: 0.35 }
  const far = buildFarArrays(data.far, data.field.half, sun, WORLD.elevationOffset)
  const triangles = far.position.length / 9
  check('far ring under 150,000 triangles', triangles < 150000, `${triangles} triangles`)
  const half = data.field.half
  let low = Infinity
  let high = -Infinity
  let edgeVertices = 0
  const pos = far.position
  for (let k = 0; k < pos.length; k += 3) {
    const x = pos[k]!
    const z = pos[k + 2]!
    if (Math.abs(Math.max(Math.abs(x), Math.abs(z)) - half) > 0.05 || Math.abs(x) > half + 0.05 || Math.abs(z) > half + 0.05) continue
    const under = sampleHeight(x, z) - pos[k + 1]!
    low = Math.min(low, under)
    high = Math.max(high, under)
    edgeVertices++
  }
  check(
    'far ring edge nodes sit 1 to 8 m under the detailed terrain',
    edgeVertices > 0 && low >= 1 && high <= 8,
    `${edgeVertices} edge vertices, ${low.toFixed(2)} to ${high.toFixed(2)} m under`,
  )
}

{
  const lakes = new LakeIndex(data.lakes, field)
  const designs = line.bridges.map((span) => designBridge(line, field, span))
  const q = new Vector3()
  const t = new Vector3()
  const frameAt = (s: number) => {
    line.pointAtChainage(s, q)
    line.tangentAtChainage(s, t)
    const l = Math.hypot(t.x, t.z) || 1
    return { x: q.x, y: q.y, z: q.z, rx: -t.z / l, rz: t.x / l, tx: t.x / l, tz: t.z / l }
  }
  let floating = 0
  let worstFloat = 0
  let samples = 0
  let onTrack = 0
  let inLake = 0
  let lakePiers = 0
  let blockedPasses = 0
  let passes = 0
  let solidPiers = 0
  for (const design of designs) {
    for (let s = design.start; s <= design.end; s += 1) {
      const opening = design.arches.find((a) => s > a.s0 && s < a.s1)
      if (opening) continue
      let pier = design.piers[0]!
      for (const p of design.piers) if (Math.abs(p.s - s) < Math.abs(pier.s - s)) pier = p
      const bottom = pier.solid && Math.abs(s - pier.s) <= pier.half + 0.01 ? pier.foot : pier.top
      const f = frameAt(s)
      for (const sign of [-1, 1]) {
        const u = sign * (design.steel ? BRIDGE_HALF_WIDTH - 0.4 : BRIDGE_HALF_WIDTH)
        const ground = sampleHeight(f.x + f.rx * u, f.z + f.rz * u)
        samples++
        // Steel spans have air under the girders between their supports.
        if (design.steel && !(Math.abs(s - pier.s) <= pier.half)) continue
        if (bottom > ground + 0.05) {
          floating++
          worstFloat = Math.max(worstFloat, bottom - ground)
        }
      }
    }
    for (const pier of design.piers) {
      if (!pier.solid) continue
      solidPiers++
      const f = frameAt(pier.s)
      const along = pier.half + 0.035 * (pier.top - pier.foot)
      const across = BRIDGE_HALF_WIDTH + 0.035 * (pier.top - pier.foot)
      for (const [a, c] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        const x = f.x + f.tx * a * along + f.rx * c * across
        const z = f.z + f.tz * a * along + f.rz * c * across
        const ground = sampleHeight(x, z)
        if (pier.foot > ground) {
          floating++
          worstFloat = Math.max(worstFloat, pier.foot - ground)
        }
        if (lakes.contains(x, z, 0)) {
          lakePiers++
          if (pier.foot > ground - 0.5) inLake++
        }
      }
      for (let i = 0; i < line.chainages.length; i++) {
        if (Math.abs(line.chainages[i]! - pier.s) < 80) continue
        const dx = line.points[i * 3]! - f.x
        const dz = line.points[i * 3 + 2]! - f.z
        const da = Math.abs(dx * f.tx + dz * f.tz)
        const dc = Math.abs(dx * f.rx + dz * f.rz)
        if (da < along + TRAIN_CLEARANCE_HALF_WIDTH && dc < across + TRAIN_CLEARANCE_HALF_WIDTH && line.points[i * 3 + 1]! < pier.top) onTrack++
      }
    }
    for (const pass of design.under) {
      passes++
      const through = design.arches.some((a) => {
        const d = pass.s - a.centre
        return Math.abs(d) < a.radius - 2.5 && a.spring + Math.sqrt(a.radius * a.radius - d * d) >= pass.y + UNDER_CLEARANCE
      })
      if (!through) blockedPasses++
    }
  }
  check(
    'bridges: side faces and piers reach the ground outside the arch openings',
    floating === 0,
    `${floating} of ${samples} face samples and pier corners above the ground, worst ${worstFloat.toFixed(2)} m; ${solidPiers} piers drawn`,
  )
  check('bridges: no pier stands on another pass of the line', onTrack === 0, `${onTrack} line points under a pier`)
  check('bridges: a pier in a lake goes down to its bed', inLake === 0, `${lakePiers} pier corners in a lake, ${inLake} short`)
  check(
    'bridges: every pass under a viaduct goes through an arch, 6.4 m under the intrados',
    passes > 0 && blockedPasses === 0,
    `${passes} passes, ${blockedPasses} blocked`,
  )
  const brusio = designs.reduce((best, d) => (d.end - d.start > best.end - best.start ? d : best))
  check('Brusio circular viaduct: nine stone arches', !brusio.steel && brusio.arches.length === 9, `${brusio.arches.length} arches of ${brusio.arches.map((a) => (a.s1 - a.s0).toFixed(1)).join(', ')} m`)
  const stone = designs.filter((d) => !d.steel)
  console.log(
    `     ${stone.filter((d) => d.arches.length > 0).length} of ${stone.length} stone bridges have arches; ` +
      `${designs.length - stone.length} steel`,
  )
}
// The ballast foot is 2.4 m out, and a bridge's underside is 1.4 m under the curve.
{
  const P = line.points
  const cells = new Map<number, number[]>()
  const CELL = 50
  const key = (x: number, z: number) => Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)
  for (let k = 0; k + 1 < line.chainages.length; k++) {
    if (line.kinds[k] === 1 && line.kinds[k + 1] === 1) continue
    const list = cells.get(key(P[k * 3]!, P[k * 3 + 2]!)) ?? []
    list.push(k)
    cells.set(key(P[k * 3]!, P[k * 3 + 2]!), list)
  }
  const nearest = { d: Infinity, s: 0, y: 0 }
  const findNearest = (x: number, z: number) => {
    nearest.d = Infinity
    const cx = Math.floor(x / CELL)
    const cz = Math.floor(z / CELL)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const k of cells.get((cx + dx) * 100003 + cz + dz) ?? []) {
          const ax = P[k * 3]!
          const az = P[k * 3 + 2]!
          const ux = P[k * 3 + 3]! - ax
          const uz = P[k * 3 + 5]! - az
          const t = Math.min(1, Math.max(0, ((x - ax) * ux + (z - az) * uz) / (ux * ux + uz * uz || 1)))
          const d = Math.hypot(ax + ux * t - x, az + uz * t - z)
          if (d < nearest.d) {
            nearest.d = d
            nearest.s = line.chainages[k]! + (line.chainages[k + 1]! - line.chainages[k]!) * t
            nearest.y = P[k * 3 + 1]! + (P[k * 3 + 4]! - P[k * 3 + 1]!) * t
          }
        }
      }
    }
  }
  const designs = new Map(line.bridges.map((span) => [span, designBridge(line, field, span)]))
  let inCorridor = 0
  let overDeck = 0
  let worstDeck = -Infinity
  let samples = 0
  const crossings: string[] = []
  let offBridge = 0
  for (const ribbon of data.ribbons) {
    resnap(ribbon, field)
    const c = ribbon.centres
    const g = ribbon.ground
    const pos = ribbon.geometry.getAttribute('position')
    for (let s = 0; s + 1 < ribbon.widths.length; s++) {
      if (Math.hypot(c[s * 2 + 2]! - c[s * 2]!, c[s * 2 + 3]! - c[s * 2 + 1]!) > 12) continue
      const y0 = pos.getY(s * 2)
      const y1 = pos.getY(s * 2 + 2)
      for (let a = 0; a <= 8; a++) {
        const t = a / 8
        for (let b = 0; b <= 4; b++) {
          const u = b / 4
          const lx = g[s * 4]! + (g[s * 4 + 4]! - g[s * 4]!) * t
          const lz = g[s * 4 + 1]! + (g[s * 4 + 5]! - g[s * 4 + 1]!) * t
          const rx = g[s * 4 + 2]! + (g[s * 4 + 6]! - g[s * 4 + 2]!) * t
          const rz = g[s * 4 + 3]! + (g[s * 4 + 7]! - g[s * 4 + 3]!) * t
          findNearest(lx + (rx - lx) * u, lz + (rz - lz) * u)
          samples++
          if (nearest.d >= 3) continue
          const kind = line.kindAt(nearest.s)
          if (kind === 'open') inCorridor++
          else if (kind === 'bridge') {
            const over = y0 + (y1 - y0) * t - (nearest.y - 1.4)
            worstDeck = Math.max(worstDeck, over)
            if (over > 0) overDeck++
          }
        }
      }
      findNearest(c[s * 2]!, c[s * 2 + 1]!)
      if (nearest.d > 20) continue
      for (let k = 0; k + 1 < line.chainages.length; k++) {
        const ax = P[k * 3]!
        const az = P[k * 3 + 2]!
        const bx = P[k * 3 + 3]!
        const bz = P[k * 3 + 5]!
        if (Math.abs(ax - c[s * 2]!) > 30 || Math.abs(az - c[s * 2 + 1]!) > 30) continue
        const cx = c[s * 2]!
        const cz = c[s * 2 + 1]!
        const dx = c[s * 2 + 2]! - cx
        const dz = c[s * 2 + 3]! - cz
        const den = (bx - ax) * dz - (bz - az) * dx
        if (Math.abs(den) < 1e-9) continue
        const tt = ((cx - ax) * dz - (cz - az) * dx) / den
        const uu = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den
        if (tt < 0 || tt > 1 || uu < 0 || uu > 1) continue
        const at = line.chainages[k]! + (line.chainages[k + 1]! - line.chainages[k]!) * tt
        const kind = line.kindAt(at)
        if (kind === 'tunnel') continue
        const span = line.bridges.find((b) => at >= b.start && at <= b.end)
        const design = span ? designs.get(span)! : null
        const opening = design
          ? design.steel
            ? design.piers.every((pier) => pier.end !== 0 || Math.abs(pier.s - at) > pier.half + 1)
            : design.arches.some((arch) => at > arch.s0 + 1 && at < arch.s1 - 1)
          : false
        if (!opening) offBridge++
        crossings.push(`${ribbon.name} ${(at / 1000).toFixed(2)} km ${kind}${design ? (design.steel ? ' steel' : ` ${design.arches.length} arches`) : ''}${opening ? '' : ' CLOSED'}`)
      }
    }
  }
  check(
    'rivers: no water within 3 m of open track',
    inCorridor === 0,
    `${inCorridor} of ${samples} ribbon samples`,
  )
  check(
    'rivers: under a bridge the water stays below the deck underside',
    overDeck === 0,
    `${overDeck} samples over it, highest ${worstDeck.toFixed(2)} m relative to it`,
  )
  check(
    `rivers: all ${crossings.length} crossings of the track pass under a drawn bridge through an opening`,
    offBridge === 0,
    crossings.join('; '),
  )
}

await checkMountainShadows(data, check, next)

{
  const png = await decodePngRgba8(await fetchBytes('/data/relief.png'))
  check('relief.png is 512 by 512 RGBA', png.width === 512 && png.height === 512 && png.data.length === 512 * 512 * 4)
  const names = ['curvature', 'openness', 'flow', 'scree']
  for (let c = 0; c < 4; c++) {
    const values = Array.from({ length: png.width * png.height }, (_, k) => png.data[k * 4 + c]!).sort((a, b) => a - b)
    const p5 = values[Math.floor(values.length * 0.05)]!
    const p99 = values[Math.floor(values.length * 0.99)]!
    // Scree lies on a few per cent of the box only, so its spread shows at the top.
    check(`relief.png ${names[c]} spreads over its range`, p99 - p5 > 60, `5th ${p5}, 99th ${p99}`)
  }
  const painter = new GroundPainter(data.field, { forest: data.forest, glacier: data.glacier }, { x: -0.4, y: 0.8, z: 0.3 })
  const fine = buildChunkArrays(data.field, painter, 3, 4, 1, { x: 0, z: 0 })
  const half = buildChunkArrays(data.field, painter, 3, 4, 2, { x: 0, z: 0 })
  let worst = 0
  let spread = 0
  for (let l = 0; l < CHUNK_PIXELS / 2; l += 7) {
    for (let k = 0; k < CHUNK_PIXELS / 2; k += 5) {
      // Corner 0 of a quad's first face is the quad's own grid vertex at every level.
      const a = fine.terrain[(l * 2 * CHUNK_PIXELS + k * 2) * 2 * 3 * TERRAIN_ITEM_SIZE + 3]!
      const b = half.terrain[(l * (CHUNK_PIXELS / 2) + k) * 2 * 3 * TERRAIN_ITEM_SIZE + 3]!
      worst = Math.max(worst, Math.abs(a - b))
      spread = Math.max(spread, Math.abs(a - 32768))
    }
  }
  check('chunk levels paint a vertex with the same curvature', worst === 0 && spread > 8000, `worst ${worst}, largest off flat ${spread}`)
}
await checkDetail(data, fetchBytes, check, next)

terrain.dispose()
console.log(failures === 0 ? 'all passed' : `${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
