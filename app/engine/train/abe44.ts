/**
 * RhB ABe 4/4 III 56, the Bernina line's motor car of 1990, kept running as
 * a heritage unit: a cab at each end, 1st class behind one cab, the double
 * door in the middle, 2nd class and a standing area, then the equipment
 * room behind the other cab. 16.89 m over couplers and 2.65 m wide, 12 1st
 * and 16 2nd class seats (German Wikipedia, "RhB ABe 4/4 III"); the rest is
 * read off photos of 54, 55 and 56 in `assets/reference/trains/`. Body
 * frame as in `car-kit.ts`, the +z end being cab 1.
 */
import { KIND, TrainMeshBuilder, type WallOpening } from './builder'
import {
  ABE_NOSE,
  body,
  COLOUR,
  doorWindow,
  foldedPantograph,
  frontLamp,
  frontPatch,
  frontPoint,
  halfWidthAt,
  HALF_WIDTH,
  roofCover,
  SECTION_BANDS,
  sideDecal,
  sideDoor,
  sideLine,
  sideWindow,
  underfloor,
  type Band,
} from './car-kit'
import { ROOF_COVERS } from './roof'
import { CAR_LENGTHS, PANTOGRAPH_ALONG } from './layout'
import { DECALS, decalAspect } from './lettering'
import { coupler } from './running-gear'

export const ABE_LENGTH = CAR_LENGTHS.abe44
const HALF = ABE_LENGTH / 2

/** Inside face of each cab's back wall, from the middle, metres. */
export const ABE_CAB_WALL = 6.15
/** Along z from the middle: the raised pantograph over the 2nd class end, the lowered one over 1st class. */
export const ABE_PANTOGRAPH_AT = PANTOGRAPH_ALONG.abe44!
const FOLDED_AT = 4.4

/** The cab's side window and door, measured back from each end, both sides. */
export const ABE_CAB_WINDOW = { fromEnd0: 1.15, fromEnd1: 0.5, sill: 1.42, head: 2.28 } as const
const CAB_DOOR = { fromEnd0: 1.9, fromEnd1: 1.25, bottom: 0.45, top: 2.38 } as const

export const ABE_WINDOWS = {
  first: [3.25, 5.15],
  second: [-1.825, -0.075],
  standing: [-3.6],
  firstLength: 1.3,
  secondLength: 1.2,
  sill: 1.2,
  head: 2.15,
} as const
export const ABE_DOOR = { z: 1.55, width: 1.3, bottom: 0.42, top: 2.42 } as const
/** The louvred panel over the equipment cabinets, along z, and its sill and head. */
const GRILLE = { z0: -5.95, z1: -4.55, y0: 1.3, y1: 2.2 } as const

/** Grey skirt under the white line, red above, grey roof: the section of the Allegra in the ABe's livery. */
const ABE_BANDS: Band[] = [
  {
    points: [
      [1.2, 0.3],
      [1.29, 0.36],
      [1.325, 0.48],
      [1.325, 0.64],
    ],
    hex: COLOUR.grey,
    kind: KIND.paint,
  },
  { ...SECTION_BANDS[0]!, points: [[1.325, 0.64], ...SECTION_BANDS[0]!.points.filter(([, y]) => y > 0.64)] },
  SECTION_BANDS[1]!,
]

