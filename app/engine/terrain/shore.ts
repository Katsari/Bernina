/**
 * The 20 m DEM does not follow the OSM shorelines, so every lake is stamped
 * into the heights: a bowl inside and a low bank outside, on one planar ramp
 * so the drawn waterline follows the polygon instead of the grid. Rivers get
 * a sloped channel and raised banks (`channelHeight`). The corridor is applied after, so the
 * railway wins; `applyShoreAfter` then repairs the lake edges.
 */
import { ATLAS_METRES, type DepthAtlas } from '../water/depth-atlas'
import { ACROSS, LIFT, type RiverRibbon } from '../water/rivers'
import { WATERWAY, channelHeight, waterwayLift } from '../water/river-width'
import type { Corridor } from './corridor'
import { TILES, type Heightfield } from './heightfield'
import { lakeBedHeight, SHORE_OFFSET, SHORE_SLOPE } from './lake-bed'

export { SHORE_OFFSET, SHORE_SLOPE }
const RAMP_REACH = 20
/** Height of the bank over the surface, in metres, where the ramp ends, out to `BANK_WIDTH`. */
export const BANK_HEIGHT = SHORE_SLOPE * (RAMP_REACH - SHORE_OFFSET)
export const BANK_WIDTH = 30
/** Past the bank the least height falls at this slope, so a dam face is reached smoothly. */
const BANK_FALL = 0.5
const FALL_FROM = BANK_WIDTH + 20
const REACH = 70
/** Steepest ground at the water, or a cliff pixel would pull the terrain up through the lake. It lifts past `CUT_FROM` metres, so a cliff keeps its height. */
const CUT_SLOPE = 0.6
const CUT_START = 6
const CUT_FROM = 15

/**
 * Checks after stamping: a 20 m quad interpolates corners whose shore
 * distances are not planar where the shore curves, so stamping corners alone
 * cannot hold the waterline. Metres into and out of the lake, and the margin
 * under or over the surface.
 */
export const CHECK_IN = 8
export const CHECK_OUT = 8
const CHECK_UNDER = 0.6
const CHECK_OVER = 0.3
const CHECK_STEP = 4
const CHECK_DEEP = 40
/** Rounds of pushing. Each can flip a quad's diagonal and move a neighbour's point. */
const CHECK_ROUNDS = 6

/** River water over its channel floor, in metres, as `rivers.ts` lays the ribbon over the ground. */
function riverLift(sections: Sections, s: number): number {
  return waterwayLift(sections.half[s]!, LIFT)
}
const RIVER_BANK_WIDTH = 50
const RIVER_EASE = 15
/** The channel floor near a bridge stays this far under the water's cap, past the ribbon's own lift, in metres. */
const CAP_CLEAR = 0.3
/** Lake water the river channel is cut to at its mouth, in metres under the lake surface. */
const MOUTH_DEPTH = 0.3
/** Edge pixels keep the DEM, because the far ring beyond is built from the DEM alone. */
export const EDGE_KEEP = 6
const COVER_STEP = 2
/**
 * Most a river bank is raised over the DEM, in metres. Where OSM draws a
 * river on the side of its gorge, the DEM falls away tens of metres beside
 * the ribbon, and a bank at the water's height would be a dam.
 */
const RIVER_MAX_RAISE = 2

export interface LakeStamps {
  indices: Int32Array
  lo: Float32Array
  hi: Float32Array
}

export interface RiverStamps {
  indices: Int32Array
  section: Int32Array
  /** Metres out from the drawn bank, negative under the water. */
  past: Float32Array
  /** 1 for a corner of a quad the ribbon covers. */
  inChannel: Uint8Array
}

export interface Sections {
  points: Float32Array
  /** How far the section has turned into lake water, 0 to 1, and that lake's surface, NaN where none. */
  mouth: Float32Array
  lakeY: Float32Array
  /** Channel floor of each section in world Y, from the heights the last stamping read; NaN before. */
  floor: Float32Array
  bank: Float32Array
  /** Half-width and depth at the centre line, in metres. */
  half: Float32Array
  depth: Float32Array
  /** The highest the water may stand near a bridge, world Y, or NaN (`RiverRibbon.cap`). */
  cap: Float32Array
}

