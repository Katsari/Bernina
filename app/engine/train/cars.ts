// Body frame: +z toward the cab end, +y up, x to the right, origin on the centre line
// at the underframe. Shapes and liveries follow photos of Allegra 3506 at Alp Grüm
// and Ospizio Bernina and the panorama coaches at Pontresina.
import type { BufferGeometry } from 'three'
import { KIND, TrainMeshBuilder } from './builder'
import {
  body,
  COLOUR,
  foldedPantograph,
  frontLamp,
  frontPatch,
  ABE_NOSE,
  ALLEGRA_NOSE,
  halfWidthAt,
  type NoseShape,
  PANORAMA_BANDS,
  PANTOGRAPH_BASE,
  roofCover,
  SECTION_BANDS,
  sideDecal,
  sideDoor,
  sideLine,
  sideWindow,
  underfloor,
} from './car-kit'
import { DECALS, decalAspect } from './lettering'
import { ABE_CAB_WALL, ABE_CAB_WINDOW, ABE_DOOR, ABE_PANTOGRAPH_AT, ABE_WINDOWS, abe44 } from './abe44'
import { CAR_LENGTHS, CAR_MODELS, PANTOGRAPH_ALONG, type CarModel } from './layout'
import { ROOF_COVERS } from './roof'
import { pantograph } from './running-gear'

export { GANGWAY_MODEL_LENGTH, PANTOGRAPH_HEIGHT, WHEEL_RADIUS } from './running-gear'

export { RAIL_TOP } from '../track/heights'
export { frontPoint, HALF_WIDTH, NOSE, PANORAMA_GLASS_SECTION, PANTOGRAPH_BASE, ROOF_TOP } from './car-kit'
export const BODY_ABOVE_WHEEL = 0.319
/** Along the Allegra end car from its middle to the raised pantograph, in metres; negative is away from the cab. */
export const PANTOGRAPH_AT = PANTOGRAPH_ALONG['allegra-end']!

export const END_CAR_WINDOWS = {
  /** Middle of the rearmost window along z, the pitch and the count toward the cab. */
  first: -7.275,
  pitch: 1.75,
  count: 7,
  /** Windows after this one (counted from the rear) sit past the door. */
  doorAfter: 4,
  door: 1.4,
  length: 1.35,
  sill: 1.25,
  head: 2.2,
  firstClassFrom: 5,
} as const

export function endCarWindow(k: number): number {
  const w = END_CAR_WINDOWS
  return w.first + k * w.pitch + (k > w.doorAfter ? w.door : 0)
}

/** A side window opening, the same on both sides: middle along z, length, sill and head over the body frame, corner radius, in metres. */
export interface SideOpening {
  z: number
  length: number
  sill: number
  head: number
  radius: number
}

/** A side door, the same on both sides: middle along z, width, bottom and top, in metres. */
export interface SideDoorOpening {
  z: number
  width: number
  bottom: number
  top: number
}

const END_DOOR_Z = endCarWindow(END_CAR_WINDOWS.doorAfter) + END_CAR_WINDOWS.length / 2 + (END_CAR_WINDOWS.pitch - END_CAR_WINDOWS.length + END_CAR_WINDOWS.door) / 2
const COACH_HALF = 17.5 / 2
const PANORAMA_HALF = 16.45 / 2

/** The glazed side windows of each car, shared by the outside and the ride interiors. The panorama coach's glass is a band, not openings. */
export const SIDE_WINDOWS: Record<CarModel, readonly SideOpening[]> = {
  'allegra-end': Array.from({ length: END_CAR_WINDOWS.count }, (_, k) => ({ z: endCarWindow(k), length: END_CAR_WINDOWS.length, sill: END_CAR_WINDOWS.sill, head: END_CAR_WINDOWS.head, radius: 0.13 })),
  'allegra-middle': [
    ...[-6.1].map((z) => ({ z, length: 0.9, sill: 1.25, head: 2.2, radius: 0.13 })),
    ...[-2.7, -0.9, 0.9, 2.7].map((z) => ({ z, length: 1.4, sill: 0.95, head: 2.2, radius: 0.13 })),
    ...[6.1].map((z) => ({ z, length: 0.9, sill: 1.25, head: 2.2, radius: 0.13 })),
  ],
  coach: Array.from({ length: 7 }, (_, k) => ({ z: -5.4 + k * 1.8, length: 1.24, sill: 1.25, head: 2.15, radius: 0.13 })),
  panorama: [],
  abe44: [
    ...ABE_WINDOWS.standing.map((z) => ({ z, length: ABE_WINDOWS.secondLength, sill: ABE_WINDOWS.sill, head: ABE_WINDOWS.head, radius: 0.13 })),
    ...ABE_WINDOWS.second.map((z) => ({ z, length: ABE_WINDOWS.secondLength, sill: ABE_WINDOWS.sill, head: ABE_WINDOWS.head, radius: 0.13 })),
    ...ABE_WINDOWS.first.map((z) => ({ z, length: ABE_WINDOWS.firstLength, sill: ABE_WINDOWS.sill, head: ABE_WINDOWS.head, radius: 0.13 })),
  ],
}

