// Builds one car interior from its plan: the solid shell with everything
// fixed in it, the glass, the seat instances and the sliding doors.
import { BufferGeometry, Matrix4, Vector2 } from 'three'
import { SURFACE } from './surfaces'
import { palette } from '../../palette'
import { bodyHalfWidth, CABS, frontPoint, PANORAMA_GLASS_SECTION, PANORAMA_PILLAR, type CabSpec } from '../cars'
import { Pieces, roundedPlate, roundedProfile, roundedSlab, type V3 } from './pieces'
import { DOOR_HEIGHT, END_DOOR_WIDTH, POLE, seatBox, type CarPlan, type Seat, type SeatKind } from './plans'

/** Height over the body frame where the side wall turns into the ceiling cove. */
export const WALL_TOP = 2.4
const RACK_Y = 2.28
const RACK_DEPTH = 0.34
/** How far out from the inner wall the glass sits. */
const GLASS_OUT = 0.06
const FRAME = 0.05
const GASKET = 0.018
const LEDGE = 0.1
const HEATER = 0.16
/** How far a sliding door leaf reaches past its opening on each side. */
const DOOR_LAP = 0.04
/** The panorama coach's vestibules have a flat ceiling under the curved roof. */
export const VESTIBULE_CEILING = 2.6
/** The last point of the panorama glass section; the ceiling band starts there. */
export const PANORAMA_GLASS_TOP = PANORAMA_GLASS_SECTION.length - 1

export interface SeatGroup {
  kind: SeatKind
  handle: -1 | 0 | 1
  matrices: Matrix4[]
}

export interface DoorLeaf {
  /** Where the closed leaf stands, and which way along x it slides open. */
  x: number
  y: number
  z: number
  slide: -1 | 1
  width: number
  /** Past this distance, metres, the door is closed; within it, open. */
  reach: number
}

export interface BuiltCar {
  solid: BufferGeometry
  glass: BufferGeometry
  seats: SeatGroup[]
  doors: DoorLeaf[]
  doorSolid: BufferGeometry
  doorGlass: BufferGeometry
}

const UP = [0, 1, 0]
const DOWN = [0, -1, 0]

function floorAt(plan: CarPlan, z: number): number {
  return plan.floor(z)
}

/** Rounded rectangle points (z, y) of a window, counter-clockwise from the bottom right. */
export function outline(o: { z: number; length: number; sill: number; head: number; radius: number }, grow = 0): Vector2[] {
  return roundedProfile(o.z - o.length / 2 - grow, o.z + o.length / 2 + grow, o.sill - grow, o.head + grow, o.radius + grow, 4)
}

function sidePoint(v: Vector2, x: number): V3 {
  return [x, v.y, v.x]
}

/** The frame, reveal, gasket and pane of one side window or door light. */
function windowFrame(p: Pieces, glass: Pieces, o: { z: number; length: number; sill: number; head: number; radius: number }, side: 1 | -1, wall: number, segment: number, frameHex: number, out = GLASS_OUT): void {
  const inner = outline(o)
  const outer = outline(o, FRAME)
  const n = [-side, 0, 0]
  const face = wall * side - 0.008 * side
  const glassX = (wall + out) * side
  // The frame lip on the wall face.
  p.strip(outer.map((v) => sidePoint(v, face)), inner.map((v) => sidePoint(v, face)), () => n, frameHex)
  // The reveal from the wall to the glass, its normals facing the opening's middle.
  p.strip(
    inner.map((v) => sidePoint(v, face)),
    // Past the pane, so no slit shows between them at a glancing look.
    inner.map((v) => sidePoint(v, glassX + 0.01 * side)),
    (k) => {
      const a = inner[k]!
      const b = inner[(k + 1) % inner.length]!
      const mz = (a.x + b.x) / 2 - o.z
      const my = (a.y + b.y) / 2 - (o.sill + o.head) / 2
      const l = Math.hypot(mz, my) || 1
      return [0, -my / l, -mz / l]
    },
    palette.interiorTrim,
  )
  // A dark rubber gasket round the pane.
  const gasket = outline({ ...o, length: o.length - 2 * GASKET, sill: o.sill + GASKET, head: o.head - GASKET, radius: Math.max(0.02, o.radius - GASKET) })
  p.strip(inner.map((v) => sidePoint(v, glassX - 0.006 * side)), gasket.map((v) => sidePoint(v, glassX - 0.006 * side)), () => n, palette.interiorGasket)
  glass.segment = segment
  glass.polygon(inner, [], 'x', glassX, side > 0 ? -1 : 1, palette.coachWindow)
}

/** Flat side wall at x = ±wall between floor and `WALL_TOP`, with holes for the windows and doors. */
function sideWall(p: Pieces, glass: Pieces, plan: CarPlan, side: 1 | -1, z0: number, z1: number, wallHex: number, lowerHex: number, lowerSurface: number): void {
  const wall = plan.wall
  const x = wall * side
  const holes: Vector2[][] = []
  const windows = plan.windows.filter((w) => w.z > z0 && w.z < z1)
  for (const w of windows) holes.push(outline(w, FRAME * 0.5))
  const doors = plan.doors.filter((d) => d.z > z0 && d.z < z1)
  // The floor may step; the wall's foot follows the highest floor it spans.
  const lowY = Math.min(floorAt(plan, z0 + 0.01), floorAt(plan, z1 - 0.01), floorAt(plan, (z0 + z1) / 2))
  const cut: [number, number][] = doors.map((d) => [Math.max(z0 + 0.02, d.z - d.width / 2), Math.min(z1 - 0.02, d.z + d.width / 2)])
  const out: Vector2[] = [new Vector2(z0, lowY)]
  for (const [a, b] of cut.sort((m, n) => m[0] - n[0])) {
    const d = doors.find((o) => o.z > a && o.z < b)!
    const top = sideDoorTop(plan, d)
    out.push(new Vector2(a, lowY), new Vector2(a, top), new Vector2(b, top), new Vector2(b, lowY))
  }
  out.push(new Vector2(z1, lowY), new Vector2(z1, WALL_TOP), new Vector2(z0, WALL_TOP))
  p.polygon(out, holes, 'x', x, side > 0 ? -1 : 1, wallHex)
  const n = [-side, 0, 0]
  // Lower panel, ledge and heater grille, between the doors.
  const spans: [number, number][] = []
  let from = z0
  for (const [a, b] of cut) {
    if (a > from) spans.push([from, a])
    from = b
  }
  if (z1 > from) spans.push([from, z1])
  for (const [a, b] of spans) {
    const f0 = floorAt(plan, a + 0.01)
    const f1 = floorAt(plan, b - 0.01)
    const f = Math.max(f0, f1)
    const sill = Math.min(...plan.windows.filter((w) => w.z > a && w.z < b).map((w) => w.sill), 1.25)
    const px = x - 0.012 * side
    p.surface = lowerSurface
    p.quad([px, f + HEATER, a], [px, sill - 0.12, a], [px, sill - 0.12, b], [px, f + HEATER, b], n, lowerHex)
    p.surface = SURFACE.ribbed
    const hx = x - 0.07 * side
    p.quad([hx, f + 0.02, a], [hx, f + HEATER, a], [hx, f + HEATER, b], [hx, f + 0.02, b], n, palette.interiorTrim)
    p.surface = SURFACE.plain
    p.quad([x, f + HEATER, a], [hx, f + HEATER, a], [hx, f + HEATER, b], [x, f + HEATER, b], UP, palette.interiorTrim)
    for (const w of plan.windows.filter((o) => o.z > a && o.z < b)) {
      const lx = x - LEDGE * side
      const za = w.z - w.length / 2 - 0.06
      const zb = w.z + w.length / 2 + 0.06
      p.surface = SURFACE.oak
      p.box(Math.min(x, lx), Math.max(x, lx), w.sill - 0.04, w.sill - 0.005, za, zb, palette.panelOak)
      p.surface = SURFACE.plain
    }
  }
  for (const w of windows) windowFrame(p, glass, w, side, wall, w.segment, palette.interiorPanel)
}

