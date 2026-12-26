// The inside of a car as seen through its windows from outside: the same
// plan as the ride's interior, drawn in far fewer triangles, one merged
// geometry per car type, instanced across every car of that type near the
// camera. Only surfaces seen from outside are drawn, all turned inward.
import { type BufferGeometry, Matrix4, Vector2 } from 'three'
import { SURFACE } from './surfaces'
import { palette } from '../../palette'
import { bodyHalfWidth, CABS, frontPoint, PANORAMA_GLASS_SECTION, PANORAMA_PILLAR, type CabSpec } from '../cars'
import { coveInner, crossWall, outline, PANORAMA_GLASS_TOP, panoramaSection, seatMatrix, standardSection, VESTIBULE_CEILING, WALL_TOP } from './build'
import { Pieces } from './pieces'
import { carPlan, DOOR_HEIGHT, END_DOOR_WIDTH, POLE, type CarPlan, type Variant } from './plans'
import { addLiteSeat } from './seats'

const UP = [0, 1, 0]
const DOWN = [0, -1, 0]

function floors(p: Pieces, plan: CarPlan, z0: number, z1: number): void {
  const w = plan.wall
  // One quad per run of level floor.
  let from = z0
  let level = plan.floor(z0 + 0.01)
  const cut = (to: number) => {
    const carpet = plan.panorama !== null
    p.surface = carpet ? SURFACE.carpetLines : SURFACE.floor
    p.quad([-w, level, from], [w, level, from], [w, level, to], [-w, level, to], UP, carpet ? palette.panoramaCarpet : palette.interiorFloor)
    p.surface = SURFACE.plain
  }
  for (let z = z0 + 0.1; z < z1; z += 0.1) {
    const f = plan.floor(z)
    if (Math.abs(f - level) < 0.005) continue
    cut(z)
    const hi = Math.max(f, level)
    const lo = Math.min(f, level)
    p.quad([-w, lo, z], [w, lo, z], [w, hi, z], [-w, hi, z], [0, 0, f > level ? -1 : 1], palette.interiorTrim)
    from = z
    level = f
  }
  cut(z1)
}

/** The far side wall with its window holes, a lower panel and the door leaves. */
function sideWall(p: Pieces, plan: CarPlan, side: 1 | -1, z0: number, z1: number, wallHex: number, lowerHex: number): void {
  const x = plan.wall * side
  const facing = side > 0 ? -1 : 1
  const holes = plan.windows.filter((w) => w.z > z0 && w.z < z1).map((w) => outline(w, 0.025))
  const doors = plan.doors.filter((d) => d.z > z0 && d.z < z1)
  const low = Math.min(plan.floor(z0 + 0.01), plan.floor(z1 - 0.01), plan.floor((z0 + z1) / 2))
  const out: Vector2[] = [new Vector2(z0, low)]
  for (const d of [...doors].sort((a, b) => a.z - b.z)) {
    const a = Math.max(z0 + 0.02, d.z - d.width / 2)
    const b = Math.min(z1 - 0.02, d.z + d.width / 2)
    const top = Math.min(plan.floor(d.z) + DOOR_HEIGHT + 0.05, d.top - 0.04, WALL_TOP - 0.03)
    out.push(new Vector2(a, low), new Vector2(a, top), new Vector2(b, top), new Vector2(b, low))
    // The closed leaves, just inside the skin.
    const leaf = Math.min(plan.wall + 0.04, bodyHalfWidth(plan.model, plan.floor(d.z) + 0.001) - 0.025) * side
    p.quad([leaf, plan.floor(d.z), a - 0.04], [leaf, top + 0.04, a - 0.04], [leaf, top + 0.04, b + 0.04], [leaf, plan.floor(d.z), b + 0.04], [-side, 0, 0], palette.trainDoor)
  }
  out.push(new Vector2(z1, low), new Vector2(z1, WALL_TOP), new Vector2(z0, WALL_TOP))
  p.polygon(out, holes, 'x', x, facing, wallHex)
  const sill = Math.min(...plan.windows.map((w) => w.sill), 1.25)
  const px = x - 0.012 * side
  for (const [a, b] of spans(z0, z1, doors.map((d) => [d.z - d.width / 2, d.z + d.width / 2] as const))) {
    const f = Math.max(plan.floor(a + 0.01), plan.floor(b - 0.01))
    p.quad([px, f, a], [px, sill - 0.12, a], [px, sill - 0.12, b], [px, f, b], [-side, 0, 0], lowerHex)
  }
}