export const SIDE_DOORS: Record<CarModel, readonly SideDoorOpening[]> = {
  'allegra-end': [{ z: END_DOOR_Z, width: 1.3, bottom: 0.42, top: 2.42 }],
  'allegra-middle': [-4.6, 4.6].map((z) => ({ z, width: 1.3, bottom: 0.12, top: 2.42 })),
  coach: [-(COACH_HALF - 1.05), COACH_HALF - 1.05].map((z) => ({ z, width: 0.9, bottom: 0.42, top: 2.4 })),
  panorama: [-(PANORAMA_HALF - 0.62), PANORAMA_HALF - 0.62].map((z) => ({ z, width: 0.8, bottom: 0.42, top: 2.4 })),
  abe44: [{ ...ABE_DOOR }],
}

/** The Allegra cab's side window: its ends measured back from the nose end along z, sill and head. */
export const CAB_SIDE_WINDOW = { fromEnd0: 2.3, fromEnd1: 1.5, sill: 1.42, head: 2.28 } as const

/** What the ride interior needs to build a cab, in the cab's own end frame (the cab at +z). */
export interface CabSpec {
  nose: NoseShape
  /** The cab's side window, measured back from the end. */
  window: { fromEnd0: number; fromEnd1: number; sill: number; head: number }
  /** The windscreen's glazed stretch on the nose, up and across (t from -1 to 1), and its panes. */
  glassY: readonly [number, number]
  panes: readonly (readonly [number, number])[]
  /** Distance back from the end where the driver's desk starts, metres. */
  desk: number
}

export const CABS: Partial<Record<CarModel, CabSpec>> = {
  'allegra-end': { nose: ALLEGRA_NOSE, window: CAB_SIDE_WINDOW, glassY: [1.52, 2.62], panes: [[-0.93, 0.93]], desk: 1.75 },
  abe44: { nose: ABE_NOSE, window: ABE_CAB_WINDOW, glassY: [1.5, 2.4], panes: [[-0.9, -0.2], [-0.11, 0.11], [0.2, 0.9]], desk: 1.0 },
}

/** Inside face of the cab's back wall, from the car's middle, for the cars with a cab. */
export const CAB_WALLS: Partial<Record<CarModel, number>> = { abe44: ABE_CAB_WALL }

export { ABE_PANTOGRAPH_AT }

export interface InteriorLayout {
  pitch: number
  floor: number
  ceiling: number
  backs: number
  half: number
  sill: number
  head: number
}

/** Half the outer body width at `y` over the body frame, in metres. */
export function bodyHalfWidth(model: CarModel, y: number): number {
  return halfWidthAt(model === 'panorama' ? PANORAMA_BANDS : SECTION_BANDS, y)
}

