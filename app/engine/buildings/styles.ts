// North of the Bernina pass the Engadin house: thick white or ochre plaster, small
// deep windows, a shallow roof, often a timber barn built on. South, in Valposchiavo:
// grey stone or warm plaster, stone slab roofs, wooden balconies. Past Tirano, tiles.
import { fromWorld } from '../geo'
import { palette } from '../palette'

/** Low three bits of `flags` from `scripts/vectors.py`. */
export const KIND = { house: 0, barn: 1, church: 2, tower: 3, station: 4, shed: 5, large: 6 } as const
export const FLAG_HEIGHT_TAGGED = 8
export const FLAG_WING = 16

export const WALL = { plain: 0, engadin: 1, southPlaster: 2, southStone: 3, barn: 4, hut: 5, church: 6, tower: 7, shed: 8 } as const
export const ROOF = { plain: 0, slate: 1, piode: 2, shingle: 3, tile: 4, metal: 5 } as const

export type Region = 'engadin' | 'south' | 'tirano'

/** Bernina pass watershed and the Swiss border at Campocologno, in degrees north. */
const ENGADIN_FROM_LAT = 46.395
const TIRANO_BELOW_LAT = 46.235

export function regionAt(x: number, z: number): Region {
  const lat = fromWorld(x, 0, z).lat
  if (lat >= ENGADIN_FROM_LAT) return 'engadin'
  return lat < TIRANO_BELOW_LAT ? 'tirano' : 'south'
}

export function mix(h: number, k: number): number {
  let x = Math.imul(h ^ Math.imul(k, 0x9e3779b9), 0x85ebca6b)
  x ^= x >>> 13
  x = Math.imul(x, 0xc2b2ae35)
  x ^= x >>> 16
  return (x >>> 0) / 4294967296
}

function pick<T>(h: number, salt: number, choices: readonly (readonly [T, number])[]): T {
  let r = mix(h, salt) * choices.reduce((sum, c) => sum + c[1], 0)
  for (const [value, weight] of choices) {
    r -= weight
    if (r < 0) return value
  }
  return choices[choices.length - 1]![0]
}

export interface StyleInput {
  kind: number
  wing: boolean
  taggedHeight: number | null
  /** Width along the ridge, depth across it. */
  width: number
  depth: number
  hash: number
  density: number
  elevation: number
  region: Region
}

export const DENSITY_RADIUS = 50
const DENSE = 12

export interface BuildingStyle {
  wall: number
  roof: number
  wallColor: number
  roofColor: number
  wallHeight: number
  floorHeight: number
  /** Roof rise over half the depth. */
  pitch: number
  /** 0 for a gable roof, 1 for a pyramid; between, a hipped roof. */
  hip: number
  eaves: number
  gableEaves: number
  spacing: number
  windowWidth: number
  windowHeight: number
  chimneys: number
  balcony: boolean
  tower: boolean
  /** World Y of the measured eaves (swissBUILDINGS3D); the wall height follows it as the ground is refined. */
  measuredEaves?: number
  /** Measured ridge over eaves, metres; replaces the pitch. */
  measuredRise?: number
}

const ENGADIN_WALLS = [
  [palette.wallWhite, 5],
  [palette.wallCream, 2.5],
  [palette.wallOchre, 1.2],
  [palette.wallPaleGrey, 1.5],
  [palette.plasterSage, 0.8],
  [palette.plasterSalmon, 0.6],
  [palette.plasterBlueGrey, 0.4],
] as const
const SOUTH_PLASTERS = [
  [palette.wallWhite, 3],
  [palette.wallCream, 2],
  [palette.plasterYellow, 1.5],
  [palette.plasterPink, 1.2],
  [palette.plasterRose, 0.8],
  [palette.wallOchre, 0.8],
  [palette.wallPaleGrey, 1.5],
  [palette.plasterSalmon, 0.8],
  [palette.plasterTerracotta, 0.5],
  [palette.plasterBlueGrey, 0.3],
] as const
const STONES = [
  [palette.rubble, 3],
  [palette.wallStoneGrey, 2],
  [palette.rubbleDark, 1],
] as const