/** Points of one tile where the drawn ground must stay under (`sign` -1) or over (1) `limit`. */
export interface ShoreChecks {
  x: Float32Array
  z: Float32Array
  limit: Float32Array
  sign: Int8Array
}

export interface Shore {
  lakes: LakeStamps[]
  checks: ShoreChecks[]
  rivers: RiverStamps[]
  sections: Sections
  fixed: Set<number>
  /** Corners of the quads a river ribbon covers, held at its channel floor. The checks never move them. */
  channel: Set<number>
}

/**
 * Least and most height of the ground at `d` metres from a lake's shore (positive on the water), relative to its surface.
 * @param bed The lake's own depth at that point, in metres (`DepthAtlas.bedDepth`).
 */
export function lakeLimits(d: number, bed: number): { lo: number; hi: number } {
  const ramp = -SHORE_SLOPE * (d + SHORE_OFFSET)
  if (d > 0) {
    const depth = lakeBedHeight(d, bed)
    return { lo: depth, hi: depth }
  }
  const e = -d
  let lo = Math.min(ramp, BANK_HEIGHT)
  if (e > FALL_FROM) lo = BANK_HEIGHT - BANK_FALL * (e - FALL_FROM)
  const over = Math.max(0, e - CUT_FROM)
  const hi = Math.max(ramp, ramp + (CUT_SLOPE - SHORE_SLOPE) * Math.max(0, e - CUT_START)) + over * over * 0.5
  return { lo, hi: Math.max(hi, lo) }
}

type CheckList = { x: number[]; z: number[]; limit: number[]; sign: number[] }

