/**
 * Signs of life round the houses, planned once from the data: window boxes,
 * wood stacks, flag poles, washing lines, benches at stations and
 * viewpoints, fences along the farm tracks, and in the villages street
 * lamps, fountains, hiking signposts, and garden and retaining walls along
 * the streets. Each prop is one of the models in `prop-models.ts`, kept as a
 * recipe, not a matrix, so it can be set on the ground again when real
 * heights replace the estimate.
 */
import { palette } from '../palette'
import type { Heightfield } from '../terrain/heightfield'
import type { StreetCover, Stretch } from './streets'
import { SURFACE } from './streets'
import { KIND, mix, regionAt, WALL, windowColumns, type BuildingStyle } from './styles'
import { PROP, propSize } from './prop-models'
import { faceAxes, frame, windowSpot, type WallFrames } from './windows'

export const PROP_DISTANCE = 600

export { PROP } from './prop-models'

export const MODE_UPRIGHT = 0
export const MODE_SPAN = 1
export const MODE_WINDOW = 2
/** Floats per recipe in `LifePlan.boxes`. */
export const R = 12

/** Share of plastered houses with window boxes, and the most boxes on one house. */
const FLOWER_HOUSES = 0.5
const FLOWER_MAX = 10
const WOOD_SHARE = 0.14
/** Share of village houses with a flag pole, and of those the share flying the Swiss flag. */
const FLAG_SHARE = 0.025
const SWISS_SHARE = 0.6
const WASHING_SHARE = 0.06
/** Fence runs beside the farm tracks: share of track length fenced, and the post spacing, in metres. */
const FENCE_SHARE = 0.45
const POST_SPACING = 2.5
/** Viewpoint benches: least drop in front, in metres at `VIEW_REACH`, and least distance between two. */
const VIEW_DROP = 30
const VIEW_REACH = 150
const VIEW_SPACING = 350
const FENCE_TOP = 2250 - 400
/** Village street furniture: lamp spacing along a street, metres, and the houses within `VILLAGE_REACH` that make a street a village street. */
const LAMP_SPACING = 32
const LAMP_HOUSES = 6
const VILLAGE_REACH = 40
/** Fountains stand where at least this many houses are within `VILLAGE_REACH`, at least `FOUNTAIN_SPACING` apart. */
const FOUNTAIN_HOUSES = 12
const FOUNTAIN_SPACING = 220
/** Share of Engadin fountains of granite; the rest are larch troughs. South of the pass they are all granite. */
const ENGADIN_STONE_FOUNTAINS = 0.35
const SIGN_SPACING = 250
/** Walls along village streets: sample step, ground rise behind the edge that calls for a retaining wall, and share of level house fronts with a garden wall. */
const WALL_STEP = 3
const RETAIN_RISE = 0.7
const GARDEN_SHARE = 0.45
/** Grid cell for counting houses, metres. */
const DENSITY_CELL = 20

export interface LifeInput {
  field: Heightfield
  centres: Float32Array
  size: Float32Array
  angle: Float32Array
  hashes: Int32Array
  flags: Uint8Array
  styles: BuildingStyle[]
  walls: WallFrames
  build: Float32Array
  facade: Float32Array
  /** Free ground beside each part's four walls (+x, -x, +z, -z), in metres. */
  clearance: Float32Array
  count: number
  stretches: Stretch[]
  cover: StreetCover
  stations: { building: number; x: number; z: number }[]
  forest: ((x: number, z: number) => number) | null
  water?: (x: number, z: number, margin: number) => boolean
}

export interface LifePlan {
  /** Recipes, `R` floats each: mode, then the mode's numbers. */
  boxes: Float32Array
  kinds: Float32Array
  colors: Uint32Array
  /** Flags: x, z, pole angle, height of the pole top over the ground, Swiss (1) or Graubunden (0). */
  flags: Float32Array
  counts: Record<'flowerBoxes' | 'woodStacks' | 'flags' | 'washingLines' | 'benches' | 'fencePosts' | 'lamps' | 'fountains' | 'signposts' | 'wallSegments', number>
}

