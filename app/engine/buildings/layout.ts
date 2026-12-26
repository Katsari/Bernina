/**
 * Where every building part stands and what it looks like: its style, its
 * walls, roof, chimneys, balcony and church tower as per-instance numbers
 * (`aPlace` and `aSize` of `materials/nodes/lib/placed.ts`, and the material
 * attributes), the roof heights the flyer keeps above, and the drawn roof
 * surface something can stand on.
 *
 * A part stands on a level floor dug into its slope; the walls go down to
 * the lowest corner as a stone footing, and the roof always clears the
 * ground uphill. Laid out in slices, so no single frame pays for all 42,000
 * parts; `place` lays one part again when real heights arrive under it.
 */
import { SOLID_WALL, type BoxSink } from '../solid-boxes'
import type { BuildingHeightsHeader, BuildingsHeader, Packed } from '../data/unpack'
import { WORLD } from '../geo'
import { palette } from '../palette'
import type { Heightfield } from '../terrain/heightfield'
import { RIDGE_CAP } from './house-roof'
import { DENSITY_RADIUS, FLAG_HEIGHT_TAGGED, FLAG_WING, KIND, mix, regionAt, styleFor, WALL, type BuildingStyle } from './styles'
import type { WallFrames } from './windows'
import { SHED, type TrackShed } from './track-clear'

export const BUILDING_DISTANCE = 2000
export const FOUNDATION = 0.6
const MIN_EXPOSED = 2.5
/** So a 60 m deep hall does not grow a 20 m roof. Churches, towers and measured roofs may go higher. */
const MAX_ROOF_HEIGHT = 6
/** Measured eaves outside this many metres above the ground belong to another building or a bad match. */
const MEASURED_EAVES = [1.8, 45] as const
const ROOF_GAP = 0.1
const CHIMNEY_SIDE = 0.8
const CHIMNEY_RISE = 0.9
const BALCONY_DEPTH = 1.1
const BALCONY_CLEARANCE = 1.5
const TOWER_OVER_NAVE = 13
const TOWER_NEAR = 40
const ROOF_CELL = 50
/** On top of the eaves overhang, so the camera's 2 m near plane never cuts into a building. */
const ROOF_MARGIN = 3
const MAX_OVERHANG = 1
/** Well under a millisecond per slice. */
const PLACE_SLICE = 200
const GRID_SLICE = 1000

/** The parts in `buildings.bin`, as arrays in world metres; the clean-ups before layout change them in place. */
export interface BuildingParts {
  count: number
  centres: Float32Array
  /** Width along the ridge, depth across it. */
  size: Float32Array
  /** Radians, from +x toward +z. */
  angle: Float32Array
  height: Float32Array
  /** The first 31 bits of the SHA-1 of the OSM way id; a float copy would lose its low bits. */
  hashes: Int32Array
  flags: Uint8Array
  /** Free ground beside each part's four walls (+x, -x, +z, -z), in metres. */
  clearance: Float32Array
  /** World Y of the measured eaves and ridge (swissBUILDINGS3D), NaN where unmeasured; null without the data. */
  eavesY: Float32Array | null
  ridgeY: Float32Array | null
  /** Parts the line runs through under their roof, filled by `keepTrackClear` before the layout; drawn as stone track sheds. */
  sheds?: Map<number, TrackShed>
}

export function buildingParts(packed: Packed<BuildingsHeader>, heights: Packed<BuildingHeightsHeader> | null = null): BuildingParts {
  const count = packed.header.count
  const measured = (name: string) => {
    if (!heights) return null
    const raw = heights.raw[name] as Uint16Array
    const out = new Float32Array(count)
    for (let i = 0; i < count; i++) out[i] = raw[i]! > 0 ? raw[i]! * 0.1 - WORLD.elevationOffset : NaN
    return out
  }
  return {
    eavesY: measured('eaves'),
    ridgeY: measured('ridge'),
    sheds: new Map(),
    count,
    centres: packed.metres('centres'),
    size: packed.metres('size'),
    angle: packed.metres('angle'),
    height: packed.metres('height'),
    hashes: packed.raw.idHash as Int32Array,
    flags: (packed.raw.flags as Uint8Array | undefined) ?? new Uint8Array(count),
    clearance: packed.raw.clearance ? packed.metres('clearance') : new Float32Array(count * 4).fill(2),
  }
}