export function planShore(field: Heightfield, atlas: DepthAtlas, ribbons: RiverRibbon[], corridor: Corridor): Shore {
  const size = field.size
  const grid = size / TILES.size
  const nearEdge = (i: number, j: number) => i < EDGE_KEEP || j < EDGE_KEEP || i >= size - EDGE_KEEP || j >= size - EDGE_KEEP
  const tileOf = (index: number) => {
    const i = index % size
    return Math.floor((index - i) / size / TILES.size) * grid + Math.floor(i / TILES.size)
  }

  const best = new Map<number, { d: number; lo: number; hi: number }>()
  for (let k = 0; k < atlas.rects.length; k++) {
    const r = atlas.rects[k]!
    const i0 = Math.max(0, Math.ceil(field.pixelX(r.x0)))
    const i1 = Math.min(size - 1, Math.floor(field.pixelX(r.x0 + (r.w - 1) * ATLAS_METRES)))
    const j0 = Math.max(0, Math.ceil(field.pixelZ(r.z0)))
    const j1 = Math.min(size - 1, Math.floor(field.pixelZ(r.z0 + (r.h - 1) * ATLAS_METRES)))
    for (let j = j0; j <= j1; j++) {
      const z = field.worldZ(j)
      for (let i = i0; i <= i1; i++) {
        const x = field.worldX(i)
        const d = atlas.shoreIn(k, x, z)
        if (d <= -REACH || nearEdge(i, j)) continue
        const { lo, hi } = lakeLimits(d, d > 0 ? atlas.bedDepth(k, x, z, d) : 0)
        const index = j * size + i
        const prev = best.get(index)
        const entry = { d, lo: r.surface + lo, hi: r.surface + hi }
        if (!prev) {
          best.set(index, entry)
        } else if (d > 0 || prev.d > 0) {
          if (d > prev.d) best.set(index, entry)
        } else {
          // Outside two lakes: the higher bank and the lower cut, and the
          // bank wins if they cross, so neither lake's shore is under water.
          prev.lo = Math.max(prev.lo, entry.lo)
          prev.hi = Math.max(Math.min(prev.hi, entry.hi), prev.lo)
          prev.d = Math.max(prev.d, d)
        }
      }
    }
  }
  const lakeLists = Array.from({ length: grid * grid }, () => ({ indices: [] as number[], lo: [] as number[], hi: [] as number[] }))
  for (const [index, e] of best) {
    const list = lakeLists[tileOf(index)]!
    list.indices.push(index)
    list.lo.push(e.lo)
    list.hi.push(e.hi)
  }

  const stamped = ribbons.filter((r) => r.kind === WATERWAY.river)
  let count = 0
  for (const ribbon of stamped) count += ribbon.widths.length
  const points = new Float32Array(count * 6)
  const mouth = new Float32Array(count)
  const lakeY = new Float32Array(count)
  const bank = new Float32Array(count)
  const depth = new Float32Array(count)
  const cap = new Float32Array(count)
  const half = new Float32Array(count)
  const joined = new Uint8Array(count)
  let s = 0
  for (const ribbon of stamped) {
    const n = ribbon.widths.length
    for (let q = 0; q < n; q++, s++) {
      points[s * 6] = ribbon.centres[q * 2]!
      points[s * 6 + 1] = ribbon.centres[q * 2 + 1]!
      for (let c = 0; c < 4; c++) points[s * 6 + 2 + c] = ribbon.ground[q * 4 + c]!
      mouth[s] = ribbon.mouth[q]!
      lakeY[s] = ribbon.lakeY[q]!
      bank[s] = ribbon.bank[q]!
      depth[s] = ribbon.depth[q]!
      cap[s] = ribbon.cap[q]!
      half[s] = ribbon.widths[q]! / 2
      joined[s] = ribbon.next[q]!
    }
  }
  // A terrain corner takes the floor of a section up to a quad away along
  // the river, so each section's cap is the lowest within two sections.
  const ownCap = cap.slice()
  for (s = 0; s < count; s++) {
    for (let t = s - 1, k = 0; k < 2 && t >= 0 && joined[t]; t--, k++) cap[s] = Math.min(cap[s]!, ownCap[t]!)
    for (let t = s, k = 0; k < 2 && t + 1 < count && joined[t]; t++, k++) cap[s] = Math.min(cap[s]!, ownCap[t + 1]!)
  }
  const ribbonPoint = (s: number, t: number, u: number, out: { x: number; z: number }) => {
    const b = joined[s] ? s + 1 : s
    const lerp = (o: number) => points[s * 6 + o]! + (points[b * 6 + o]! - points[s * 6 + o]!) * t
    const cx = lerp(0)
    const cz = lerp(1)
    out.x = cx + (lerp(2) - cx) * -u
    out.z = cz + (lerp(3) - cz) * -u
  }
  const channel = new Map<number, number>()
  const at = { x: 0, z: 0 }
  for (s = 0; s < count; s++) {
    const b = joined[s] ? s + 1 : s
    const along = Math.max(1, Math.ceil(Math.hypot(points[b * 6]! - points[s * 6]!, points[b * 6 + 1]! - points[s * 6 + 1]!) / COVER_STEP))
    const across = Math.max(1, Math.ceil((2 * half[s]!) / COVER_STEP))
    for (let a = 0; a <= along; a++) {
      for (let c = 0; c <= across; c++) {
        ribbonPoint(s, a / along, (c / across) * 2 - 1, at)
        const i = Math.floor(field.pixelX(at.x))
        const j = Math.floor(field.pixelZ(at.z))
        for (const [di, dj] of CORNERS) {
          const ci = i + di
          const cj = j + dj
          if (nearEdge(ci, cj)) continue
          const index = cj * size + ci
          if ((best.get(index)?.d ?? -1) > 0) continue
          if (!channel.has(index)) channel.set(index, a * 2 > along ? b : s)
        }
      }
    }
  }
  const near = new Map<number, { s: number; past: number }>()
  const reach = RIVER_BANK_WIDTH + RIVER_EASE
  for (s = 0; s < count; s++) {
    const ax = points[s * 6]!
    const az = points[s * 6 + 1]!
    const b = joined[s] ? s + 1 : s
    const bx = points[b * 6]!
    const bz = points[b * 6 + 1]!
    const ex = bx - ax
    const ez = bz - az
    const len2 = ex * ex + ez * ez
    const r = Math.max(half[s]!, half[b]!) + reach
    const pi0 = Math.max(0, Math.floor(field.pixelX(Math.min(ax, bx) - r)))
    const pi1 = Math.min(size - 1, Math.ceil(field.pixelX(Math.max(ax, bx) + r)))
    const pj0 = Math.max(0, Math.floor(field.pixelZ(Math.min(az, bz) - r)))
    const pj1 = Math.min(size - 1, Math.ceil(field.pixelZ(Math.max(az, bz) + r)))
    for (let j = pj0; j <= pj1; j++) {
      const pz = field.worldZ(j)
      for (let i = pi0; i <= pi1; i++) {
        const index = j * size + i
        if (nearEdge(i, j) || (best.get(index)?.d ?? -1) > 0) continue
        const px = field.worldX(i)
        let t = len2 > 0 ? ((px - ax) * ex + (pz - az) * ez) / len2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const h = half[s]! + (half[b]! - half[s]!) * t
        const past = Math.hypot(px - ax - ex * t, pz - az - ez * t) - h
        if (past > reach) continue
        const prev = near.get(index)
        if (!prev || past < prev.past) near.set(index, { s: t > 0.5 ? b : s, past })
      }
    }
  }
  const riverLists = Array.from({ length: grid * grid }, () => ({ indices: [] as number[], section: [] as number[], past: [] as number[], inChannel: [] as number[] }))
  for (const [index, sec] of channel) {
    const e = near.get(index)
    const list = riverLists[tileOf(index)]!
    list.indices.push(index)
    list.section.push(e ? e.s : sec)
    list.past.push(e ? e.past : -half[sec]!)
    list.inChannel.push(1)
  }
  for (const [index, e] of near) {
    if (channel.has(index)) continue
    const list = riverLists[tileOf(index)]!
    list.indices.push(index)
    list.section.push(e.s)
    list.past.push(Math.max(e.past, 0))
    list.inChannel.push(0)
  }

  const fixed = corridorFixedPixels(corridor)
  for (const ribbon of stamped) {
    for (let q = 0; q < ribbon.widths.length; q++) {
      let bits = 0
      ACROSS.forEach((u, a) => {
        const f = (u + 1) / 2
        const g = ribbon.ground
        const x = g[q * 4]! + (g[q * 4 + 2]! - g[q * 4]!) * f
        const z = g[q * 4 + 1]! + (g[q * 4 + 3]! - g[q * 4 + 1]!) * f
        const i = Math.floor(field.pixelX(x))
        const j = Math.floor(field.pixelZ(z))
        for (const [di, dj] of CORNERS) if (fixed.has((j + dj) * size + i + di)) bits |= 1 << a
      })
      ribbon.onRailway[q] = bits
    }
  }
  const checkLists: CheckList[] = Array.from({ length: grid * grid }, () => ({ x: [], z: [], limit: [], sign: [] }))
  const touched = new Set<number>()
  const addCheck = (x: number, z: number, limit: number, sign: number) => {
    const i = Math.floor(field.pixelX(x))
    const j = Math.floor(field.pixelZ(z))
    if (nearEdge(i, j) || nearEdge(i + 1, j + 1)) return
    touched.clear()
    for (const [di, dj] of CORNERS) {
      const index = (j + dj) * size + i + di
      // The railway wins: its bed, cover and bridge clearance are never
      // pushed. A lake check on a river channel is a mouth, where the river wins.
      if (fixed.has(index) || channel.has(index)) return
      touched.add(tileOf(index))
    }
    for (const tile of touched) {
      const list = checkLists[tile]!
      list.x.push(x)
      list.z.push(z)
      list.limit.push(limit)
      list.sign.push(sign)
    }
  }
  for (let k = 0; k < atlas.rects.length; k++) {
    const r = atlas.rects[k]!
    const x1 = r.x0 + (r.w - 1) * ATLAS_METRES
    const z1 = r.z0 + (r.h - 1) * ATLAS_METRES
    for (let z = Math.ceil(r.z0 / CHECK_STEP) * CHECK_STEP; z <= z1; z += CHECK_STEP) {
      for (let x = Math.ceil(r.x0 / CHECK_STEP) * CHECK_STEP; x <= x1; x += CHECK_STEP) {
        const d = atlas.shoreIn(k, x, z)
        if (d >= CHECK_IN && d <= CHECK_DEEP) addCheck(x, z, r.surface - CHECK_UNDER, -1)
        else if (d <= -CHECK_OUT && d >= -BANK_WIDTH && atlas.shoreSmooth(x, z).d <= 0) addCheck(x, z, r.surface + CHECK_OVER, 1)
      }
    }
  }
  return {
    lakes: lakeLists.map((l) => ({ indices: Int32Array.from(l.indices), lo: Float32Array.from(l.lo), hi: Float32Array.from(l.hi) })),
    checks: checkLists.map((l) => ({
      x: Float32Array.from(l.x),
      z: Float32Array.from(l.z),
      limit: Float32Array.from(l.limit),
      sign: Int8Array.from(l.sign),
    })),
    rivers: riverLists.map((l) => ({ indices: Int32Array.from(l.indices), section: Int32Array.from(l.section), past: Float32Array.from(l.past), inChannel: Uint8Array.from(l.inChannel) })),
    sections: { points, mouth, lakeY, bank, half, depth, cap, floor: new Float32Array(count).fill(NaN) },
    fixed,
    channel: new Set(channel.keys()),
  }
}