/** Maien huts: the small summer huts on the high pastures. */
const HUT_ELEVATION = 1750
const HUT_AREA = 80
/** Small lone buildings outside villages are mostly hay barns. */
const BARN_AREA = 90
const BARN_SHARE = 0.7

/** Untagged houses get two or three floors in hamlets, three or four in village cores. */
export function styleFor(input: StyleInput): BuildingStyle {
  const { kind, wing, hash: h, region, density, width, depth } = input
  const area = width * depth
  const south = region !== 'engadin'
  const dense = density >= DENSE
  const style: BuildingStyle = {
    wall: WALL.plain,
    roof: ROOF.plain,
    wallColor: palette.wallCream,
    roofColor: palette.roofDarkGrey,
    wallHeight: 6,
    floorHeight: 2.9,
    pitch: 0.6,
    hip: 0,
    eaves: 0.8,
    gableEaves: 0.5,
    spacing: 3.4,
    windowWidth: 0.8,
    windowHeight: 1.05,
    chimneys: 0,
    balcony: false,
    tower: false,
  }
  const floors = (low: number, high: number) => low + Math.floor(mix(h, 3) * (high - low + 1))
  const height = (fallback: number) => input.taggedHeight ?? fallback

  let barnLike = kind === KIND.barn
  if (kind === KIND.house && input.taggedHeight === null && area < BARN_AREA && density <= 3 && mix(h, 7) < BARN_SHARE) barnLike = true
  if (kind === KIND.house && wing && region === 'engadin' && mix(h, 8) < 0.6) barnLike = true

  if (kind === KIND.station) {
    // The RhB station house of about 1908: salmon pink or ochre walls, red-brown tiles or sheet metal.
    style.wall = WALL.plain
    style.wallColor = pick(h, 1, [[palette.plasterSalmon, 3], [palette.wallOchre, 1.5], [palette.wallCream, 1]])
    style.roof = mix(h, 2) < 0.6 ? ROOF.tile : ROOF.metal
    style.roofColor = style.roof === ROOF.tile ? palette.roofTerracotta : palette.roofMetal
    style.pitch = 0.5
    style.eaves = 1.1
    style.gableEaves = 0.8
    style.wallHeight = height(6)
    style.chimneys = 1
    return style
  }
  if (kind === KIND.large) {
    style.wall = WALL.plain
    style.wallColor = pick(h, 1, [[palette.wallPaleGrey, 2], [palette.wallCream, 1], [palette.wallWhite, 1]])
    style.roof = ROOF.metal
    style.roofColor = palette.roofMetal
    style.pitch = 0.3
    style.wallHeight = height(7)
    style.spacing = 4.2
    style.windowWidth = 1.4
    style.windowHeight = 1.3
    style.floorHeight = 3.4
    return style
  }
  if (kind === KIND.shed) {
    style.wall = WALL.shed
    style.wallColor = pick(h, 1, [[palette.larchTimber, 2], [palette.wallPaleGrey, 1], [palette.rubble, 1]])
    style.roof = mix(h, 2) < 0.5 ? ROOF.metal : south ? ROOF.piode : ROOF.shingle
    style.roofColor = style.roof === ROOF.metal ? palette.roofMetal : style.roof === ROOF.piode ? palette.piode : palette.shingle
    style.wallHeight = height(2.6 + mix(h, 3) * 0.6)
    style.pitch = 0.45
    style.eaves = 0.4
    style.gableEaves = 0.3
    return style
  }
  if (kind === KIND.church) {
    style.wall = WALL.church
    style.wallColor = palette.wallWhite
    style.roof = south ? ROOF.piode : ROOF.slate
    style.roofColor = south ? palette.piode : palette.slate
    style.wallHeight = Math.min(height(9), 11)
    style.pitch = 0.95
    style.eaves = 0.5
    style.gableEaves = 0.3
    style.spacing = 4.2
    style.windowWidth = 1.1
    style.windowHeight = 3
    style.tower = !wing
    return style
  }
  if (kind === KIND.tower) {
    style.wall = WALL.tower
    style.wallColor = mix(h, 1) < 0.7 ? palette.wallWhite : palette.wallStoneGrey
    style.roof = south ? ROOF.piode : ROOF.slate
    style.roofColor = south ? palette.piode : palette.slate
    style.wallHeight = height(22)
    style.pitch = 3
    style.hip = 1
    style.eaves = 0.3
    style.gableEaves = 0.3
    return style
  }
  if (barnLike) {
    const hut = input.elevation > HUT_ELEVATION && area < HUT_AREA
    style.wall = hut && south ? WALL.hut : WALL.barn
    style.wallColor = style.wall === WALL.hut ? pick(h, 1, STONES) : mix(h, 1) < 0.7 ? palette.larchTimber : palette.larchTimberDark
    style.roof = south ? ROOF.piode : mix(h, 2) < 0.6 ? ROOF.shingle : ROOF.metal
    style.roofColor = style.roof === ROOF.piode ? palette.piode : style.roof === ROOF.shingle ? palette.shingle : palette.roofMetal
    style.wallHeight = height(hut ? 3 + mix(h, 3) : 4.5 + mix(h, 3) * 2)
    style.pitch = south ? 0.55 + mix(h, 4) * 0.15 : 0.45 + mix(h, 4) * 0.15
    style.eaves = 0.7
    style.gableEaves = 0.6
    return style
  }

  style.chimneys = mix(h, 5) < 0.75 ? (width > 14 ? 2 : 1) : 0
  if (region === 'engadin') {
    style.wall = WALL.engadin
    style.wallColor = pick(h, 1, ENGADIN_WALLS)
    style.roof = pick(h, 2, [[ROOF.slate, 5], [ROOF.shingle, 2], [ROOF.metal, 2]])
    style.roofColor = style.roof === ROOF.slate ? palette.slate : style.roof === ROOF.shingle ? palette.shingle : palette.roofMetal
    style.floorHeight = 2.8
    style.wallHeight = height(floors(dense && area > 150 ? 3 : 2, 3) * 2.8 + 0.6)
    style.pitch = 0.36 + mix(h, 4) * 0.14
    style.eaves = 0.9
    style.gableEaves = 0.7
    style.spacing = 3 + mix(h, 6) * 1.2
    style.windowWidth = 0.6 + mix(h, 9) * 0.15
    style.windowHeight = 0.75 + mix(h, 10) * 0.2
    return style
  }

  const plaster = region === 'tirano' ? mix(h, 11) < 0.85 : mix(h, 11) < (dense ? 0.75 : 0.45)
  style.wall = plaster ? WALL.southPlaster : WALL.southStone
  style.wallColor = plaster ? pick(h, 1, SOUTH_PLASTERS) : pick(h, 1, STONES)
  const tiles = region === 'tirano' ? mix(h, 2) < 0.8 : dense && mix(h, 2) < 0.15
  style.roof = tiles ? ROOF.tile : ROOF.piode
  style.roofColor = tiles ? palette.roofTerracotta : palette.piode
  style.floorHeight = 2.9
  style.wallHeight = height(floors(dense ? 3 : 2, dense ? 4 : 3) * 2.9 + 0.5)
  style.pitch = 0.48 + mix(h, 4) * 0.17
  style.hip = plaster && dense && area > 140 && mix(h, 12) < 0.3 ? 0.6 : 0
  style.eaves = 0.8
  style.gableEaves = 0.5
  style.spacing = plaster ? 2.5 + mix(h, 6) * 0.8 : 2.8 + mix(h, 6) * 1
  style.windowWidth = plaster ? 0.8 : 0.6
  style.windowHeight = plaster ? 1.25 : 0.75
  style.balcony = !wing && mix(h, 13) < (plaster ? 0.35 : 0.25)
  return style
}

/** The wall shader counts them the same way. */
export function windowColumns(length: number, spacing: number): number {
  return Math.max(1, Math.floor(length / spacing))
}

/**
 * Engadin windows sit off the grid: each is moved sideways by up to this share
 * of the free space in its bay, and some bays have none. the wall material
 * in `materials/nodes/buildings.ts` repeats this rule.
 */
export const JITTER = 0.6
export const SKIP = 0.18

/** Shared with the wall shader. */
export function bayHash(col: number, row: number, seed: number): number {
  const v = col * 0.7548776662 + row * 0.569840291 + seed * 3.1
  const f = v - Math.floor(v)
  const g = f * 37.719 + 0.123
  return g - Math.floor(g)
}