function sideDoorTop(plan: CarPlan, d: { z: number; top: number }): number {
  return Math.min(floorAt(plan, d.z) + DOOR_HEIGHT + 0.05, d.top - 0.04, WALL_TOP - 0.03)
}

function sideDoors(p: Pieces, glass: Pieces, plan: CarPlan, side: 1 | -1): void {
  for (const d of plan.doors) {
    const f = floorAt(plan, d.z)
    const z0 = d.z - d.width / 2
    const z1 = d.z + d.width / 2
    const top = sideDoorTop(plan, d)
    // The leaves sit just inside the skin, which narrows toward the floor and the roof.
    const leaf = Math.min(plan.wall + 0.04, bodyHalfWidth(plan.model, f + 0.001) - 0.025, bodyHalfWidth(plan.model, top) - 0.025)
    const x = leaf * side
    // Two plug leaves meeting in the middle, each with a tall light.
    for (const [a, b] of [[z0, d.z], [d.z, z1]] as const) {
      const light = { z: (a + b) / 2, length: b - a - 0.16, sill: f + 0.95, head: top - 0.22, radius: 0.06 }
      const holes = [outline(light)]
      // Where the skin narrows the leaf stands inside the wall line, so it laps the opening.
      const a0 = a === z0 ? a - DOOR_LAP : a
      const b0 = b === z1 ? b + DOOR_LAP : b
      p.polygon([new Vector2(a0, f), new Vector2(b0, f), new Vector2(b0, top + DOOR_LAP), new Vector2(a0, top + DOOR_LAP)], holes, 'x', x, side > 0 ? -1 : 1, palette.trainDoor)
      windowFrame(p, glass, light, side, leaf, d.segment, palette.interiorGasket, Math.min(GLASS_OUT, bodyHalfWidth(plan.model, light.head) - leaf - 0.01))
    }
    // The rubber seal where the two leaves meet.
    const edge = side * (leaf - 0.005)
    p.box(edge, edge - 0.02 * side, f + 0.02, top - 0.02, d.z - 0.012, d.z + 0.012, palette.interiorGasket)
    // Reveal round the opening, grab poles either side and the threshold with its yellow edge.
    // A leaf standing inside the wall line turns the reveal round: it closes the step from the wall's side.
    const turn = leaf < plan.wall ? -1 : 1
    p.quad([plan.wall * side, f, z0], [plan.wall * side, top, z0], [x, top, z0], [x, f, z0], [0, 0, turn], palette.interiorTrim)
    p.quad([plan.wall * side, f, z1], [plan.wall * side, top, z1], [x, top, z1], [x, f, z1], [0, 0, -turn], palette.interiorTrim)
    p.quad([plan.wall * side, top, z0], [x, top, z0], [x, top, z1], [plan.wall * side, top, z1], [0, -turn, 0], palette.interiorTrim)
    for (const z of [z0 - 0.06, z1 + 0.06]) p.tube([[(plan.wall - 0.07) * side, f + 0.9, z], [(plan.wall - 0.07) * side, f + 1.75, z]], 0.017, palette.interiorChrome, 8)
    // The threshold stops just short of the leaf and the yellow edge just inside the opening, so no faces meet in one plane.
    p.box(plan.wall * side, x + side * 0.004, f - 0.001, f + 0.004, z0, z1, palette.interiorTrim)
    p.box((plan.wall - 0.06) * side, plan.wall * side, f, f + 0.006, z0 + 0.002, z1 - 0.002, palette.liveryYellow)
    // The door button, lit green.
    p.cylinder((plan.wall - 0.01) * side, f + 1.1, z1 + 0.14, 0.03, 0.02, palette.meadow, 'x', 12)
  }
}

/** Where a ceiling cove meets the flat ceiling, from the centre line. */
export function coveInner(plan: CarPlan): number {
  return plan.wall - 0.24
}

function ceiling(p: Pieces, plan: CarPlan, z0: number, z1: number, lampsAt: readonly number[] = [0]): void {
  const c = coveInner(plan)
  const y = plan.ceiling
  p.quad([-c, y, z0], [c, y, z0], [c, y, z1], [-c, y, z1], DOWN, palette.interiorPanel)
  for (const side of [-1, 1] as const) {
    const nx = -side * (y - WALL_TOP)
    p.smoothQuad([plan.wall * side, WALL_TOP, z0], [c * side, y, z0], [c * side, y, z1], [plan.wall * side, WALL_TOP, z1], [-side, 0, 0], [nx, -0.24, 0], [nx, -0.24, 0], [-side, 0, 0], palette.interiorPanel)
    // Air grilles along the cove.
    p.surface = SURFACE.ribbed
    const gx = (c + 0.1) * side
    p.quad([gx - 0.04 * side, y - 0.05, z0], [gx + 0.04 * side, y - 0.09, z0], [gx + 0.04 * side, y - 0.09, z1], [gx - 0.04 * side, y - 0.05, z1], [-side * 0.4, -1, 0], palette.interiorTrim)
    p.surface = SURFACE.plain
  }
  // Lamp channels, in lengths with dark joints: down the middle, or along both edges.
  const lamp = 1.2
  const half = lampsAt.length > 1 ? 0.08 : 0.13
  for (const lx of lampsAt) {
    for (let z = z0 + 0.1; z + 0.3 < z1; z += lamp + 0.08) {
      const e = Math.min(z + lamp, z1 - 0.1)
      p.surface = SURFACE.lamp
      p.quad([lx - half, y - 0.035, z], [lx + half, y - 0.035, z], [lx + half, y - 0.035, e], [lx - half, y - 0.035, e], DOWN, palette.litWindow)
      p.surface = SURFACE.plain
    }
    p.box(lx - half - 0.04, lx - half, y - 0.045, y, z0, z1, palette.interiorTrim)
    p.box(lx + half, lx + half + 0.04, y - 0.045, y, z0, z1, palette.interiorTrim)
  }
}

