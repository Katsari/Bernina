/**
 * What stands where inside each car, as plain numbers in the car's body
 * frame: +z toward the cab end (or the car's front), +y up, x to the right,
 * origin on the centre line at the underframe, metres. No three.js here, so
 * the walk and the tests read the same plan the builder draws.
 *
 * Seat counts follow RhB and Wikipedia where known: the Allegra end car has
 * 12 first class seats behind the cab (2+1), the Bernina Express panorama
 * coaches 30 first class seats (2+1) and 47 second class seats (2+2). The
 * rest of each layout is read off photos or is a plausible guess.
 */
import { CAB_ENDS, CAR_GAP, CAR_LENGTHS, type CarLayout, type CarModel } from '../layout'
import { CAB_SIDE_WINDOW, CABS, CAB_WALLS, NOSE, PANORAMA_GLASS, SIDE_DOORS, SIDE_WINDOWS } from '../cars'

export type Variant = 'allegra-end' | 'allegra-middle' | 'coach' | 'panorama-first' | 'panorama-second' | 'abe44'
export const VARIANTS: readonly Variant[] = ['allegra-end', 'allegra-middle', 'coach', 'panorama-first', 'panorama-second', 'abe44']

export type SeatKind = 'second' | 'first' | 'regional' | 'panorama-second' | 'panorama-first' | 'folding'

export interface Seat {
  kind: SeatKind
  /** Middle of the seat across the car. */
  x: number
  /** Where the backrest meets the floor. */
  z: number
  /** +1 when the passenger faces +z. */
  facing: 1 | -1
  width: number
  /** The side the aisle is on, +1 or -1 along x, or 0 for a window seat against a partition. */
  aisle: -1 | 0 | 1
  /** The side of the car the seat is on. */
  side: -1 | 1
  window: boolean
}

export interface Box {
  x0: number
  x1: number
  z0: number
  z1: number
  /** Top over the floor, metres. */
  top: number
}

export interface Rect {
  x0: number
  x1: number
  z0: number
  z1: number
}

export interface Opening {
  z: number
  length: number
  sill: number
  head: number
  radius: number
  segment: number
}

export interface DoorPlan {
  z: number
  width: number
  bottom: number
  top: number
  segment: number
}

export interface EndPlan {
  /** Inside face of the end wall. */
  wall: number
  /** Where the body ends, the car's half length with its sign. */
  body: number
  /** The door to the gangway; a cab end has none. */
  door: boolean
  cab: boolean
}

export interface Partition {
  z: number
  /** Which way its seen face points along z. Both faces are drawn. */
  doorX: number
  doorWidth: number
  glass: boolean
}

export interface CarPlan {
  variant: Variant
  model: CarModel
  length: number
  half: number
  /** Inner wall at seat level, from the centre line. */
  wall: number
  ceiling: number
  /** Floor height over the body frame at `z`. */
  floor(z: number): number
  windows: Opening[]
  doors: DoorPlan[]
  /** The two ends, -z first. */
  ends: [EndPlan, EndPlan]
  partitions: Partition[]
  seats: Seat[]
  tables: Box[]
  /** Anything else the walk must keep clear of: cabinets, luggage stacks, the toilet. */
  obstacles: Box[]
  /** Upright grab poles from floor to ceiling. */
  poles: { x: number; z: number }[]
  /** Where the eye may stand, as a union of rectangles. */
  walk: Rect[]
  /** The glazed stretch of the panorama coach along z, else null. */
  panorama: { z0: number; z1: number; bays: number } | null
  /** Along z, the parts of the car whose glass turns dark in a tunnel, by segment number. */
  segments: { z0: number; z1: number }[]
  /** Where the saloon luggage racks run along z, in pieces. */
  racks: { z0: number; z1: number }[]
  /** Saloon zones by class, for the floor covering and ceiling lamps. */
  zones: { z0: number; z1: number; first: boolean }[]
}

