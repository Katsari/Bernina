// Run with `npm run test:falls`.
import { readFileSync } from 'node:fs'
import type { BufferAttribute } from 'three/webgpu'
import { toWorld } from '../../app/engine/geo'
import { buildFallGeometry, LIFT, placeFalls, type FallGeometry, type FallGround } from '../../app/engine/systems/waterfalls/geometry'
import { shapedPixels } from '../../app/engine/systems/terrain/detail'
import { decodeDetailTile } from '../../app/engine/terrain/detail-build'
import type { DetailIndex } from '../../app/engine/terrain/detail-field'
import { ReliefTiles } from '../../app/engine/terrain/relief-tiles'
import { FALL_SITES, findFallsIn, MIN_DROP, PALU_STREAM, RUN, STEP } from '../../app/engine/waterfalls/sites'
import { FALL_NEAR, FALL_SILENT, fallGain, fallMiddles, hearFalls } from '../../app/engine/waterfalls/sound'
import { loadWorldData } from '../../app/engine/world-data'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { createFallSprayMaterial, createRiverMistMaterial, createWaterfallMaterial } from '../../app/engine/materials/nodes/waterfalls'

const MIN_GRADE = 0.25
const ON_GROUND = 1
/** The Palü falls, 1925 m to 1690 m: no mapped point exists, so this is the stream's steep step below the lake outlet. */
const PALU = { lat: 46.3698, lon: 10.0276 }
const PALU_REACH = 400

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const data = await loadWorldData(fetchBytes)
const field = data.field
const ground = (x: number, z: number) => field.sampleHeight(x, z)

const found = findFallsIn(data)
check('sites.json matches the data (else run npm run falls)', JSON.stringify(found) === JSON.stringify(FALL_SITES), `${FALL_SITES.length} falls`)
check('at least one fall', FALL_SITES.length > 0)

const palu = FALL_SITES[0]
const target = toWorld(PALU.lat, PALU.lon)
if (palu) {
  const m = (palu.points.length >> 2) * 2
  const off = Math.hypot(palu.points[m]! - target.x, palu.points[m + 1]! - target.z)
  check('the Palü falls come first', palu.name === PALU_STREAM, palu.name)
  check(`the Palü falls are within ${PALU_REACH} m of the step below Lago Palü`, off < PALU_REACH, `${off.toFixed(0)} m, drop ${palu.drop} m`)
}

const window = RUN / STEP
for (const site of FALL_SITES) {
  const n = site.points.length / 2
  const h = Array.from({ length: n }, (_, k) => ground(site.points[k * 2]!, site.points[k * 2 + 1]!))
  let peak = 0
  for (let k = 0; k + window < n; k++) peak = Math.max(peak, h[k]! - h[k + window]!)
  if (n <= window) peak = h[0]! - h[n - 1]!
  const grade = (h[0]! - h[n - 1]!) / ((n - 1) * STEP)
  check(
    `${site.name}: steep`,
    peak > MIN_DROP && grade > MIN_GRADE,
    `${peak.toFixed(0)} m in ${RUN} m, mean grade ${grade.toFixed(2)}, ${((n - 1) * STEP).toFixed(0)} m long`,
  )
}

/** Draped: the cut is not drawn anywhere. */
const draped = (height: (x: number, z: number) => number): FallGround => ({ height, weight: () => 0, sheet: () => NaN, pool: () => NaN })

/** Largest gap between the sheet's first and last rows and the ground, and between any sheet edge and the ground, in metres. */
function offGround(geometry: FallGeometry): { ends: number; edges: number } {
  const position = geometry.ribbon.getAttribute('position') as BufferAttribute
  const index = geometry.ribbon.getIndex()!
  const p = position.array as Float32Array
  const at = (v: number, k: number) => p[v * 3 + k]!
  const sheet = (v: number) => geometry.pointOf[v]! >= 0 && Math.abs(geometry.acrossOf[v]!) <= 1
  let ends = 0
  for (let v = 0; v < position.count; v++) {
    if (!sheet(v) || geometry.acrossOf[v] !== 0) continue
    const i = geometry.pointOf[v]!
    const last = v + 9 >= position.count || geometry.pointOf[v + 9]! <= i
    if (i === 0 || last) ends = Math.max(ends, Math.abs(at(v, 1) - ground(at(v, 0), at(v, 2))))
  }
  let edges = 0
  for (let t = 0; t < index.count; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = index.getX(t + e)
      const b = index.getX(t + ((e + 1) % 3))
      if (!sheet(a) || !sheet(b)) continue
      for (const s of [0, 0.25, 0.5, 0.75]) {
        const x = at(a, 0) + (at(b, 0) - at(a, 0)) * s
        const y = at(a, 1) + (at(b, 1) - at(a, 1)) * s
        const z = at(a, 2) + (at(b, 2) - at(a, 2)) * s
        edges = Math.max(edges, Math.abs(y - ground(x, z)))
      }
    }
  }
  return { ends, edges }
}

const built = buildFallGeometry(FALL_SITES, draped(ground))
const laid = offGround(built)
check(`past the patches, sheet tops and feet on the ground within ${ON_GROUND} m`, laid.ends <= ON_GROUND, `${laid.ends.toFixed(2)} m (lift ${LIFT} m)`)
check(`past the patches, every sheet edge on the ground within ${ON_GROUND} m`, laid.edges <= ON_GROUND, `${laid.edges.toFixed(2)} m`)