class PartGrid {
  private readonly cells = new Map<number, number[]>()
  private readonly cell = 32
  constructor(private readonly input: LifeInput) {
    for (let i = 0; i < input.count; i++) {
      const r = Math.hypot(input.size[i * 2]!, input.size[i * 2 + 1]!) / 2
      const x = input.centres[i * 2]!
      const z = input.centres[i * 2 + 1]!
      for (let cz = Math.floor((z - r) / this.cell); cz <= Math.floor((z + r) / this.cell); cz++) {
        for (let cx = Math.floor((x - r) / this.cell); cx <= Math.floor((x + r) / this.cell); cx++) {
          const k = cx * 100003 + cz
          const list = this.cells.get(k)
          if (list) list.push(i)
          else this.cells.set(k, [i])
        }
      }
    }
  }

  hit(x: number, z: number, margin: number): boolean {
    const list = this.cells.get(Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell))
    if (!list) return false
    const { centres, size, angle } = this.input
    for (const i of list) {
      const dx = x - centres[i * 2]!
      const dz = z - centres[i * 2 + 1]!
      const c = Math.cos(angle[i]!)
      const s = Math.sin(angle[i]!)
      if (Math.abs(dx * c + dz * s) < size[i * 2]! / 2 + margin && Math.abs(-dx * s + dz * c) < size[i * 2 + 1]! / 2 + margin) return true
    }
    return false
  }
}

/** Deterministic: the same data gives the same town. */
export function planLife(input: LifeInput): LifePlan {
  const steps = planLifeSteps(input)
  for (let next = steps.next(); ; next = steps.next()) if (next.done) return next.value
}

/** Parts or stretches per slice of `planLifeSteps`: each slice stays within a few milliseconds. */
const SLICE = 400