/** The eye stands this far over the floor, and sits this far over it. */
export const STANDING_EYE = 1.62
export const SEATED_EYE = 1.15
/** The walker keeps this far from anything it walks round. */
export const WALK_CLEAR = 0.16
export const SEAT_CLEAR = 0.11
/** Half the thickness of a grab pole. */
export const POLE = 0.02
/** Half the width of a gangway passage. */
export const GANGWAY_HALF = 0.36
/** The gangway door opening, across x. */
export const END_DOOR_WIDTH = 0.8
export const DOOR_HEIGHT = 1.95
const WALL = 1.2
const END_WALL = 0.35
const TABLE_DEPTH = 0.46
/** The gangway floor reaches a step past the middle of the gap, so a step there always crosses into the next car. */
const STEP_PAST = 0.08

/** From the backrest's foot to the cushion's front edge. Facing bays keep 0.6 to 0.7 m of knee room between the fronts. */
const SEAT_DEPTH: Record<SeatKind, number> = { second: 0.55, first: 0.55, regional: 0.55, 'panorama-second': 0.6, 'panorama-first': 0.68, folding: 0.45 }
const SEAT_TOP: Record<SeatKind, number> = { second: 1.22, first: 1.24, regional: 1.2, 'panorama-second': 1.18, 'panorama-first': 1.22, folding: 0.9 }

export function seatDepth(kind: SeatKind): number {
  return SEAT_DEPTH[kind]
}

export function seatTop(kind: SeatKind): number {
  return SEAT_TOP[kind]
}

/** The floor footprint a seat takes, with its backrest. */
export function seatBox(seat: Seat): Box {
  const d = SEAT_DEPTH[seat.kind]
  const back = 0.12
  const z0 = seat.facing > 0 ? seat.z - back : seat.z - d
  const z1 = seat.facing > 0 ? seat.z + d : seat.z + back
  if (seat.kind === 'folding') {
    // Folding seats hang on a side wall and face across the car.
    const x0 = seat.side > 0 ? WALL - d : -WALL
    return { x0, x1: x0 + d, z0: seat.z - seat.width / 2, z1: seat.z + seat.width / 2, top: SEAT_TOP.folding }
  }
  return { x0: seat.x - seat.width / 2, x1: seat.x + seat.width / 2, z0, z1, top: SEAT_TOP[seat.kind] }
}

interface Row {
  x: number
  width: number
  aisle: -1 | 0 | 1
}

/** Both facing rows of a bay from `z0` to `z1`, backs `gap` in from the bay ends. */
function facingBay(seats: Seat[], kind: SeatKind, rows: readonly Row[], z0: number, z1: number, gap = 0.03, only: 0 | 1 | -1 = 0): void {
  for (const r of rows) {
    const side = r.x > 0 ? 1 : -1
    const window = Math.abs(r.x) + r.width / 2 > WALL - 0.08
    if (only !== -1) seats.push({ kind, x: r.x, z: z0 + gap, facing: 1, width: r.width, aisle: r.aisle, side, window })
    if (only !== 1) seats.push({ kind, x: r.x, z: z1 - gap, facing: -1, width: r.width, aisle: r.aisle, side, window })
  }
}

function tablesFor(tables: Box[], rows: readonly Row[], z: number, top = 0.72): void {
  const window = rows.filter((r) => r.aisle !== 0 || rows.length === 1)
  for (const side of [-1, 1] as const) {
    const onSide = rows.filter((r) => Math.sign(r.x) === side)
    if (onSide.length === 0 || window.length === 0) continue
    const inner = Math.min(...onSide.map((r) => Math.abs(r.x) - r.width / 2))
    // A table reaches over the window seats only, so the aisle seat keeps its way out.
    const reach = onSide.length > 1 ? Math.abs(onSide.reduce((a, b) => (Math.abs(a.x) > Math.abs(b.x) ? a : b)).x) - 0.12 : inner + 0.12
    const x0 = side > 0 ? reach : -WALL
    const x1 = side > 0 ? WALL : -reach
    tables.push({ x0, x1, z0: z - TABLE_DEPTH / 2, z1: z + TABLE_DEPTH / 2, top })
  }
}