// Built on ground 5 m too high, then told the ground changed: it must follow.
const raisedGeometry = buildFallGeometry(FALL_SITES, draped((x, z) => ground(x, z) + 5))
check('a change of ground moves the falls', placeFalls(raisedGeometry, draped(ground), -Infinity, -Infinity, Infinity, Infinity))
const moved = offGround(raisedGeometry)
check('the sheets follow a change of ground', moved.ends <= ON_GROUND && moved.edges <= ON_GROUND, `${moved.edges.toFixed(2)} m`)
const box = raisedGeometry.ribbon.boundingSphere!
check('a change of ground away from every fall moves nothing', !placeFalls(raisedGeometry, draped(ground), box.center.x + box.radius + 10, 0, box.center.x + box.radius + 20, 10))
check('spray at every fall foot', new Set(raisedGeometry.puffFall).size === FALL_SITES.length && raisedGeometry.spray.instanceCount > 0, `${raisedGeometry.spray.instanceCount} puffs`)
raisedGeometry.ribbon.dispose()
raisedGeometry.spray.dispose()

// Where the cut is drawn, every fall is set into the ground: its sheet in a notch, its pool level and under its rim.
{
  const index = JSON.parse(readFileSync('public/data/detail/index.json', 'utf8')) as DetailIndex
  const shore = data.shore
  const shaped = shapedPixels(field.size, [...data.corridor.tiles, ...shore.lakes, ...shore.rivers, ...data.roadCorridor.shaped], [...shore.fixed, ...shore.channel])
  const relief = new ReliefTiles(field, index.grid, index.tilePixels, index.perPixel, index.tiles, shaped)
  for (const [tr, tc] of index.tiles) relief.add(tr, tc, await decodeDetailTile(await fetchBytes(`/data/detail/r${tr}c${tc}.png`), index.encoding, index.samples))
  const plan = data.channels
  plan.relief = relief
  const cutGround: FallGround = {
    height: (x, z) => plan.natural(x, z),
    weight: () => 1,
    sheet: (f, i, across) => plan.fallSurface(f, i, across),
    pool: (f) => plan.fallCut(f)?.pool.surface ?? NaN,
  }
  const cut = buildFallGeometry(FALL_SITES, cutGround)
  const p = cut.ribbon.getAttribute('position').array as Float32Array
  let shallowest = Infinity
  let risesDown = 0
  let prev = new Map<number, number>()
  for (let v = 0; v < cut.pointOf.length; v++) {
    if (cut.pointOf[v]! < 0 || cut.acrossOf[v] !== 0) continue
    shallowest = Math.min(shallowest, plan.natural(p[v * 3]!, p[v * 3 + 2]!) - p[v * 3 + 1]!)
    const f = cut.fallOf[v]!
    const before = prev.get(f)
    if (before !== undefined && p[v * 3 + 1]! > before + 1e-4) risesDown++
    prev.set(f, p[v * 3 + 1]!)
  }
  check('every sheet lies in a notch at least half a metre under the ground it pours over', shallowest >= 0.5, `${shallowest.toFixed(2)} m at the shallowest`)
  check('no sheet rises downstream', risesDown === 0, `${risesDown} rises`)
  let pools = 0
  let under = 0
  for (let f = 0; f < FALL_SITES.length; f++) {
    const pool = plan.fallCut(f)!.pool
    let rim = Infinity
    for (let k = 0; k < 16; k++) rim = Math.min(rim, plan.natural(pool.x + Math.cos(k * 0.3927) * (pool.radius + 1.2), pool.z + Math.sin(k * 0.3927) * (pool.radius + 1.2)))
    pools++
    if (pool.surface <= rim - 0.3) under++
  }
  check('every plunge pool lies under the ground round its rim', under === pools, `${under} of ${pools}`)
  cut.ribbon.dispose()
  cut.spray.dispose()
}

const frame = createFrameUniforms()
const materials = [createWaterfallMaterial(frame), createFallSprayMaterial(frame), createRiverMistMaterial(frame)]
check('the fall, spray and mist materials build, blended without depth writes', materials.every((m) => m.material.transparent && !m.material.depthWrite && m.material.opacityNode !== null))
for (const m of materials) m.dispose()
frame.dispose()

const distances = [5, FALL_NEAR, 50, 100, 200, 400, 800, 1100, FALL_SILENT - 1, FALL_SILENT, 3000]
const gains = distances.map((d) => fallGain(d, 100, 0))
let falling = true
for (let k = 2; k < gains.length - 2; k++) if (!(gains[k]! < gains[k - 1]!)) falling = false
check('the roar falls with distance', falling, gains.map((g) => g.toFixed(3)).join(' '))
check('silent past the silent distance', gains[gains.length - 2] === 0 && gains[gains.length - 1] === 0)
check('quieter in winter', fallGain(100, 100, 1) < fallGain(100, 100, 0) * 0.5)
if (palu) {
  const middles = fallMiddles(FALL_SITES, ground)
  const heard = { gain: 0, pan: 0, distance: 0 }
  const x = middles[0]!
  const y = middles[1]!
  const z = middles[2]!
  const at = (d: number) => hearFalls(middles, FALL_SITES, x + d, y + 20, z, 1, 0, 0, heard).gain
  const near = at(0)
  const mid = at(500)
  const far = at(2500)
  check('the Palü falls heard close, fainter at 500 m, silent at 2.5 km', near > mid && mid > 0 && far === 0, `${near.toFixed(3)} ${mid.toFixed(3)} ${far.toFixed(3)}`)
}

if (failures > 0) {
  console.log(`${failures} failed`)
  process.exit(1)
}
console.log('all passed')