/** `planLife` in slices: it yields between them. */
export function* planLifeSteps(input: LifeInput): Generator<void, LifePlan> {
  const boxes: number[] = []
  const kinds: number[] = []
  const colors: number[] = []
  const flagList: number[] = []
  const counts = { flowerBoxes: 0, woodStacks: 0, flags: 0, washingLines: 0, benches: 0, fencePosts: 0, lamps: 0, fountains: 0, signposts: 0, wallSegments: 0 }
  const grid = new PartGrid(input)
  const { field, cover } = input
  const { water } = input
  const free = (x: number, z: number, margin: number) => !grid.hit(x, z, margin) && !cover.covers(x, z) && !water?.(x, z, margin + 0.3)

  const upright = (x: number, z: number, w: number, d: number, a: number, lift: number, h: number, kind: number, color: number, seed: number, footprint = 0) => {
    boxes.push(MODE_UPRIGHT, x, z, w, d, a, lift, h, footprint, 0, 0, 0)
    kinds.push(kind, seed)
    colors.push(color)
  }
  const span = (x0: number, z0: number, x1: number, z1: number, lift: number, kind: number, color: number, seed: number) => {
    boxes.push(MODE_SPAN, x0, z0, x1, z1, lift, 0, 0, 0, 0, 0, 0)
    kinds.push(kind, seed)
    colors.push(color)
  }

  const bench = (x: number, z: number, fx: number, fz: number, seed: number): boolean => {
    const a = Math.atan2(fz, fx) + Math.PI / 2
    const sx = -fz
    const sz = fx
    if (![-0.8, 0, 0.8].every((u) => free(x + sx * u, z + sz * u, 0.1) && free(x + sx * u - fx * 0.2, z + sz * u - fz * 0.2, 0.1))) return false
    upright(x - fx * 0.05, z - fz * 0.05, 1.7, 0.6, a, 0, 0.9, PROP.bench, palette.larchTimber, seed)
    counts.benches++
    return true
  }

  for (let i = 0; i < input.count; i++) {
    if (i % SLICE === SLICE - 1) yield
    const style = input.styles[i]!
    const h = input.hashes[i]! >>> 0
    const kind = input.flags[i]! & 7
    const m = frame(input.walls, i)
    // A part under a landmark has no walls of its own.
    if (m.w === 0) continue
    const house = style.wall === WALL.engadin || style.wall === WALL.southPlaster || style.wall === WALL.plain || style.wall === WALL.southStone
    const rural = style.wall === WALL.barn || style.wall === WALL.hut || house

    if (house && kind === KIND.house && style.wall !== WALL.southStone && mix(h, 60) < FLOWER_HOUSES) {
      const storeys = Math.floor(style.wallHeight / style.floorHeight)
      const box = mix(h, 170) < 0.5 ? palette.larchTimber : palette.shutterGreen
      let placed = 0
      for (const face of [0, 1]) {
        if (input.clearance[i * 4 + (face === 0 ? 2 : 3)]! < 1) continue
        for (let up = 0; up < (mix(h, 61) < 0.25 ? 2 : 1); up++) {
          const row = storeys - 2 - up
          if (row < 0) continue
          const cols = windowColumns(m.w, input.facade[i * 4]!)
          for (let col = 0; col < cols && placed < FLOWER_MAX; col++) {
            if (windowSpot(input.walls, input.build, input.facade, i, face, col, row) === null) continue
            boxes.push(MODE_WINDOW, i, face, col, row, 0, 0, 0, 0, 0, 0, 0)
            kinds.push(PROP.windowBox, mix(h, 150 + placed))
            colors.push(box)
            placed++
            counts.flowerBoxes++
          }
        }
      }
    }

    if (rural && mix(h, 62) < WOOD_SHARE && m.w > 5) {
      const face = mix(h, 63) < 0.5 ? 0 : 1
      const clear = input.clearance[i * 4 + (face === 0 ? 2 : 3)]!
      const { ax, az, nx, nz, out, length } = faceAxes(m, face)
      const len = Math.min(length * 0.6, 1.5 + mix(h, 64) * 2.5)
      const depth = 0.5
      const run = (mix(h, 65) - 0.5) * (length - len) * 0.8
      const x = m.x + nx * (out + depth / 2 + 0.05) + ax * run
      const z = m.z + nz * (out + depth / 2 + 0.05) + az * run
      // The stack leans on its own wall, so its wall-side corners are tested a little way out; right at the wall the test would hang on rounding.
      const corners = [-0.5, 0, 0.5].every((u) => [-0.3, 0.5].every((v) => free(x + ax * len * u + nx * depth * v, z + az * len * u + nz * depth * v, 0.05)))
      if (clear > depth + 0.6 && corners) {
        upright(x, z, len, depth, Math.atan2(az, ax), 0, 1.1 + mix(h, 66) * 0.6, PROP.woodStack, palette.logEnd, mix(h, 67), 1)
        counts.woodStacks++
      }
    }

    if (house && mix(h, 68) < FLAG_SHARE) {
      const face = mix(h, 69) < 0.5 ? 2 : 3
      const { ax, az, nx, nz, out } = faceAxes(m, face)
      const x = m.x + nx * (out + 2.2) + ax * (m.d * 0.3)
      const z = m.z + nz * (out + 2.2) + az * (m.d * 0.3)
      if (free(x, z, 0.8)) {
        const top = m.h + 1.5
        upright(x, z, 0.1, 0.1, 0, -0.2, top + 0.2, PROP.flagPole, palette.wallWhite, 0)
        flagList.push(x, z, Math.atan2(nz, nx), top, mix(h, 70) < SWISS_SHARE ? 1 : 0)
        counts.flags++
      }
    }

    if (house && kind === KIND.house && mix(h, 71) < WASHING_SHARE && m.w > 6) {
      const face = mix(h, 72) < 0.5 ? 0 : 1
      const clear = input.clearance[i * 4 + (face === 0 ? 2 : 3)]!
      const { ax, az, nx, nz, out } = faceAxes(m, face)
      const off = out + 1.8
      const len = 3.5
      const x0 = m.x + nx * off - ax * len / 2
      const z0 = m.z + nz * off - az * len / 2
      const x1 = x0 + ax * len
      const z1 = z0 + az * len
      const room = [0, 0.25, 0.5, 0.75, 1].every((t) => free(x0 + ax * len * t, z0 + az * len * t, 0.6))
      if (clear >= 2.4 && room) {
        const a = Math.atan2(az, ax)
        upright(x0, z0, 0.07, 0.07, a, -0.2, 2.1, PROP.washingPost, palette.larchTimberDark, 0)
        upright(x1, z1, 0.07, 0.07, a, -0.2, 2.1, PROP.washingPost, palette.larchTimberDark, 0)
        span(x0, z0, x1, z1, 1.85, PROP.washingLine, palette.wallPaleGrey, 0)
        const pieces = 3 + Math.floor(mix(h, 73) * 3)
        const cloth = [palette.wallWhite, palette.laundryBlue, palette.laundryPink, palette.plasterYellow, palette.wallWhite]
        for (let k = 0; k < pieces; k++) {
          const t = (k + 0.7) / (pieces + 0.4)
          const w = 0.45 + mix(h, 74 + k) * 0.35
          const hh = 0.5 + mix(h, 80 + k) * 0.35
          upright(x0 + ax * len * t, z0 + az * len * t, w, 0.02, a, 1.85 - hh, hh, PROP.cloth, cloth[Math.floor(mix(h, 86 + k) * cloth.length)]!, 0)
        }
        counts.washingLines++
      }
    }
  }

  for (const st of input.stations) {
    const i = st.building
    if (i < 0) continue
    const m = frame(input.walls, i)
    if (m.w === 0) continue
    let best = 0
    let bestDot = -Infinity
    for (let face = 0; face < 4; face++) {
      const f = faceAxes(m, face)
      const dot = f.nx * (st.x - m.x) + f.nz * (st.z - m.z)
      if (dot > bestDot) [best, bestDot] = [face, dot]
    }
    const { ax, az, nx, nz, out, length } = faceAxes(m, best)
    for (const along of [-0.25, 0.25]) {
      const x = m.x + nx * (out + 0.45) + ax * length * along
      const z = m.z + nz * (out + 0.45) + az * length * along
      bench(x, z, nx, nz, mix(i, 90))
    }
  }

  let lastBench: [number, number][] = []
  for (let si = 0; si < input.stretches.length; si++) {
    if (si % SLICE === SLICE - 1) yield
    const s = input.stretches[si]!
    const n = s.half.length
    const onFoot = s.surface === SURFACE.footpath || s.surface === SURFACE.dirt
    if (!onFoot) continue
    for (let k = 4; k + 4 < n; k += 6) {
      const x = s.centre[k * 2]!
      const z = s.centre[k * 2 + 1]!
      if (lastBench.some(([bx, bz]) => Math.hypot(bx - x, bz - z) < VIEW_SPACING)) continue
      const dx = s.centre[k * 2 + 2]! - s.centre[k * 2 - 2]!
      const dz = s.centre[k * 2 + 3]! - s.centre[k * 2 - 1]!
      const l = Math.hypot(dx, dz) || 1
      const px = -dz / l
      const pz = dx / l
      const y = field.sampleHeight(x, z)
      for (const side of [1, -1]) {
        const drop = y - field.sampleHeight(x + px * side * VIEW_REACH, z + pz * side * VIEW_REACH)
        if (drop < VIEW_DROP) continue
        const off = s.half[k]! + 0.9
        const bx = x + px * side * off
        const bz = z + pz * side * off
        if (!free(bx, bz, 1) || (input.forest && input.forest(bx, bz) > 0.3)) continue
        if (!bench(bx, bz, px * side, pz * side, mix(si, 91))) continue
        lastBench.push([bx, bz])
        break
      }
    }
    if (s.surface !== SURFACE.dirt) continue
    if (lastBench.length > 64) lastBench = lastBench.slice(-32)

    const length = s.along[n - 1]!
    const side = mix(si, 200) < 0.5 ? 1 : -1
    let d = 0
    let run = 0
    let fencing = mix(si, 201) < FENCE_SHARE
    let px = NaN
    let pz = NaN
    let seg = 0
    while (d < length) {
      while (seg + 1 < n - 1 && s.along[seg + 1]! < d) seg++
      const t = (d - s.along[seg]!) / Math.max(s.along[seg + 1]! - s.along[seg]!, 1e-6)
      const cx = s.centre[seg * 2]! + (s.centre[seg * 2 + 2]! - s.centre[seg * 2]!) * t
      const cz = s.centre[seg * 2 + 1]! + (s.centre[seg * 2 + 3]! - s.centre[seg * 2 + 1]!) * t
      const dx = s.centre[seg * 2 + 2]! - s.centre[seg * 2]!
      const dz = s.centre[seg * 2 + 3]! - s.centre[seg * 2 + 1]!
      const l = Math.hypot(dx, dz) || 1
      const off = s.half[seg]! + 0.7
      const x = cx + (dz / l) * off * side
      const z = cz - (dx / l) * off * side
      const y = field.sampleHeight(x, z)
      const ok =
        fencing &&
        y < FENCE_TOP &&
        free(x, z, 1.5) &&
        !(input.forest && input.forest(x, z) > 0.2) &&
        Math.abs(y - field.sampleHeight(cx, cz)) < 1.2
      if (ok) {
        upright(x, z, 0.1, 0.1, Math.atan2(dz, dx), -0.2, 1.3, PROP.fencePost, palette.larchTimberDark, 0)
        counts.fencePosts++
        if (!Number.isNaN(px) && free((px + x) / 2, (pz + z) / 2, 0.5)) span(px, pz, x, z, 0, PROP.fenceRail, palette.larchTimber, 0)
        px = x
        pz = z
      } else {
        px = NaN
      }
      d += POST_SPACING
      run += POST_SPACING
      if (run > 40 + mix(si, 202 + Math.floor(d)) * 120) {
        run = 0
        fencing = mix(si, 300 + Math.floor(d)) < FENCE_SHARE
        px = NaN
      }
    }
  }

  // Village streets: lamps, fountains, walls along the edges, and signposts where footpaths leave the village.
  const houses = new Map<number, number>()
  for (let i = 0; i < input.count; i++) {
    const kind = input.flags[i]! & 7
    if (kind !== KIND.house && kind !== KIND.large && kind !== KIND.station) continue
    const key = Math.floor(input.centres[i * 2]! / DENSITY_CELL) * 100003 + Math.floor(input.centres[i * 2 + 1]! / DENSITY_CELL)
    houses.set(key, (houses.get(key) ?? 0) + 1)
  }
  // The count depends only on the cell, and lamps and fountains ask the same cells many times.
  const nearCounts = new Map<number, number>()
  const housesNear = (x: number, z: number) => {
    const c = Math.ceil(VILLAGE_REACH / DENSITY_CELL)
    const cx = Math.floor(x / DENSITY_CELL)
    const cz = Math.floor(z / DENSITY_CELL)
    const key = cx * 100003 + cz
    const known = nearCounts.get(key)
    if (known !== undefined) return known
    let n = 0
    for (let dz = -c; dz <= c; dz++) for (let dx = -c; dx <= c; dx++) n += houses.get((cx + dx) * 100003 + cz + dz) ?? 0
    nearCounts.set(key, n)
    return n
  }
  const fountains: [number, number][] = []
  const signs: [number, number][] = []
  const forested = (x: number, z: number) => input.forest !== null && input.forest(x, z) > 0.3
  for (let si = 0; si < input.stretches.length; si++) {
    if (si % SLICE === SLICE - 1) yield
    const s = input.stretches[si]!
    const n = s.half.length
    if (n < 2) continue
    const length = s.along[n - 1]!
    const at = (d: number) => {
      let seg = 0
      while (seg + 1 < n - 1 && s.along[seg + 1]! < d) seg++
      const t = Math.min(1, Math.max(0, (d - s.along[seg]!) / Math.max(s.along[seg + 1]! - s.along[seg]!, 1e-6)))
      const ax = s.centre[seg * 2]!
      const az = s.centre[seg * 2 + 1]!
      const dx = s.centre[seg * 2 + 2]! - ax
      const dz = s.centre[seg * 2 + 3]! - az
      const l = Math.hypot(dx, dz) || 1
      const half = s.half[seg]! + (s.half[seg + 1]! - s.half[seg]!) * t
      return { x: ax + dx * t, z: az + dz * t, ux: dx / l, uz: dz / l, edge: half * 1.15 + 1.1 }
    }
    if (s.surface === SURFACE.footpath || s.surface === SURFACE.dirt) {
      for (const d of [Math.min(2, length / 2), Math.max(length - 2, length / 2)]) {
        const p = at(d)
        const near = housesNear(p.x, p.z)
        if (near < 2 || near > 25 || signs.some(([x, z]) => Math.hypot(x - p.x, z - p.z) < SIGN_SPACING)) continue
        const side = mix(si, 400) < 0.5 ? 1 : -1
        const x = p.x - p.uz * p.edge * side
        const z = p.z + p.ux * p.edge * side
        if (!free(x, z, 0.5) || forested(x, z)) continue
        upright(x, z, 1.5, 1.5, Math.atan2(p.uz, p.ux) + mix(si, 401) * 0.6, 0, 2.6, PROP.signpost, palette.wallWhite, 0)
        signs.push([x, z])
        counts.signposts++
      }
      continue
    }
    if (s.surface !== SURFACE.asphalt && s.surface !== SURFACE.cobbles) continue
    const side0 = mix(si, 402) < 0.5 ? 1 : -1
    let lamp = 0
    for (let d = mix(si, 403) * LAMP_SPACING; d < length; d += LAMP_SPACING) {
      const p = at(d)
      const near = housesNear(p.x, p.z)
      if (near < LAMP_HOUSES) continue
      const side = lamp++ % 2 === 0 ? side0 : -side0
      const x = p.x - p.uz * p.edge * side
      const z = p.z + p.ux * p.edge * side
      if (!free(x, z, 0.35)) continue
      upright(x, z, 0.5, 0.5, Math.atan2(p.uz, p.ux), 0, 4.25, PROP.lamp, palette.wallWhite, 0)
      counts.lamps++
    }
    for (let d = 10; d < length - 10; d += 20) {
      const p = at(d)
      if (housesNear(p.x, p.z) < FOUNTAIN_HOUSES || fountains.some(([x, z]) => Math.hypot(x - p.x, z - p.z) < FOUNTAIN_SPACING)) continue
      const stone = regionAt(p.x, p.z) !== 'engadin' || mix(si, 404 + d) < ENGADIN_STONE_FOUNTAINS
      const depth = stone ? 2.9 : 0.85
      for (const side of [1, -1]) {
        const off = p.edge + depth / 2 + 0.4
        const x = p.x - p.uz * off * side
        const z = p.z + p.ux * off * side
        const fits = [-0.5, 0, 0.5].every((u) => [-0.5, 0.5].every((v) => free(x + p.ux * u * 3.3 - p.uz * v * depth, z + p.uz * u * 3.3 + p.ux * v * depth, 0.4)))
        if (!fits || Math.abs(field.sampleHeight(x, z) - field.sampleHeight(p.x, p.z)) > 0.8) continue
        upright(x, z, stone ? 2.9 : 3.3, depth, Math.atan2(p.uz, p.ux) + (side < 0 ? Math.PI : 0), 0, stone ? 2.2 : 1.7, stone ? PROP.fountainStone : PROP.fountainWood, palette.wallWhite, mix(si, 405), 1)
        fountains.push([x, z])
        counts.fountains++
        break
      }
    }
    for (const side of [1, -1]) {
      let px = NaN
      let pz = NaN
      let last = -1
      const garden = mix(si, 410 + side) < GARDEN_SHARE
      for (let d = 1; d < length - 1; d += WALL_STEP) {
        const p = at(d)
        const x = p.x - p.uz * (p.edge + 0.2) * side
        const z = p.z + p.ux * (p.edge + 0.2) * side
        const road = field.sampleHeight(p.x, p.z)
        const rise = field.sampleHeight(p.x - p.uz * (p.edge + 2) * side, p.z + p.ux * (p.edge + 2) * side) - road
        const village = housesNear(p.x, p.z) >= 4
        const house = grid.hit(p.x - p.uz * (p.edge + 6) * side, p.z + p.ux * (p.edge + 6) * side, 4)
        const kind = !village ? -1 : rise > RETAIN_RISE ? PROP.retainingWall : garden && house && Math.abs(rise) < RETAIN_RISE ? PROP.gardenWall : -1
        if (kind < 0 || !free(x, z, 0.3) || Math.abs(field.sampleHeight(x, z) - road) > 0.6) {
          px = NaN
          last = -1
          continue
        }
        if (!Number.isNaN(px) && last === kind && free((px + x) / 2, (pz + z) / 2, 0.3)) {
          span(px, pz, x, z, kind === PROP.retainingWall ? Math.min(0.2, rise - 1.5) : 0, kind, palette.rubble, 0)
          counts.wallSegments++
        }
        px = x
        pz = z
        last = kind
      }
    }
  }

  return {
    boxes: Float32Array.from(boxes),
    kinds: Float32Array.from(kinds),
    colors: Uint32Array.from(colors),
    flags: Float32Array.from(flagList),
    counts,
  }
}