const SECOND_ROWS: Row[] = [
  { x: -0.94, width: 0.47, aisle: 0 },
  { x: -0.47, width: 0.47, aisle: 1 },
  { x: 0.47, width: 0.47, aisle: -1 },
  { x: 0.94, width: 0.47, aisle: 0 },
]
/** 2+1: the single seat on -x, the aisle a little off the middle. */
const FIRST_ROWS: Row[] = [
  { x: -0.88, width: 0.6, aisle: 1 },
  { x: 0.4, width: 0.53, aisle: -1 },
  { x: 0.93, width: 0.53, aisle: 0 },
]

function secondAisle(): Rect {
  return { x0: -0.235 + WALK_CLEAR, x1: 0.235 - WALK_CLEAR, z0: 0, z1: 0 }
}
function firstAisle(): Rect {
  return { x0: -0.58 + WALK_CLEAR, x1: 0.135 - WALK_CLEAR, z0: 0, z1: 0 }
}

function along(r: Rect, z0: number, z1: number): Rect {
  return { x0: r.x0, x1: r.x1, z0: Math.min(z0, z1), z1: Math.max(z0, z1) }
}

function flat(height: number): (z: number) => number {
  return () => height
}

function allegraEnd(): CarPlan {
  const model: CarModel = 'allegra-end'
  const length = CAR_LENGTHS[model]
  const half = length / 2
  const openings = SIDE_WINDOWS[model]
  const pitch = 1.75
  const door = SIDE_DOORS[model][0]!
  const cabWall = openings[openings.length - 1]!.z + pitch / 2
  const rear = openings[0]!.z - pitch / 2
  const windows: Opening[] = openings.map((o, k) => ({ ...o, segment: k }))
  const seats: Seat[] = []
  const tables: Box[] = []
  const walk: Rect[] = []
  const obstacles: Box[] = []
  const bay = (k: number) => [openings[k]!.z - pitch / 2, openings[k]!.z + pitch / 2] as const
  // The bay at the gangway end is a luggage and standing area with folding seats.
  const [b0, b1] = bay(0)
  obstacles.push({ x0: WALL - 0.55, x1: WALL, z0: b0 + 0.05, z1: b0 + 0.95, top: 1.75 })
  seats.push({ kind: 'folding', x: -WALL + 0.25, z: b0 + 0.55, facing: 1, width: 0.46, aisle: 0, side: -1, window: false })
  seats.push({ kind: 'folding', x: -WALL + 0.25, z: b0 + 1.1, facing: 1, width: 0.46, aisle: 0, side: -1, window: false })
  walk.push({ x0: -WALL + 0.45 + WALK_CLEAR, x1: WALL - 0.55 - WALK_CLEAR, z0: rear + WALK_CLEAR, z1: b0 + 0.95 + WALK_CLEAR })
  walk.push({ x0: -WALL + 0.45 + WALK_CLEAR, x1: WALL - WALK_CLEAR, z0: b0 + 0.95 + WALK_CLEAR, z1: b1 - 0.1 })
  for (let k = 1; k <= 4; k++) {
    const [z0, z1] = bay(k)
    facingBay(seats, 'second', SECOND_ROWS, z0, z1, 0.02)
    tablesFor(tables, SECOND_ROWS, (z0 + z1) / 2)
  }
  walk.push(along(secondAisle(), bay(0)[1] - 0.3, bay(4)[1] + 0.3))
  // The vestibule by the side doors, between second and first class.
  const v0 = bay(4)[1]
  const v1 = bay(5)[0]
  walk.push({ x0: -WALL + WALK_CLEAR, x1: WALL - WALK_CLEAR, z0: v0 + WALK_CLEAR, z1: v1 - WALK_CLEAR })
  for (let k = 5; k <= 6; k++) {
    const [z0, z1] = bay(k)
    facingBay(seats, 'first', FIRST_ROWS, z0, z1, 0.02)
    tablesFor(tables, FIRST_ROWS, (z0 + z1) / 2)
  }
  walk.push(along(firstAisle(), v1 - 0.4, cabWall - WALK_CLEAR))
  // A passage between the aisle and the vestibule's open floor through the partition door.
  walk.push({ x0: -0.3, x1: 0.1, z0: v1 - 0.5, z1: v1 + 0.5 })
  walk.push(along({ x0: -GANGWAY_HALF + 0.12, x1: GANGWAY_HALF - 0.12, z0: 0, z1: 0 }, -half - CAR_GAP / 2 - STEP_PAST, rear + 0.5))
  const segments = windows.map((w) => ({ z0: w.z - w.length / 2, z1: w.z + w.length / 2 }))
  const doorSegment = segments.length
  segments.push({ z0: door.z - door.width / 2, z1: door.z + door.width / 2 })
  segments.push({ z0: half - CAB_SIDE_WINDOW.fromEnd0, z1: half })
  return {
    variant: 'allegra-end',
    model,
    length,
    half,
    wall: WALL,
    ceiling: 2.85,
    floor: flat(0.62),
    windows,
    doors: [{ ...door, segment: doorSegment }],
    ends: [
      { wall: rear, body: -half, door: true, cab: false },
      { wall: cabWall, body: half, door: false, cab: true },
    ],
    partitions: [{ z: v1, doorX: -0.22, doorWidth: 0.8, glass: true }],
    seats,
    tables,
    obstacles,
    poles: [-0.3, 0.3].map((x) => ({ x, z: v0 + 0.28 })),
    walk,
    panorama: null,
    segments,
    racks: [{ z0: rear, z1: v0 }, { z0: v1, z1: cabWall }],
    zones: [{ z0: rear, z1: v0, first: false }, { z0: v1, z1: cabWall, first: true }],
  }
}