/** Slatted racks over the windows on brackets, as in the standard coaches. */
function racks(p: Pieces, plan: CarPlan): void {
  for (const r of plan.racks) {
    for (const side of [-1, 1] as const) {
      const x0 = plan.wall * side
      const x1 = (plan.wall - RACK_DEPTH) * side
      // Front and back rails, then slats across.
      p.tube([[x1, RACK_Y, r.z0 + 0.05], [x1, RACK_Y, r.z1 - 0.05]], 0.016, palette.interiorChrome, 8)
      p.box(x0, x0 - 0.03 * side, RACK_Y - 0.02, RACK_Y + 0.04, r.z0 + 0.05, r.z1 - 0.05, palette.interiorTrim)
      for (let z = r.z0 + 0.1; z < r.z1 - 0.08; z += 0.09) {
        p.box(Math.min(x0, x1), Math.max(x0, x1), RACK_Y - 0.012, RACK_Y + 0.004, z - 0.018, z + 0.018, palette.interiorTrim)
      }
      for (let z = r.z0 + 0.3; z < r.z1 - 0.2; z += 1.75) {
        p.tube([[x0, RACK_Y - 0.2, z], [x0 - 0.12 * side, RACK_Y - 0.14, z], [x1, RACK_Y, z]], 0.014, palette.interiorChrome, 6)
      }
    }
  }
}

function floors(p: Pieces, plan: CarPlan, z0: number, z1: number): void {
  const w = plan.wall
  const step = 0.3
  for (let z = z0; z < z1 - 1e-6; z += step) {
    const e = Math.min(z + step, z1)
    const f = floorAt(plan, (z + e) / 2)
    const zone = plan.zones.find((zone) => zone.first && (z + e) / 2 > zone.z0 && (z + e) / 2 < zone.z1)
    const first = zone !== undefined
    const carpet = plan.panorama !== null && (z + e) / 2 > plan.panorama.z0 && (z + e) / 2 < plan.panorama.z1
    p.surface = carpet ? SURFACE.carpetLines : SURFACE.floor
    p.quad([-w, f, z], [w, f, z], [w, f, e], [-w, f, e], UP, carpet ? palette.panoramaCarpet : palette.interiorFloor)
    if (carpet) {
      // A red line along each edge of the aisle.
      p.surface = SURFACE.plain
      const [a0, a1] = first ? [-0.6, 0.155] : [-0.26, 0.26]
      for (const x of [a0, a1]) p.box(x - 0.012, x + 0.012, f, f + 0.003, z, e, palette.rhbRed)
    } else if (first) {
      p.surface = SURFACE.carpet
      // The runner starts clear of the partition's door sill.
      const r0 = Math.max(z, zone!.z0 + 0.06)
      p.quad([-0.62, f + 0.004, r0], [0.18, f + 0.004, r0], [0.18, f + 0.004, e], [-0.62, f + 0.004, e], UP, palette.interiorCarpet)
    }
    p.surface = SURFACE.plain
    const next = floorAt(plan, e + 0.01)
    if (e < z1 - 1e-6 && Math.abs(next - f) > 0.01) {
      // A step, with a yellow nosing on its edge.
      const lo = Math.min(f, next)
      const hi = Math.max(f, next)
      const faceZ = e
      const n = [0, 0, next > f ? -1 : 1]
      p.quad([-w, lo, faceZ], [w, lo, faceZ], [w, hi, faceZ], [-w, hi, faceZ], n, palette.interiorTrim)
      p.box(-w, w, hi - 0.004, hi + 0.004, faceZ - 0.04, faceZ + 0.04, palette.liveryYellow)
    }
  }
}

function table(p: Pieces, box: { x0: number; x1: number; z0: number; z1: number; top: number }, plan: CarPlan, wood: boolean): void {
  const f = floorAt(plan, (box.z0 + box.z1) / 2)
  const y = f + box.top
  const side = box.x0 + box.x1 > 0 ? 1 : -1
  const wall = plan.wall * side
  p.addRound(roundedPlate(box.x0, box.x1, box.z0, box.z1, y, 0.03, 0.07), wood ? palette.tableWood : palette.interiorPanel)
  // A map of the line inlaid in the top: the route in red on a pale ground.
  const zc = (box.z0 + box.z1) / 2
  const inner = side > 0 ? box.x0 : box.x1
  const xm = (inner + wall) / 2
  p.quad([xm - 0.1, y + 0.002, zc - 0.12], [xm + 0.1, y + 0.002, zc - 0.12], [xm + 0.1, y + 0.002, zc + 0.12], [xm - 0.1, y + 0.002, zc + 0.12], UP, palette.wallCream)
  const route = [[-0.07, -0.1], [-0.03, -0.06], [-0.04, 0.0], [0.02, 0.03], [0.0, 0.07], [0.06, 0.1]]
  for (let k = 0; k + 1 < route.length; k++) {
    const [ax, az] = route[k]!
    const [bx, bz] = route[k + 1]!
    const len = Math.hypot(bx! - ax!, bz! - az!)
    const m = new Matrix4().makeRotationY(Math.atan2(bx! - ax!, bz! - az!)).setPosition(xm + (ax! + bx!) / 2, y + 0.004, zc + (az! + bz!) / 2)
    p.box(-0.0025, 0.0025, 0, 0.001, -len / 2 - 0.0025, len / 2 + 0.0025, palette.rhbRed, m)
  }
  // The pedestal from the wall, and the litter bin under it.
  const px0 = Math.min(wall, wall - 0.2 * side)
  const px1 = Math.max(wall, wall - 0.2 * side)
  p.addRound(roundedSlab((px1 - px0) / 2, f + 0.3, y - 0.03, zc - 0.07, zc + 0.07, 0.03).translate((px0 + px1) / 2, 0, 0), palette.interiorTrim)
  p.addRound(roundedSlab(0.1, f + 0.1, f + 0.32, zc - 0.1, zc + 0.1, 0.02).translate(wall - 0.12 * side, 0, 0), palette.interiorTrim)
  p.box(wall - 0.2 * side, wall - 0.04 * side, f + 0.295, f + 0.3, zc - 0.08, zc + 0.08, palette.interiorGasket)
}

