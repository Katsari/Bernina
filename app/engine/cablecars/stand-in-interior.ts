/**
 * Procedural cabin interior for the Diavolezza and Lagalb cabins. Uses the
 * outside shell's body plan so pillars and glass panes align.
 */
import { type BufferGeometry, CatmullRomCurve3, CylinderGeometry, Matrix4, TorusGeometry, TubeGeometry } from 'three'
import { palette } from '../palette'
import { Pieces } from '../train/interiors/pieces'
import { SURFACE } from '../train/interiors/surfaces'
import { cabinLayout, DESK_LOW, GLASS_FROM, GLASS_INSET, PILLAR_PROUD, RAIL_INSET, RAIL_LOW, RAIL_RADIUS, RAIL_Y, railLoop, SILL_DEPTH, WALL_INSET, type CabinBox, type CabinLayout } from './cabin-layout'
import type { CabinPlan, RingPoint } from './cabin-plan'
import { ROPE_TO_CABIN_FLOOR } from './layout'

export interface CabinSize {
  length: number
  width: number
  height: number
}

const FLOOR = -ROPE_TO_CABIN_FLOOR
/** The exterior's sill line, kept inside as an aluminium transom across the glass. */
const SILL = 0.95
const TRANSOM = 0.035
const SILL_THICK = 0.05
const KICK = 0.12
const DOOR_GLASS_FROM = 0.3
const GASKET = 0.03
/** Under the roof: the cove starts this far below the ceiling, which sits this far under the roof line. */
const COVE = 0.3
const CEILING_DROP = 0.12
const CEILING_INSET = 0.3

const UP = [0, 1, 0]
const DOWN = [0, -1, 0]

/** Local point at `y` over the floor, `inset` in from the body plan. */
function at(p: RingPoint, y: number, inset: number): number[] {
  return [p.x - p.nx * inset, FLOOR + y, p.z - p.nz * inset]
}

function inward(p: RingPoint): number[] {
  return [-p.nx, 0, -p.nz]
}

/** The shell's glass leans out toward its head; the pane inside follows it. */
function glassInset(plan: CabinPlan, y: number): number {
  const lean = plan.levels[5]![1]
  const t = Math.max(0, Math.min(1, (y - GLASS_FROM) / (plan.glassTop - GLASS_FROM)))
  return lean * t + GLASS_INSET
}

function band(pieces: Pieces, p: RingPoint, q: RingPoint, y0: number, i0: number, y1: number, i1: number, hex: number): void {
  pieces.smoothQuad(at(p, y0, i0), at(q, y0, i0), at(q, y1, i1), at(p, y1, i1), inward(p), inward(q), inward(q), inward(p), hex)
}

function flat(pieces: Pieces, p: RingPoint, q: RingPoint, y: number, i0: number, i1: number, n: number[], hex: number): void {
  pieces.quad(at(p, y, i0), at(q, y, i0), at(q, y, i1), at(p, y, i1), n, hex)
}