/** The low-floor middle car: two steps up at each end over the bogies. */
function allegraMiddle(): CarPlan {
  const model: CarModel = 'allegra-middle'
  const length = CAR_LENGTHS[model]
  const half = length / 2
  const low = 0.3
  const high = 0.62
  const step0 = 5.4
  const step1 = 5.7
  const floor = (z: number) => {
    const a = Math.abs(z)
    return a < step0 ? low : a < step1 ? (low + high) / 2 : high
  }
  const windows: Opening[] = SIDE_WINDOWS[model].map((o, k) => ({ ...o, segment: k }))
  const seats: Seat[] = []
  const tables: Box[] = []
  const obstacles: Box[] = []
  const walk: Rect[] = []
  // Facing seats at the two middle windows.
  for (const [z0, z1] of [[-1.8, 0], [0, 1.8]] as const) {
    facingBay(seats, 'second', SECOND_ROWS, z0, z1)
    tablesFor(tables, SECOND_ROWS, (z0 + z1) / 2)
  }
  walk.push(along(secondAisle(), -1.9, 1.9))
  // The multi-purpose areas: folding seats on the walls, room for prams and wheelchairs.
  for (const s of [-1, 1] as const) {
    for (const zc of [2.25, 3.15]) seats.push({ kind: 'folding', x: s * (WALL - 0.25), z: s * zc, facing: 1, width: 0.46, aisle: 0, side: s, window: false })
  }
  walk.push({ x0: -WALL + 0.45 + WALK_CLEAR, x1: WALL - 0.45 - WALK_CLEAR, z0: -3.95, z1: 3.95 })
  walk.push({ x0: -WALL + WALK_CLEAR, x1: WALL - WALK_CLEAR, z0: -5.25 + WALK_CLEAR, z1: -3.95 })
  walk.push({ x0: -WALL + WALK_CLEAR, x1: WALL - WALK_CLEAR, z0: 3.95, z1: 5.25 - WALK_CLEAR })
  walk.push({ x0: -0.45, x1: 0.45, z0: -5.4, z1: 5.4 })
  // Over the bogies: a cabinet on one side and, with no room for a facing
  // pair, a single seat on the other, its back to the end wall.
  for (const s of [-1, 1] as const) {
    const zIn = s * step1
    const zOut = s * (half - END_WALL)
    const [a, b] = [Math.min(zIn, zOut), Math.max(zIn, zOut)]
    obstacles.push({ x0: 0.42, x1: WALL, z0: a, z1: b, top: 2.2 - high })
    seats.push({ kind: 'second', x: -0.94, z: zOut - s * 0.03, facing: s > 0 ? -1 : 1, width: 0.47, aisle: 1, side: -1, window: true })
    walk.push({ x0: -0.7 + WALK_CLEAR, x1: 0.42 - WALK_CLEAR, z0: s > 0 ? 5.3 : a + 0.1, z1: s > 0 ? b - 0.1 : -5.3 })
    walk.push(along({ x0: -GANGWAY_HALF + 0.12, x1: GANGWAY_HALF - 0.12, z0: 0, z1: 0 }, s * (half - 0.8), s * (half + CAR_GAP / 2 + STEP_PAST)))
  }
  const doors = SIDE_DOORS[model].map((d, k) => ({ ...d, segment: windows.length + k }))
  const segments = [...windows.map((w) => ({ z0: w.z - w.length / 2, z1: w.z + w.length / 2 })), ...doors.map((d) => ({ z0: d.z - d.width / 2, z1: d.z + d.width / 2 }))]
  return {
    variant: 'allegra-middle',
    model,
    length,
    half,
    wall: WALL,
    ceiling: 2.85,
    floor,
    windows,
    doors,
    ends: [
      { wall: -(half - END_WALL), body: -half, door: true, cab: false },
      { wall: half - END_WALL, body: half, door: true, cab: false },
    ],
    partitions: [],
    seats,
    tables,
    obstacles,
    poles: [-2.7, 2.7].map((z) => ({ x: 0, z })),
    walk,
    panorama: null,
    segments,
    racks: [{ z0: -1.8, z1: 1.8 }],
    zones: [{ z0: -(half - END_WALL), z1: half - END_WALL, first: false }],
  }
}