function cabFront(b: TrainMeshBuilder, end: number, detail: boolean): void {
  const rows = detail ? 8 : 2
  const cols = detail ? 14 : 4
  frontPatch(b, end, 1.42, 2.7, -0.975, 0.975, 0.008, rows, cols, COLOUR.frame, KIND.paint)
  frontPatch(b, end, 1.52, 2.62, -0.92, 0.92, 0.02, rows, cols, COLOUR.glass, KIND.cab)
  if (detail) {
    frontPatch(b, end, 1.52, 2.62, -0.018, 0.018, 0.026, 4, 1, COLOUR.frame, KIND.paint)
    for (const s of [-1, 1]) {
      for (let k = 0; k < 6; k++) {
        const t0 = s * (0.12 + k * 0.06)
        frontPatch(b, end, 1.6 + k * 0.01, 1.63 + k * 0.01, Math.min(t0, t0 + s * 0.06), Math.max(t0, t0 + s * 0.06), 0.03, 1, 1, COLOUR.dark, KIND.paint)
      }
    }
  }
  for (const s of [-1, 1]) {
    frontLamp(b, end, s * 0.6, 0.98, 0.3, 0.13, KIND.headlamp, COLOUR.lamp, detail)
    frontLamp(b, end, s * 0.84, 0.98, 0.12, 0.12, KIND.taillamp, COLOUR.tail, detail)
  }
  frontLamp(b, end, 0, 2.93, 0.16, 0.12, KIND.headlamp, COLOUR.lamp, detail)
  if (detail) {
    const number = DECALS.number
    const numberW = 0.13 * decalAspect('number')
    const hw = halfWidthAt(SECTION_BANDS, 1.28)
    frontPatch(b, end, 1.22, 1.35, -0.42 - numberW / 2 / hw, -0.42 + numberW / 2 / hw, 0.012, 1, 2, COLOUR.red, KIND.decal, [number[0], number[1], number[2], number[3]])
    const arms = DECALS.arms
    const armsW = 0.24 * decalAspect('arms')
    const hwa = halfWidthAt(SECTION_BANDS, 0.62)
    frontPatch(b, end, 0.5, 0.74, -armsW / 2 / hwa, armsW / 2 / hwa, 0.012, 1, 2, COLOUR.red, KIND.decal, [arms[0], arms[1], arms[2], arms[3]])
  }
  const zp = end - 0.12
  for (const s of [-1, 1]) {
    b.flat([[0, 0.03, zp + 0.2], [s * 1.18, 0.03, zp - 0.12], [s * 1.2, 0.3, zp - 0.26], [0, 0.3, zp + 0.02]], [s * 0.25, 0.5, 0.83], COLOUR.dark)
    b.flat([[s * 1.18, 0.03, zp - 0.12], [s * 1.18, 0.03, zp - 0.6], [s * 1.2, 0.3, zp - 0.6], [s * 1.2, 0.3, zp - 0.26]], [s, 0, 0], COLOUR.dark)
  }
  b.box(-0.1, 0.1, 0.3, 0.46, end - 0.3, end + 0.22, COLOUR.dark, KIND.paint, detail ? 0.03 : 0)
  b.box(-0.17, 0.17, 0.26, 0.5, end + 0.18, end + 0.28, COLOUR.dark, KIND.paint, detail ? 0.03 : 0)
  if (detail) {
    for (const s of [-1, 1]) b.rod(s * 0.3, 0.52, end - 0.02, s * 0.34, 0.32, end + 0.18, 0.03, 6, COLOUR.dark)
  }
}

export const INTERIORS: Record<CarModel, InteriorLayout> = {
  'allegra-end': { pitch: END_CAR_WINDOWS.pitch, floor: 0.62, ceiling: 2.85, backs: END_CAR_WINDOWS.first - END_CAR_WINDOWS.pitch / 2, half: 8.15, sill: 1.25, head: 2.2 },
  'allegra-middle': { pitch: 1.8, floor: 0.3, ceiling: 2.85, backs: -0.9, half: 6.8, sill: 0.95, head: 2.2 },
  coach: { pitch: 1.8, floor: 0.62, ceiling: 2.85, backs: -0.9, half: 8.4, sill: 1.25, head: 2.15 },
  panorama: { pitch: 1.782, floor: 0.62, ceiling: 3.1, backs: -0.891, half: 7.9, sill: 1.1, head: 3.3 },
  abe44: { pitch: 1.9, floor: 0.62, ceiling: 2.85, backs: 2.3, half: ABE_CAB_WALL, sill: ABE_WINDOWS.sill, head: ABE_WINDOWS.head },
}

function allegraEnd(detail: boolean): TrainMeshBuilder {
  const b = new TrainMeshBuilder()
  const length = CAR_LENGTHS['allegra-end']
  const half = length / 2
  const w = END_CAR_WINDOWS
  cabFront(b, half, detail)
  SIDE_WINDOWS['allegra-end'].forEach((o, k) => sideWindow(b, o.z - o.length / 2, o.z + o.length / 2, o.sill, o.head, k >= w.firstClassFrom ? KIND.glassFirst : KIND.glass, detail))
  sideWindow(b, half - CAB_SIDE_WINDOW.fromEnd0, half - CAB_SIDE_WINDOW.fromEnd1, CAB_SIDE_WINDOW.sill, CAB_SIDE_WINDOW.head, KIND.cab, detail, 0.05, 0.1)
  const doorZ = SIDE_DOORS['allegra-end'][0]!.z
  if (detail) {
    sideDoor(b, doorZ, 1.3, 0.42, 2.42, detail)
    sideLine(b, -half + 0.15, half - 0.7, 0.66, 0.72, COLOUR.white)
    sideLine(b, doorZ + 0.75, half - 2.55, 2.3, 2.34, COLOUR.yellow)
    sideDecal(b, 'rhb', (endCarWindow(1) + endCarWindow(2)) / 2, 0.98, 0.2, COLOUR.red, 'retica')
    sideDecal(b, 'first', doorZ + 0.95, 2.05, 0.2, COLOUR.red)
    sideDecal(b, 'second', doorZ - 0.95, 2.05, 0.2, COLOUR.red)
  } else {
    sideDoor(b, doorZ, 1.3, 0.42, 2.42, detail)
  }
  body(b, { length, bands: SECTION_BANDS, cab: true, detail, openings: b.openings })
  underfloor(b, length, detail)
  for (const c of ROOF_COVERS['allegra-end']) roofCover(b, c.z0, c.z1, c.halfWidth, c.height, detail, c.grille)
  return b
}