function walls(pieces: Pieces, glass: Pieces, plan: CabinPlan, height: number): void {
  const { ring, glassTop } = plan
  const header = height - COVE
  const topInset = glassInset(plan, glassTop) + 0.03
  const frame = palette.cabinFrame
  const gasket = palette.interiorGasket
  for (let k = 0; k < ring.length; k++) {
    const p = ring[k]!
    const q = ring[(k + 1) % ring.length]!
    const kind = plan.kind(p, q)
    // Every pane and frame leans out from the same height, so their edges meet with no slit.
    if (kind === 'frame') {
      band(pieces, p, q, 0, GLASS_INSET, GLASS_FROM, GLASS_INSET, frame)
      band(pieces, p, q, GLASS_FROM, GLASS_INSET, glassTop, glassInset(plan, glassTop), frame)
    } else if (kind === 'door') {
      band(pieces, p, q, 0, GLASS_INSET, DOOR_GLASS_FROM, GLASS_INSET, palette.cabinLowerWall)
      glass.segment = 0
      band(glass, p, q, DOOR_GLASS_FROM, GLASS_INSET, GLASS_FROM, GLASS_INSET, palette.coachWindow)
      band(glass, p, q, GLASS_FROM, GLASS_INSET, glassTop, glassInset(plan, glassTop), palette.coachWindow)
      band(pieces, p, q, DOOR_GLASS_FROM, GLASS_INSET - 0.004, DOOR_GLASS_FROM + GASKET, GLASS_INSET - 0.004, gasket)
    } else {
      band(pieces, p, q, 0, WALL_INSET - 0.004, KICK, WALL_INSET - 0.004, gasket)
      band(pieces, p, q, KICK, WALL_INSET, GLASS_FROM - SILL_THICK, WALL_INSET, palette.cabinLowerWall)
      flat(pieces, p, q, GLASS_FROM - SILL_THICK, WALL_INSET, SILL_DEPTH, DOWN, frame)
      band(pieces, p, q, GLASS_FROM - SILL_THICK, SILL_DEPTH, GLASS_FROM, SILL_DEPTH, frame)
      flat(pieces, p, q, GLASS_FROM, GLASS_INSET, SILL_DEPTH, UP, frame)
      if (kind === 'pillar') {
        const i0 = glassInset(plan, GLASS_FROM) + PILLAR_PROUD
        const i1 = glassInset(plan, glassTop) + PILLAR_PROUD
        band(pieces, p, q, GLASS_FROM, i0, glassTop, i1, frame)
        // The two cheeks, from the pane back to the pillar's face.
        for (const [r, sign] of [[p, -1], [q, 1]] as const) {
          const t = [(q.x - p.x) * sign, 0, (q.z - p.z) * sign]
          pieces.quad(at(r, GLASS_FROM, glassInset(plan, GLASS_FROM)), at(r, GLASS_FROM, i0), at(r, glassTop, i1), at(r, glassTop, glassInset(plan, glassTop)), t, palette.interiorTrim)
        }
      } else {
        glass.segment = 0
        band(glass, p, q, GLASS_FROM, glassInset(plan, GLASS_FROM), glassTop, glassInset(plan, glassTop), palette.coachWindow)
        band(pieces, p, q, GLASS_FROM, glassInset(plan, GLASS_FROM) - 0.004, GLASS_FROM + GASKET, glassInset(plan, GLASS_FROM + GASKET) - 0.004, gasket)
        // The transom at the outside's sill line, a slim aluminium bar across the pane.
        const a = glassInset(plan, SILL - TRANSOM) - 0.006
        const b = glassInset(plan, SILL + TRANSOM) - 0.006
        band(pieces, p, q, SILL - TRANSOM, a - 0.03, SILL + TRANSOM, b - 0.03, frame)
        flat(pieces, p, q, SILL + TRANSOM, b - 0.03, b, UP, frame)
        flat(pieces, p, q, SILL - TRANSOM, a - 0.03, a, DOWN, frame)
      }
    }
    if (kind !== 'frame' && kind !== 'pillar') {
      band(pieces, p, q, glassTop - GASKET, glassInset(plan, glassTop - GASKET) - 0.004, glassTop, glassInset(plan, glassTop) - 0.004, gasket)
    }
    // The head of the opening, from the pane's top edge in to the ceiling cove.
    flat(pieces, p, q, glassTop, glassInset(plan, glassTop) - 0.01, topInset, DOWN, frame)
    band(pieces, p, q, glassTop, topInset, header, topInset, palette.cabinCeiling)
    band(pieces, p, q, header, topInset, height - CEILING_DROP, CEILING_INSET, palette.cabinCeiling)
    // Where the lower wall stands in from the door, its end and the sill's are closed.
    const doorLike = (k2: string) => k2 === 'door' || k2 === 'frame'
    const prev = ring[(k + ring.length - 1) % ring.length]!
    const before = plan.kind(prev, p)
    if (doorLike(kind) !== doorLike(before)) {
      const t = doorLike(kind) ? [q.x - p.x, 0, q.z - p.z] : [p.x - q.x, 0, p.z - q.z]
      pieces.quad(at(p, 0, GLASS_INSET), at(p, 0, SILL_DEPTH), at(p, GLASS_FROM, SILL_DEPTH), at(p, GLASS_FROM, GLASS_INSET), t, frame)
    }
    // The floor runs under the kick plate and the door, so no slit shows at its edge.
    pieces.surface = SURFACE.floor
    const next = plan.kind(q, ring[(k + 2) % ring.length]!)
    const edgeP = doorLike(kind) || doorLike(before) ? GLASS_INSET - 0.005 : WALL_INSET - 0.012
    const edgeQ = doorLike(kind) || doorLike(next) ? GLASS_INSET - 0.005 : WALL_INSET - 0.012
    pieces.tri(at(p, 0, edgeP), at(q, 0, edgeQ), [0, FLOOR, 0], UP, palette.cabinFloor)
    pieces.surface = SURFACE.plain
    pieces.tri(at(p, height - CEILING_DROP, CEILING_INSET), at(q, height - CEILING_DROP, CEILING_INSET), [0, FLOOR + height - CEILING_DROP, 0], DOWN, palette.cabinCeiling)
  }
}