/** The standard second class coach: seven facing bays and a vestibule at each end. */
function coach(): CarPlan {
  const model: CarModel = 'coach'
  const length = CAR_LENGTHS[model]
  const half = length / 2
  const windows: Opening[] = SIDE_WINDOWS[model].map((o, k) => ({ ...o, segment: k }))
  const pitch = 1.8
  const saloon0 = windows[0]!.z - pitch / 2
  const saloon1 = windows[windows.length - 1]!.z + pitch / 2
  const seats: Seat[] = []
  const tables: Box[] = []
  for (const w of windows) {
    facingBay(seats, 'regional', SECOND_ROWS, w.z - pitch / 2, w.z + pitch / 2)
    tablesFor(tables, SECOND_ROWS, w.z)
  }
  const endWall = half - END_WALL
  const walk: Rect[] = [along(secondAisle(), saloon0 - 0.5, saloon1 + 0.5)]
  for (const s of [-1, 1] as const) {
    const a = s * (Math.abs(saloon0) + 0.12)
    const b = s * (endWall - WALK_CLEAR)
    walk.push({ x0: -WALL + WALK_CLEAR, x1: WALL - WALK_CLEAR, z0: Math.min(a, b), z1: Math.max(a, b) })
    walk.push(along({ x0: -GANGWAY_HALF + 0.12, x1: GANGWAY_HALF - 0.12, z0: 0, z1: 0 }, s * (endWall - 0.3), s * (half + CAR_GAP / 2 + STEP_PAST)))
  }
  const doors = SIDE_DOORS[model].map((d, k) => ({ ...d, segment: windows.length + k }))
  return {
    variant: 'coach',
    model,
    length,
    half,
    wall: WALL,
    ceiling: 2.85,
    floor: flat(0.62),
    windows,
    doors,
    ends: [
      { wall: -endWall, body: -half, door: true, cab: false },
      { wall: endWall, body: half, door: true, cab: false },
    ],
    partitions: [
      { z: saloon0, doorX: 0, doorWidth: 0.8, glass: true },
      { z: saloon1, doorX: 0, doorWidth: 0.8, glass: true },
    ],
    seats,
    tables,
    obstacles: [],
    poles: [],
    walk,
    panorama: null,
    segments: [...windows.map((w) => ({ z0: w.z - w.length / 2, z1: w.z + w.length / 2 })), ...doors.map((d) => ({ z0: d.z - d.width / 2, z1: d.z + d.width / 2 }))],
    racks: [{ z0: saloon0, z1: saloon1 }],
    zones: [{ z0: saloon0, z1: saloon1, first: false }],
  }
}

/**
 * The Bernina Express panorama coach: glass from the sill over the roof,
 * facing bays, and luggage shelves at the +z end of the saloon.
 */
