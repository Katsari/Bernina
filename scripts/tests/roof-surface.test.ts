/**
 * The drawn roof surface in Node: `roofSurfaceOf` against the roof model's
 * own triangles, moved as the roof material moves them, on a gable, a
 * hipped and a pyramid roof; and `BuildingLayout.roofSurfaceAt` on a small
 * laid-out village: roofs, a church tower, chimneys, a landmark's
 * footprint, and nothing past the eaves.
 * Run with `npm run test:roofs`.
 */
import { BuildingLayout, roofSurfaceOf, type BuildingParts, type InstanceArrays } from '../../app/engine/buildings/layout'
import { KIND } from '../../app/engine/buildings/styles'
import { Heightfield } from '../../app/engine/terrain/heightfield'
import { roofPrism } from '../../app/engine/systems/buildings/geometry'
import { RIDGE_CAP } from '../../app/engine/buildings/house-roof'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

/** Roof instances: centre, base Y, angle; length, rise, width; hip. */
function roofSet(roofs: { x: number; y: number; z: number; angle: number; length: number; rise: number; width: number; hip: number }[]): InstanceArrays {
  const n = roofs.length
  const set: InstanceArrays = { place: new Float32Array(n * 4), size: new Float32Array(n * 4), color: new Float32Array(n * 3), extra: { aRoof: { data: new Float32Array(n * 4), size: 4 } } }
  roofs.forEach((r, k) => {
    set.place.set([r.x, r.y, r.z, r.angle], k * 4)
    set.size.set([r.length, r.rise, r.width, 0], k * 4)
    set.extra.aRoof!.data.set([0, 0, r.hip, 0], k * 4)
  })
  return set
}

/** The roof model's triangles in world metres for instance `k`, as `createRoofMaterial` places them. */
function drawnTriangles(set: InstanceArrays, k: number): number[][] {
  const geometry = roofPrism()
  const p = geometry.getAttribute('position').array as Float32Array
  const ends = geometry.getAttribute('aRoofEnd').array as Float32Array
  const [px, py, pz, a] = set.place.slice(k * 4, k * 4 + 4)
  const [sx, sy, sz] = set.size.slice(k * 4, k * 4 + 3)
  const hip = set.extra.aRoof!.data[k * 4 + 2]!
  const c = Math.cos(a!)
  const s = Math.sin(a!)
  const tris: number[][] = []
  for (let v = 0; v < p.length / 3; v += 3) {
    if (ends[v]! > 0.5 && hip <= 0.01) continue
    const tri: number[] = []
    for (let j = 0; j < 3; j++) {
      const o = (v + j) * 3
      const y = p[o + 1]!
      const x = p[o]! * (y >= 0.99 ? 1 - hip : 1) * sx!
      const z = p[o + 2]! * sz!
      tri.push(px! + c * x - s * z, py! + y * sy!, pz! + s * x + c * z)
    }
    tris.push(tri)
  }
  geometry.dispose()
  // The near model's ridge cap, as `drawRoof` lays it along the ridge.
  const ridge = (sx! / 2) * (1 - hip)
  if (ridge > RIDGE_CAP.minRidge) {
    const e = hip > 0.01 ? 0 : RIDGE_CAP.past
    const low = py! + sy! - RIDGE_CAP.below
    const high = py! + sy! + RIDGE_CAP.above
    const w = (u: number, y: number, v: number): number[] => [px! + c * u - s * v, y, pz! + s * u + c * v]
    for (const side of [1, -1]) {
      const a = w(-ridge - e, low, side * RIDGE_CAP.half)
      const b = w(ridge + e, low, side * RIDGE_CAP.half)
      const t = w(ridge + e, high, 0)
      const d = w(-ridge - e, high, 0)
      tris.push([...a, ...b, ...t], [...a, ...t, ...d])
    }
  }
  return tris
}

/** Highest drawn triangle straight above or below (x, z), or -Infinity. */
function castDown(tris: number[][], x: number, z: number): number {
  let best = -Infinity
  for (const t of tris) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = t as [number, number, number, number, number, number, number, number, number]
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
    if (Math.abs(d) < 1e-9) continue
    const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d
    const l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d
    const l3 = 1 - l1 - l2
    if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue
    best = Math.max(best, l1 * ay + l2 * by + l3 * cy)
  }
  return best
}

const kinds = [
  { name: 'gable', hip: 0, angle: 0.4 },
  { name: 'hipped', hip: 0.6, angle: -1.1 },
  { name: 'pyramid', hip: 1, angle: 2.3 },
]
for (const kind of kinds) {
  const set = roofSet([{ x: 12, y: 1800, z: -7, angle: kind.angle, length: 11, rise: 3.2, width: 8.4, hip: kind.hip }])
  const tris = drawnTriangles(set, 0)
  let worst = 0
  let inside = 0
  let mismatch = 0
  for (let i = 0; i <= 40; i++) {
    for (let j = 0; j <= 40; j++) {
      const x = 12 + (i / 40 - 0.5) * 16
      const z = -7 + (j / 40 - 0.5) * 16
      const drawn = castDown(tris, x, z)
      const ours = roofSurfaceOf(set, 0, x, z)
      if (Number.isFinite(drawn) !== Number.isFinite(ours)) {
        // The outline itself may count on one side only.
        if (Math.abs((Number.isFinite(drawn) ? drawn : ours) - 1800) > 0.08) mismatch++
        continue
      }
      if (!Number.isFinite(ours)) continue
      inside++
      worst = Math.max(worst, Math.abs(drawn - ours))
    }
  }
  check(`a ${kind.name} roof's surface is the drawn roof, ridge cap included`, worst < 1e-3 && mismatch === 0 && inside > 300, `${inside} points, worst ${(worst * 1000).toFixed(2)} mm, ${mismatch} off the outline`)
}