/** An end or partition wall across the car at `z`, with a door opening; the wall's shape follows the car's section. */
export function crossWall(p: Pieces, plan: CarPlan, z: number, facing: 1 | -1, doorX: number | null, section: Vector2[], hex: number): void {
  const f = floorAt(plan, z - facing * 0.05)
  const holes: Vector2[][] = []
  const shape = section.map((v) => new Vector2(v.x, Math.max(v.y, f)))
  if (doorX !== null) {
    const d0 = doorX - END_DOOR_WIDTH / 2
    const d1 = doorX + END_DOOR_WIDTH / 2
    // The door opening reaches the floor, so it is cut from the outline.
    const out: Vector2[] = []
    for (const v of shape) out.push(v)
    const bottom = out.findIndex((v) => v.y <= f + 1e-6 && v.x > 0)
    out.splice(bottom, 0, new Vector2(d0, f), new Vector2(d0, f + DOOR_HEIGHT), new Vector2(d1, f + DOOR_HEIGHT), new Vector2(d1, f))
    p.polygon(out, holes, 'z', z, facing, hex)
    const back = z - facing * 0.08
    const n1 = [1, 0, 0]
    p.quad([d0, f, z], [d0, f + DOOR_HEIGHT, z], [d0, f + DOOR_HEIGHT, back], [d0, f, back], n1, palette.interiorTrim)
    p.quad([d1, f, z], [d1, f + DOOR_HEIGHT, z], [d1, f + DOOR_HEIGHT, back], [d1, f, back], [-1, 0, 0], palette.interiorTrim)
    p.quad([d0, f + DOOR_HEIGHT, z], [d1, f + DOOR_HEIGHT, z], [d1, f + DOOR_HEIGHT, back], [d0, f + DOOR_HEIGHT, back], DOWN, palette.interiorTrim)
    p.box(d0, d1, f, f + 0.004, Math.min(z, back), Math.max(z, back), palette.interiorTrim)
  } else {
    p.polygon(shape, holes, 'z', z, facing, hex)
  }
}

/** The inner outline of the car's section at the walls, for a cross wall: floor, walls, cove, ceiling. */
export function standardSection(plan: CarPlan, floor: number, top = plan.ceiling): Vector2[] {
  const w = plan.wall
  const c = coveInner(plan) + (top < plan.ceiling ? 0.05 : 0)
  return [new Vector2(-w, floor), new Vector2(w, floor), new Vector2(w, WALL_TOP), new Vector2(c, top), new Vector2(-c, top), new Vector2(-w, WALL_TOP)]
}

/** Small things on an end wall: the info screen over the door, a class sign, the extinguisher and the emergency handle. */
function endFittings(p: Pieces, plan: CarPlan, z: number, facing: 1 | -1, doorX: number, first: boolean): void {
  const f = floorAt(plan, z - facing * 0.05)
  const zf = z + facing * 0.012
  p.box(doorX - 0.34, doorX + 0.34, f + 2.02, f + 2.2, zf, zf + facing * 0.04, palette.interiorGasket)
  p.surface = SURFACE.lamp
  p.quad([doorX - 0.3, f + 2.08, zf + facing * 0.042], [doorX + 0.3, f + 2.08, zf + facing * 0.042], [doorX + 0.3, f + 2.14, zf + facing * 0.042], [doorX - 0.3, f + 2.14, zf + facing * 0.042], [0, 0, facing], palette.flowerYellow)
  p.surface = SURFACE.plain
  // The class number beside the door, a white plate with the digit in dark strokes.
  const sx = doorX + 0.62
  p.box(sx - 0.1, sx + 0.1, f + 1.72, f + 1.92, zf, zf + facing * 0.01, palette.signBlue)
  const zd = zf + facing * 0.014
  if (first) {
    p.box(sx - 0.012, sx + 0.012, f + 1.75, f + 1.89, zd, zd + facing * 0.004, palette.liveryWhite)
    p.box(sx - 0.04, sx, f + 1.86, f + 1.885, zd, zd + facing * 0.004, palette.liveryWhite)
  } else {
    for (const [x0, x1, y0, y1] of [[-0.045, 0.045, 1.865, 1.89], [0.02, 0.045, 1.82, 1.89], [-0.045, 0.045, 1.81, 1.835], [-0.045, -0.02, 1.75, 1.83], [-0.045, 0.045, 1.75, 1.775]] as const) {
      p.box(sx + x0, sx + x1, f + y0, f + y1, zd, zd + facing * 0.004, palette.liveryWhite)
    }
  }
  // Extinguisher on its bracket and the red emergency handle box.
  const ex = doorX - 0.75
  if (Math.abs(ex) < plan.wall - 0.12) {
    p.cylinder(ex, f + 0.45, z + facing * 0.1, 0.07, 0.46, palette.rhbRed, 'y', 14)
    p.cylinder(ex, f + 0.72, z + facing * 0.1, 0.028, 0.08, palette.bogie, 'y', 10)
    p.box(ex - 0.09, ex + 0.09, f + 1.3, f + 1.5, zf, zf + facing * 0.05, palette.rhbRed)
    p.box(ex - 0.05, ex + 0.05, f + 1.34, f + 1.38, zf + facing * 0.05, zf + facing * 0.065, palette.liveryWhite)
  }
}

/** A sliding door leaf, built at the origin: x across its width, glass in its upper part. */
function doorLeaf(solid: Pieces, glass: Pieces, width: number, segment: number): void {
  // The leaf laps the opening on every side, so no crack shows round a shut door.
  const h = DOOR_HEIGHT + DOOR_LAP
  const light = { z: 0, length: width - 2 * DOOR_LAP - 0.18, sill: 0.35, head: DOOR_HEIGHT - 0.13, radius: 0.05 }
  const inner = outline(light)
  // The leaf is a plate in x (as z) and y, drawn from both sides.
  const leafOutline = [new Vector2(-width / 2, -0.01), new Vector2(width / 2, -0.01), new Vector2(width / 2, h), new Vector2(-width / 2, h)]
  const flip = (v: Vector2) => new Vector2(v.x, v.y)
  for (const [z, facing] of [[0.02, 1], [-0.02, -1]] as const) {
    solid.polygon(leafOutline.map(flip), [inner.map(flip)], 'z', z, facing, palette.interiorTrim)
  }
  solid.strip(inner.map((v) => [v.x, v.y, 0.02]), inner.map((v) => [v.x, v.y, -0.02]), (k) => {
    const a = inner[k]!
    const b = inner[(k + 1) % inner.length]!
    const mx = (a.x + b.x) / 2
    const my = (a.y + b.y) / 2 - (light.sill + light.head) / 2
    const l = Math.hypot(mx, my) || 1
    return [-mx / l, -my / l, 0]
  }, palette.interiorGasket)
  for (const [x, facing] of [[width / 2, 1], [-width / 2, -1]] as const) solid.quad([x, 0, -0.02], [x, h, -0.02], [x, h, 0.02], [x, 0, 0.02], [facing, 0, 0], palette.interiorGasket)
  solid.box(width / 2 - 0.14, width / 2 - 0.08, 0.95, 1.2, -0.035, 0.035, palette.interiorChrome)
  glass.segment = segment
  glass.polygon(inner.map(flip), [], 'z', 0.0, 1, palette.coachWindow)
  glass.polygon(inner.map(flip), [], 'z', -0.001, -1, palette.coachWindow)
}

/** Points along `from` to `to` with every edge in `edges` among them, about `count` steps apart. */
function breaks(from: number, to: number, count: number, edges: readonly number[]): number[] {
  const out = new Set<number>()
  for (let k = 0; k <= count; k++) out.add(from + ((to - from) * k) / count)
  for (const e of edges) if (e > from && e < to) out.add(e)
  return [...out].sort((m, n) => m - n)
}

