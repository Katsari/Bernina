// Run with `npm run test:trains`. The train interiors as a rider sees them:
// no outside showing except through glass, knee room in facing bays, and no
// part standing inside another.
import { type InstancedMesh, Matrix4, Vector3 } from 'three/webgpu'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { RideInteriors } from '../../app/engine/systems/cameras/interiors'
import { standInInteriorModels } from '../../app/engine/train/stand-in-models'
import { carPlan, insideWalk, seatBox, STANDING_EYE, VARIANTS, type Box, type CarPlan } from '../../app/engine/train/interiors/plans'
import { buildSeat } from '../../app/engine/train/interiors/seats'
import { seatEye } from '../../app/engine/systems/cameras/walker'
import { coplanarOverlaps, sphereDirections, TriangleSoup } from './rays'

const started = performance.now()
let failures = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
}

const SOLID = 0
const GLASS = 1

/** Eyes to look from: standing on a 0.4 m grid over the walkable floor, and every seated eye. */
function eyes(plan: CarPlan): Vector3[] {
  const out: Vector3[] = []
  for (let z = -plan.half; z <= plan.half; z += 0.4) {
    for (let x = -plan.wall; x <= plan.wall; x += 0.2) {
      // The gangway passages lead out of the car; their far end is the next car's business.
      if (Math.abs(z) > Math.abs(plan.ends[z < 0 ? 0 : 1].wall) - 0.2) continue
      if (insideWalk(plan, x, z)) out.push(new Vector3(x, plan.floor(z) + STANDING_EYE, z))
    }
  }
  for (const seat of plan.seats) out.push(seatEye(plan, seat, new Vector3()))
  return out
}

/** The first thing past the car's inner bounds a leaking ray reaches, rounded, for the report. */
function leakAt(o: Vector3, d: readonly number[], plan: CarPlan): string {
  let t = 0
  const p = new Vector3()
  while (t < 6) {
    t += 0.01
    p.set(o.x + d[0]! * t, o.y + d[1]! * t, o.z + d[2]! * t)
    if (Math.abs(p.x) > plan.wall + 0.15 || p.y > plan.ceiling + 0.35 || p.y < plan.floor(p.z) - 0.05 || Math.abs(p.z) > plan.half) break
  }
  return `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}`
}

const models = standInInteriorModels()
const interiors = new RideInteriors(createFrameUniforms(), models)
const directions = sphereDirections(800)
const m = new Matrix4()

// 1. From every eye, every ray that leaves the shell passes through a pane.
for (const variant of VARIANTS) {
  const plan = carPlan(variant)
  const built = models.car(variant)
  const soup = new TriangleSoup()
  soup.add(built.solid, SOLID)
  soup.add(built.glass, GLASS)
  for (const group of built.seats) {
    const seat = buildSeat(group.kind, group.handle)
    for (const matrix of group.matrices) soup.add(seat, SOLID, matrix)
    seat.dispose()
  }
  for (const d of built.doors) {
    m.makeTranslation(d.x, d.y, d.z)
    soup.add(built.doorSolid, SOLID, m)
    soup.add(built.doorGlass, GLASS, m)
  }
  const grid = soup.grid()
  let rays = 0
  let leaks = 0
  const where = new Map<string, number>()
  const from = eyes(plan)
  for (const eye of from) {
    for (const d of directions) {
      rays++
      const hit = grid.cast(eye.x, eye.y, eye.z, d[0], d[1], d[2])
      if (hit) continue
      leaks++
      const key = leakAt(eye, d, plan)
      if (process.env.LEAKS === variant) console.log(`  eye ${eye.x.toFixed(2)},${eye.y.toFixed(2)},${eye.z.toFixed(2)} dir ${d.map((v) => v.toFixed(2)).join(',')} -> ${key}`)
      where.set(key, (where.get(key) ?? 0) + 1)
    }
  }
  const worst = [...where.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, n]) => `${n} at ${k}`).join('; ')
  check(`seams ${variant}: every ray out of the shell passes through glass`, leaks === 0, `${from.length} eyes, ${rays} rays, ${leaks} leak${leaks === 1 ? '' : 's'}${worst ? `: ${worst}` : ''}`)
}

// Faces of different colours in one plane fight in the depth buffer and show as streaks.
for (const variant of VARIANTS) {
  const built = models.car(variant)
  const plan = carPlan(variant)
  const fights = coplanarOverlaps(built.solid, (q) => Math.abs(q.x) < plan.wall && q.y > plan.floor(q.z) && q.y < plan.ceiling + 0.4)
  check(`depth ${variant}: no two faces share a plane`, fights.length === 0, fights.slice(0, 6).join('; '))
}