// A small village on flat ground at 1000 m: houses, a church with its tower, and a landmark.
const SIZE = 64
const field = new Heightfield(SIZE, 8, new Float32Array(SIZE * SIZE).fill(1000))
const plan = [
  { x: 0, z: 0, w: 12, d: 9, a: 0.3, kind: KIND.house, hash: 101 },
  { x: 30, z: 5, w: 10, d: 8, a: -0.8, kind: KIND.house, hash: 2024 },
  { x: -40, z: 20, w: 22, d: 11, a: 1.2, kind: KIND.church, hash: 515 },
  { x: 60, z: -50, w: 14, d: 10, a: 0.5, kind: KIND.house, hash: 777 },
  { x: -10, z: -60, w: 9, d: 7, a: 2.0, kind: KIND.barn, hash: 4242 },
]
const n = plan.length
const parts: BuildingParts = {
  count: n,
  centres: new Float32Array(plan.flatMap((p) => [p.x, p.z])),
  size: new Float32Array(plan.flatMap((p) => [p.w, p.d])),
  angle: new Float32Array(plan.map((p) => p.a)),
  height: new Float32Array(n).fill(7),
  hashes: new Int32Array(plan.map((p) => p.hash)),
  flags: new Uint8Array(plan.map((p) => p.kind)),
  clearance: new Float32Array(n * 4).fill(6),
  eavesY: null,
  ridgeY: null,
}
const LANDMARK_TOP = 1030
const layout = new BuildingLayout(parts, field, { landmarkOf: (hash) => (hash === 777 ? 0 : -1), topOf: () => LANDMARK_TOP }).finish()

const roofs = layout.roofs
const instances = roofs.place.length / 4
const chimneys = layout.chimneys
function expected(x: number, z: number): number {
  let top = -Infinity
  for (let k = 0; k < instances; k++) top = Math.max(top, roofSurfaceOf(roofs, k, x, z))
  for (let k = 0; k < chimneys.place.length / 4; k++) {
    const a = chimneys.place[k * 4 + 3]!
    const dx = x - chimneys.place[k * 4]!
    const dz = z - chimneys.place[k * 4 + 2]!
    const u = dx * Math.cos(a) + dz * Math.sin(a)
    const v = -dx * Math.sin(a) + dz * Math.cos(a)
    const half = chimneys.size[k * 4]! / 2
    if (half > 0 && Math.abs(u) <= half && Math.abs(v) <= half) top = Math.max(top, chimneys.place[k * 4 + 1]! + chimneys.size[k * 4 + 1]!)
  }
  return top
}

let differ = 0
let onRoof = 0
for (let x = -80; x <= 80; x += 0.37) {
  for (let z = -80; z <= 40; z += 0.41) {
    if (Math.hypot(x - 60, z + 50) < 12) continue
    const got = layout.roofSurfaceAt(x, z)
    const want = expected(x, z)
    if (Number.isFinite(want)) onRoof++
    if (got !== want) differ++
  }
}
check('the layout reads every roof, tower roof and chimney top', differ === 0 && onRoof > 500, `${onRoof} points on roofs, ${differ} differ`)
check('the church has a tower roof', layout.towerOf[2]! >= 0)
const steeple = layout.towerOf[2]!
const steepleTop = roofs.place[steeple * 4 + 1]! + roofs.size[steeple * 4 + 1]!
check('the tower roof rises to its point', Math.abs(layout.roofSurfaceAt(roofs.place[steeple * 4]!, roofs.place[steeple * 4 + 2]!) - steepleTop) < 1e-3, `${(steepleTop - 1000).toFixed(1)} m up`)
let chimneysSeen = 0
for (let k = 0; k < chimneys.place.length / 4; k++) {
  if (!(chimneys.size[k * 4]! > 0)) continue
  chimneysSeen++
  const top = chimneys.place[k * 4 + 1]! + chimneys.size[k * 4 + 1]!
  check(`chimney ${k} stands out of its roof`, layout.roofSurfaceAt(chimneys.place[k * 4]!, chimneys.place[k * 4 + 2]!) === top)
}
check('the village has chimneys', chimneysSeen > 0)

// Past the eaves: 0.3 m beyond a roof's long edge there is no roof, but the flyer's floor is still there.
{
  const k = 0
  const a = roofs.place[k * 4 + 3]!
  const halfWidth = roofs.size[k * 4 + 2]! / 2
  const x = roofs.place[k * 4]! - Math.sin(a) * (halfWidth + 0.3)
  const z = roofs.place[k * 4 + 2]! + Math.cos(a) * (halfWidth + 0.3)
  check('no roof just past the eaves', layout.roofSurfaceAt(x, z) === -Infinity)
  check('the flyer still keeps above the eaves there', layout.topAt(x, z) > 1000)
  const xi = roofs.place[k * 4]! - Math.sin(a) * (halfWidth - 0.05)
  const zi = roofs.place[k * 4 + 2]! + Math.cos(a) * (halfWidth - 0.05)
  check('the roof just inside the eaves is near the eaves height', Math.abs(layout.roofSurfaceAt(xi, zi) - roofs.place[k * 4 + 1]!) < 0.1)
}

// The landmark keeps its top over its own footprint only.
check('a landmark has its top over its footprint', layout.roofSurfaceAt(60, -50) === LANDMARK_TOP)
const lc = Math.cos(0.5)
const ls = Math.sin(0.5)
check('and nothing 1 m past its wall', layout.roofSurfaceAt(60 - ls * 6, -50 + lc * 6) === -Infinity)
check('where the flyer still keeps above it', layout.topAt(60 - ls * 6, -50 + lc * 6) === LANDMARK_TOP)

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall roof surface checks passed')