/**
 * A cab behind its glazed partition, built at the +z end: the nose from the
 * inside, the windscreen panes, side walls with the cab window, the desk with
 * its screens and controller, and the driver's seat. `wall` is the
 * partition's z.
 */
function cab(p: Pieces, glass: Pieces, plan: CarPlan, spec: CabSpec, wall: number, windscreen: number, side: number): void {
  const end = plan.half
  const inset = 0.09
  const f = floorAt(plan, wall)
  const at = (y: number, t: number): number[] => {
    const { p: q, n } = frontPoint(end, y, t, spec.nose)
    return [q[0] - n[0] * inset, q[1] - n[1] * inset, q[2] - n[2] * inset]
  }
  const yTop = 2.62
  const [g0, g1] = spec.glassY
  const ys = breaks(f, yTop, 10, [g0, g1])
  const ts = breaks(-0.99, 0.99, 12, spec.panes.flat())
  // The nose from the floor to the roof line, inside the outer skin.
  for (let r = 0; r + 1 < ys.length; r++) {
    const y0 = ys[r]!
    const y1 = ys[r + 1]!
    for (let c = 0; c + 1 < ts.length; c++) {
      const t0 = ts[c]!
      const t1 = ts[c + 1]!
      const inGlass = y0 >= g0 - 1e-6 && y1 <= g1 + 1e-6 && spec.panes.some(([a, b]) => t0 >= a - 1e-6 && t1 <= b + 1e-6)
      const a = at(y0, t0)
      const b = at(y0, t1)
      const c1 = at(y1, t1)
      const d = at(y1, t0)
      const n = [0, 0, -1]
      if (inGlass) {
        glass.segment = windscreen
        glass.quad(a, b, c1, d, n, palette.coachWindow)
      } else p.quad(a, b, c1, d, n, y0 < 1.35 ? palette.roofDarkGrey : palette.interiorTrim)
    }
  }
  // Side walls from the partition to the nose, with the cab side window.
  const win = spec.window
  for (const s of [-1, 1] as const) {
    const x = plan.wall * s
    const w0 = end - win.fromEnd0
    const w1 = end - win.fromEnd1
    const noseZ = (y: number) => at(y, s * 0.99)[2]!
    const opening = { z: (w0 + w1) / 2, length: w1 - w0, sill: win.sill, head: win.head, radius: 0.1 }
    const out = [new Vector2(wall, f), new Vector2(noseZ(f), f), new Vector2(noseZ(1.4), 1.4), new Vector2(noseZ(yTop), yTop), new Vector2(wall, yTop)]
    p.polygon(out, [outline(opening)], 'x', x, s > 0 ? -1 : 1, palette.interiorPanel)
    windowFrame(p, glass, opening, s, plan.wall, side, palette.interiorGasket)
  }
  // Ceiling and floor of the cab.
  p.quad([-plan.wall, yTop, wall], [plan.wall, yTop, wall], at(yTop, 0.99), at(yTop, -0.99), DOWN, palette.interiorPanel)
  p.quad([-plan.wall, f, wall], [plan.wall, f, wall], at(f, 0.99), at(f, -0.99), UP, palette.interiorFloor)
  // The desk: a sloping panel with two screens and the controller, stopping where the nose narrows at its outer corners.
  const dz0 = end - spec.desk
  const dz1 = at(1.25, 0.72)[2]! - 0.03
  p.box(-0.9, 0.9, f, f + 0.78, dz0, dz1, palette.roofDarkGrey)
  const slope = [[-0.9, f + 0.78, dz0], [0.9, f + 0.78, dz0], [0.9, f + 1.05, dz1], [-0.9, f + 1.05, dz1]]
  p.quad(slope[0]!, slope[1]!, slope[2]!, slope[3]!, [0, 0.9, -0.4], palette.interiorGasket)
  for (const sx of [-0.45, 0.45]) {
    p.surface = SURFACE.lamp
    const a = (u: number, v: number) => [sx + u, f + 0.8 + 0.22 * v + 0.006, dz0 + (dz1 - dz0) * v]
    p.quad(a(-0.17, 0.3), a(0.17, 0.3), a(0.17, 0.75), a(-0.17, 0.75), [0, 0.9, -0.4], palette.skyHorizonNoon)
    p.surface = SURFACE.plain
  }
  p.cylinder(0.25, f + 0.9, dz0 + 0.15, 0.03, 0.12, palette.bogie, 'y', 10)
  p.cylinder(0.25, f + 0.97, dz0 + 0.15, 0.04, 0.04, palette.rhbRed, 'y', 12)
  // The driver's seat in the middle, on its column.
  const seatZ = dz0 - 0.55
  p.cylinder(0, f + 0.25, seatZ, 0.05, 0.5, palette.interiorTrim, 'y', 12)
  p.addRound(roundedSlab(0.26, f + 0.44, f + 0.56, seatZ - 0.25, seatZ + 0.22, 0.05), palette.seatLeather)
  p.addRound(roundedSlab(0.25, f + 0.52, f + 1.25, seatZ - 0.32, seatZ - 0.2, 0.06), palette.seatLeather)
}

/**
 * The partition behind the cab: a wide window into the cab, so passengers
 * see the line ahead over the driver's shoulder, and the locked cab door.
 */
function cabPartition(p: Pieces, glass: Pieces, plan: CarPlan, z: number, segment: number): void {
  const f = floorAt(plan, z - 0.1)
  const view = { z: -0.25, length: 1.3, sill: f + 0.95, head: f + 1.9, radius: 0.1 }
  const hole = outline(view).map((v) => new Vector2(v.x, v.y))
  const doorLight = outline({ z: 0.78, length: 0.3, sill: f + 1.25, head: f + 1.8, radius: 0.05 })
  const section = standardSection(plan, f)
  for (const facing of [-1, 1] as const) p.polygon(section, [hole, doorLight], 'z', z + (facing > 0 ? 0.03 : 0), facing, facing < 0 ? palette.interiorWallGreen : palette.interiorTrim)
  glass.segment = segment
  glass.polygon(hole, [], 'z', z + 0.015, -1, palette.coachWindow)
  glass.polygon(doorLight, [], 'z', z + 0.015, -1, palette.coachWindow)
  // The frames on the saloon side and the cab door's outline and handle.
  p.strip(outline(view, FRAME).map((v) => [v.x, v.y, z - 0.006]), hole.map((v) => [v.x, v.y, z - 0.006]), () => [0, 0, -1], palette.interiorPanel)
  const door = [new Vector2(0.45, f), new Vector2(1.1, f), new Vector2(1.1, f + DOOR_HEIGHT), new Vector2(0.45, f + DOOR_HEIGHT)]
  for (let k = 0; k < door.length; k++) {
    const a = door[k]!
    const b = door[(k + 1) % door.length]!
    p.box(Math.min(a.x, b.x) - 0.006, Math.max(a.x, b.x) + 0.006, Math.min(a.y, b.y) - 0.006, Math.max(a.y, b.y) + 0.006, z - 0.01, z - 0.004, palette.interiorGasket)
  }
  p.box(0.5, 0.56, f + 1.0, f + 1.04, z - 0.05, z - 0.01, palette.interiorChrome)
}