/** Recessed lamps and vents in the ceiling, a row of small panels over the long windows. */
function ceiling(pieces: Pieces, plan: CabinPlan, height: number): void {
  const y = FLOOR + height - CEILING_DROP - 0.004
  const box = (x: number, z: number, hx: number, hz: number) => {
    pieces.box(x - hx - 0.03, x + hx + 0.03, y - 0.012, y, z - hz - 0.03, z + hz + 0.03, palette.interiorGasket)
    pieces.surface = SURFACE.lamp
    pieces.quad([x - hx, y - 0.014, z - hz], [x + hx, y - 0.014, z - hz], [x + hx, y - 0.014, z + hz], [x - hx, y - 0.014, z + hz], DOWN, palette.litWindow)
    pieces.surface = SURFACE.plain
  }
  const lampX = plan.a * 0.45
  for (const x of [-lampX, lampX]) for (const z of [-plan.c * 0.35, plan.c * 0.35]) box(x, z, 0.22, 0.13)
  // A shallow channel along the middle, where the hanger is fixed above.
  pieces.box(-plan.a + 0.9, plan.a - 0.9, y - 0.03, y, -0.12, 0.12, palette.cabinFrame)
  // The panels over the long sides: small dark boards with a lit line.
  const header = FLOOR + height - COVE
  for (const s of [-1, 1]) {
    const z = s * (plan.c - CEILING_INSET - 0.02)
    for (let x = -plan.a + 1.2; x <= plan.a - 1.2; x += 0.75) {
      const zf = z - s * 0.02
      pieces.box(x - 0.3, x + 0.3, header - 0.02, header + 0.16, Math.min(z, zf), Math.max(z, zf), palette.interiorGasket)
      pieces.surface = SURFACE.lamp
      pieces.quad([x - 0.26, header + 0.05, zf - s * 0.004], [x + 0.26, header + 0.05, zf - s * 0.004], [x + 0.26, header + 0.1, zf - s * 0.004], [x - 0.26, header + 0.1, zf - s * 0.004], [0, 0, -s], palette.skyHorizonNoon)
      pieces.surface = SURFACE.plain
    }
  }
}

/** How finely round parts are drawn: the ride's own interior, or the lighter one seen through the glass from outside. */
interface Detail {
  railSegments: number
  sides: number
}

const FULL: Detail = { railSegments: 160, sides: 8 }
const LITE: Detail = { railSegments: 48, sides: 4 }

function slab(pieces: Pieces, b: CabinBox, hex: number): void {
  pieces.box(b.x0, b.x1, FLOOR + b.y0, FLOOR + b.y1, b.z0, b.z1, hex)
}

/** A bench beside the door and two tip-up seats on the far wall, cushions dark grey. */
function seats(pieces: Pieces, layout: CabinLayout): void {
  const cushion = palette.cabinCushion
  const frame = palette.cabinFrame
  const bench = layout.bench
  slab(pieces, { ...bench, y0: bench.y1 - 0.08 }, cushion)
  for (const x of [bench.x0 + 0.08, bench.x1 - 0.08]) pieces.box(x - 0.02, x + 0.02, FLOOR, FLOOR + bench.y1 - 0.08, bench.z0 + 0.05, bench.z1 - 0.05, frame)
  for (const { cushion: c, back } of layout.tipUps) {
    slab(pieces, { ...c, y0: c.y1 - 0.08 }, cushion)
    slab(pieces, back, cushion)
    // The hinge brackets from the seat up to the back, and the legs.
    for (const x of [c.x0 + 0.03, c.x1 - 0.03]) {
      pieces.box(x - 0.012, x + 0.012, FLOOR + c.y1 - 0.075, FLOOR + back.y0 + 0.05, back.z0 + 0.005, back.z1 - 0.005, frame)
      pieces.box(x - 0.012, x + 0.012, FLOOR, FLOOR + c.y1 - 0.08, c.z0 + 0.04, c.z0 + 0.07, frame)
      pieces.box(x - 0.012, x + 0.012, FLOOR, FLOOR + c.y1 - 0.08, c.z1 - 0.07, c.z1 - 0.04, frame)
    }
  }
}