/** The flat front: two wiped panes either side of a narrow middle window, three lamps, the arms and the number. */
function cabFront(b: TrainMeshBuilder, end: number, detail: boolean): void {
  const nose = ABE_NOSE
  const rows = detail ? 6 : 2
  const cols = detail ? 10 : 3
  frontPatch(b, end, 1.42, 2.48, -0.96, 0.96, 0.008, rows, cols, COLOUR.frame, KIND.paint, undefined, nose)
  for (const [t0, t1] of [[-0.9, -0.2], [0.2, 0.9], [-0.11, 0.11]] as const) {
    frontPatch(b, end, 1.5, 2.4, t0, t1, 0.02, rows, Math.max(1, Math.round(cols / 3)), COLOUR.glass, KIND.cab, undefined, nose)
  }
  for (const s of [-1, 1]) {
    frontLamp(b, end, s * 0.62, 0.98, 0.2, 0.14, KIND.headlamp, COLOUR.lamp, detail, nose)
    frontLamp(b, end, s * 0.84, 0.98, 0.1, 0.1, KIND.taillamp, COLOUR.tail, detail, nose)
  }
  frontLamp(b, end, 0, 2.8, 0.2, 0.12, KIND.headlamp, COLOUR.lamp, detail, nose)
  frontPatch(b, end, 0.64, 0.69, -1, 1, 0.006, 1, cols, COLOUR.white, KIND.paint, undefined, nose)
  if (detail) {
    const arms = DECALS.arms
    const armsW = 0.36 * decalAspect('arms')
    const hwa = halfWidthAt(SECTION_BANDS, 1.1)
    frontPatch(b, end, 0.92, 1.28, -armsW / 2 / hwa, armsW / 2 / hwa, 0.012, 1, 2, COLOUR.red, KIND.decal, [arms[0], arms[1], arms[2], arms[3]], nose)
    const number = DECALS.number56
    const numberW = 0.14 * decalAspect('number56')
    const hwn = halfWidthAt(SECTION_BANDS, 1.3)
    frontPatch(b, end, 1.23, 1.37, 0.62 - numberW / 2 / hwn, 0.62 + numberW / 2 / hwn, 0.012, 1, 2, COLOUR.red, KIND.decal, [number[0], number[1], number[2], number[3]], nose)
    // Pantograph wipers, parked upright on the two big panes.
    for (const s of [-1, 1]) {
      const at = (y: number, t: number) => {
        const { p, n } = frontPoint(end, y, t, nose)
        return [p[0] + n[0] * 0.035, p[1] + n[1] * 0.035, p[2] + n[2] * 0.035] as const
      }
      const pivot = at(1.52, s * 0.42)
      const tip = at(2.25, s * 0.62)
      b.rod(pivot[0], pivot[1], pivot[2], tip[0], tip[1], tip[2], 0.011, 4, COLOUR.dark)
      const blade0 = at(1.6, s * 0.55)
      const blade1 = at(2.3, s * 0.66)
      b.rod(blade0[0], blade0[1], blade0[2], blade1[0], blade1[1], blade1[2], 0.008, 4, COLOUR.frame)
      // A grab handle beside the outer pane.
      const h0 = at(1.55, s * 0.985)
      const h1 = at(2.2, s * 0.985)
      b.rod(h0[0], h0[1], h0[2], h1[0], h1[1], h1[2], 0.014, 5, COLOUR.steel)
    }
  }
  // The buffer beam, the snowplough and the central buffer coupler with its hoses.
  b.box(-1.2, 1.2, 0.02, 0.3, end - 0.4, end + 0.1, COLOUR.grey, KIND.paint, detail ? 0.03 : 0)
  const zp = end + 0.08
  for (const s of [-1, 1]) {
    b.flat([[0, -0.12, zp + 0.18], [s * 1.15, -0.12, zp - 0.1], [s * 1.18, 0.05, zp - 0.2], [0, 0.05, zp + 0.06]], [s * 0.25, 0.5, 0.83], COLOUR.dark)
  }
  coupler(b, end + 0.1, 1, 0.22, detail)
  if (detail) {
    for (const s of [-1, 1]) {
      b.rod(s * 0.42, 0.68, end + 0.02, s * 0.46, 0.34, end + 0.2, 0.025, 6, COLOUR.dark)
      b.rod(s * 0.66, 0.66, end + 0.02, s * 0.6, 0.32, end + 0.2, 0.022, 6, COLOUR.red)
    }
  }
}