function panorama(first: boolean): CarPlan {
  const model: CarModel = 'panorama'
  const length = CAR_LENGTHS[model]
  const half = length / 2
  const kind: SeatKind = first ? 'panorama-first' : 'panorama-second'
  const rows = first ? FIRST_ROWS : SECOND_ROWS
  const bays = first ? 5 : 6
  const pitch = first ? 2.2 : 1.95
  const saloon0 = -PANORAMA_GLASS
  const saloon1 = PANORAMA_GLASS
  const seats: Seat[] = []
  const tables: Box[] = []
  for (let k = 0; k < bays; k++) {
    const z0 = saloon0 + 0.05 + k * pitch
    facingBay(seats, kind, rows, z0, z0 + pitch, first ? 0.06 : 0.05)
    tablesFor(tables, rows, z0 + pitch / 2)
  }
  const luggage0 = saloon0 + 0.05 + bays * pitch
  const obstacles: Box[] = [
    { x0: -WALL, x1: -0.62, z0: luggage0 + 0.15, z1: saloon1 - 0.1, top: 1.5 },
    { x0: 0.62, x1: WALL, z0: luggage0 + 0.15, z1: saloon1 - 0.1, top: 1.5 },
  ]
  const aisle = first ? firstAisle() : secondAisle()
  // The side doors sit close to the ends, so the end walls stand further out than in the other cars.
  const endWall = half - 0.15
  const walk: Rect[] = [along(aisle, saloon0 - 0.1, luggage0 + 0.2), { x0: -0.62 + WALK_CLEAR, x1: 0.62 - WALK_CLEAR, z0: luggage0 - 0.1, z1: saloon1 - 0.05 }]
  walk.push({ x0: -0.25, x1: 0.25, z0: saloon1 - 0.3, z1: saloon1 + 0.3 })
  walk.push({ x0: Math.min(aisle.x0, -0.2), x1: Math.max(aisle.x1, 0.2), z0: saloon0 - 0.3, z1: saloon0 + 0.1 })
  for (const s of [-1, 1] as const) {
    const a = s * (PANORAMA_GLASS + 0.12)
    const b = s * (endWall - WALK_CLEAR)
    walk.push({ x0: -WALL + WALK_CLEAR, x1: WALL - WALK_CLEAR, z0: Math.min(a, b), z1: Math.max(a, b) })
    walk.push(along({ x0: -GANGWAY_HALF + 0.12, x1: GANGWAY_HALF - 0.12, z0: 0, z1: 0 }, s * (endWall - 0.3), s * (half + CAR_GAP / 2 + STEP_PAST)))
  }
  const glassBays = 8
  const segments: { z0: number; z1: number }[] = []
  for (let k = 0; k < glassBays; k++) segments.push({ z0: saloon0 + (k * 2 * PANORAMA_GLASS) / glassBays, z1: saloon0 + ((k + 1) * 2 * PANORAMA_GLASS) / glassBays })
  const doors = SIDE_DOORS[model].map((d, k) => ({ ...d, segment: glassBays + k }))
  for (const d of doors) segments.push({ z0: d.z - d.width / 2, z1: d.z + d.width / 2 })
  return {
    variant: first ? 'panorama-first' : 'panorama-second',
    model,
    length,
    half,
    wall: WALL,
    ceiling: 3.1,
    floor: flat(0.62),
    windows: [],
    doors,
    ends: [
      { wall: -endWall, body: -half, door: true, cab: false },
      { wall: endWall, body: half, door: true, cab: false },
    ],
    partitions: [
      { z: saloon0 - 0.08, doorX: 0, doorWidth: 0.8, glass: true },
      { z: saloon1 + 0.08, doorX: 0, doorWidth: 0.8, glass: true },
    ],
    seats,
    tables,
    obstacles,
    poles: [],
    walk,
    panorama: { z0: saloon0, z1: saloon1, bays: glassBays },
    segments,
    racks: [],
    zones: [{ z0: saloon0, z1: saloon1, first }],
  }
}

/**
 * The ABe 4/4 III: a cab at each end; from the +z cab, two bays of 1st
 * class (2+1), the vestibule at the double doors, two bays of 2nd class
 * (2+2), a standing area with folding seats, and the equipment cabinets
 * either side of a corridor to the other cab.
 */