/** The landmark models that replace some parts (`systems/buildings/landmarks.ts`). */
export interface LandmarkLookup {
  /** The landmark replacing the part with this hash, or -1. */
  landmarkOf(hash: number): number
  /** World Y of the landmark's highest point. */
  topOf(index: number): number
}

/** One instance set: `aPlace` and `aSize`, 4 floats each, and the named material attributes. */
export interface InstanceArrays {
  place: Float32Array
  size: Float32Array
  /** Linear RGB, 3 floats each. */
  color: Float32Array
  extra: Record<string, { data: Float32Array; size: number }>
}

function instanceArrays(count: number, extra: Record<string, number> = {}): InstanceArrays {
  const out: InstanceArrays = { place: new Float32Array(count * 4), size: new Float32Array(count * 4), color: new Float32Array(count * 3), extra: {} }
  for (const [name, size] of Object.entries(extra)) out.extra[name] = { data: new Float32Array(count * size), size }
  return out
}

/** sRGB hex to linear RGB, as `Color.setHex` does. */
export function linearColor(hex: number, out: Float32Array, offset: number, scale = 1): void {
  for (let c = 0; c < 3; c++) {
    const v = ((hex >> (16 - c * 8)) & 255) / 255
    out[offset + c] = (v < 0.04045 ? v * 0.0773993808 : Math.pow(v * 0.9478672986 + 0.0521327014, 2.4)) * scale
  }
}

function set4(out: Float32Array, k: number, a: number, b: number, c: number, d: number): void {
  out[k * 4] = a
  out[k * 4 + 1] = b
  out[k * 4 + 2] = c
  out[k * 4 + 3] = d
}

/** -1 for none. */
interface Extras {
  tower: Int32Array
  chimney: Int32Array
  chimneyCount: Uint8Array
  balcony: Int32Array
}

export class BuildingLayout {
  readonly parts: BuildingParts
  /** Building parts; church towers come after them in the wall and roof sets. */
  readonly count: number
  styles: BuildingStyle[] = []
  landmarkOf: Int16Array = new Int16Array(0)
  /** `aBuild` (style and door face, seed, plinth, gable rise) and `aFacade` (window spacing, width, height, storey height) in `extra`. */
  walls: InstanceArrays = instanceArrays(0)
  /** `aRoof` (covering, seed, hip) in `extra`. */
  roofs: InstanceArrays = instanceArrays(0)
  chimneys: InstanceArrays = instanceArrays(0)
  balconies: InstanceArrays = instanceArrays(0)
  /** World Y of each part's highest point: ridge, tower or chimney top. */
  tops: Float32Array = new Float32Array(0)
  /** Per part, its church tower's wall and roof instance, or -1. */
  towerOf: Int32Array = new Int32Array(0)
  /** Per part, its first chimney instance (or -1) and how many it has. */
  chimneyOf: Int32Array = new Int32Array(0)
  chimneyCount: Uint8Array = new Uint8Array(0)
  /** Per part, its balcony instance, or -1. */
  balconyOf: Int32Array = new Int32Array(0)
  ready = false
  private readonly steps: Generator<void, void>
  private layOut: (i: number) => void = () => {}
  private roofTop: (x: number, z: number) => number = () => -Infinity
  private roofSurface: (x: number, z: number) => number = () => -Infinity
  private houseSolids: (x: number, z: number, reach: number, out: BoxSink) => void = () => {}

  constructor(parts: BuildingParts, private readonly field: Heightfield, private readonly landmarks: LandmarkLookup) {
    this.parts = parts
    this.count = parts.count
    this.steps = this.stages()
  }

  /** Does at least one slice, so it finishes even on a slow machine. Returns true once laid out. */
  build(deadline: number): boolean {
    if (this.ready) return true
    do {
      if (this.steps.next().done) {
        this.ready = true
        return true
      }
    } while (performance.now() < deadline)
    return false
  }

  finish(): this {
    this.build(Infinity)
    return this
  }