const CORNERS = [[0, 0], [1, 0], [0, 1], [1, 1]] as const

function corridorFixedPixels(corridor: Corridor): Set<number> {
  const fixed = new Set<number>()
  for (const tile of corridor.tiles) {
    for (let n = 0; n < tile.indices.length; n++) {
      // Mode 2 is the easing back to the DEM; every other mode is the bed,
      // tunnel cover or bridge clearance.
      if (tile.modes[n] !== 2) fixed.add(tile.indices[n]!)
    }
  }
  return fixed
}

function riverFloor(field: Heightfield, sections: Sections, s: number): number {
  const p = sections.points
  const cap = sections.cap[s]!
  const lift = riverLift(sections, s)
  const low = Math.min(
    Number.isNaN(cap) ? Infinity : cap - lift - CAP_CLEAR,
    field.sampleHeight(p[s * 6]!, p[s * 6 + 1]!),
    field.sampleHeight(p[s * 6 + 2]!, p[s * 6 + 3]!),
    field.sampleHeight(p[s * 6 + 4]!, p[s * 6 + 5]!),
  )
  const lake = sections.lakeY[s]!
  if (Number.isNaN(lake)) return low
  const k = sections.mouth[s]!
  return Math.min(low, low + (lake - MOUTH_DEPTH - lift - low) * k)
}