function allegraMiddle(detail: boolean): TrainMeshBuilder {
  const b = new TrainMeshBuilder()
  const length = CAR_LENGTHS['allegra-middle']
  const half = length / 2
  for (const o of SIDE_WINDOWS['allegra-middle']) sideWindow(b, o.z - o.length / 2, o.z + o.length / 2, o.sill, o.head, KIND.glass, detail)
  for (const d of SIDE_DOORS['allegra-middle']) sideDoor(b, d.z, d.width, d.bottom, d.top, detail)
  body(b, { length, bands: SECTION_BANDS, cab: false, detail, openings: b.openings })
  if (detail) {
    sideLine(b, -half + 0.15, -5.3, 0.66, 0.72, COLOUR.white)
    sideLine(b, -3.9, 3.9, 0.66, 0.72, COLOUR.white)
    sideLine(b, 5.3, half - 0.15, 0.66, 0.72, COLOUR.white)
    sideDecal(b, 'rhb', 0, 0.42, 0.18, COLOUR.red, 'retica')
    foldedPantograph(b, 0)
  }
  underfloor(b, length, detail)
  for (const c of ROOF_COVERS['allegra-middle']) roofCover(b, c.z0, c.z1, c.halfWidth, c.height, detail, c.grille)
  return b
}

function coach(detail: boolean): TrainMeshBuilder {
  const b = new TrainMeshBuilder()
  const length = CAR_LENGTHS.coach
  for (const o of SIDE_WINDOWS.coach) sideWindow(b, o.z - o.length / 2, o.z + o.length / 2, o.sill, o.head, KIND.glass, detail)
  for (const d of SIDE_DOORS.coach) sideDoor(b, d.z, d.width, d.bottom, d.top, detail)
  body(b, { length, bands: SECTION_BANDS, cab: false, detail, openings: b.openings })
  if (detail) {
    sideLine(b, -7.1, 7.1, 0.66, 0.72, COLOUR.white)
    sideDecal(b, 'rhb', -2.7, 0.98, 0.2, COLOUR.red, 'retica')
    sideDecal(b, 'second', 6.6, 2.05, 0.2, COLOUR.red)
  }
  underfloor(b, length, detail)
  for (const c of ROOF_COVERS.coach) roofCover(b, c.z0, c.z1, c.halfWidth, c.height, detail, c.grille)
  return b
}

/** The panorama coach's glass runs along z between these, in metres. */
export const PANORAMA_GLASS = 6.95
/** Half widths of the panorama coach's pillars along z inside, at the saloon's ends and between bays, and the rubber past them. */
export const PANORAMA_PILLAR = { end: 0.2, bay: 0.13, rubber: 0.055 } as const