  /** Lays part `i` out again on the current heights; its church tower moves with it. */
  place(i: number): void {
    this.layOut(i)
  }

  /** The highest roof whose footprint, widened by the eaves and a margin, covers (x, z); -Infinity when none. */
  topAt(x: number, z: number): number {
    return this.roofTop(x, z)
  }

  /**
   * World Y of the drawn roofs at (x, z): the roof slopes, church tower
   * roofs and chimney tops as drawn, and a landmark's highest point over its
   * footprint; -Infinity off every roof, past the eaves included.
   */
  roofSurfaceAt(x: number, z: number): number {
    return this.roofSurface(x, z)
  }

  /** Emits upright wall boxes for every building footprint near (x, z). */
  solids(x: number, z: number, reach: number, out: BoxSink): void {
    this.houseSolids(x, z, reach, out)
  }

  wallFrames(): WallFrames {
    return { place: this.walls.place, size: this.walls.size }
  }

  private *stages(): Generator<void, void> {
    const { centres, size, angle, height, hashes, flags, clearance, count } = this.parts
    const field = this.field
    const landmarks = this.landmarks
    const worldSize = field.size * field.metresPerPixel
    const half = worldSize / 2

    const densityCells = Math.ceil(worldSize / DENSITY_RADIUS)
    const densityCell = (v: number) => Math.min(densityCells - 1, Math.max(0, Math.floor((v + half) / DENSITY_RADIUS)))
    const perCell = new Map<number, number[]>()
    for (let i = 0; i < count; i++) {
      const key = densityCell(centres[i * 2 + 1]!) * densityCells + densityCell(centres[i * 2]!)
      let list = perCell.get(key)
      if (!list) perCell.set(key, (list = []))
      list.push(i)
    }
    yield
    const towersMapped: number[] = []
    for (let i = 0; i < count; i++) if ((flags[i]! & 7) === KIND.tower) towersMapped.push(i)
    const landmarkOf = new Int16Array(count)
    for (let i = 0; i < count; i++) landmarkOf[i] = landmarks.landmarkOf(hashes[i]! >>> 0)
    this.landmarkOf = landmarkOf
    yield

    const styles: BuildingStyle[] = new Array(count)
    this.styles = styles
    const extras: Extras = {
      tower: new Int32Array(count).fill(-1),
      chimney: new Int32Array(count).fill(-1),
      chimneyCount: new Uint8Array(count),
      balcony: new Int32Array(count).fill(-1),
    }
    let towers = 0
    let chimneys = 0
    let balconies = 0
    for (let i = 0; i < count; i++) {
      if (i % PLACE_SLICE === 0) yield
      const x = centres[i * 2]!
      const z = centres[i * 2 + 1]!
      const cx = densityCell(x)
      const cz = densityCell(z)
      let density = 0
      for (let r = cz - 1; r <= cz + 1; r++) {
        for (let c = cx - 1; c <= cx + 1; c++) {
          for (const j of perCell.get(r * densityCells + c) ?? []) {
            if (j !== i && (centres[j * 2]! - x) ** 2 + (centres[j * 2 + 1]! - z) ** 2 < DENSITY_RADIUS ** 2) density++
          }
        }
      }
      const f = flags[i]!
      const ground = field.sampleHeight(x, z)
      const eavesY = this.parts.eavesY?.[i] ?? NaN
      const measured = eavesY - ground >= MEASURED_EAVES[0] && eavesY - ground <= MEASURED_EAVES[1]
      const style = styleFor({
        kind: f & 7,
        wing: (f & FLAG_WING) !== 0,
        taggedHeight: measured ? eavesY - ground : f & FLAG_HEIGHT_TAGGED ? height[i]! : null,
        width: size[i * 2]!,
        depth: size[i * 2 + 1]!,
        hash: hashes[i]! >>> 0,
        density,
        elevation: field.sampleHeight(x, z) + WORLD.elevationOffset,
        region: regionAt(x, z),
      })
      if (style.tower && towersMapped.some((t) => Math.hypot(centres[t * 2]! - x, centres[t * 2 + 1]! - z) < TOWER_NEAR)) style.tower = false
      if (measured) {
        style.measuredEaves = eavesY
        style.measuredRise = Math.max(0.15, this.parts.ridgeY![i]! - eavesY)
      }
      if (landmarkOf[i]! >= 0 || this.parts.sheds?.has(i)) {
        style.tower = false
        style.chimneys = 0
        style.balcony = false
      }
      if (this.parts.sheds?.has(i)) {
        // A rubble snow shed over the line with a flat slab roof.
        style.wall = WALL.southStone
        style.wallColor = palette.rubble
        style.measuredRise = 0.15
        style.hip = 0
        style.eaves = 0.25
        style.gableEaves = 0.25
      }
      styles[i] = style
      if (style.tower) extras.tower[i] = count + towers++
      if (style.chimneys > 0) {
        extras.chimney[i] = chimneys
        extras.chimneyCount[i] = style.chimneys
        chimneys += style.chimneys
      }
      if (style.balcony) extras.balcony[i] = balconies++
    }

    this.towerOf = extras.tower
    this.chimneyOf = extras.chimney
    this.chimneyCount = extras.chimneyCount
    this.balconyOf = extras.balcony
    const instances = count + towers
    // `aHouse`: the owning part's centre, where near and far models switch.
    const walls = instanceArrays(instances, { aBuild: 4, aFacade: 4, aHouse: 2 })
    const roofs = instanceArrays(instances, { aRoof: 4, aHouse: 2 })
    const chimneySet = instanceArrays(chimneys, { aHouse: 2 })
    const balconySet = instanceArrays(balconies, { aHouse: 2 })
    this.walls = walls
    this.roofs = roofs
    this.chimneys = chimneySet
    this.balconies = balconySet
    const build = walls.extra.aBuild!.data
    const facade = walls.extra.aFacade!.data
    const roofInfo = roofs.extra.aRoof!.data
    const tops = new Float32Array(count)
    this.tops = tops

    const house = (
      k: number,
      x: number,
      z: number,
      w: number,
      d: number,
      a: number,
      base: number,
      floor: number,
      style: BuildingStyle,
      seed: number,
      doorFace: number,
      clear: readonly [number, number, number, number],
    ): number => {
      const c = Math.cos(a)
      const s = Math.sin(a)
      const eaves = floor + style.wallHeight
      set4(walls.place, k, x, base, z, a)
      set4(walls.size, k, w, eaves - base, d, 0)
      const cap = style.wall === WALL.tower ? Infinity : style.wall === WALL.church ? 10 : MAX_ROOF_HEIGHT
      // A measured ridge steeper than about 67 degrees belongs to a bigger roof than this part's.
      const rise = style.measuredRise !== undefined && style.measuredRise <= d * 1.2 ? style.measuredRise : Math.min((d / 2) * style.pitch, cap)
      set4(build, k, style.wall + 16 * doorFace, seed, floor - base, style.hip > 0 ? 0 : rise)
      set4(facade, k, style.spacing, style.windowWidth, style.windowHeight, style.floorHeight)
      // Under half the gap to the next building each, so two neighbours' eaves
      // never meet, even corner to corner, where a roof reaches past both walls.
      const room = (gap: number) => Math.max(0, gap * 0.4 - ROOF_GAP)
      const eavesOut = Math.min(style.eaves, room(clear[2]), room(clear[3]))
      const endPlus = Math.min(style.gableEaves, room(clear[0]))
      const endMinus = Math.min(style.gableEaves, room(clear[1]))
      // The slopes run on past the walls, so the eaves edge hangs below the
      // wall top by the overhang times the pitch.
      const drop = eavesOut * (rise / (d / 2))
      const shift = (endPlus - endMinus) / 2
      set4(roofs.place, k, x + c * shift, eaves - drop, z + s * shift, a)
      set4(roofs.size, k, w + endPlus + endMinus, rise + drop, d + eavesOut * 2, 0)
      set4(roofInfo, k, style.roof, seed, style.hip, 0)
      return eaves + rise
    }

    this.layOut = (i: number) => {
      const x = centres[i * 2]!
      const z = centres[i * 2 + 1]!
      if (landmarkOf[i]! >= 0) {
        // Drawn by the landmark instead; kept in the roof lookup at its height.
        set4(walls.place, i, x, 0, z, 0)
        set4(walls.size, i, 0, 0, 0, 0)
        set4(roofs.place, i, x, 0, z, 0)
        set4(roofs.size, i, 0, 0, 0, 0)
        tops[i] = landmarks.topOf(landmarkOf[i]!)
        return
      }
      const w = size[i * 2]!
      const d = size[i * 2 + 1]!
      const a = angle[i]!
      const c = Math.cos(a)
      const s = Math.sin(a)
      const style = styles[i]!
      const hash = hashes[i]! >>> 0
      const seed = mix(hash, 40)
      // Ground from the corners, after the railway corridor was cut, so a
      // building next to the line stands on the bench and not on the old DEM.
      let low = Infinity
      let high = -Infinity
      for (let corner = 0; corner < 4; corner++) {
        const u = corner === 1 || corner === 2 ? 0.5 : -0.5
        const v = corner >= 2 ? 0.5 : -0.5
        const g = field.sampleHeight(x + c * u * w - s * v * d, z + s * u * w + c * v * d)
        low = Math.min(low, g)
        high = Math.max(high, g)
      }
      // Built into the slope: the ground floor at the ground in the middle of
      // the plot, dug in on the uphill side and on a stone footing downhill,
      // but never so deep that the roof meets the slope.
      let floor = Math.max(field.sampleHeight(x, z), high - Math.max(style.wallHeight - MIN_EXPOSED, 0))
      // Measured eaves keep their height above the sea as the ground under them is refined.
      if (style.measuredEaves !== undefined) {
        // The floor may sink a little to keep low eaves; a bigger mismatch keeps the part's own height.
        const over = style.measuredEaves - floor
        if (over >= MEASURED_EAVES[0] - 1.5 && over <= MEASURED_EAVES[1] && style.measuredEaves >= high + MIN_EXPOSED) {
          floor = Math.min(floor, style.measuredEaves - MEASURED_EAVES[0])
          style.wallHeight = style.measuredEaves - floor
        } else if (style.wallHeight < MIN_EXPOSED) {
          style.wallHeight = MIN_EXPOSED
          floor = Math.max(field.sampleHeight(x, z), high - Math.max(style.wallHeight - MIN_EXPOSED, 0))
        }
      }
      const shed = this.parts.sheds?.get(i)
      if (shed) style.wallHeight = Math.max(style.wallHeight, shed.railY + SHED.eavesOverRail - floor)
      const base = low - FOUNDATION
      // The door goes in the long wall on the uphill side, where the ground is at the floor.
      const plusZ = field.sampleHeight(x - s * d * 0.5, z + c * d * 0.5)
      const minusZ = field.sampleHeight(x + s * d * 0.5, z - c * d * 0.5)
      const doorFace = plusZ >= minusZ ? 0 : 1
      const clear = [clearance[i * 4]!, clearance[i * 4 + 1]!, clearance[i * 4 + 2]!, clearance[i * 4 + 3]!] as const
      const ridge = house(i, x, z, w, d, a, base, floor, style, seed, doorFace, clear)
      let top = ridge

      const t = extras.tower[i]!
      if (t >= 0) {
        const side = Math.min(Math.max(d * 0.5, 3.2), 6, w * 0.4)
        const u = -(w - side) / 2
        const v = ((mix(hash, 41) < 0.5 ? 1 : -1) * (d - side)) / 2
        const towerStyle: BuildingStyle = {
          ...style,
          wall: WALL.tower,
          wallHeight: style.wallHeight + TOWER_OVER_NAVE,
          pitch: 3,
          hip: 1,
          eaves: 0.3,
          gableEaves: 0.3,
        }
        top = Math.max(top, house(t, x + c * u - s * v, z + s * u + c * v, side, side, a, base, floor, towerStyle, seed, 0, [2, 2, 2, 2]))
      }

      const pitch = style.measuredRise !== undefined && style.measuredRise <= d * 1.2 ? style.measuredRise / (d / 2) : Math.min(style.pitch, MAX_ROOF_HEIGHT / (d / 2))
      const k0 = extras.chimney[i]!
      const chimneyCount = extras.chimneyCount[i]!
      for (let n = 0; n < chimneyCount; n++) {
        const k = k0 + n
        const along = chimneyCount > 1 ? (n === 0 ? -0.3 : 0.3) : (mix(hash, 42) - 0.5) * 0.5
        const u = along * w
        const v = (mix(hash, 43 + n) < 0.5 ? 0.22 : -0.22) * d
        const surface = ridge - Math.abs(v) * pitch
        const bottom = surface - 0.3
        set4(chimneySet.place, k, x + c * u - s * v, bottom, z + s * u + c * v, a)
        set4(chimneySet.size, k, CHIMNEY_SIDE, ridge + CHIMNEY_RISE - bottom, CHIMNEY_SIDE, 0)
        top = Math.max(top, ridge + CHIMNEY_RISE)
      }

      const b = extras.balcony[i]!
      if (b >= 0) {
        const face = clearance[i * 4 + 2]! >= BALCONY_CLEARANCE ? 0 : clearance[i * 4 + 3]! >= BALCONY_CLEARANCE ? 1 : -1
        const storeys = Math.floor(style.wallHeight / style.floorHeight)
        const bw = Math.min(w * 0.55, 5)
        if (face < 0 || storeys < 2 || bw < 2) {
          set4(balconySet.place, b, x, floor, z, 0)
          set4(balconySet.size, b, 0, 0, 0, 0)
        } else {
          const sign = face === 0 ? 1 : -1
          const u = (mix(hash, 44) - 0.5) * (w - bw) * 0.8
          const v = sign * d * 0.5
          const level = floor + style.wallHeight - (storeys - 1) * style.floorHeight - style.floorHeight * 0.15
          // The balcony model reaches out along its +z; on the far face it turns round.
          set4(balconySet.place, b, x + c * u - s * v, level, z + s * u + c * v, face === 0 ? a : a - Math.PI)
          set4(balconySet.size, b, bw, 1, BALCONY_DEPTH, 0)
        }
      }
      tops[i] = top
    }

    const owner = (set: InstanceArrays, k: number, i: number) => {
      const house = set.extra.aHouse!.data
      house[k * 2] = centres[i * 2]!
      house[k * 2 + 1] = centres[i * 2 + 1]!
    }
    for (let i = 0; i < count; i++) {
      if (i % PLACE_SLICE === 0) yield
      this.layOut(i)
      const style = styles[i]!
      const t = extras.tower[i]!
      owner(walls, i, i)
      owner(roofs, i, i)
      if (t >= 0) {
        owner(walls, t, i)
        owner(roofs, t, i)
      }
      for (let n = 0; n < extras.chimneyCount[i]!; n++) owner(chimneySet, extras.chimney[i]! + n, i)
      if (extras.balcony[i]! >= 0) owner(balconySet, extras.balcony[i]!, i)
      linearColor(style.wallColor, walls.color, i * 3)
      if (t >= 0) linearColor(style.wallColor, walls.color, t * 3)
      for (let n = 0; n < extras.chimneyCount[i]!; n++) {
        linearColor(style.wallColor, chimneySet.color, (extras.chimney[i]! + n) * 3, style.wall === WALL.southStone ? 0.9 : 1)
      }
      linearColor(style.roofColor, roofs.color, i * 3)
      if (t >= 0) linearColor(style.roofColor, roofs.color, t * 3)
      if (extras.balcony[i]! >= 0) {
        linearColor(mix(hashes[i]! >>> 0, 45) < 0.6 ? palette.larchTimber : palette.larchTimberDark, balconySet.color, extras.balcony[i]! * 3)
      }
    }

    // Parts by grid cell, as offsets into one index list, so the flyer
    // can ask for the roof under a point many times a frame without a scan.
    const cells = Math.ceil(worldSize / ROOF_CELL)
    const cellOf = (v: number) => Math.min(cells - 1, Math.max(0, Math.floor((v + worldSize / 2) / ROOF_CELL)))
    const range = new Int32Array(count * 4)
    const counts = new Int32Array(cells * cells + 1)
    for (let i = 0; i < count; i++) {
      if (i % GRID_SLICE === 0) yield
      const r = Math.sqrt(size[i * 2]! ** 2 + size[i * 2 + 1]! ** 2) / 2 + MAX_OVERHANG + ROOF_MARGIN
      const x = centres[i * 2]!
      const z = centres[i * 2 + 1]!
      const o = i * 4
      range[o] = cellOf(x - r)
      range[o + 1] = cellOf(x + r)
      range[o + 2] = cellOf(z - r)
      range[o + 3] = cellOf(z + r)
      for (let cz = range[o + 2]!; cz <= range[o + 3]!; cz++) {
        for (let cx = range[o]!; cx <= range[o + 1]!; cx++) counts[cz * cells + cx + 1]!++
      }
    }
    for (let k = 1; k < counts.length; k++) counts[k]! += counts[k - 1]!
    const cellStart = counts
    const cellList = new Int32Array(counts[cells * cells]!)
    const fill = counts.slice()
    for (let i = 0; i < count; i++) {
      if (i % GRID_SLICE === 0) yield
      const o = i * 4
      for (let cz = range[o + 2]!; cz <= range[o + 3]!; cz++) {
        for (let cx = range[o]!; cx <= range[o + 1]!; cx++) cellList[fill[cz * cells + cx]!++] = i
      }
    }
    const cosA = new Float32Array(count)
    const sinA = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      cosA[i] = Math.cos(angle[i]!)
      sinA[i] = Math.sin(angle[i]!)
    }
    yield
    this.roofTop = (x: number, z: number) => {
      if (x < -half || z < -half || x >= half || z >= half) return -Infinity
      const cell = cellOf(z) * cells + cellOf(x)
      let top = -Infinity
      for (let k = cellStart[cell]!; k < cellStart[cell + 1]!; k++) {
        const i = cellList[k]!
        const dx = x - centres[i * 2]!
        const dz = z - centres[i * 2 + 1]!
        // Into the footprint's own axes; the angle runs from +x toward +z.
        const u = dx * cosA[i]! + dz * sinA[i]!
        const v = -dx * sinA[i]! + dz * cosA[i]!
        if (Math.abs(u) > size[i * 2]! / 2 + MAX_OVERHANG + ROOF_MARGIN) continue
        if (Math.abs(v) > size[i * 2 + 1]! / 2 + MAX_OVERHANG + ROOF_MARGIN) continue
        if (tops[i]! > top) top = tops[i]!
      }
      return top
    }
    this.roofSurface = (x: number, z: number) => {
      if (x < -half || z < -half || x >= half || z >= half) return -Infinity
      const cell = cellOf(z) * cells + cellOf(x)
      let top = -Infinity
      for (let k = cellStart[cell]!; k < cellStart[cell + 1]!; k++) {
        const i = cellList[k]!
        if (landmarkOf[i]! >= 0) {
          const dx = x - centres[i * 2]!
          const dz = z - centres[i * 2 + 1]!
          const u = dx * cosA[i]! + dz * sinA[i]!
          const v = -dx * sinA[i]! + dz * cosA[i]!
          if (Math.abs(u) <= size[i * 2]! / 2 && Math.abs(v) <= size[i * 2 + 1]! / 2) top = Math.max(top, tops[i]!)
          continue
        }
        top = Math.max(top, roofSurfaceOf(roofs, i, x, z))
        const t = extras.tower[i]!
        if (t >= 0) top = Math.max(top, roofSurfaceOf(roofs, t, x, z))
        for (let n = 0; n < extras.chimneyCount[i]!; n++) top = Math.max(top, boxTopOf(chimneySet, extras.chimney[i]! + n, x, z))
      }
      return top
    }
    this.houseSolids = (x: number, z: number, reach: number, out: BoxSink) => {
      if (x < -half - reach || z < -half - reach || x >= half + reach || z >= half + reach) return
      const cx0 = cellOf(x - reach)
      const cx1 = cellOf(x + reach)
      const cz0 = cellOf(z - reach)
      const cz1 = cellOf(z + reach)
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const cell = cz * cells + cx
          for (let k = cellStart[cell]!; k < cellStart[cell + 1]!; k++) {
            const i = cellList[k]!
            const bx = centres[i * 2]!
            const bz = centres[i * 2 + 1]!
            const hw = size[i * 2]! * 0.5
            const hd = size[i * 2 + 1]! * 0.5
            const r = hw + hd + reach
            if (Math.abs(bx - x) > r || Math.abs(bz - z) > r) continue
            const topY = tops[i]!
            const baseY = this.field.sampleHeight(bx, bz) - 1.0
            const h = Math.max(3.5, topY - baseY)
            out.box(SOLID_WALL, 100000 + i, bx, baseY, bz, cosA[i]!, sinA[i]!, hw, hd, h)
          }
        }
      }
    }
  }
}

