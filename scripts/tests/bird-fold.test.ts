/**
 * The folded eagle's shape, standing and perched, measured on the skinned
 * near model in the bird's frame (metres, y up, z forward):
 * - no paunch: the front of the thigh feather masses sits at least 6 cm
 *   behind the front of the breast (the trunk, not the neck or head);
 * - the folded wingtips lie on the tail, at least 3 cm short of its tip and
 *   no more than 2 cm above its top surface there, both measured in the
 *   tail's own frame, since the perched tail hangs;
 * - the folded flight feathers lie flush: no point stands more than 2 cm off
 *   the body, the covert shell, the tail or another folded flight feather
 *   beneath it;
 * - no hollow under the jaw: in profile, the chin just under the bill sits
 *   no more than 1 cm behind the front of the neck below it;
 * - the breast is one smooth curve: along the underside's midline from the
 *   belly to the throat no two neighbouring rings turn more than 15 degrees
 *   apart, and over the breast every ring turns outward by 3 degrees or
 *   more, so no stretch of it is flat;
 * - the gape lies on the face: every gape point within 1.5 mm of the face
 *   surface, its band no more than 3 mm under the mouth line, ending under
 *   the eye between its middle and its front; no part of the upper mandible
 *   or gape hangs below the chin and lower mandible;
 * - the throat is one line: under the head, up to the chin, its underside rises
 *   and runs forward the whole way, with no lobe hanging under the head;
 * - looking over the shoulder (the head turned 105 degrees and down 34)
 *   stretches the throat and neck skin by 1 cm at most and folds no more
 *   than 60 of its small triangles over.
 */
import { buildEagleMesh } from '../../app/engine/bird/model'
import { neckFullness } from '../../app/engine/bird/fold-morph'
import { POSES, forwardKinematics, solvePose } from '../../app/engine/bird/pose'
import { skinMesh } from '../../app/engine/bird/skinning'
import { EYE, GAPE } from '../../app/engine/bird/body'
import { SURFACE } from '../../app/engine/bird/surfaces'
import { SKELETON, jointIndex } from '../../app/engine/bird/skeleton'
import { quatConjugate, quatMul, quatRotate, type Quat, type Vec3 } from '../../app/engine/bird/vec'

let failed = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}

const mesh = buildEagleMesh(2)
const n = mesh.positions.length / 3
const code = (v: number) => Math.round(mesh.surfaces[v * 4]!)
const flight = (c: number) => c === SURFACE.primary || c === SURFACE.secondary || c === SURFACE.scapular
const under = (c: number) => c === SURFACE.body || c === SURFACE.wingBase || c === SURFACE.rectrix || c === SURFACE.tailCovert || c === SURFACE.covert

