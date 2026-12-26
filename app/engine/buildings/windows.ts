/**
 * Where the wall material draws its windows, from the same per-instance
 * numbers (`aBuild`, `aFacade`), so lit windows and window boxes land on
 * drawn windows and follow the walls when a heightmap tile re-grounds them.
 * Walls are unit boxes standing on their base, placed by `aPlace` and
 * `aSize` (`materials/nodes/lib/placed.ts`).
 */
import { bayHash, JITTER, mix, SKIP, WALL, windowColumns } from './styles'

const LIT_HOUSES = 0.55
const MAX_PER_HOUSE = 3
const TRIES = 6
const LIT_STYLES: readonly number[] = [WALL.plain, WALL.engadin, WALL.southPlaster, WALL.southStone]

/** The wall instances: `aPlace` (x, base y, z, angle) and `aSize` (width, height, depth, 0), 4 floats each. */
export interface WallFrames {
  place: Float32Array
  size: Float32Array
}

/** Wall `i`'s size, its x and z axes on the ground, and the middle of its base. A part drawn by a landmark has size 0. */
export function frame(walls: WallFrames, i: number) {
  const o = i * 4
  const a = walls.place[o + 3]!
  const c = Math.cos(a)
  const s = Math.sin(a)
  return { w: walls.size[o]!, h: walls.size[o + 1]!, d: walls.size[o + 2]!, xx: c, xz: s, zx: -s, zz: c, x: walls.place[o]!, y: walls.place[o + 1]!, z: walls.place[o + 2]! }
}

/** Null when the wall shader draws no window there. Columns past the wall's count wrap around. */
export function windowSpot(
  walls: WallFrames,
  build: Float32Array,
  facade: Float32Array,
  i: number,
  face: number,
  col: number,
  row: number,
): { along: number; up: number } | null {
  const bay = windowBay(walls, build, facade, i, face, col, row)
  return bay && !bay.closed ? { along: bay.along, up: bay.up } : null
}

/**
 * The window bay at a face, column and row, or null where the wall has none.
 * `closed` marks shutters drawn shut on a plastered house and boards over a
 * stone house's window. `up` is the middle of the glass above the base.
 */
export function windowBay(
  walls: WallFrames,
  build: Float32Array,
  facade: Float32Array,
  i: number,
  face: number,
  col: number,
  row: number,
): { along: number; up: number; closed: boolean } | null {
  const m = frame(walls, i)
  const b = i * 4
  const style = build[b]! % 16
  const doorFace = Math.floor(build[b]! / 16 + 0.01)
  const seed = build[b + 1]!
  const plinth = build[b + 2]!
  const [spacing, ww, wh, fh] = [facade[b]!, facade[b + 1]!, facade[b + 2]!, facade[b + 3]!]
  const length = face < 2 ? m.w : m.d
  const cols = windowColumns(length, spacing)
  const c = col % cols
  const sp = length / cols
  const head = fh * 0.3
  const sill = m.h - (row * fh + head + wh)
  if (sill <= plinth + 0.7 || row * fh + head + wh > m.h) return null
  if (face === doorFace && c === Math.floor(seed * cols) && sill < plinth + 2.7) return null
  let along = (c + 0.5) * sp
  if (style === WALL.engadin) {
    // The -x end of a long Engadin house is its timber barn.
    if (seed > 0.45 && m.w > 13 && face !== 2) {
      const x = face === 0 ? along / m.w - 0.5 : face === 1 ? 0.5 - along / m.w : -0.5
      if (x < -0.15) return null
    }
    const bay = bayHash(c, row, seed)
    if (bay < SKIP) return null
    along += (bay - 0.5) * JITTER * Math.max(sp - ww - 0.8, 0)
  }
  const closed = (style === WALL.southPlaster && bayHash(c + 7, row, seed) < 0.22) || (style === WALL.southStone && bayHash(c + 3, row, seed) < 0.3)
  return { along, up: m.h - (row * fh + head + wh / 2), closed }
}

export function faceAxes(m: ReturnType<typeof frame>, face: number) {
  if (face === 0) return { ax: m.xx, az: m.xz, nx: m.zx, nz: m.zz, out: m.d / 2, length: m.w }
  if (face === 1) return { ax: -m.xx, az: -m.xz, nx: -m.zx, nz: -m.zz, out: m.d / 2, length: m.w }
  if (face === 2) return { ax: -m.zx, az: -m.zz, nx: m.xx, nz: m.xz, out: m.w / 2, length: m.d }
  return { ax: m.zx, az: m.zz, nx: -m.xx, nz: -m.xz, out: m.w / 2, length: m.d }
}

/** The windows lit at night: per window the wall part, and its face, column and row (`windowSpot`). */
export interface LitWindowPlan {
  owner: Int32Array
  place: Int16Array
}

/** About half the houses light one to three windows. `parts` walls are building parts; towers after them stay dark. */
export function planLitWindows(walls: WallFrames, build: Float32Array, facade: Float32Array, hashes: Int32Array, parts: number): LitWindowPlan {
  const owner: number[] = []
  const place: number[] = []
  for (let i = 0; i < parts; i++) {
    const h = hashes[i]! >>> 0
    const style = build[i * 4]! % 16
    if (!LIT_STYLES.includes(style) || mix(h, 1 + i) > LIT_HOUSES) continue
    const lit = 1 + Math.floor(mix(h, 2 + i) * MAX_PER_HOUSE)
    for (let k = 0; k < lit; k++) {
      for (let t = 0; t < TRIES; t++) {
        const salt = 10 + k * TRIES + t
        const face = Math.floor(mix(h, salt * 3) * 4)
        const col = Math.floor(mix(h, salt * 3 + 1) * 64)
        const row = Math.floor(mix(h, salt * 3 + 2) * 8)
        if (windowSpot(walls, build, facade, i, face, col, row) === null) continue
        owner.push(i)
        place.push(face, col, row)
        break
      }
    }
  }
  return { owner: Int32Array.from(owner), place: Int16Array.from(place) }
}

/** So the quad never fights the wall for depth, in metres. */
const LIFT = 0.04

/**
 * Lays each lit window's quad on its window, as `aPlace` and `aSize` of a
 * unit quad facing its +z. A window a re-ground moved under the floor gets size 0.
 */
export function placeLitWindows(walls: WallFrames, build: Float32Array, facade: Float32Array, plan: LitWindowPlan, place: Float32Array, size: Float32Array): void {
  for (let k = 0; k < plan.owner.length; k++) {
    const i = plan.owner[k]!
    const face = plan.place[k * 3]!
    const spot = windowSpot(walls, build, facade, i, face, plan.place[k * 3 + 1]!, plan.place[k * 3 + 2]!)
    const m = frame(walls, i)
    if (spot === null) {
      place.set([m.x, m.y, m.z, 0], k * 4)
      size.fill(0, k * 4, k * 4 + 4)
      continue
    }
    const { ax, az, nx, nz, out, length } = faceAxes(m, face)
    const run = spot.along - length / 2
    place.set([m.x + nx * (out + LIFT) + ax * run, m.y + spot.up, m.z + nz * (out + LIFT) + az * run, Math.atan2(az, ax)], k * 4)
    size.set([facade[i * 4 + 1]!, facade[i * 4 + 2]!, 1, 0], k * 4)
  }
}