function spans(z0: number, z1: number, cuts: readonly (readonly [number, number])[]): [number, number][] {
  const out: [number, number][] = []
  let from = z0
  for (const [a, b] of [...cuts].sort((m, n) => m[0] - n[0])) {
    if (a > from) out.push([from, a])
    from = Math.max(from, b)
  }
  if (z1 > from) out.push([from, z1])
  return out
}

function ceiling(p: Pieces, plan: CarPlan, z0: number, z1: number, lampsAt: readonly number[]): void {
  const c = coveInner(plan)
  const y = plan.ceiling
  p.quad([-c, y, z0], [c, y, z0], [c, y, z1], [-c, y, z1], DOWN, palette.interiorPanel)
  for (const side of [-1, 1] as const) {
    p.quad([plan.wall * side, WALL_TOP, z0], [c * side, y, z0], [c * side, y, z1], [plan.wall * side, WALL_TOP, z1], [-side * 0.5, -0.8, 0], palette.interiorPanel)
  }
  const half = lampsAt.length > 1 ? 0.08 : 0.13
  p.surface = SURFACE.lamp
  for (const lx of lampsAt) p.quad([lx - half, y - 0.035, z0 + 0.1], [lx + half, y - 0.035, z0 + 0.1], [lx + half, y - 0.035, z1 - 0.1], [lx - half, y - 0.035, z1 - 0.1], DOWN, palette.litWindow)
  p.surface = SURFACE.plain
}

function racks(p: Pieces, plan: CarPlan): void {
  for (const r of plan.racks) {
    for (const side of [-1, 1] as const) p.box(plan.wall * side, (plan.wall - 0.34) * side, 2.26, 2.29, r.z0 + 0.05, r.z1 - 0.05, palette.interiorTrim)
  }
}

/** The panorama coach's saloon: lower wall, pillars, and the ceiling band with its lights. */
function panoramaShell(p: Pieces, plan: CarPlan): void {
  const pan = plan.panorama!
  const f = plan.floor(0)
  const section = PANORAMA_GLASS_SECTION.map(([x, y]) => {
    const l = Math.hypot(x, y - 1.6)
    return { x, y, nx: x / l, ny: (y - 1.6) / l }
  })
  const inside = (i: number, by: number) => [section[i]!.x - section[i]!.nx * by, section[i]!.y - section[i]!.ny * by] as const
  const last = PANORAMA_GLASS_TOP
  const za = pan.z0 - 0.07
  const zb = pan.z1 + 0.07
  const bayLength = (pan.z1 - pan.z0) / pan.bays
  for (const s of [-1, 1] as const) {
    const [sx, sy] = inside(0, 0.04)
    const lx = plan.wall * s
    p.quad([lx, f, za], [lx, sy, za], [lx, sy, zb], [lx, f, zb], [-s, 0, 0], palette.panoramaLowerRed)
    p.quad([lx, sy, za], [s * sx, sy, za], [s * sx, sy, zb], [lx, sy, zb], UP, palette.interiorGasket)
    for (let k = 0; k <= pan.bays; k++) {
      const zc = pan.z0 + k * bayLength
      const w = k === 0 || k === pan.bays ? PANORAMA_PILLAR.end : PANORAMA_PILLAR.bay
      for (let i = 0; i < last; i++) {
        const [xa, ya] = inside(i, 0.11)
        const [xb, yb] = inside(i + 1, 0.11)
        p.quad([s * xa, ya, zc - w], [s * xb, yb, zc - w], [s * xb, yb, zc + w], [s * xa, ya, zc + w], [-s * section[i]!.nx, -section[i]!.ny, 0], palette.panoramaPillar)
      }
    }
  }
  const [ex, ey] = inside(last, 0.07)
  const crown = ey + 0.1
  const lampHalf = 0.1
  const arch = (t: number) => [ex * (1 - t) + lampHalf * t, ey + (crown - ey) * Math.sin((t * Math.PI) / 2)] as const
  for (const s of [-1, 1] as const) {
    for (let k = 0; k < 3; k++) {
      const [x0, y0] = arch(k / 3)
      const [x1, y1] = arch((k + 1) / 3)
      p.surface = SURFACE.perforated
      p.quad([s * x0, y0, za], [s * x1, y1, za], [s * x1, y1, zb], [s * x0, y0, zb], [-(y1 - y0) * s, -Math.abs(x0 - x1), 0], palette.interiorPanel)
      p.surface = SURFACE.plain
    }
  }
  p.surface = SURFACE.lamp
  p.quad([-lampHalf, crown + 0.01, pan.z0], [lampHalf, crown + 0.01, pan.z0], [lampHalf, crown + 0.01, pan.z1], [-lampHalf, crown + 0.01, pan.z1], DOWN, palette.litWindow)
  p.surface = SURFACE.plain
  for (const o of plan.obstacles) {
    for (const tier of [0.04, 0.5, 1.0, o.top - 0.03]) p.box(o.x0, o.x1, f + tier, f + tier + 0.03, o.z0, o.z1, palette.interiorTrim)
  }
}

