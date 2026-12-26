// What stands where inside a large cable car cabin, as plain boxes in the
// cabin's body frame: x along the line, z across it, y over the floor,
// metres. The interior builder draws these, the walk keeps clear of them and
// the tests check that none stands inside another.
import { CatmullRomCurve3, Vector3 } from 'three'
import { cabinPlan, type CabinPlan, type RingPoint } from './cabin-plan'

export const WALL_INSET = 0.06
export const GLASS_INSET = 0.03
/** The glass starts at knee height. */
export const GLASS_FROM = 0.46
export const SILL_DEPTH = 0.16
export const PILLAR_PROUD = 0.06
export const RAIL_Y = 1.02
export const RAIL_LOW = 0.74
export const RAIL_INSET = 0.12
export const RAIL_RADIUS = 0.018
const POST_EVERY = 1.1
const POLE_RADIUS = 0.02
/** Seats and desks stand this far in from the body plan, in front of the rails and the sills. */
const FURNITURE_INSET = 0.17
const SEAT_TOP = 0.45
const SEAT_DEPTH = 0.38
const BACK = 0.04
/** The attendant's desk: its front edge in from the end, its height there and at the back. */
const DESK_FRONT = 0.46
export const DESK_LOW = 0.8
const DESK_HIGH = 0.95
const DESK_HALF = 0.36
/** The walker keeps this far from rails, furniture and poles. */
const WALK_CLEAR = 0.22

export interface CabinBox {
  what: string
  x0: number
  x1: number
  y0: number
  y1: number
  z0: number
  z1: number
}

/** A place to sit: the seat's middle, the way the sitter faces across the cabin, and the seat's top. */
export interface CabinSeat {
  x: number
  z: number
  facing: 1 | -1
  top: number
}

export interface CabinLayout {
  plan: CabinPlan
  height: number
  side: -1 | 1
  /** The two rail loops, as points round the cabin at `RAIL_LOW` and `RAIL_Y`. */
  rails: Vector3[][]
  /** Upright posts holding the upper rail, at the rail's inset. */
  posts: { x: number; z: number }[]
  poles: { x: number; z: number }[]
  bench: CabinBox
  tipUps: { cushion: CabinBox; back: CabinBox }[]
  desks: CabinBox[]
  extinguisher: CabinBox
  /** Window pillars standing proud of the glass. */
  pillars: CabinBox[]
  seats: CabinSeat[]
}

function box(what: string, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): CabinBox {
  return { what, x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0, y1, z0: Math.min(z0, z1), z1: Math.max(z0, z1) }
}

/** A closed loop round the body plan, `inset` in from it, at `y` over the floor. */
export function railLoop(plan: CabinPlan, inset: number, y: number): Vector3[] {
  const { a, c, rc } = plan
  const r = rc - inset
  const sx = a - rc
  const sz = c - rc
  const points: Vector3[] = []
  const corner = (cx: number, cz: number, from: number) => {
    for (let k = 0; k <= 6; k++) {
      const t = from + (k / 6) * (Math.PI / 2)
      points.push(new Vector3(cx + Math.cos(t) * r, y, cz + Math.sin(t) * r))
    }
  }
  const straight = (x0: number, z0: number, x1: number, z1: number) => {
    const n = Math.max(1, Math.round(Math.hypot(x1 - x0, z1 - z0) / 0.6))
    for (let k = 1; k < n; k++) points.push(new Vector3(x0 + ((x1 - x0) * k) / n, y, z0 + ((z1 - z0) * k) / n))
  }
  corner(sx, -sz, -Math.PI / 2)
  straight(a - inset, -sz, a - inset, sz)
  corner(sx, sz, 0)
  straight(sx, c - inset, -sx, c - inset)
  corner(-sx, sz, Math.PI / 2)
  straight(-a + inset, sz, -a + inset, -sz)
  corner(-sx, -sz, Math.PI)
  straight(-sx, -c + inset, sx, -c + inset)
  return points
}

/** Distance from (x, z) inward to the body plan's rounded rectangle; negative outside. */
export function insetOf(plan: CabinPlan, x: number, z: number): number {
  const { a, c, rc } = plan
  const qx = Math.abs(x) - (a - rc)
  const qz = Math.abs(z) - (c - rc)
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0)
  return rc - outside
}

function pillarBoxes(plan: CabinPlan, glassTop: number): CabinBox[] {
  const out: CabinBox[] = []
  const ring = plan.ring
  for (let k = 0; k < ring.length; k++) {
    const p: RingPoint = ring[k]!
    const q: RingPoint = ring[(k + 1) % ring.length]!
    if (plan.kind(p, q) !== 'pillar') continue
    const depth = GLASS_INSET + PILLAR_PROUD
    out.push(box('pillar', p.x - p.nx * depth, q.x, GLASS_FROM, glassTop, p.z - p.nz * depth, q.z))
  }
  return out
}

const LAYOUTS = new Map<string, CabinLayout>()