function panorama(detail: boolean): TrainMeshBuilder {
  const b = new TrainMeshBuilder()
  const length = CAR_LENGTHS.panorama
  const half = length / 2
  const glass = PANORAMA_BANDS[1]!.points
  const bays = 8
  const pillars = detail ? bays + 1 : 2
  for (let k = 0; k < pillars; k++) {
    const zc = -PANORAMA_GLASS + (k * 2 * PANORAMA_GLASS) / (pillars - 1)
    const w = (k === 0 || k === pillars - 1 ? PANORAMA_PILLAR.end : PANORAMA_PILLAR.bay) + PANORAMA_PILLAR.rubber
    for (const side of [1, -1] as const) {
      const strip: number[][] = []
      for (const [x, y] of glass) {
        const hw = x
        const n = [side * hw, y - 1.6, 0]
        const l = Math.hypot(n[0]!, n[1]!)
        const lx = (n[0]! / l) * 0.02
        const ly = (n[1]! / l) * 0.02
        strip.push([b.vertex(side * x + lx, y + ly, zc - w, n[0]!, n[1]!, 0, COLOUR.roof), b.vertex(side * x + lx, y + ly, zc + w, n[0]!, n[1]!, 0, COLOUR.roof)])
      }
      for (let r = 0; r + 1 < strip.length; r++) b.quad(strip[r]![0]!, strip[r + 1]![0]!, strip[r + 1]![1]!, strip[r]![1]!)
    }
  }
  if (detail) {
    for (const side of [1, -1] as const) {
      for (const [x, y, h] of [[1.325, 1.08, 0.06], [0.8, 3.1, 0.05]] as const) {
        const nx = side * x
        const ny = y - 1.6
        const l = Math.hypot(nx, ny)
        const ox = (nx / l) * 0.021
        const oy = (ny / l) * 0.021
        b.flat(
          [
            [side * x + ox - (side * h * ny) / l, y + oy + (h * Math.abs(nx)) / l, -PANORAMA_GLASS],
            [side * x + ox - (side * h * ny) / l, y + oy + (h * Math.abs(nx)) / l, PANORAMA_GLASS],
            [side * x + ox + (side * h * ny) / l, y + oy - (h * Math.abs(nx)) / l, PANORAMA_GLASS],
            [side * x + ox + (side * h * ny) / l, y + oy - (h * Math.abs(nx)) / l, -PANORAMA_GLASS],
          ],
          [nx / l, ny / l, 0],
          COLOUR.frame,
        )
      }
    }
    sideLine(b, -half + 0.15, half - 0.15, 0.5, 0.55, COLOUR.white)
    sideDecal(b, 'express', 0.4, 0.8, 0.34, COLOUR.red)
    sideDecal(b, 'unesco', -5.6, 0.8, 0.12, COLOUR.red)
    sideDecal(b, 'second', PANORAMA_GLASS + 0.9, 2.2, 0.2, COLOUR.red)
  }
  for (const d of SIDE_DOORS.panorama) sideDoor(b, d.z, d.width, d.bottom, d.top, detail)
  body(b, { length, bands: PANORAMA_BANDS, cab: false, zone: [-PANORAMA_GLASS, PANORAMA_GLASS], detail, openings: b.openings })
  underfloor(b, length, detail)
  for (const c of ROOF_COVERS.panorama) roofCover(b, c.z0, c.z1, c.halfWidth, c.height, detail, c.grille)
  return b
}

function farCar(model: CarModel): TrainMeshBuilder {
  const b = nearOrFar(model, false)
  const length = CAR_LENGTHS[model]
  for (const s of [-1, 1]) {
    const z = s * 0.3 * length
    b.box(-0.95, 0.95, 0.18 - BODY_ABOVE_WHEEL, 0.4 - BODY_ABOVE_WHEEL + 0.32, z - 1.25, z + 1.25, COLOUR.dark)
    b.box(-0.6, 0.6, -BODY_ABOVE_WHEEL, 0.2 - BODY_ABOVE_WHEEL + 0.56, z - 1.3, z + 1.3, COLOUR.dark)
  }
  if (model === 'allegra-end') b.append(pantograph(false), 0, PANTOGRAPH_BASE, PANTOGRAPH_AT)
  if (model === 'abe44') b.append(pantograph(false), 0, PANTOGRAPH_BASE, ABE_PANTOGRAPH_AT)
  // Far glass reflects the sky but shows no saloon.
  for (let i = 0; i < b.kinds.length; i++) {
    const k = b.kinds[i]!
    if (k === KIND.glass || k === KIND.glassFirst || k === KIND.panorama || k === KIND.panoramaFirst || k === KIND.cab) b.kinds[i] = KIND.farGlass
    if (k === KIND.wheel) b.kinds[i] = KIND.paint
  }
  return b
}

export interface CarGeometries {
  near: BufferGeometry[]
  far: BufferGeometry[]
}

export function triangles(geometry: BufferGeometry): number {
  return (geometry.index ? geometry.index.count : geometry.getAttribute('position').count) / 3
}

/** A few tens of milliseconds, once at load. */
export function buildCarGeometries(): CarGeometries {
  return {
    near: CAR_MODELS.map((m) => nearOrFar(m, true).build()),
    far: CAR_MODELS.map((m) => farCar(m).build()),
  }
}

function nearOrFar(model: CarModel, detail: boolean): TrainMeshBuilder {
  switch (model) {
    case 'allegra-end':
      return allegraEnd(detail)
    case 'allegra-middle':
      return allegraMiddle(detail)
    case 'coach':
      return coach(detail)
    case 'panorama':
      return panorama(detail)
    case 'abe44':
      return abe44(detail)
  }
}