/**
 * The panorama coach's inner surface, after the Bernina Express photos:
 * tall arched panes in thick dark rubber curving up into the roof, wide pale
 * pillars between them, and a vaulted perforated ceiling band down the middle
 * with a strip of warm lights, the lower wall dark red.
 */
function panoramaShell(p: Pieces, glass: Pieces, plan: CarPlan): void {
  const pan = plan.panorama!
  const f = floorAt(plan, 0)
  // The glass band's section, brought inside the skin; the pillars stand a little further in.
  const section = PANORAMA_GLASS_SECTION.map(([x, y]) => {
    const nx = x
    const ny = y - 1.6
    const l = Math.hypot(nx, ny)
    return { x, y, nx: nx / l, ny: ny / l }
  })
  // Inside, the glass stops where the ceiling band begins, well short of the middle.
  const last = PANORAMA_GLASS_TOP
  const inside = (i: number, by: number) => [section[i]!.x - section[i]!.nx * by, section[i]!.y - section[i]!.ny * by] as const
  const glassIn = 0.04
  const pillarIn = 0.11
  const bays = pan.bays
  const bayLength = (pan.z1 - pan.z0) / bays
  const rubber = palette.interiorGasket
  // The long parts run on into the partitions at both ends of the saloon.
  const za = pan.z0 - 0.07
  const zb = pan.z1 + 0.07
  for (const s of [-1, 1] as const) {
    for (let k = 0; k < bays; k++) {
      glass.segment = k
      const za = pan.z0 + k * bayLength
      const zb = za + bayLength
      for (let i = 0; i < last; i++) {
        const [x0, y0] = inside(i, glassIn)
        const [x1, y1] = inside(i + 1, glassIn)
        const n0 = [-s * section[i]!.nx, -section[i]!.ny, 0]
        const n1 = [-s * section[i + 1]!.nx, -section[i + 1]!.ny, 0]
        glass.smoothQuad([s * x0, y0, za], [s * x1, y1, za], [s * x1, y1, zb], [s * x0, y0, zb], n0, n1, n1, n0, palette.coachWindow)
      }
    }
    // Wide arched pillars: a pale face, bevelled cheeks down to thick rubber at the glass.
    for (let k = 0; k <= bays; k++) {
      const zc = pan.z0 + k * bayLength
      const w = k === 0 || k === bays ? PANORAMA_PILLAR.end : PANORAMA_PILLAR.bay
      for (let i = 0; i < last; i++) {
        const [xa, ya] = inside(i, pillarIn)
        const [xb, yb] = inside(i + 1, pillarIn)
        const [ga, gya] = inside(i, glassIn + 0.004)
        const [gb, gyb] = inside(i + 1, glassIn + 0.004)
        const n = [-s * section[i]!.nx, -section[i]!.ny, 0]
        p.quad([s * xa, ya, zc - w + 0.03], [s * xb, yb, zc - w + 0.03], [s * xb, yb, zc + w - 0.03], [s * xa, ya, zc + w - 0.03], n, palette.panoramaPillar)
        for (const e of [-1, 1] as const) {
          const zFace = zc + e * (w - 0.03)
          const zFoot = zc + e * (w + 0.02)
          const cheek = [-s * section[i]!.nx * 0.6, -section[i]!.ny * 0.6, e * 0.8]
          p.quad([s * xa, ya, zFace], [s * xb, yb, zFace], [s * gb, gyb, zFoot], [s * ga, gya, zFoot], cheek, palette.panoramaPillar)
          const zg = zc + e * (w + PANORAMA_PILLAR.rubber)
          p.quad([s * ga, gya, zFoot], [s * gb, gyb, zFoot], [s * gb, gyb, zg], [s * ga, gya, zg], n, rubber)
        }
      }
      if (k === 0 || k === bays) continue
      // A coat hook and a small seat number plate, blue and red, on each pillar.
      const [hx, hy] = inside(2, pillarIn + 0.01)
      p.box(s * (hx - 0.03), s * hx, hy + 0.02, hy + 0.2, zc - 0.025, zc + 0.025, palette.interiorChrome)
      p.box(s * (hx - 0.06), s * (hx - 0.01), hy + 0.14, hy + 0.17, zc - 0.012, zc + 0.012, palette.interiorChrome)
      const [nx, ny] = inside(1, pillarIn + 0.005)
      p.box(s * (nx - 0.01), s * nx, ny - 0.05, ny - 0.005, zc - 0.07, zc + 0.03, palette.signBlue)
      p.box(s * (nx - 0.012), s * nx, ny - 0.05, ny - 0.005, zc + 0.03, zc + 0.07, palette.rhbRed)
    }
    // Below the glass: the dark red lower wall, a rubber sill and the heater.
    const [sx, sy] = inside(0, glassIn)
    const lx = plan.wall * s
    p.quad([lx, f + HEATER, za], [lx, sy - 0.04, za], [lx, sy - 0.04, zb], [lx, f + HEATER, zb], [-s, 0, 0], palette.panoramaLowerRed)
    p.box(lx, lx - (LEDGE + 0.02) * s, sy - 0.05, sy - 0.02, za, zb, palette.panoramaPillar)
    p.quad([lx, sy - 0.02, za], [s * sx, sy, za], [s * sx, sy, zb], [lx, sy - 0.02, zb], UP, rubber)
    p.surface = SURFACE.ribbed
    const hx = lx - 0.07 * s
    p.quad([hx, f + 0.02, za], [hx, f + HEATER, za], [hx, f + HEATER, zb], [hx, f + 0.02, zb], [-s, 0, 0], palette.interiorTrim)
    p.surface = SURFACE.plain
    p.quad([lx, f + HEATER, za], [hx, f + HEATER, za], [hx, f + HEATER, zb], [lx, f + HEATER, zb], UP, palette.interiorTrim)
    // The thick rubber where the glass meets the ceiling band, rounded.
    const [tx, ty] = inside(last, glassIn + 0.02)
    p.tube([[s * tx, ty, za], [s * tx, ty, zb]], 0.035, rubber, 10)
  }
  // The vaulted ceiling band: perforated pale panels rising to a warm strip of lights.
  const [ex, ey] = inside(last, glassIn + 0.03)
  const crown = ey + 0.1
  const lampHalf = 0.1
  const steps = 5
  const arch = (t: number) => [ex * (1 - t) + lampHalf * t, ey + (crown - ey) * Math.sin((t * Math.PI) / 2)] as const
  for (const s of [-1, 1] as const) {
    for (let k = 0; k < steps; k++) {
      const [x0, y0] = arch(k / steps)
      const [x1, y1] = arch((k + 1) / steps)
      const n = [-(y1 - y0) * s, -(Math.abs(x0 - x1)), 0]
      p.surface = SURFACE.perforated
      p.quad([s * x0, y0, za], [s * x1, y1, za], [s * x1, y1, zb], [s * x0, y0, zb], n, palette.interiorPanel)
      p.surface = SURFACE.plain
    }
    p.box(s * lampHalf, s * (lampHalf + 0.025), crown - 0.02, crown + 0.02, za, zb, palette.interiorTrim)
  }
  // A dark channel behind the diffusers, so nothing shows between them.
  p.quad([-lampHalf - 0.03, crown + 0.02, za], [lampHalf + 0.03, crown + 0.02, za], [lampHalf + 0.03, crown + 0.02, zb], [-lampHalf - 0.03, crown + 0.02, zb], DOWN, palette.interiorGasket)
  p.surface = SURFACE.lamp
  for (let z = pan.z0 + 0.03; z < pan.z1 - 0.1; z += 0.34) {
    const e = Math.min(z + 0.31, pan.z1 - 0.03)
    p.quad([-lampHalf, crown + 0.01, z], [lampHalf, crown + 0.01, z], [lampHalf, crown + 0.01, e], [-lampHalf, crown + 0.01, e], DOWN, palette.litWindow)
  }
  p.surface = SURFACE.plain
  // Luggage shelves at the saloon end: open tiers either side of the aisle.
  for (const o of plan.obstacles) {
    const x0 = o.x0
    const x1 = o.x1
    for (const tier of [0.04, 0.5, 1.0, o.top - 0.03]) p.box(x0, x1, f + tier, f + tier + 0.03, o.z0, o.z1, palette.interiorTrim)
    for (const z of [o.z0, o.z1]) {
      const inner = Math.abs(x0) < Math.abs(x1) ? x0 : x1
      p.box(inner - 0.02, inner + 0.02, f, f + o.top + 0.01, z - 0.02, z + 0.02, palette.interiorChrome)
    }
  }
}