export function cabinLayout(size: { length: number; width: number; height: number }, side: -1 | 1): CabinLayout {
  const key = `${size.length}:${size.width}:${size.height}:${side}`
  let layout = LAYOUTS.get(key)
  if (layout) return layout
  const plan = cabinPlan(size, side)
  const { a, c, rc, door } = plan
  const inner = (inset: number, s: number) => s * (c - inset)
  // The bench along the door side, past the extinguisher.
  const b0 = door + 0.62
  const b1 = Math.min(a - rc - 0.1, b0 + 1.2)
  const bench = box('bench', b0, b1, 0, SEAT_TOP, inner(FURNITURE_INSET, side), inner(FURNITURE_INSET + SEAT_DEPTH, side))
  // Tip-up seats, folded down, on the wall across from the door.
  const tipUps = [a - rc - 0.45, a - rc - 1.0].map((x) => ({
    cushion: box('tip-up seat', x - 0.22, x + 0.22, 0, SEAT_TOP + 0.06, inner(FURNITURE_INSET, -side), inner(FURNITURE_INSET + SEAT_DEPTH - 0.02, -side)),
    back: box('tip-up back', x - 0.2, x + 0.2, SEAT_TOP + 0.12, RAIL_Y - RAIL_RADIUS - 0.03, inner(FURNITURE_INSET, -side), inner(FURNITURE_INSET + BACK, -side)),
  }))
  const desks = [-1, 1].map((e) => box('desk', e * (a - DESK_FRONT), e * (a - FURNITURE_INSET), 0, DESK_HIGH, -DESK_HALF, DESK_HALF))
  const ex = door + 0.42
  const ez = inner(WALL_INSET + 0.085, side)
  const extinguisher = box('extinguisher', ex - 0.08, ex + 0.08, 0.1, 0.66, ez - 0.08, ez + 0.08)
  const poles = [-1, 1].map((s) => ({ x: s * a * 0.42, z: 0 }))
  const glassTop = plan.glassTop
  const pillars = pillarBoxes(plan, glassTop)
  const rails = [RAIL_LOW, RAIL_Y].map((y) => new CatmullRomCurve3(railLoop(plan, RAIL_INSET, y), true, 'centripetal').getSpacedPoints(200).slice(0, 200))
  // Posts hold the upper rail every metre or so, but none over the door and none where a part stands.
  const loop = new CatmullRomCurve3(railLoop(plan, RAIL_INSET, RAIL_Y), true, 'centripetal')
  const count = Math.round(loop.getLength() / POST_EVERY)
  const posts: { x: number; z: number }[] = []
  const solid = [bench, ...tipUps.flatMap((t) => [t.cushion, t.back]), ...desks, extinguisher]
  for (let k = 0; k < count; k++) {
    const p = loop.getPointAt(k / count)
    if (p.z * side > 0 && Math.abs(p.x) < door + 0.15 && Math.abs(Math.abs(p.z) - (c - RAIL_INSET)) < 0.05) continue
    const r = 0.03
    if (solid.some((b) => p.x + r > b.x0 && p.x - r < b.x1 && p.z + r > b.z0 && p.z - r < b.z1)) continue
    posts.push({ x: p.x, z: p.z })
  }
  const seats: CabinSeat[] = []
  const benchZ = (bench.z0 + bench.z1) / 2
  for (const t of [0.28, 0.72]) seats.push({ x: bench.x0 + (bench.x1 - bench.x0) * t, z: benchZ, facing: side > 0 ? -1 : 1, top: SEAT_TOP })
  for (const t of tipUps) seats.push({ x: (t.cushion.x0 + t.cushion.x1) / 2, z: (t.cushion.z0 + t.cushion.z1) / 2, facing: side > 0 ? 1 : -1, top: SEAT_TOP + 0.06 })
  layout = { plan, height: size.height, side, rails, posts, poles, bench, tipUps, desks, extinguisher, pillars, seats }
  LAYOUTS.set(key, layout)
  return layout
}

/** Every solid part a walker keeps clear of and the tests check for overlaps. */
export function cabinParts(layout: CabinLayout): CabinBox[] {
  const out: CabinBox[] = [layout.bench, ...layout.tipUps.flatMap((t) => [t.cushion, t.back]), ...layout.desks, layout.extinguisher, ...layout.pillars]
  for (const p of layout.poles) out.push(box('pole', p.x - POLE_RADIUS, p.x + POLE_RADIUS, 0, layout.height, p.z - POLE_RADIUS, p.z + POLE_RADIUS))
  for (const p of layout.posts) out.push(box('rail post', p.x - 0.014, p.x + 0.014, GLASS_FROM, RAIL_Y, p.z - 0.014, p.z + 0.014))
  return out
}

/** True when a standing passenger may be at (x, z): inside the rails and clear of every part. */
export function insideCabinWalk(layout: CabinLayout, x: number, z: number): boolean {
  if (insetOf(layout.plan, x, z) < RAIL_INSET + RAIL_RADIUS + WALK_CLEAR) return false
  const g = WALK_CLEAR
  for (const b of layout.desks) if (x > b.x0 - g && x < b.x1 + g && z > b.z0 - g && z < b.z1 + g) return false
  for (const b of [layout.bench, ...layout.tipUps.map((t) => t.cushion)]) if (x > b.x0 - g && x < b.x1 + g && z > b.z0 - g && z < b.z1 + g) return false
  for (const p of layout.poles) if (Math.hypot(x - p.x, z - p.z) < POLE_RADIUS + g) return false
  return true
}