/** (x, z) in the frame of instance `k` of `set`: along its model's x, then across, metres. */
function localOf(set: InstanceArrays, k: number, x: number, z: number, out: { u: number; v: number }): void {
  const a = set.place[k * 4 + 3]!
  const c = Math.cos(a)
  const s = Math.sin(a)
  const dx = x - set.place[k * 4]!
  const dz = z - set.place[k * 4 + 2]!
  out.u = dx * c + dz * s
  out.v = -dx * s + dz * c
}

const local = { u: 0, v: 0 }

/**
 * World Y of roof instance `k` at (x, z), as drawn: two slopes up to a ridge
 * along the roof's length, which a hip (0 gable, 1 pyramid) pulls in from
 * both ends, sloping the ends too (`roofPrism` under the roof material), and
 * the near model's ridge cap (`drawRoof`); -Infinity outside the outline.
 */
export function roofSurfaceOf(roofs: InstanceArrays, k: number, x: number, z: number): number {
  const length = roofs.size[k * 4]!
  const rise = roofs.size[k * 4 + 1]!
  const width = roofs.size[k * 4 + 2]!
  if (!(length > 0 && width > 0)) return -Infinity
  localOf(roofs, k, x, z, local)
  const u = Math.abs(local.u)
  const v = Math.abs(local.v)
  const halfLength = length / 2
  const halfWidth = width / 2
  const hip = roofs.extra.aRoof!.data[k * 4 + 2]!
  const base = roofs.place[k * 4 + 1]!
  const ridge = halfLength * (1 - hip)
  let top = -Infinity
  if (ridge > RIDGE_CAP.minRidge && v <= RIDGE_CAP.half && u <= ridge + (hip > 0.01 ? 0 : RIDGE_CAP.past)) {
    top = base + rise + RIDGE_CAP.above - ((RIDGE_CAP.above + RIDGE_CAP.below) * v) / RIDGE_CAP.half
  }
  if (u > halfLength || v > halfWidth) return top
  const across = 1 - v / halfWidth
  const along = hip > 0 ? (halfLength - u) / (halfLength * hip) : 1
  return Math.max(top, base + rise * Math.min(across, along))
}