function abe44(): CarPlan {
  const model: CarModel = 'abe44'
  const length = CAR_LENGTHS[model]
  const half = length / 2
  const cabWall = CAB_WALLS.abe44!
  const windows: Opening[] = SIDE_WINDOWS[model].map((o, k) => ({ ...o, segment: k }))
  const door = SIDE_DOORS[model][0]!
  const vestibule0 = door.z - door.width / 2 - 0.05
  const vestibule1 = door.z + door.width / 2 + 0.05
  const seats: Seat[] = []
  const tables: Box[] = []
  const firstPitch = (cabWall - 0.05 - vestibule1) / 2
  for (let k = 0; k < 2; k++) {
    const z0 = vestibule1 + k * firstPitch
    facingBay(seats, 'first', FIRST_ROWS, z0, z0 + firstPitch, 0.02)
    tablesFor(tables, FIRST_ROWS, z0 + firstPitch / 2)
  }
  const secondPitch = 1.75
  const second0 = vestibule0 - 2 * secondPitch
  for (let k = 0; k < 2; k++) {
    const z0 = second0 + k * secondPitch
    facingBay(seats, 'second', SECOND_ROWS, z0, z0 + secondPitch, 0.02)
    tablesFor(tables, SECOND_ROWS, z0 + secondPitch / 2)
  }
  // The standing area: two folding seats on one wall, a luggage stack on the other.
  const standing0 = second0 - 1.75
  seats.push({ kind: 'folding', x: -WALL + 0.25, z: standing0 + 0.5, facing: 1, width: 0.46, aisle: 0, side: -1, window: false })
  seats.push({ kind: 'folding', x: -WALL + 0.25, z: standing0 + 1.05, facing: 1, width: 0.46, aisle: 0, side: -1, window: false })
  const equipment = standing0 - 0.05
  const obstacles: Box[] = [
    { x0: WALL - 0.55, x1: WALL, z0: standing0 + 0.15, z1: standing0 + 1.1, top: 1.75 },
    { x0: -WALL, x1: -0.42, z0: -cabWall + 0.05, z1: equipment, top: 2.2 },
    { x0: 0.42, x1: WALL, z0: -cabWall + 0.05, z1: equipment, top: 2.2 },
  ]
  const walk: Rect[] = [
    along(firstAisle(), vestibule1 - 0.3, cabWall - WALK_CLEAR),
    { x0: -WALL + WALK_CLEAR, x1: WALL - WALK_CLEAR, z0: vestibule0 + WALK_CLEAR, z1: vestibule1 - WALK_CLEAR },
    { x0: -0.3, x1: 0.1, z0: vestibule1 - 0.5, z1: vestibule1 + 0.5 },
    along(secondAisle(), standing0 + 1.2, vestibule0 + 0.3),
    { x0: -WALL + 0.45 + WALK_CLEAR, x1: WALL - 0.55 - WALK_CLEAR, z0: standing0 + WALK_CLEAR, z1: second0 + 0.1 },
    { x0: -WALL + 0.45 + WALK_CLEAR, x1: WALL - WALK_CLEAR, z0: standing0 + 1.1 + WALK_CLEAR, z1: second0 + 0.1 },
    { x0: -0.42 + WALK_CLEAR, x1: 0.42 - WALK_CLEAR, z0: -cabWall + WALK_CLEAR, z1: standing0 + 0.3 },
  ]
  const doorSegment = windows.length
  const segments = [...windows.map((w) => ({ z0: w.z - w.length / 2, z1: w.z + w.length / 2 })), { z0: door.z - door.width / 2, z1: door.z + door.width / 2 }]
  // The two cabs: rear first, then front.
  const cab = CABS.abe44!
  segments.push({ z0: -half, z1: -half + cab.window.fromEnd0 }, { z0: half - cab.window.fromEnd0, z1: half })
  return {
    variant: 'abe44',
    model,
    length,
    half,
    wall: WALL,
    ceiling: 2.85,
    floor: flat(0.62),
    windows,
    doors: [{ ...door, segment: doorSegment }],
    ends: [
      { wall: -cabWall, body: -half, door: false, cab: true },
      { wall: cabWall, body: half, door: false, cab: true },
    ],
    partitions: [
      { z: vestibule1, doorX: -0.22, doorWidth: 0.8, glass: true },
      { z: vestibule0, doorX: 0, doorWidth: 0.8, glass: true },
    ],
    seats,
    tables,
    obstacles,
    poles: [],
    walk,
    panorama: null,
    segments,
    racks: [{ z0: second0, z1: vestibule0 }, { z0: vestibule1, z1: cabWall }],
    zones: [{ z0: -cabWall, z1: vestibule0, first: false }, { z0: vestibule1, z1: cabWall, first: true }],
  }
}