function vestibule(p: Pieces, plan: CarPlan, z0: number, z1: number): void {
  for (const side of [-1, 1] as const) sideWall(p, plan, side, z0, z1, palette.interiorPanel, palette.interiorPanel)
  const y = VESTIBULE_CEILING
  const c = coveInner(plan) + 0.05
  p.quad([-c, y, z0], [c, y, z0], [c, y, z1], [-c, y, z1], DOWN, palette.interiorPanel)
  for (const side of [-1, 1] as const) p.quad([plan.wall * side, WALL_TOP, z0], [c * side, y, z0], [c * side, y, z1], [plan.wall * side, WALL_TOP, z1], [-side * 0.5, -0.8, 0], palette.interiorPanel)
  p.surface = SURFACE.lamp
  p.quad([-0.3, y - 0.01, z0 + 0.25], [0.3, y - 0.01, z0 + 0.25], [0.3, y - 0.01, z1 - 0.25], [-0.3, y - 0.01, z1 - 0.25], DOWN, palette.litWindow)
  p.surface = SURFACE.plain
}

/** A shut sliding door in a cross wall at `z`, both faces. */
function doorLeaf(p: Pieces, plan: CarPlan, x: number, z: number): void {
  const f = plan.floor(z)
  p.box(x - END_DOOR_WIDTH / 2 - 0.03, x + END_DOOR_WIDTH / 2 + 0.03, f, f + DOOR_HEIGHT + 0.03, z - 0.02, z + 0.02, palette.interiorTrim)
}

/** A cab behind its partition at `zw`, built at the +z end: side walls, ceiling, desk and the driver's seat. */
function cab(p: Pieces, plan: CarPlan, spec: CabSpec, zw: number): void {
  const end = plan.half
  const f = plan.floor(zw)
  const yTop = 2.62
  const nose = (y: number, t: number) => {
    const { p: q, n } = frontPoint(end, y, t, spec.nose)
    return [q[0] - n[0] * 0.09, q[1] - n[1] * 0.09, q[2] - n[2] * 0.09]
  }
  for (const s of [-1, 1] as const) {
    const w0 = end - spec.window.fromEnd0
    const w1 = end - spec.window.fromEnd1
    const hole = outline({ z: (w0 + w1) / 2, length: w1 - w0, sill: spec.window.sill, head: spec.window.head, radius: 0.1 })
    const noseZ = (y: number) => nose(y, s * 0.99)[2]!
    p.polygon([new Vector2(zw, f), new Vector2(noseZ(f), f), new Vector2(noseZ(1.4), 1.4), new Vector2(noseZ(yTop), yTop), new Vector2(zw, yTop)], [hole], 'x', plan.wall * s, s > 0 ? -1 : 1, palette.interiorPanel)
  }
  p.quad([-plan.wall, yTop, zw], [plan.wall, yTop, zw], nose(yTop, 0.99), nose(yTop, -0.99), DOWN, palette.interiorPanel)
  p.quad([-plan.wall, f, zw], [plan.wall, f, zw], nose(f, 0.99), nose(f, -0.99), UP, palette.interiorFloor)
  const dz0 = end - spec.desk
  const dz1 = nose(1.25, 0.72)[2]! - 0.03
  p.box(-0.9, 0.9, f, f + 0.9, dz0, dz1, palette.roofDarkGrey)
  const seatZ = dz0 - 0.55
  p.box(-0.26, 0.26, f + 0.3, f + 0.56, seatZ - 0.25, seatZ + 0.22, palette.seatLeather)
  p.box(-0.25, 0.25, f + 0.52, f + 1.25, seatZ - 0.32, seatZ - 0.2, palette.seatLeather)
  // The partition behind the cab, seen from the cab side.
  p.polygon(standardSection(plan, f), [], 'z', zw + 0.03, 1, palette.interiorTrim)
}