/** World Y of the top of box instance `k` (a chimney) at (x, z), or -Infinity outside its square. */
function boxTopOf(set: InstanceArrays, k: number, x: number, z: number): number {
  const side = set.size[k * 4]!
  if (!(side > 0)) return -Infinity
  localOf(set, k, x, z, local)
  if (Math.abs(local.u) > side / 2 || Math.abs(local.v) > side / 2) return -Infinity
  return set.place[k * 4 + 1]! + set.size[k * 4 + 1]!
}

/** Metres from a station's node within which its tallest building carries its benches. */
const STATION_REACH = 40

/** Per station, the tallest building part within 40 m of its node: the one its benches stand at. */
export function stationSpots(layout: BuildingLayout, stations: readonly { name: string; world: number[] }[]): { name: string; building: number; x: number; z: number }[] {
  const { centres } = layout.parts
  const out: { name: string; building: number; x: number; z: number }[] = []
  for (const station of stations) {
    const sx = station.world[0]!
    const sz = station.world[2]!
    let best = -1
    for (let i = 0; i < layout.count; i++) {
      const dx = centres[i * 2]! - sx
      const dz = centres[i * 2 + 1]! - sz
      if (dx * dx + dz * dz > STATION_REACH * STATION_REACH) continue
      if (best < 0 || layout.tops[i]! > layout.tops[best]!) best = i
    }
    if (best >= 0) out.push({ name: station.name, building: best, x: sx, z: sz })
  }
  return out
}