/** One ABe 4/4 III body, `detail` for near, without it for far. */
export function abe44(detail: boolean): TrainMeshBuilder {
  const b = new TrainMeshBuilder()
  const front = new TrainMeshBuilder()
  cabFront(front, HALF, detail)
  b.append(front)
  b.appendTurned(front)
  const w = ABE_WINDOWS
  for (const z of w.first) sideWindow(b, z - w.firstLength / 2, z + w.firstLength / 2, w.sill, w.head, KIND.glassFirst, detail)
  for (const z of [...w.second, ...w.standing]) sideWindow(b, z - w.secondLength / 2, z + w.secondLength / 2, w.sill, w.head, KIND.glass, detail)
  for (const s of [-1, 1] as const) {
    const [z0, z1] = [s * (HALF - ABE_CAB_WINDOW.fromEnd0), s * (HALF - ABE_CAB_WINDOW.fromEnd1)]
    sideWindow(b, Math.min(z0, z1), Math.max(z0, z1), ABE_CAB_WINDOW.sill, ABE_CAB_WINDOW.head, KIND.cab, detail, 0.05, 0.1)
    const door = s * (HALF - (CAB_DOOR.fromEnd0 + CAB_DOOR.fromEnd1) / 2)
    sideDoor(b, door, CAB_DOOR.fromEnd0 - CAB_DOOR.fromEnd1, CAB_DOOR.bottom, CAB_DOOR.top, detail)
  }
  sideDoor(b, ABE_DOOR.z, ABE_DOOR.width, ABE_DOOR.bottom, ABE_DOOR.top, detail)
  // The body is built as two halves with a cab each, the -z half turned round, joined at the middle; each is cut where its own panes are.
  const halfBody = (openings: WallOpening[]) => {
    const h = new TrainMeshBuilder()
    body(h, { length: HALF, bands: ABE_BANDS, cab: true, nose: ABE_NOSE, rearOpen: true, detail, openings })
    return h
  }
  const ahead = b.openings.filter((o) => o.z1 > 0).map((o) => ({ ...o, z0: Math.max(o.z0, 0) - HALF / 2, z1: o.z1 - HALF / 2 }))
  const behind = b.openings.filter((o) => o.z0 < 0).map((o) => ({ ...o, z0: -Math.min(o.z1, 0) - HALF / 2, z1: -o.z0 - HALF / 2 }))
  b.append(halfBody(ahead), 0, 0, HALF / 2)
  b.appendTurned(halfBody(behind), -HALF / 2)
  for (const side of [1, -1] as const) {
    const x = side * (HALF_WIDTH + 0.006)
    b.flat([[x, GRILLE.y0, GRILLE.z0], [x, GRILLE.y0, GRILLE.z1], [x, GRILLE.y1, GRILLE.z1], [x, GRILLE.y1, GRILLE.z0]], [side, 0, 0], COLOUR.grille)
  }
  if (detail) {
    // The seam between the two leaves; across the window it is the rubber between their two panes, outside the glass.
    const pane = doorWindow(ABE_DOOR.z, ABE_DOOR.width, ABE_DOOR.bottom, ABE_DOOR.top)
    sideLine(b, ABE_DOOR.z - 0.006, ABE_DOOR.z + 0.006, ABE_DOOR.bottom + 0.05, pane.y0, COLOUR.dark)
    sideLine(b, ABE_DOOR.z - 0.006, ABE_DOOR.z + 0.006, pane.y1, ABE_DOOR.top - 0.05, COLOUR.dark)
    for (const side of [1, -1] as const) {
      const x = side * (HALF_WIDTH + 0.02)
      b.flat([[x, pane.y0, ABE_DOOR.z - 0.02], [x, pane.y0, ABE_DOOR.z + 0.02], [x, pane.y1, ABE_DOOR.z + 0.02], [x, pane.y1, ABE_DOOR.z - 0.02]], [side, 0, 0], COLOUR.frame)
    }
    sideLine(b, -HALF + 0.2, HALF - 0.2, 0.64, 0.69, COLOUR.white)
    sideLine(b, ABE_DOOR.z + ABE_DOOR.width / 2 + 0.1, ABE_CAB_WALL - 0.05, 2.27, 2.32, COLOUR.yellow)
    sideDecal(b, 'rhb', -1, 0.95, 0.18, COLOUR.red, 'retica')
    sideDecal(b, 'first', ABE_DOOR.z + ABE_DOOR.width / 2 + 0.22, 2.0, 0.2, COLOUR.red)
    sideDecal(b, 'second', ABE_DOOR.z - ABE_DOOR.width / 2 - 0.22, 2.0, 0.2, COLOUR.red)
    for (const side of [1, -1] as const) {
      const x = side * (HALF_WIDTH + 0.012)
      for (let k = 0; k < 2; k++) {
        const y = GRILLE.y0 - 0.03 + k * (GRILLE.y1 - GRILLE.y0 + 0.06)
        b.flat([[x, y - 0.025, GRILLE.z0 - 0.03], [x, y - 0.025, GRILLE.z1 + 0.03], [x, y + 0.025, GRILLE.z1 + 0.03], [x, y + 0.025, GRILLE.z0 - 0.03]], [side, 0, 0], COLOUR.dark)
      }
    }
    foldedPantograph(b, FOLDED_AT)
  }
  underfloor(b, ABE_LENGTH, detail)
  // Braking resistors and the converter in louvred boxes along the roof, clear of both pantographs.
  for (const c of ROOF_COVERS.abe44) roofCover(b, c.z0, c.z1, c.halfWidth, c.height, detail, c.grille)
  return b
}