/** Call before `applyCorridorTile`, and `applyShoreAfter` after it. */
export function applyShoreTile(field: Heightfield, shore: Shore, tile: number): void {
  const heights = field.heights
  const lakes = shore.lakes[tile]
  if (lakes) {
    for (let n = 0; n < lakes.indices.length; n++) {
      const index = lakes.indices[n]!
      let h = heights[index]!
      if (h < lakes.lo[n]!) h = lakes.lo[n]!
      if (h > lakes.hi[n]!) h = lakes.hi[n]!
      heights[index] = h
    }
  }
  const rivers = shore.rivers[tile]
  if (rivers && rivers.indices.length > 0) {
    // Floors first, from the heights before any river stamp in this tile.
    const floors = shore.sections.floor
    const seen = new Set<number>()
    for (let n = 0; n < rivers.section.length; n++) {
      const s = rivers.section[n]!
      if (seen.has(s)) continue
      seen.add(s)
      floors[s] = riverFloor(field, shore.sections, s)
    }
    const { half, depth, bank } = shore.sections
    for (let n = 0; n < rivers.indices.length; n++) {
      const index = rivers.indices[n]!
      const section = rivers.section[n]!
      const past = rivers.past[n]!
      const floor = floors[section]!
      const shaped = floor + riverLift(shore.sections, section) + channelHeight(past, half[section]!, depth[section]!, bank[section]!)
      let h = heights[index]!
      if (rivers.inChannel[n]) {
        // Every point of the ribbon lies in a quad of channel corners, so none
        // of them may stand over the floor, or a river narrower than a quad
        // would be covered; inside the water they are cut to the bed.
        h = Math.min(h, floor, shaped)
      } else {
        const top = Math.min(shaped, h + RIVER_MAX_RAISE)
        const lo = past <= RIVER_BANK_WIDTH ? top : top + (Math.min(h, top) - top) * Math.min(1, (past - RIVER_BANK_WIDTH) / RIVER_EASE)
        if (h < lo) h = lo
      }
      heights[index] = h
    }
  }
  refreshTile(field, tile)
}