/** The reduced interior of one car type. */
export function buildOutsideCar(variant: Variant): BufferGeometry {
  const plan = carPlan(variant)
  const p = new Pieces()
  const [rear, front] = plan.ends
  const allegra = plan.model === 'allegra-end' || plan.model === 'allegra-middle'
  const saloonHex = plan.variant === 'coach' || plan.panorama ? palette.interiorWallGreen : palette.interiorPanel
  floors(p, plan, rear.wall, front.wall)
  if (plan.panorama) {
    panoramaShell(p, plan)
    vestibule(p, plan, rear.wall, plan.panorama.z0 - 0.08)
    vestibule(p, plan, plan.panorama.z1 + 0.08, front.wall)
  } else {
    for (const side of [-1, 1] as const) sideWall(p, plan, side, rear.wall, front.wall, saloonHex, palette.panelOak)
    ceiling(p, plan, rear.wall, front.wall, allegra ? [-0.72, 0.72] : [0])
    racks(p, plan)
  }
  for (const [end, facing] of [[rear, 1], [front, -1]] as const) {
    if (end.cab) continue
    const section = plan.panorama ? standardSection(plan, plan.floor(end.wall), VESTIBULE_CEILING) : standardSection(plan, plan.floor(end.wall))
    crossWall(p, plan, end.wall, facing, null, section, plan.panorama ? palette.interiorChrome : palette.interiorPanel)
  }
  for (const part of plan.partitions) {
    for (const facing of [-1, 1] as const) {
      const section = plan.panorama ? panoramaSection(plan, plan.floor(part.z)) : standardSection(plan, plan.floor(part.z))
      crossWall(p, plan, part.z + facing * 0.03, facing, part.doorX, section, plan.panorama ? palette.interiorChrome : palette.interiorPanel)
    }
    doorLeaf(p, plan, part.doorX, part.z)
  }
  const cabSpec = CABS[plan.model]
  if (front.cab && cabSpec) cab(p, plan, cabSpec, front.wall)
  if (rear.cab && cabSpec) {
    const turned = new Pieces()
    cab(turned, plan, cabSpec, -rear.wall)
    p.mergeTurned(turned)
  }
  const wood = plan.zones.some((z) => z.first) && plan.panorama === null
  for (const t of plan.tables) {
    const y = plan.floor((t.z0 + t.z1) / 2) + t.top
    p.box(t.x0, t.x1, y - 0.03, y, t.z0, t.z1, wood ? palette.tableWood : palette.interiorPanel)
  }
  if (plan.variant !== 'panorama-first' && plan.variant !== 'panorama-second') {
    for (const o of plan.obstacles) {
      const f = plan.floor((o.z0 + o.z1) / 2)
      p.box(o.x0, o.x1, f, f + o.top, o.z0, o.z1, plan.variant === 'allegra-middle' ? palette.interiorPanel : palette.interiorTrim)
    }
  }
  for (const pole of plan.poles) {
    const f = plan.floor(pole.z)
    p.box(pole.x - POLE, pole.x + POLE, f, plan.ceiling, pole.z - POLE, pole.z + POLE, palette.interiorChrome)
  }
  const m = new Matrix4()
  for (const seat of plan.seats) addLiteSeat(p, seat.kind, seatMatrix(plan, seat, m))
  return p.build()
}