for (const name of ['standing', 'perched'] as const) {
  const pose = POSES[name]
  const world = forwardKinematics(solvePose(pose))
  const p = skinMesh(mesh, world, undefined, [pose.wingL.fold, pose.wingR.fold, neckFullness(pose)])
  const trunk = new Set([jointIndex('root'), jointIndex('chest')])
  let chest = -Infinity
  let thigh = -Infinity
  for (let v = 0; v < n; v++) {
    const c = code(v)
    if (c === SURFACE.body && trunk.has(mesh.skinIndices[v * 4]!) && mesh.skinWeights[v * 4]! > 0.5) chest = Math.max(chest, p[v * 3 + 2]!)
    if (c === SURFACE.trouser) thigh = Math.max(thigh, p[v * 3 + 2]!)
  }
  // The tail's frame: from its joint toward its tip, and its upper side's normal.
  const t = jointIndex('tail')
  const base: Vec3 = [world.positions[t * 3]!, world.positions[t * 3 + 1]!, world.positions[t * 3 + 2]!]
  const q: Quat = [world.rotations[t * 4]!, world.rotations[t * 4 + 1]!, world.rotations[t * 4 + 2]!, world.rotations[t * 4 + 3]!]
  const axis = quatRotate(q, [0, 0, -1])
  const up = quatRotate(q, [0, 1, 0])
  const along = (v: number) => (p[v * 3]! - base[0]) * axis[0] + (p[v * 3 + 1]! - base[1]) * axis[1] + (p[v * 3 + 2]! - base[2]) * axis[2]
  const height = (v: number) => (p[v * 3]! - base[0]) * up[0] + (p[v * 3 + 1]! - base[1]) * up[1] + (p[v * 3 + 2]! - base[2]) * up[2]
  let tip = -1
  let tail = -Infinity
  for (let v = 0; v < n; v++) {
    if (code(v) === SURFACE.primary && (tip < 0 || along(v) > along(tip))) tip = v
    if (code(v) === SURFACE.rectrix) tail = Math.max(tail, along(v))
  }
  let tailTop = -Infinity
  for (let v = 0; v < n; v++) if (code(v) === SURFACE.rectrix && Math.abs(along(v) - along(tip)) < 0.015) tailTop = Math.max(tailTop, height(v))
  check(`${name}: no paunch, the thighs 6 cm or more behind the breast's front`, chest - thigh >= 0.06, `${((chest - thigh) * 100).toFixed(1)} cm`)
  check(`${name}: folded wingtips 3 cm or more short of the tail tip`, tail - along(tip) >= 0.03, `${((tail - along(tip)) * 100).toFixed(1)} cm`)
  check(`${name}: folded wingtips on the tail, within 2 cm above its top`, height(tip) - tailTop <= 0.02 && height(tip) - tailTop >= -0.02, `${((height(tip) - tailTop) * 100).toFixed(1)} cm`)
  // The chin in profile: the most forward feathered point just under the bill against the front of the neck 2 to 4 cm lower, on the midline.
  let billBottom = Infinity
  for (let v = 0; v < n; v++) if (code(v) === SURFACE.bill && Math.abs(p[v * 3]!) < 0.02) billBottom = Math.min(billBottom, p[v * 3 + 1]!)
  const feathered = (c: number) => c === SURFACE.body || c === SURFACE.hackle || c === SURFACE.contour
  const frontBetween = (low: number, high: number) => {
    let front = -Infinity
    for (let v = 0; v < n; v++) {
      const y = p[v * 3 + 1]!
      if (feathered(code(v)) && Math.abs(p[v * 3]!) < 0.02 && y >= low && y <= high) front = Math.max(front, p[v * 3 + 2]!)
    }
    return front
  }
  const chin = frontBetween(billBottom - 0.015, billBottom)
  const foreneck = frontBetween(billBottom - 0.04, billBottom - 0.02)
  check(`${name}: no hollow under the jaw, the chin within 1 cm of the front of the neck`, chin - foreneck >= -0.01, `${((chin - foreneck) * 100).toFixed(1)} cm`)
  // Flush: every folded flight feather point near some surface beneath it, on a coarse grid for speed.
  const cell = 0.02
  const grid = new Map<string, number[]>()
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`
  for (let v = 0; v < n; v++) {
    if (!under(code(v)) && !flight(code(v))) continue
    const k = key(p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!)
    const list = grid.get(k) ?? []
    list.push(v)
    grid.set(k, list)
  }
  // The surfaces' vertices lie up to 2 cm apart, so each of their triangles also adds its middle, or the distance to the surface would be overstated.
  const centres: number[] = []
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t]!, b = mesh.indices[t + 1]!, c = mesh.indices[t + 2]!
    if (!under(code(a))) continue
    const x = (p[a * 3]! + p[b * 3]! + p[c * 3]!) / 3, y = (p[a * 3 + 1]! + p[b * 3 + 1]! + p[c * 3 + 1]!) / 3, z = (p[a * 3 + 2]! + p[b * 3 + 2]! + p[c * 3 + 2]!) / 3
    const k = key(x, y, z)
    const list = grid.get(k) ?? []
    list.push(-1 - centres.length / 3)
    centres.push(x, y, z)
    grid.set(k, list)
  }
  let worst = 0
  let at = ''
  for (let v = 0; v < n; v++) {
    if (!flight(code(v))) continue
    const x = p[v * 3]!, y = p[v * 3 + 1]!, z = p[v * 3 + 2]!
    let near = Infinity
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell)
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const u of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
        if (u < 0) {
          const c = (-1 - u) * 3
          near = Math.min(near, Math.hypot(centres[c]! - x, centres[c + 1]! - y, centres[c + 2]! - z))
          continue
        }
        // Another point of the same feather card does not count: its seed and code match.
        if (code(u) === code(v) && mesh.surfaces[u * 4 + 1] === mesh.surfaces[v * 4 + 1] && Math.sign(mesh.positions[u * 3]!) === Math.sign(mesh.positions[v * 3]!)) continue
        near = Math.min(near, Math.hypot(p[u * 3]! - x, p[u * 3 + 1]! - y, p[u * 3 + 2]! - z))
      }
    }
    if (Math.min(near, 0.03) > worst) {
      worst = Math.min(near, 0.03)
      at = `${['', 'primary', 'secondary', 'tertial'][code(v)] ?? code(v)} ${(mesh.featherUvs[v * 3]! * 100).toFixed(0)} % along, at (${(x * 100).toFixed(0)}, ${(y * 100).toFixed(0)}, ${(z * 100).toFixed(0)}) cm`
    }
  }
  check(`${name}: folded flight feathers lie flush, within 2 cm of what is beneath them`, worst <= 0.02, `${worst >= 0.03 ? 'over 3' : (worst * 100).toFixed(1)} cm, worst: ${at}`)
  breast(name, p)
  gape(name, p, world)
  throat(name, p, world)
  headTurn(name)
}

/** A skinned point in the head's own bind frame, so the face and throat are measured where the model draws them whatever the head's pose. */
function headLocal(p: Float32Array, world: ReturnType<typeof forwardKinematics>): (v: number) => Vec3 {
  const h = jointIndex('head')
  const q = quatConjugate([world.rotations[h * 4]!, world.rotations[h * 4 + 1]!, world.rotations[h * 4 + 2]!, world.rotations[h * 4 + 3]!])
  const bind = SKELETON[h]!.head
  return (v) => {
    const r = quatRotate(q, [p[v * 3]! - world.positions[h * 3]!, p[v * 3 + 1]! - world.positions[h * 3 + 1]!, p[v * 3 + 2]! - world.positions[h * 3 + 2]!])
    return [r[0] + bind[0], r[1] + bind[1], r[2] + bind[2]]
  }
}

/** The underside's midline vertices, in order along the spine from the vent. */
function undersideLine(): { v: number; z: number }[] {
  const line: { v: number; along: number; z: number }[] = []
  for (let v = 0; v < n; v++) if (code(v) === SURFACE.body && Math.abs(mesh.positions[v * 3]!) < 1e-6 && mesh.featherUvs[v * 3 + 1]! > 0.01) line.push({ v, along: mesh.featherUvs[v * 3]!, z: mesh.positions[v * 3 + 2]! })
  return line.sort((a, b) => a.along - b.along)
}

function throat(name: string, p: Float32Array, world: ReturnType<typeof forwardKinematics>): void {
  // Under the head, from the throat to the chin, the underside rises and runs forward the whole way: a lobe hanging under the eye would drop and turn back.
  const local = headLocal(p, world)
  const line = undersideLine().filter((q) => q.z >= 0.27).map((q) => local(q.v))
  let drop = 0
  let back = 0
  for (let i = 1; i < line.length; i++) {
    drop = Math.max(drop, line[i - 1]![1] - line[i]![1])
    back = Math.max(back, line[i - 1]![2] - line[i]![2])
  }
  check(`${name}: the throat is one line to the chin, no lobe under the head`, drop <= 0.002 && back <= 0.001, `largest drop ${(drop * 1000).toFixed(1)} mm, largest step back ${(back * 1000).toFixed(1)} mm`)
}

function headTurn(name: 'standing' | 'perched'): void {
  // The idle look over the shoulder, the head's widest turn: the throat and neck skin stretches and folds little.
  const still = POSES[name]
  const turned = { ...still, headYaw: still.headYaw + 105, headPitch: still.headPitch - 34 }
  const skinAt = (pose: typeof still) => {
    const w = forwardKinematics(solvePose(pose))
    return { w, p: skinMesh(mesh, w, undefined, [pose.wingL.fold, pose.wingR.fold, neckFullness(pose)]) }
  }
  const a = skinAt(still)
  const b = skinAt(turned)
  const rot = (w: ReturnType<typeof forwardKinematics>, j: number): Quat => [w.rotations[j * 4]!, w.rotations[j * 4 + 1]!, w.rotations[j * 4 + 2]!, w.rotations[j * 4 + 3]!]
  const normal = (p: Float32Array, i: number, j: number, k: number): Vec3 => {
    const u = [p[j * 3]! - p[i * 3]!, p[j * 3 + 1]! - p[i * 3 + 1]!, p[j * 3 + 2]! - p[i * 3 + 2]!]
    const w = [p[k * 3]! - p[i * 3]!, p[k * 3 + 1]! - p[i * 3 + 1]!, p[k * 3 + 2]! - p[i * 3 + 2]!]
    return [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!]
  }
  const length = (p: Float32Array, i: number, j: number) => Math.hypot(p[i * 3]! - p[j * 3]!, p[i * 3 + 1]! - p[j * 3 + 1]!, p[i * 3 + 2]! - p[j * 3 + 2]!)
  let growth = 0
  let inverted = 0
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [i, j, k] = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!]
    if (code(i) !== SURFACE.body || mesh.positions[i * 3 + 2]! <= 0.18) continue
    for (const [x, y] of [[i, j], [j, k], [k, i]] as const) growth = Math.max(growth, length(b.p, x, y) - length(a.p, x, y))
    // Each triangle compared in the frame of its main bone, so turning with the head does not count as turning over.
    const bone = mesh.skinIndices[i * 4]!
    const before = normal(a.p, i, j, k)
    const after = quatRotate(quatMul(rot(a.w, bone), quatConjugate(rot(b.w, bone))), normal(b.p, i, j, k))
    if (before[0] * after[0] + before[1] * after[1] + before[2] * after[2] < 0) inverted++
  }
  check(`${name}: looking over the shoulder opens no gap in the throat`, growth <= 0.01 && inverted <= 60, `skin stretches up to ${(growth * 1000).toFixed(1)} mm, ${inverted} small triangles fold over`)
}

/** Turn in degrees at each inner point of a profile of (y, z) points; positive bends toward +z then down, outward for an underside running forward. */
function turns(points: [number, number][]): number[] {
  const out: number[] = []
  for (let i = 1; i + 1 < points.length; i++) {
    const a = Math.atan2(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1])
    const b = Math.atan2(points[i + 1]![0] - points[i]![0], points[i + 1]![1] - points[i]![1])
    out.push((((b - a) * 180) / Math.PI + 540) % 360 - 180)
  }
  return out
}

function breast(name: string, p: Float32Array): void {
  const line = undersideLine()
  const profile = (from: number, to: number) => line.filter((q) => q.z >= from && q.z <= to).map((q): [number, number] => [p[q.v * 3 + 1]!, p[q.v * 3 + 2]!])
  const all = turns(profile(-0.03, 0.21))
  const sharpest = Math.max(...all.map(Math.abs))
  check(`${name}: breast profile has no crease, belly to throat`, sharpest <= 15, `sharpest turn ${sharpest.toFixed(1)} degrees between neighbouring rings`)
  const inward = Math.min(...turns(profile(0.04, 0.185)))
  check(`${name}: breast profile bends outward all the way, with no flat stretch`, inward >= 3, `least turn ${inward.toFixed(1)} degrees`)
}

function gape(name: string, p: Float32Array, world: ReturnType<typeof forwardKinematics>): void {
  const local = headLocal(p, world)
  const face: Vec3[] = []
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const tri = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!]
    if (tri.every((v) => code(v) === SURFACE.body && mesh.positions[v * 3 + 2]! > 0.26 && mesh.positions[v * 3]! > 0)) face.push(...tri.map(local))
  }
  // How far out the face lies at (y, z) on the left, by a ray along x through its triangles; -1 where it has none.
  const faceAt = (y: number, z: number) => {
    let best = -1
    for (let i = 0; i < face.length; i += 3) {
      const [a, b, c] = [face[i]!, face[i + 1]!, face[i + 2]!]
      const det = (b[1] - a[1]) * (c[2] - a[2]) - (c[1] - a[1]) * (b[2] - a[2])
      if (Math.abs(det) < 1e-14) continue
      const u = ((y - a[1]) * (c[2] - a[2]) - (c[1] - a[1]) * (z - a[2])) / det
      const w = ((b[1] - a[1]) * (z - a[2]) - (y - a[1]) * (b[2] - a[2])) / det
      if (u >= 0 && w >= 0 && u + w <= 1) best = Math.max(best, a[0] + u * (b[0] - a[0]) + w * (c[0] - a[0]))
    }
    return best
  }
  const isGape = (v: number) => code(v) === SURFACE.bill && mesh.surfaces[v * 4 + 2] === 1
  let off = 0
  let below = 0
  let back = Infinity
  const slope = (GAPE.end[0] - GAPE.corner[0]) / (GAPE.end[1] - GAPE.corner[1])
  for (let v = 0; v < n; v++) {
    if (!isGape(v) || mesh.positions[v * 3]! <= 0) continue
    const [x, y, z] = local(v)
    const surface = faceAt(y, z)
    off = Math.max(off, surface < 0 ? Infinity : Math.abs(x - surface))
    below = Math.max(below, GAPE.corner[0] + (z - GAPE.corner[1]) * slope - y)
    back = Math.min(back, z)
  }
  check(`${name}: gape lies on the face, within 1.5 mm of it`, off <= 0.0015, `${off === Infinity ? 'off the face' : `${(off * 1000).toFixed(1)} mm`}`)
  check(`${name}: gape no more than 3 mm under the mouth line`, below <= 0.003, `${(below * 1000).toFixed(1)} mm`)
  let eyeFront = -Infinity
  for (let v = 0; v < n; v++) if (code(v) === SURFACE.eye && mesh.surfaces[v * 4 + 1] === 0 && mesh.positions[v * 3]! > 0) eyeFront = Math.max(eyeFront, local(v)[2])
  check(`${name}: gape ends under the eye, between its middle and its front`, back >= EYE.centre[2] && back <= eyeFront, `end z ${(back * 100).toFixed(2)} cm, eye ${(EYE.centre[2] * 100).toFixed(2)} to ${(eyeFront * 100).toFixed(2)} cm`)
  // The jaw line: the lowest point of the chin and the lower mandible across the bird at each place along it, from the face to the cere's front, against the upper mandible's outer walls and the gape. The hook hangs past the lower mandible's tip by nature, so it is left out.
  const jaw: Vec3[] = []
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const tri = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!]
    if (tri.every((v) => (code(v) === SURFACE.bill && mesh.surfaces[v * 4 + 1] === 1) || (code(v) === SURFACE.body && mesh.positions[v * 3 + 2]! > 0.26))) jaw.push(...tri.map(local))
  }
  const floorAt = (z: number) => {
    let low = Infinity
    for (let i = 0; i < jaw.length; i += 3) {
      for (const [a, b] of [[jaw[i]!, jaw[i + 1]!], [jaw[i + 1]!, jaw[i + 2]!], [jaw[i + 2]!, jaw[i]!]] as const) {
        if ((a[2] - z) * (b[2] - z) > 0 || a[2] === b[2]) continue
        low = Math.min(low, a[1] + ((z - a[2]) / (b[2] - a[2])) * (b[1] - a[1]))
      }
    }
    return low
  }
  let hang = -Infinity
  for (let v = 0; v < n; v++) {
    const outer = code(v) === SURFACE.bill && mesh.surfaces[v * 4 + 1] === 0 && (isGape(v) || mesh.featherUvs[v * 3 + 2]! >= 0)
    if (!outer) continue
    const [, y, z] = local(v)
    if (z > GAPE.corner[1] + 0.01) continue
    hang = Math.max(hang, floorAt(z) - y)
  }
  check(`${name}: nothing of the upper bill or gape hangs below the jaw line`, hang <= 0, `${(hang * 1000).toFixed(1)} mm`)
}
console.log(failed ? `${failed} fold check(s) failed` : '\nall fold checks passed')
if (failed) process.exit(1)