/** Undoes what the corridor's easing raised in a lake, so a railway along a shore stands on an embankment instead of pulling ground up through the water. */
export function applyShoreAfter(field: Heightfield, shore: Shore, tile: number): void {
  const heights = field.heights
  // The railway's easing back to the DEM can lift a river's channel beside
  // the line, and the water on it would then hang metres over the far bank.
  const rivers = shore.rivers[tile]
  if (rivers) {
    const { floor, half, depth, bank } = shore.sections
    for (let n = 0; n < rivers.indices.length; n++) {
      const index = rivers.indices[n]!
      const s = rivers.section[n]!
      if (!rivers.inChannel[n] || shore.fixed.has(index) || Number.isNaN(floor[s]!)) continue
      const top = Math.min(floor[s]!, floor[s]! + riverLift(shore.sections, s) + channelHeight(rivers.past[n]!, half[s]!, depth[s]!, bank[s]!))
      if (heights[index]! > top) heights[index] = top
    }
  }
  const lakes = shore.lakes[tile]
  if (!lakes) {
    refreshTile(field, tile)
    return
  }
  for (let n = 0; n < lakes.indices.length; n++) {
    const index = lakes.indices[n]!
    if (shore.fixed.has(index)) continue
    if (heights[index]! > lakes.hi[n]!) heights[index] = lakes.hi[n]!
  }
  refreshTile(field, tile)
  enforceChecks(field, shore, tile)
}

/** Moves the triangle's free corners by their weights: the least change that brings each check point to its limit. */
function enforceChecks(field: Heightfield, shore: Shore, tile: number): void {
  const checks = shore.checks[tile]!
  if (checks.x.length === 0) return
  const size = field.size
  const heights = field.heights
  const corners = [0, 0, 0]
  const weights = [0, 0, 0]
  const tr = Math.floor(tile / TILES.grid)
  const tc = tile % TILES.grid
  for (let round = 0; round < CHECK_ROUNDS; round++) {
    let moved = false
    for (let n = 0; n < checks.x.length; n++) {
      const x = checks.x[n]!
      const z = checks.z[n]!
      const limit = checks.limit[n]!
      const sign = checks.sign[n]!
      const miss = (field.sampleHeight(x, z) - limit) * sign
      if (miss >= 0) continue
      const px = field.pixelX(x)
      const pz = field.pixelZ(z)
      const i = Math.floor(px)
      const j = Math.floor(pz)
      const o = j * size + i
      const m = field.diagonals[o]!
      const left = o + m
      const right = left + 1 - m - m
      const fx = m === 1 ? 1 - (px - i) : px - i
      const fz = pz - j
      if (fx + fz <= 1) {
        corners[0] = left; weights[0] = 1 - fx - fz
        corners[1] = right; weights[1] = fx
        corners[2] = left + size; weights[2] = fz
      } else {
        corners[0] = right + size; weights[0] = fx + fz - 1
        corners[1] = left + size; weights[1] = 1 - fx
        corners[2] = right; weights[2] = 1 - fz
      }
      let norm = 0
      for (let c = 0; c < 3; c++) {
        if (shore.channel.has(corners[c]!)) weights[c] = 0
        norm += weights[c]! * weights[c]!
      }
      if (norm < 1e-6) continue
      for (let c = 0; c < 3; c++) heights[corners[c]!] = heights[corners[c]!]! - (miss * sign * weights[c]!) / norm
      field.refreshDiagonals(i, j, i + 1, j + 1)
      moved = true
    }
    if (!moved) break
  }
  field.refreshDiagonals(tc * TILES.size - 1, tr * TILES.size - 1, (tc + 1) * TILES.size, (tr + 1) * TILES.size)
}

function refreshTile(field: Heightfield, tile: number): void {
  const tr = Math.floor(tile / TILES.grid)
  const tc = tile % TILES.grid
  field.refreshDiagonals(tc * TILES.size, tr * TILES.size, (tc + 1) * TILES.size - 1, (tr + 1) * TILES.size - 1)
}