function rails(pieces: Pieces, layout: CabinLayout, detail: Detail): void {
  const { plan, side, height } = layout
  const steel = palette.interiorChrome
  const matrix = new Matrix4()
  // Two rails round the windows, as in the Diavolezza cabins.
  for (const y of [RAIL_LOW, RAIL_Y]) {
    const loop = new CatmullRomCurve3(railLoop(plan, RAIL_INSET, FLOOR + y), true, 'centripetal')
    pieces.addRound(new TubeGeometry(loop, detail.railSegments, RAIL_RADIUS, detail.sides, true), steel)
  }
  for (const p of layout.posts) {
    matrix.makeTranslation(p.x, FLOOR + (GLASS_FROM + RAIL_Y) / 2, p.z)
    pieces.addRound(new CylinderGeometry(0.012, 0.014, RAIL_Y - GLASS_FROM, detail.sides), steel, matrix)
  }
  // Where the rails cross the door they are held by the door frames.
  for (const s of [-1, 1]) {
    for (const y of [RAIL_LOW, RAIL_Y]) {
      matrix.makeRotationX(Math.PI / 2).setPosition(s * (plan.door + 0.06), FLOOR + y, side * (plan.c - (RAIL_INSET + GLASS_INSET) / 2))
      pieces.addRound(new CylinderGeometry(0.012, 0.012, RAIL_INSET - GLASS_INSET, detail.sides), steel, matrix)
    }
  }
  // Two poles from floor to ceiling, with round feet and roses.
  for (const p of layout.poles) {
    matrix.makeTranslation(p.x, FLOOR + (height - CEILING_DROP) / 2, p.z)
    pieces.addRound(new CylinderGeometry(0.02, 0.02, height - CEILING_DROP, detail.sides + 4), steel, matrix)
    for (const y of [0.01, height - CEILING_DROP - 0.01]) {
      matrix.makeTranslation(p.x, FLOOR + y, p.z)
      pieces.addRound(new CylinderGeometry(0.045, 0.05, 0.02, detail.sides + 6), steel, matrix)
    }
  }
}

/**
 * The attendant's desk under each end window: a body whose top slopes up
 * toward the glass, then runs level, with a screen, lit buttons and a key.
 */