/** The inner section of a panorama end wall and partition: the glazed band's shape, with the lower wall under it. */
export function panoramaSection(plan: CarPlan, floor: number): Vector2[] {
  const pts = PANORAMA_GLASS_SECTION.map(([x, y]) => {
    const l = Math.hypot(x, y - 1.6)
    return new Vector2(x - (x / l) * 0.1, y - ((y - 1.6) / l) * 0.1)
  })
  const upTo = pts.slice(0, PANORAMA_GLASS_TOP + 1)
  const right = [new Vector2(plan.wall, floor), ...upTo]
  const top = upTo[upTo.length - 1]!
  // Up past the ceiling band's lamp channel, which runs on into the wall.
  const crown = new Vector2(0, top.y + 0.25)
  const shoulder = new Vector2(top.x * 0.9, top.y + 0.12)
  const left = upTo.slice().reverse().map((v) => new Vector2(-v.x, v.y))
  return [...right, shoulder, crown, new Vector2(-shoulder.x, shoulder.y), ...left, new Vector2(-plan.wall, floor)]
}

function vestibuleWalls(p: Pieces, glass: Pieces, plan: CarPlan, z0: number, z1: number): void {
  for (const side of [-1, 1] as const) sideWall(p, glass, plan, side, z0, z1, palette.interiorPanel, palette.interiorPanel, SURFACE.plain)
  // In the panorama coach the vestibule has a lower flat ceiling under the curved roof.
  if (plan.panorama) {
    const y = VESTIBULE_CEILING
    const c = coveInner(plan) + 0.05
    p.quad([-c, y, z0], [c, y, z0], [c, y, z1], [-c, y, z1], DOWN, palette.interiorPanel)
    for (const side of [-1, 1] as const) {
      p.smoothQuad([plan.wall * side, WALL_TOP, z0], [c * side, y, z0], [c * side, y, z1], [plan.wall * side, WALL_TOP, z1], [-side, 0, 0], [0, -1, 0], [0, -1, 0], [-side, 0, 0], palette.interiorPanel)
    }
    p.surface = SURFACE.lamp
    p.quad([-0.3, y - 0.01, z0 + 0.25], [0.3, y - 0.01, z0 + 0.25], [0.3, y - 0.01, z1 - 0.25], [-0.3, y - 0.01, z1 - 0.25], DOWN, palette.litWindow)
    p.surface = SURFACE.plain
  } else ceiling(p, plan, z0, z1)
}

function seatGroups(plan: CarPlan): SeatGroup[] {
  const groups = new Map<string, SeatGroup>()
  const m = new Matrix4()
  for (const seat of plan.seats) {
    const handle = seatHandle(seat)
    const key = `${seat.kind}:${handle}`
    let g = groups.get(key)
    if (!g) {
      g = { kind: seat.kind, handle, matrices: [] }
      groups.set(key, g)
    }
    g.matrices.push(seatMatrix(plan, seat, m).clone())
  }
  return [...groups.values()]
}

/**
 * The handle side in the seat's own frame. A seat turned to face -z has its
 * x flipped, so its aisle side is flipped too.
 */
function seatHandle(seat: Seat): -1 | 0 | 1 {
  if (seat.kind === 'folding' || seat.aisle === 0) return 0
  return (seat.aisle * seat.facing) as -1 | 1
}

export function seatMatrix(plan: CarPlan, seat: Seat, out: Matrix4): Matrix4 {
  const f = floorAt(plan, seat.z)
  if (seat.kind === 'folding') {
    // Its back against the side wall, facing across the car.
    const box = seatBox(seat)
    const x = seat.side > 0 ? box.x1 : box.x0
    return out.makeRotationY(seat.side > 0 ? -Math.PI / 2 : Math.PI / 2).setPosition(x, f, seat.z)
  }
  return out.makeRotationY(seat.facing > 0 ? 0 : Math.PI).setPosition(seat.x, f, seat.z)
}