const PLANS = new Map<Variant, CarPlan>()

export function carPlan(variant: Variant): CarPlan {
  let plan = PLANS.get(variant)
  if (!plan) {
    plan =
      variant === 'allegra-end' ? allegraEnd()
      : variant === 'allegra-middle' ? allegraMiddle()
      : variant === 'coach' ? coach()
      : variant === 'abe44' ? abe44()
      : panorama(variant === 'panorama-first')
    PLANS.set(variant, plan)
  }
  return plan
}

/** Which interior a car of a consist gets: the first panorama coach behind the Allegra is first class. */
export function variantOf(cars: readonly CarLayout[], car: number, models: readonly CarModel[]): Variant {
  const model = models[cars[car]!.model]!
  if (model !== 'panorama') return model
  const previous = car > 0 ? models[cars[car - 1]!.model] : undefined
  return previous === 'panorama' ? 'panorama-second' : 'panorama-first'
}

/**
 * Whether a passenger can walk from car `car` to the next car of the consist
 * (`car + 1`). A cab end has no gangway: the Allegra's turned end car puts its
 * cab against the first trailing coach.
 */
export function gangwayOpen(cars: readonly CarLayout[], car: number, models: readonly CarModel[]): boolean {
  if (car < 0 || car + 1 >= cars.length) return false
  return !cabToward(cars[car]!, models, -1) && !cabToward(cars[car + 1]!, models, 1)
}

/** True when the car's cab is at its end toward `consistSide`: -1 the rear of the consist, +1 the front. */
function cabToward(car: CarLayout, models: readonly CarModel[], consistSide: 1 | -1): boolean {
  // A turned car's +z end points to the rear of the consist.
  return CAB_ENDS[models[car.model]!].includes((car.reversed ? -consistSide : consistSide) as 1 | -1)
}

/** The end of the car body (-1 or +1 along z) that faces the consist's rear. */
export function rearEnd(car: CarLayout): 1 | -1 {
  return car.reversed ? 1 : -1
}

const BLOCKS = new WeakMap<CarPlan, Box[]>()

/** Seats, tables and cabinets, each grown by the walker's clearance. */
function blocks(plan: CarPlan): Box[] {
  let list = BLOCKS.get(plan)
  if (!list) {
    // Seat boxes take the full seat width, armrests and all, so a smaller margin keeps the aisle open.
    const grow = (b: Box, by: number) => ({ x0: b.x0 - by, x1: b.x1 + by, z0: b.z0 - by, z1: b.z1 + by, top: b.top })
    const poles = plan.poles.map((p) => ({ x0: p.x - POLE, x1: p.x + POLE, z0: p.z - POLE, z1: p.z + POLE, top: plan.ceiling }))
    list = [...plan.seats.map((s) => grow(seatBox(s), SEAT_CLEAR)), ...[...plan.tables, ...plan.obstacles].map((b) => grow(b, WALK_CLEAR)), ...poles.map((b) => grow(b, SEAT_CLEAR))]
    BLOCKS.set(plan, list)
  }
  return list
}

/** True when (x, z) is on the car's walkable floor and clear of its seats, tables and cabinets. */
export function insideWalk(plan: CarPlan, x: number, z: number): boolean {
  let floor = false
  for (const r of plan.walk) {
    if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) {
      floor = true
      break
    }
  }
  if (!floor) return false
  for (const b of blocks(plan)) if (x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1) return false
  return true
}

export function cabFrontStart(plan: CarPlan): number {
  return plan.half - NOSE
}