function desks(pieces: Pieces, layout: CabinLayout, detail: Detail): void {
  const matrix = new Matrix4()
  const turn = new Matrix4()
  const body = palette.cabinLowerWall
  const top = palette.interiorGasket
  for (const desk of layout.desks) {
    const e = desk.x0 > 0 ? 1 : -1
    const front = e > 0 ? desk.x0 : desk.x1
    const back = e > 0 ? desk.x1 : desk.x0
    const x1 = front + (back - front) * 0.72
    const y0 = FLOOR + DESK_LOW
    const y1 = FLOOR + desk.y1
    const z0 = desk.z0
    const z1 = desk.z1
    // Front, back and the plinth.
    pieces.quad([front, FLOOR, z0], [front, y0, z0], [front, y0, z1], [front, FLOOR, z1], [-e, 0, 0], body)
    pieces.quad([back, FLOOR, z0], [back, y1, z0], [back, y1, z1], [back, FLOOR, z1], [e, 0, 0], body)
    pieces.box(front - e * 0.01, back - e * 0.01, FLOOR, FLOOR + 0.1, z0 - 0.01, z1 + 0.01, palette.interiorGasket)
    // The sides follow the top's profile.
    for (const z of [z0, z1]) {
      const n = [0, 0, z > 0 ? 1 : -1]
      pieces.quad([front, FLOOR, z], [back, FLOOR, z], [back, y1, z], [front, y0, z], n, body)
      pieces.tri([front, y0, z], [back, y1, z], [x1, y1, z], n, body)
    }
    const slope = Math.atan2(y1 - y0, Math.abs(x1 - front))
    const n = [-e * Math.sin(slope), Math.cos(slope), 0]
    pieces.quad([front, y0, z0], [x1, y1, z0], [x1, y1, z1], [front, y0, z1], n, top)
    pieces.quad([x1, y1, z0], [back, y1, z0], [back, y1, z1], [x1, y1, z1], UP, top)
    const along = (t: number, lift: number, z: number) => [front + (x1 - front) * t + n[0]! * lift, y0 + (y1 - y0) * t + n[1]! * lift, z]
    // A small screen, then a row of lit push buttons and a key switch.
    const s = [along(0.55, 0.004, -0.22), along(0.9, 0.004, -0.22), along(0.9, 0.004, -0.02), along(0.55, 0.004, -0.02)]
    pieces.surface = SURFACE.lamp
    pieces.quad(s[0]!, s[1]!, s[2]!, s[3]!, n, palette.skyHorizonNoon)
    pieces.surface = SURFACE.plain
    const buttons: [number, number][] = [[0.07, palette.rhbRed], [0.15, palette.meadow], [0.23, palette.flowerYellow], [0.31, palette.wallWhite]]
    turn.makeRotationZ(e * slope)
    for (const [z, hex] of buttons) {
      const p = along(0.35, 0.006, z)
      matrix.makeTranslation(p[0]!, p[1]!, p[2]!).multiply(turn)
      pieces.addRound(new CylinderGeometry(0.018, 0.02, 0.012, detail.sides + 4), hex, matrix)
    }
    const key = along(0.72, 0.01, 0.2)
    matrix.makeTranslation(key[0]!, key[1]!, key[2]!).multiply(turn)
    pieces.addRound(new CylinderGeometry(0.022, 0.022, 0.02, detail.sides + 4), palette.coachRoof, matrix)
    pieces.box(key[0]! - 0.004, key[0]! + 0.004, key[1]! + 0.01, key[1]! + 0.03, key[2]! - 0.012, key[2]! + 0.012, palette.bogie)
  }
}

function extinguisher(pieces: Pieces, layout: CabinLayout, detail: Detail): void {
  const matrix = new Matrix4()
  const b = layout.extinguisher
  const x = (b.x0 + b.x1) / 2
  const z = (b.z0 + b.z1) / 2
  const body = b.y1 - b.y0 - 0.1
  matrix.makeTranslation(x, FLOOR + b.y0 + body / 2, z)
  pieces.addRound(new CylinderGeometry(0.075, 0.075, body, detail.sides + 6), palette.rhbRed, matrix)
  matrix.makeTranslation(x, FLOOR + b.y0 + body + 0.025, z)
  pieces.addRound(new CylinderGeometry(0.03, 0.05, 0.05, detail.sides + 4), palette.bogie, matrix)
  matrix.makeTranslation(x, FLOOR + b.y0 + body + 0.07, z)
  pieces.addRound(new CylinderGeometry(0.012, 0.012, 0.04, detail.sides), palette.coachRoof, matrix)
  for (const y of [0.15, 0.4]) {
    matrix.makeRotationX(Math.PI / 2).setPosition(x, FLOOR + b.y0 + y, z)
    pieces.addRound(new TorusGeometry(0.079, 0.008, 6, detail.sides * 3), palette.coachRoof, matrix)
  }
}

/** The solid interior and its glass. `lite` is the lighter version seen through the glass from outside. */
export function buildCabinInterior(size: CabinSize, side: -1 | 1, lite = false): { solid: BufferGeometry; glass: BufferGeometry } {
  const layout = cabinLayout(size, side)
  const plan = layout.plan
  const detail = lite ? LITE : FULL
  const pieces = new Pieces()
  const glass = new Pieces()
  walls(pieces, glass, plan, size.height)
  rails(pieces, layout, detail)
  ceiling(pieces, plan, size.height)
  seats(pieces, layout)
  desks(pieces, layout, detail)
  extinguisher(pieces, layout, detail)
  const threshold = side * (plan.c - WALL_INSET)
  pieces.box(-plan.door, plan.door, FLOOR, FLOOR + 0.008, Math.min(threshold, threshold - side * 0.26), Math.max(threshold, threshold - side * 0.26), palette.cabinFrame)
  pieces.box(-plan.door, plan.door, FLOOR + 0.008, FLOOR + 0.012, Math.min(threshold, threshold - side * 0.04), Math.max(threshold, threshold - side * 0.04), palette.liveryYellow)
  return { solid: pieces.build(), glass: glass.build() }
}