// 2. Facing seats: two separate seats with knee room between their fronts.
const KNEE_MIN = 0.6
for (const variant of VARIANTS) {
  const plan = carPlan(variant)
  let least = Infinity
  let where = ''
  let pairs = 0
  for (const a of plan.seats) {
    if (a.kind === 'folding' || a.facing !== 1) continue
    for (const b of plan.seats) {
      if (b.kind === 'folding' || b.facing !== -1 || Math.abs(a.x - b.x) > 0.05 || b.z < a.z) continue
      const fa = seatBox(a).z1
      const fb = seatBox(b).z0
      // Only the nearest seat facing back is this seat's partner.
      const partner = plan.seats.some((c) => c !== b && c.kind !== 'folding' && c.facing === -1 && Math.abs(c.x - a.x) < 0.05 && c.z > a.z && c.z < b.z)
      if (partner) continue
      pairs++
      const gap = fb - fa
      if (gap < least) {
        least = gap
        where = `x ${a.x.toFixed(2)}, z ${a.z.toFixed(2)} to ${b.z.toFixed(2)}`
      }
    }
  }
  check(`knee room ${variant}: at least ${KNEE_MIN} m between facing seat fronts`, pairs === 0 || least >= KNEE_MIN - 1e-6, `${pairs} pairs, least ${least.toFixed(2)} m at ${where}`)
}

// 3. No part stands inside another: seats, tables, cabinets and poles.
function overlap(a: Box, b: Box, by = 0.005): boolean {
  return a.x0 + by < b.x1 && b.x0 + by < a.x1 && a.z0 + by < b.z1 && b.z0 + by < a.z1
}
for (const variant of VARIANTS) {
  const plan = carPlan(variant)
  const parts: { box: Box; what: string; seat?: (typeof plan.seats)[number] }[] = []
  for (const s of plan.seats) parts.push({ box: seatBox(s), what: `${s.kind} seat at ${s.x.toFixed(2)}, ${s.z.toFixed(2)}`, seat: s })
  for (const t of plan.obstacles) parts.push({ box: t, what: `cabinet at ${t.z0.toFixed(2)}` })
  for (const p of plan.poles) parts.push({ box: { x0: p.x - 0.03, x1: p.x + 0.03, z0: p.z - 0.03, z1: p.z + 0.03, top: plan.ceiling }, what: `pole at ${p.x}, ${p.z}` })
  const bad: string[] = []
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i]!
      const b = parts[j]!
      // Back-to-back seats share one frame, as in the real cars.
      if (a.seat && b.seat && a.seat.facing !== b.seat.facing && Math.sign(a.seat.z - b.seat.z) === a.seat.facing) continue
      if (overlap(a.box, b.box)) bad.push(`${a.what} and ${b.what}`)
    }
  }
  // Tables stand between the seat fronts, clear of the cushions.
  for (const t of plan.tables) {
    for (const s of plan.seats) {
      if (s.kind === 'folding') continue
      const b = seatBox(s)
      const cushion = { ...b, z0: s.facing > 0 ? s.z + 0.15 : b.z0, z1: s.facing > 0 ? b.z1 : s.z - 0.15 }
      if (overlap(t, cushion, 0.01)) bad.push(`table at ${t.z0.toFixed(2)} and ${s.kind} seat at ${s.x.toFixed(2)}, ${s.z.toFixed(2)}`)
    }
  }
  check(`parts ${variant}: nothing stands inside anything else`, bad.length === 0, bad.slice(0, 4).join('; '))
}

// 4. A shut end: its door pane is frosted, never clear glass onto the next car.
{
  interiors.show(0, 'coach')
  const plan = carPlan('coach')
  const isEnd = (d: { z: number }) => Math.abs(d.z) > Math.abs(plan.ends[d.z < 0 ? 0 : 1].wall) - 0.2
  interiors.lockDoors(0, (d) => isEnd(d) && d.z > 0)
  const group = interiors.group.children.find((c) => c.visible && c.getObjectByName('coach-door-frost'))!
  const glass = group.getObjectByName('coach-door-glass') as InstancedMesh
  const frost = group.getObjectByName('coach-door-frost') as InstancedMesh
  const built = models.car('coach')
  let wrong = 0
  const a = new Matrix4()
  const b = new Matrix4()
  built.doors.forEach((d, i) => {
    glass.getMatrixAt(i, a)
    frost.getMatrixAt(i, b)
    const shut = isEnd(d) && d.z > 0
    const glassShown = a.determinant() !== 0
    const frostShown = b.determinant() !== 0
    if (glassShown === shut || frostShown !== shut || interiors.doorLocked(0, i) !== shut) wrong++
  })
  interiors.updateDoors(0, 0, plan.ends[1].wall - 0.3, true, 5)
  const shutIndex = built.doors.findIndex((d) => isEnd(d) && d.z > 0)
  check('shut end: its door stays closed with a frosted pane, the open end keeps clear glass', wrong === 0 && interiors.doorOpen(0, shutIndex) === 0, `${wrong} doors wrong`)
}

interiors.dispose()
models.dispose()
console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