export function buildCar(plan: CarPlan): BuiltCar {
  const p = new Pieces()
  const glass = new Pieces()
  const [rear, front] = plan.ends
  const coach = plan.variant === 'coach'
  const allegra = plan.model === 'allegra-end' || plan.model === 'allegra-middle'
  const saloonHex = coach || plan.panorama ? palette.interiorWallGreen : palette.interiorPanel
  floors(p, plan, rear.wall, front.wall)
  if (plan.panorama) {
    const pan = plan.panorama
    panoramaShell(p, glass, plan)
    vestibuleWalls(p, glass, plan, rear.wall, pan.z0 - 0.08)
    vestibuleWalls(p, glass, plan, pan.z1 + 0.08, front.wall)
  } else {
    for (const side of [-1, 1] as const) sideWall(p, glass, plan, side, rear.wall, front.wall, saloonHex, palette.panelOak, SURFACE.oak)
    // The Allegra has its lamps along both edges of the ceiling, the coach down the middle.
    ceiling(p, plan, rear.wall, front.wall, allegra ? [-0.72, 0.72] : [0])
    racks(p, plan)
  }
  for (const side of [-1, 1] as const) sideDoors(p, glass, plan, side)
  const sectionAt = (z: number) => (plan.panorama ? panoramaSection(plan, floorAt(plan, z)) : standardSection(plan, floorAt(plan, z)))
  const first = plan.zones.some((z) => z.first)
  for (const [end, facing] of [[rear, 1], [front, -1]] as const) {
    if (end.cab) continue
    // The panorama coach's end walls are a metal mesh panel.
    if (plan.panorama) p.surface = SURFACE.perforated
    crossWall(p, plan, end.wall, facing, 0, plan.panorama ? standardSection(plan, floorAt(plan, end.wall), VESTIBULE_CEILING) : sectionAt(end.wall), plan.panorama ? palette.interiorChrome : palette.interiorPanel)
    p.surface = SURFACE.plain
    endFittings(p, plan, end.wall, facing, 0, first && facing < 0)
  }
  const doors: DoorLeaf[] = []
  const doorSolid = new Pieces()
  const doorGlass = new Pieces()
  doorLeaf(doorSolid, doorGlass, END_DOOR_WIDTH + 2 * DOOR_LAP, plan.segments.length)
  for (const [end, facing] of [[rear, 1], [front, -1]] as const) {
    if (!end.cab) doors.push({ x: 0, y: floorAt(plan, end.wall - facing * 0.05), z: end.wall - facing * 0.04, slide: 1, width: END_DOOR_WIDTH, reach: 1.6 })
  }
  for (const part of plan.partitions) {
    for (const facing of [-1, 1] as const) {
      const section = plan.panorama ? panoramaSection(plan, floorAt(plan, part.z)) : standardSection(plan, floorAt(plan, part.z))
      if (plan.panorama) p.surface = SURFACE.perforated
      crossWall(p, plan, part.z + facing * 0.03, facing, part.doorX, section, plan.panorama ? palette.interiorChrome : palette.interiorPanel)
      p.surface = SURFACE.plain
    }
    // Glass either side of the door, over a solid lower panel.
    const f = floorAt(plan, part.z)
    for (const s of [-1, 1] as const) {
      const a = part.doorX + s * (part.doorWidth / 2 + 0.12)
      const b = s * (plan.wall - 0.15)
      if (Math.abs(b) - Math.abs(a) < 0.2 || Math.sign(a) !== s) continue
      const light = [new Vector2(Math.min(a, b), f + 0.9), new Vector2(Math.max(a, b), f + 0.9), new Vector2(Math.max(a, b), f + 2.0), new Vector2(Math.min(a, b), f + 2.0)]
      glass.segment = plan.segments.length
      for (const facing of [-1, 1] as const) glass.polygon(light, [], 'z', part.z + facing * 0.034, facing, palette.coachWindow)
    }
    doors.push({ x: part.doorX, y: f, z: part.z, slide: part.doorX > 0 ? -1 : 1, width: part.doorWidth, reach: 1.4 })
  }
  const cabSpec = CABS[plan.model]
  if (front.cab && cabSpec) {
    cabPartition(p, glass, plan, front.wall, plan.segments.length)
    cab(p, glass, plan, cabSpec, front.wall, plan.segments.length - 1, plan.segments.length - 1)
  }
  if (rear.cab && cabSpec) {
    // Built at the front end, then turned round.
    const turned = new Pieces()
    const turnedGlass = new Pieces()
    cabPartition(turned, turnedGlass, plan, -rear.wall, plan.segments.length)
    cab(turned, turnedGlass, plan, cabSpec, -rear.wall, plan.segments.length - 2, plan.segments.length - 2)
    p.mergeTurned(turned)
    glass.mergeTurned(turnedGlass)
  }
  for (const t of plan.tables) table(p, t, plan, plan.zones.some((z) => z.first) && plan.panorama === null)
  // The middle car's cabinets over the bogies.
  if (plan.variant === 'allegra-middle' || plan.variant === 'abe44') {
    for (const o of plan.obstacles) {
      const f = floorAt(plan, (o.z0 + o.z1) / 2)
      p.addRound(roundedSlab((o.x1 - o.x0) / 2, f, f + o.top, o.z0, o.z1, 0.04).translate((o.x0 + o.x1) / 2, 0, 0), palette.interiorPanel)
      const zf = Math.abs(o.z0) < Math.abs(o.z1) ? o.z0 : o.z1
      p.box(o.x0 + 0.1, o.x0 + 0.14, f + 0.9, f + 1.2, zf - 0.02, zf + 0.02, palette.interiorChrome)
    }
  }
  // Grab poles, each with a yellow stop button.
  for (const pole of plan.poles) {
    const f = floorAt(plan, pole.z)
    p.tube([[pole.x, f, pole.z], [pole.x, plan.ceiling, pole.z]], POLE, palette.interiorChrome, 10)
    p.box(pole.x - 0.035, pole.x + 0.035, f + 1.3, f + 1.42, pole.z - 0.035, pole.z + 0.035, palette.liveryYellow)
  }
  if (plan.variant === 'allegra-end') {
    const o = plan.obstacles[0]!
    for (const tier of [0.02, 0.62, 1.2, o.top - 0.03]) p.box(o.x0, o.x1, 0.62 + tier, 0.62 + tier + 0.03, o.z0, o.z1, palette.interiorTrim)
    for (const z of [o.z0, o.z1]) p.box(o.x0 - 0.02, o.x0 + 0.02, 0.62, 0.62 + o.top + 0.01, z - 0.02, z + 0.02, palette.interiorChrome)
    // Glass screens at the seats' end toward the vestibule.
    const z = plan.partitions[0]!.z - 1.4 + 0.08
    for (const s of [-1, 1] as const) {
      const a = s * 0.26
      const b = s * (plan.wall - 0.02)
      glass.segment = plan.segments.length
      for (const facing of [-1, 1] as const) glass.polygon([new Vector2(Math.min(a, b), 0.62 + 0.55), new Vector2(Math.max(a, b), 0.62 + 0.55), new Vector2(Math.max(a, b), 0.62 + 1.85), new Vector2(Math.min(a, b), 0.62 + 1.85)], [], 'z', z + facing * 0.004, facing, palette.coachWindow)
      p.box(a - 0.015, a + 0.015, 0.62, 0.62 + 1.85, z - 0.015, z + 0.015, palette.interiorChrome)
      // Frosted stripes across the screen, as on the Allegra's.
      for (let k = 0; k < 7; k++) {
        const y = 0.62 + 0.75 + k * 0.1
        for (const facing of [-1, 1] as const) p.quad([Math.min(a, b), y, z + facing * 0.006], [Math.max(a, b), y, z + facing * 0.006], [Math.max(a, b), y + 0.035, z + facing * 0.006], [Math.min(a, b), y + 0.035, z + facing * 0.006], [0, 0, facing], palette.wallWhite)
      }
    }

  }
  return { solid: p.build(), glass: glass.build(), seats: seatGroups(plan), doors, doorSolid: doorSolid.build(), doorGlass: doorGlass.build() }
}