/**
 * Sets prop `k` of `plan` on the current ground, as `aPlace` and `aSize` of
 * its model (`prop-models.ts`): the size a recipe asks for divided by the
 * size the model is built at. A prop on a footprint stands on its lowest
 * corner, its sunk base hiding the slope. A span runs between its two
 * points, leaning with the ground. A window box whose window a re-ground
 * moved away gets size 0. `slot` is the instance number written, `k` by default.
 */
export function placeProp(plan: LifePlan, k: number, input: Pick<LifeInput, 'field' | 'walls' | 'build' | 'facade'>, place: Float32Array, size: Float32Array, slot = k): void {
  const b = plan.boxes
  const o = k * R
  const field = input.field
  const mode = b[o]!
  const [mw, mh, md] = propSize(plan.kinds[k * 2]!)
  if (mode === MODE_UPRIGHT) {
    const [x, z, w, d, a, lift, h, footprint] = [b[o + 1]!, b[o + 2]!, b[o + 3]!, b[o + 4]!, b[o + 5]!, b[o + 6]!, b[o + 7]!, b[o + 8]!]
    const c = Math.cos(a)
    const s = Math.sin(a)
    let low = field.sampleHeight(x, z)
    if (footprint) {
      for (const [u, v] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const) low = Math.min(low, field.sampleHeight(x + c * u * w - s * v * d, z + s * u * w + c * v * d))
    }
    place.set([x, low + lift, z, a], slot * 4)
    size.set([w / mw, h / mh, d / md, 0], slot * 4)
  } else if (mode === MODE_SPAN) {
    const [x0, z0, x1, z1, lift] = [b[o + 1]!, b[o + 2]!, b[o + 3]!, b[o + 4]!, b[o + 5]!]
    const y0 = field.sampleHeight(x0, z0) + lift
    const y1 = field.sampleHeight(x1, z1) + lift
    const l = Math.hypot(x1 - x0, z1 - z0) || 1
    place.set([(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, Math.atan2(z1 - z0, x1 - x0)], slot * 4)
    size.set([l / mw, 1, 1, (y1 - y0) / l], slot * 4)
  } else {
    const [i, face, col, row] = [b[o + 1]!, b[o + 2]!, b[o + 3]!, b[o + 4]!]
    const spot = windowSpot(input.walls, input.build, input.facade, i, face, col, row)
    const f = frame(input.walls, i)
    if (spot === null) {
      place.set([f.x, f.y, f.z, 0], slot * 4)
      size.fill(0, slot * 4, slot * 4 + 4)
      return
    }
    const { ax, az, nx, nz, out, length } = faceAxes(f, face)
    const ww = input.facade[i * 4 + 1]! + 0.4
    const wh = input.facade[i * 4 + 2]!
    const depth = 0.36
    const run = spot.along - length / 2
    place.set([f.x + nx * (out + depth / 2) + ax * run, f.y + spot.up - wh / 2 - 0.24, f.z + nz * (out + depth / 2) + az * run, Math.atan2(az, ax)], slot * 4)
    size.set([ww / mw, 1, 1, 0], slot * 4)
  }
}

/** Sets flag `k` on its pole, as `aPlace` and `aSize` of a cloth hanging from x 0 to 1 and y 0 to -1. */
export function placeFlag(plan: LifePlan, k: number, field: Heightfield, place: Float32Array, size: Float32Array): void {
  const f = plan.flags
  const [x, z, a, top, swiss] = [f[k * 5]!, f[k * 5 + 1]!, f[k * 5 + 2]!, f[k * 5 + 3]!, f[k * 5 + 4]!]
  place.set([x, field.sampleHeight(x, z) + top - 0.15, z, a], k * 4)
  size.set([swiss ? 1.4 : 1.6, swiss ? 1.4 : 1.05, 1, 0], k * 4)
}
