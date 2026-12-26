// The last rounds only lower, so no ground shows through a deck where two hairpin legs
// share a quad; the upper leg stands on the retaining wall its skirt draws. The
// railway bed near the line never moves.
import { CORRIDOR_MODE, type Corridor } from '../terrain/corridor'
import { splitsOnMain, TILES, triangleAt, type Heightfield } from '../terrain/heightfield'
import type { Shore } from '../terrain/shore'
import type { TrackLine } from '../track/line'
import { ROAD_FLAG, type RoadNetwork, type RoadPiece } from './network'

export const ROAD_BED = 0.06
/** Distance past the verge over which the ground eases back to the DEM, in metres; longer in a village, which levels its core. */
const EASE = 28
const VILLAGE_EASE = 45
/**
 * A bed corner's cut or fill fades out into the ground around it by this
 * many metres per metre, and reaches no further than `GRADE_REACH` metres.
 */
const CUT_FADE = 0.5
const FILL_FADE = 0.3
const GRADE_REACH = 70
/** Clearance under a road bridge's deck surface, in metres: the 1.4 m girder and 1.2 m of air. */
const UNDER_BRIDGE = 2.6
const ABUTMENT = 10
/** Fit passes, coordinate descent sweeps per pass, and how firmly a corner keeps its bed height. */
const FIT_PASSES = 2
const FIT_SWEEPS = 12
const HOLD = 0.5
const FIT_BAND = 1
const LOWER_ROUNDS = 8
/** Ground this far above a deck point's bed is left: the deck lies `ROAD_BED` over the bed. */
const ABOVE_SLACK = 0.1
const DIP = 2
const FREE_SHARE = 0.15

/**
 * Tunnel cover within this distance of the line, in metres, never moves for
 * a road; further out it may be lowered for a road beside the hill.
 */
const RAIL_KEEP = 12

/** Infinity past 60 m. */
function lineDistance(line: TrackLine): (x: number, z: number) => number {
  const cell = 60
  const grid = new Map<number, number[]>()
  const key = (cx: number, cz: number) => cx * 100003 + cz
  const pts = line.points
  const count = line.chainages.length
  for (let k = 0; k + 1 < count; k++) {
    const cx = Math.floor(pts[k * 3]! / cell)
    const cz = Math.floor(pts[k * 3 + 2]! / cell)
    const list = grid.get(key(cx, cz))
    if (list) list.push(k)
    else grid.set(key(cx, cz), [k])
  }
  return (x, z) => {
    let best = Infinity
    const cx = Math.floor(x / cell)
    const cz = Math.floor(z / cell)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const k of grid.get(key(cx + dx, cz + dz)) ?? []) {
          const ax = pts[k * 3]!
          const az = pts[k * 3 + 2]!
          const sx = pts[k * 3 + 3]! - ax
          const sz = pts[k * 3 + 5]! - az
          const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / (sx * sx + sz * sz || 1)))
          best = Math.min(best, Math.hypot(x - ax - t * sx, z - az - t * sz))
        }
      }
    }
    return best
  }
}

/** `RoadCorridor.protect` values: never moved, and only ever lowered. */
const FIXED = 1
const LOWER_ONLY = 2

const STAMP_BED = 1
const STAMP_EASE = 2

export interface RoadCorridorTile {
  indices: Int32Array
  targets: Float32Array
  weights: Float32Array
  modes: Uint8Array
  /** Deck points: x, z, target ground height and sign (0 both ways, -1 stay under). */
  checkX: Float32Array
  checkZ: Float32Array
  checkY: Float32Array
  checkSign: Int8Array
  grade: Int32Array
}

export interface RoadCorridor {
  tiles: RoadCorridorTile[]
  /** Per pixel: `FIXED` for the railway bed near the line; `LOWER_ONLY` for its outer corners, lake water, river channels and the quads the railway clears for its cars; else 0. */
  protect: Uint8Array
  deck: Set<number>
  shaped: { indices: Int32Array }[]
  cut: Map<number, [number, number]>
  railCut: Map<number, [number, number]>
  firm: Set<number>
}

function stamped(piece: RoadPiece, i: number): boolean {
  return (piece.flags[i]! & (ROAD_FLAG.bridge | ROAD_FLAG.tunnel | ROAD_FLAG.passage)) === 0
}

/** Needs only the grid geometry of `field`, not the heights. */
export function planRoadCorridor(field: Heightfield, network: RoadNetwork, rail: Corridor, shore: Shore, line: TrackLine): RoadCorridor {
  const size = field.size
  const m = field.metresPerPixel
  const grid = size / TILES.size

  const protect = new Uint8Array(size * size)
  const distance = lineDistance(line)
  const firm = new Set<number>()
  for (const tile of rail.tiles) for (const index of tile.indices) firm.add(index)
  for (const tile of rail.tiles) {
    for (let n = 0; n < tile.indices.length; n++) {
      const mode = tile.modes[n]!
      if (mode === CORRIDOR_MODE.ease) continue
      const index = tile.indices[n]!
      const i = index % size
      // Tunnel cover far out from the line may give way to a road beside the
      // hill; `liftOverFixed` decides for the bed.
      const far = mode === CORRIDOR_MODE.cover && distance(field.worldX(i), field.worldZ((index - i) / size)) > RAIL_KEEP
      if (mode !== CORRIDOR_MODE.under && !far) protect[index] = FIXED
      else if (protect[index] !== FIXED) protect[index] = LOWER_ONLY
    }
    for (let n = 0; n < tile.checkX.length; n++) {
      const i = Math.floor(field.pixelX(tile.checkX[n]!))
      const j = Math.floor(field.pixelZ(tile.checkZ[n]!))
      if (i < 0 || j < 0 || i >= size - 1 || j >= size - 1) continue
      const q = j * size + i
      for (const c of [q, q + 1, q + size, q + size + 1]) if (!protect[c]) protect[c] = LOWER_ONLY
    }
  }
  for (const lake of shore.lakes) {
    if (!lake) continue
    for (let n = 0; n < lake.indices.length; n++) {
      if (lake.lo[n] === lake.hi[n] && !protect[lake.indices[n]!]) protect[lake.indices[n]!] = LOWER_ONLY
    }
  }
  for (const index of shore.channel) if (!protect[index]) protect[index] = LOWER_ONLY
  liftOverFixed(field, network, rail, shore, protect, firm)

  const bed = new Map<number, [number, number]>()
  const quadOf = (x: number, z: number): number => {
    const i = Math.floor(field.pixelX(x))
    const j = Math.floor(field.pixelZ(z))
    if (i < 0 || j < 0 || i >= size - 1 || j >= size - 1) return -1
    return j * size + i
  }
  const nearest = new Map<number, [number, number, number, number]>()

  for (const piece of network.pieces) {
    for (let i = 0; i < piece.n; i++) {
      if (piece.flags[i]! & (ROAD_FLAG.tunnel | ROAD_FLAG.passage)) continue
      const x = piece.x[i]!
      const z = piece.z[i]!
      // Ground nearest a bridge is left to the bridge's own lowering.
      const y = stamped(piece, i) ? piece.y[i]! - ROAD_BED : NaN
      const edge = piece.half[i]! + piece.shoulder[i]!
      const ease = piece.flags[i]! & ROAD_FLAG.village ? VILLAGE_EASE : EASE
      const reach = Math.ceil((edge + ease) / m) + 1
      const pi = Math.round(field.pixelX(x))
      const pj = Math.round(field.pixelZ(z))
      for (let j = pj - reach; j <= pj + reach; j++) {
        if (j < 0 || j >= size) continue
        const dz = field.worldZ(j) - z
        for (let k = pi - reach; k <= pi + reach; k++) {
          if (k < 0 || k >= size) continue
          const dx = field.worldX(k) - x
          const d = Math.sqrt(dx * dx + dz * dz)
          const index = j * size + k
          const had = nearest.get(index)
          if (!had) nearest.set(index, [d, y, edge, ease])
          else if (d < had[0]) {
            had[0] = d
            had[1] = y
            had[2] = edge
            had[3] = ease
          }
        }
      }
      if (!stamped(piece, i) || i + 1 >= piece.n || !stamped(piece, i + 1)) continue
      const along = Math.hypot(piece.x[i + 1]! - x, piece.z[i + 1]! - z)
      const steps = Math.max(1, Math.ceil(along))
      for (let s = 0; s < steps; s++) {
        const f = s / steps
        const cx = x + (piece.x[i + 1]! - x) * f
        const cz = z + (piece.z[i + 1]! - z) * f
        const cy = y + (piece.y[i + 1]! - piece.y[i]!) * f
        const e = edge + (piece.half[i + 1]! + piece.shoulder[i + 1]! - edge) * f + 0.3
        const nx = piece.tz[i]!
        const nz = -piece.tx[i]!
        const across = Math.max(2, Math.ceil((2 * e) / 1.5))
        for (let a = 0; a <= across; a++) {
          const o = -e + (2 * e * a) / across
          const q = quadOf(cx + nx * o, cz + nz * o)
          if (q < 0) continue
          for (const c of [q, q + 1, q + size, q + size + 1]) {
            const d = Math.hypot(field.worldX(c % size) - cx, field.worldZ(Math.floor(c / size)) - cz)
            const had = bed.get(c)
            if (!had) bed.set(c, [d, cy])
            else if (d < had[0]) {
              had[0] = d
              had[1] = cy
            }
          }
        }
      }
    }
  }

  const lists = Array.from({ length: grid * grid }, () => ({
    indices: [] as number[],
    targets: [] as number[],
    weights: [] as number[],
    modes: [] as number[],
    x: [] as number[],
    z: [] as number[],
    y: [] as number[],
    sign: [] as number[],
    shaped: new Set<number>(),
    grade: [] as number[],
  }))
  const tileOf = (index: number): number => {
    const i = index % size
    const j = (index - i) / size
    return Math.floor(j / TILES.size) * grid + Math.floor(i / TILES.size)
  }
  const smooth = (t: number) => t * t * (3 - 2 * t)
  for (const [index, [, y]] of bed) {
    if (protect[index]) continue
    const list = lists[tileOf(index)]!
    list.indices.push(index)
    list.targets.push(y)
    list.weights.push(0)
    list.modes.push(STAMP_BED)
    list.shaped.add(index)
  }
  for (const [index, [d, y, edge, ease]] of nearest) {
    if (protect[index] || bed.has(index) || Number.isNaN(y)) continue
    const past = d - edge
    if (past >= ease) continue
    const list = lists[tileOf(index)]!
    list.indices.push(index)
    list.targets.push(y)
    list.weights.push(smooth(Math.max(0, past) / ease))
    list.modes.push(STAMP_EASE)
  }

  const reach = Math.ceil(GRADE_REACH / m)
  const graded = new Set<number>()
  const railBed = new Set<number>()
  for (const tile of rail.tiles) {
    for (let n = 0; n < tile.indices.length; n++) if (tile.modes[n] === CORRIDOR_MODE.bed) railBed.add(tile.indices[n]!)
  }
  for (const index of [...[...bed.keys()].filter((c) => !protect[c]), ...railBed]) {
    const bi = index % size
    const bj = (index - bi) / size
    for (let j = Math.max(bj - reach, 0); j <= Math.min(bj + reach, size - 1); j++) {
      for (let i = Math.max(bi - reach, 0); i <= Math.min(bi + reach, size - 1); i++) {
        const c = j * size + i
        if (protect[c] || bed.has(c) || railBed.has(c) || graded.has(c)) continue
        graded.add(c)
        lists[tileOf(c)]!.grade.push(c)
      }
    }
  }

  const addCheck = (x: number, z: number, y: number, sign: number) => {
    const q = quadOf(x, z)
    if (q < 0) return
    const seen = new Set<number>()
    for (const c of [q, q + 1, q + size, q + size + 1]) {
      const t = tileOf(c)
      if (!protect[c]) lists[t]!.shaped.add(c)
      if (seen.has(t)) continue
      seen.add(t)
      const list = lists[t]!
      list.x.push(x)
      list.z.push(z)
      list.y.push(y)
      list.sign.push(sign)
    }
  }
  for (const piece of network.pieces) {
    const length = piece.along[piece.n - 1]!
    for (let i = 0; i < piece.n; i++) {
      const f = piece.flags[i]!
      if (f & (ROAD_FLAG.tunnel | ROAD_FLAG.passage)) continue
      const x = piece.x[i]!
      const z = piece.z[i]!
      const nx = piece.tz[i]!
      const nz = -piece.tx[i]!
      const h = piece.half[i]!
      const e = h + piece.shoulder[i]!
      if (f & ROAD_FLAG.bridge) {
        if (bridgeEndDistance(piece, i, length) < ABUTMENT) continue
        for (const o of [-e, 0, e]) addCheck(x + nx * o, z + nz * o, piece.y[i]! - UNDER_BRIDGE, -1)
        continue
      }
      for (const o of [-e, -h * 0.5, 0, h * 0.5, e]) addCheck(x + nx * o, z + nz * o, piece.y[i]! - ROAD_BED, 0)
    }
  }

  const deck = new Set<number>()
  for (const [index] of bed) if (!protect[index]) deck.add(index)
  return {
    protect,
    deck,
    tiles: lists.map((list) => ({
      indices: Int32Array.from(list.indices),
      targets: Float32Array.from(list.targets),
      weights: Float32Array.from(list.weights),
      modes: Uint8Array.from(list.modes),
      checkX: Float32Array.from(list.x),
      checkZ: Float32Array.from(list.z),
      checkY: Float32Array.from(list.y),
      checkSign: Int8Array.from(list.sign),
      grade: Int32Array.from(list.grade),
    })),
    shaped: lists.map((list) => ({ indices: Int32Array.from(list.shaped) })),
    cut: new Map(),
    railCut: rail.cut,
    firm,
  }
}

const LIFT_GRADE = 0.08

// Raises each deck where ground the road may not move (the railway bed, lake water)
// would stand above it, so the road stands on a wall beside the railway instead of
// under its bench.
function liftOverFixed(
  field: Heightfield,
  network: RoadNetwork,
  rail: Corridor,
  shore: Shore,
  protect: Uint8Array,
  firm: Set<number>,
): void {
  const known = new Map<number, number>()
  for (const tile of rail.tiles) {
    for (let n = 0; n < tile.indices.length; n++) {
      if (tile.modes[n] === CORRIDOR_MODE.bed && protect[tile.indices[n]!] === FIXED) known.set(tile.indices[n]!, tile.targets[n]!)
    }
  }
  for (const lake of shore.lakes) {
    if (!lake) continue
    for (let n = 0; n < lake.indices.length; n++) {
      if (lake.lo[n] !== lake.hi[n]) continue
      known.set(lake.indices[n]!, lake.lo[n]!)
    }
  }
  const corners: number[] = []
  for (const piece of network.pieces) {
    const lift = new Float32Array(piece.n)
    let any = false
    for (let i = 0; i < piece.n; i++) {
      if (!stamped(piece, i)) continue
      const bed = piece.y[i]! - ROAD_BED
      forDeckPoints(piece, i, (x, z) => {
        const need = neededLift(field, known, firm, x, z, bed, corners)
        if (need <= 0) return
        lift[i] = Math.max(lift[i]!, need)
        any = true
      })
    }
    if (!any) continue
    for (let i = 1; i < piece.n; i++) lift[i] = Math.max(lift[i]!, lift[i - 1]! - LIFT_GRADE * (piece.along[i]! - piece.along[i - 1]!))
    for (let i = piece.n - 2; i >= 0; i--) lift[i] = Math.max(lift[i]!, lift[i + 1]! - LIFT_GRADE * (piece.along[i + 1]! - piece.along[i]!))
    // Widened then averaged over the same span, which rounds the cone's
    // corners without ever dropping under it.
    const rounded = slidingMean(piece, slidingMax(piece, lift, LIFT_ROUND / 2), LIFT_ROUND / 2)
    for (let i = 0; i < piece.n; i++) piece.y[i] = piece.y[i]! + rounded[i]!
  }
}

function forDeckPoints(piece: RoadPiece, i: number, visit: (x: number, z: number) => void): void {
  const e = piece.half[i]! + piece.shoulder[i]!
  for (const o of [-e, 0, e]) visit(piece.x[i]! + piece.tz[i]! * o, piece.z[i]! - piece.tx[i]! * o)
}

const liftSplits = [
  [[0, 1, 2], [3, 1, 2]],
  [[0, 1, 3], [0, 2, 3]],
] as const
const liftHeights = [0, 0, 0, 0]
const liftFixed = [false, false, false, false]
const liftDips = [false, false, false, false]

/** 0 when nothing is needed. `corners` receives the known corners of that quad. */
function neededLift(field: Heightfield, known: Map<number, number>, firm: Set<number>, x: number, z: number, bed: number, corners: number[]): number {
  corners.length = 0
  const size = field.size
  const px = field.pixelX(x)
  const pz = field.pixelZ(z)
  const ci = Math.floor(px)
  const cj = Math.floor(pz)
  if (ci < 0 || cj < 0 || ci >= size - 1 || cj >= size - 1) return 0
  for (let c = 0; c < 4; c++) {
    const index = (cj + (c >> 1)) * size + ci + (c & 1)
    const v = known.get(index)
    liftFixed[c] = v !== undefined
    liftHeights[c] = v ?? bed
    liftDips[c] = !liftFixed[c] && !firm.has(index)
    if (liftFixed[c]) corners.push(index)
  }
  if (corners.length === 0) return 0
  const fx = px - ci
  const fz = pz - cj
  let need = 0
  // The quad splits along its flatter diagonal once the free corners follow the deck.
  const main = splitsOnMain(ci, cj, liftHeights[0]!, liftHeights[1]!, liftHeights[2]!, liftHeights[3]!)
  {
    for (const tri of liftSplits[main ? 1 : 0]!) {
      const w = triangleWeights(tri, fx, fz)
      if (!w) continue
      let over = 0
      let weight = 0
      let sinks = 0
      for (let k = 0; k < 3; k++) {
        if (liftDips[tri[k]!]) sinks += w[k]!
        if (!liftFixed[tri[k]!]) continue
        over += w[k]! * (liftHeights[tri[k]!]! - bed)
        weight += w[k]!
      }
      const rest = over - DIP * sinks
      if (weight > 0 && rest > ABOVE_SLACK) need = Math.max(need, rest / weight)
    }
  }
  return need
}

const LIFT_ROUND = 80

function slidingMax(piece: RoadPiece, values: Float32Array, reach: number): Float32Array {
  const out = new Float32Array(piece.n)
  let a = 0
  let b = 0
  for (let i = 0; i < piece.n; i++) {
    while (piece.along[i]! - piece.along[a]! > reach) a++
    while (b + 1 < piece.n && piece.along[b + 1]! - piece.along[i]! <= reach) b++
    let m = -Infinity
    for (let k = a; k <= b; k++) m = Math.max(m, values[k]!)
    out[i] = m
  }
  return out
}

function slidingMean(piece: RoadPiece, values: Float32Array, reach: number): Float32Array {
  const out = new Float32Array(piece.n)
  let a = 0
  let b = 0
  for (let i = 0; i < piece.n; i++) {
    while (piece.along[i]! - piece.along[a]! > reach) a++
    while (b + 1 < piece.n && piece.along[b + 1]! - piece.along[i]! <= reach) b++
    let sum = 0
    for (let k = a; k <= b; k++) sum += values[k]!
    out[i] = sum / (b - a + 1)
  }
  return out
}

const TRIANGLE_CORNERS = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
] as const
const triangleScratch = [0, 0, 0]

function triangleWeights(tri: readonly number[], fx: number, fz: number): number[] | null {
  const [ax, az] = TRIANGLE_CORNERS[tri[0]!]!
  const [bx, bz] = TRIANGLE_CORNERS[tri[1]!]!
  const [cx, cz] = TRIANGLE_CORNERS[tri[2]!]!
  const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
  const l0 = ((bz - cz) * (fx - cx) + (cx - bx) * (fz - cz)) / det
  const l1 = ((cz - az) * (fx - cx) + (ax - cx) * (fz - cz)) / det
  const l2 = 1 - l0 - l1
  if (l0 < -1e-6 || l1 < -1e-6 || l2 < -1e-6) return null
  triangleScratch[0] = l0
  triangleScratch[1] = l1
  triangleScratch[2] = l2
  return triangleScratch
}

function bridgeEndDistance(piece: RoadPiece, i: number, length: number): number {
  let a = i
  while (a > 0 && piece.flags[a - 1]! & ROAD_FLAG.bridge) a--
  let b = i
  while (b + 1 < piece.n && piece.flags[b + 1]! & ROAD_FLAG.bridge) b++
  const s = piece.along[i]!
  return Math.min(s - piece.along[a]!, piece.along[b]! - s, length)
}

const corners = [0, 0, 0]
const weights = [0, 0, 0]

/** Without any detail relief; fills `corners` and `weights`. */
function coarseTriangle(field: Heightfield, x: number, z: number): number {
  return triangleAt(field, x, z, corners, weights)
}

/** Call after `applyCorridorTile`. The fit runs twice, since it can turn a quad's diagonal. */
export function applyRoadTile(field: Heightfield, corridor: RoadCorridor, tile: number): void {
  const stamps = corridor.tiles[tile]
  if (!stamps) return
  const heights = field.heights
  const before = new Map<number, number>()
  for (const c of stamps.grade) before.set(c, heights[c]!)
  const bedOf = new Map<number, number>()
  for (let n = 0; n < stamps.indices.length; n++) {
    const index = stamps.indices[n]!
    const target = stamps.targets[n]!
    if (stamps.modes[n] === STAMP_BED) {
      corridor.cut.set(index, [heights[index]!, target])
      heights[index] = target
      bedOf.set(index, target)
    } else heights[index] = target + (heights[index]! - target) * stamps.weights[n]!
  }
  gradeTile(field, corridor, stamps, before)
  const size = field.size
  const tr = Math.floor(tile / TILES.grid)
  const tc = tile % TILES.grid
  const i0 = tc * TILES.size
  const j0 = tr * TILES.size
  const i1 = i0 + TILES.size - 1
  const j1 = j0 + TILES.size - 1
  field.refreshDiagonals(i0, j0, i1, j1)
  const free = (c: number) => {
    const i = c % size
    const j = (c - i) / size
    return i >= i0 && i <= i1 && j >= j0 && j <= j1 && !corridor.protect[c]
  }
  for (let pass = 0; pass < FIT_PASSES; pass++) fitTile(field, stamps, bedOf, free)
  const lowerable = (c: number) => {
    const i = c % size
    const j = (c - i) / size
    return i >= i0 && i <= i1 && j >= j0 && j <= j1 && corridor.protect[c] !== FIXED
  }
  lowerTile(field, corridor, stamps, lowerable)
  field.refreshDiagonals(i0 - 1, j0 - 1, i1 + 1, j1 + 1)
}

function fitTile(field: Heightfield, stamps: RoadCorridorTile, bedOf: Map<number, number>, free: (c: number) => boolean): void {
  const heights = field.heights
  const count = stamps.checkX.length
  const local = new Map<number, number>()
  const cornerOf: number[] = []
  const pointCorners = new Int32Array(count * 3).fill(-1)
  const pointWeights = new Float32Array(count * 3)
  const residual = new Float64Array(count)
  for (let n = 0; n < count; n++) {
    if (stamps.checkSign[n] !== 0) continue
    const h = coarseTriangle(field, stamps.checkX[n]!, stamps.checkZ[n]!)
    residual[n] = h - stamps.checkY[n]!
    for (let c = 0; c < 3; c++) {
      const corner = corners[c]!
      if (!free(corner) || weights[c]! < 1e-4) continue
      let k = local.get(corner)
      if (k === undefined) {
        k = cornerOf.length
        local.set(corner, k)
        cornerOf.push(corner)
      }
      pointCorners[n * 3 + c] = k
      pointWeights[n * 3 + c] = weights[c]!
    }
  }
  const m = cornerOf.length
  if (m === 0) return
  // Each corner stays near the decks it carries. A point whose other corners
  // are fixed far off (the railway bed beside the road) would otherwise fling
  // its one free corner tens of metres up or down.
  const lo = new Float32Array(m).fill(Infinity)
  const hi = new Float32Array(m).fill(-Infinity)
  for (let e = 0; e < count * 3; e++) {
    const k = pointCorners[e]!
    if (k < 0) continue
    const y = stamps.checkY[(e / 3) | 0]!
    lo[k] = Math.min(lo[k]!, y - FIT_BAND)
    hi[k] = Math.max(hi[k]!, y + FIT_BAND)
  }
  const degree = new Int32Array(m + 1)
  for (let e = 0; e < count * 3; e++) if (pointCorners[e]! >= 0) degree[pointCorners[e]! + 1]!++
  for (let k = 0; k < m; k++) degree[k + 1]! += degree[k]!
  const fill = degree.slice(0, m)
  const edges = new Int32Array(degree[m]!)
  for (let e = 0; e < count * 3; e++) {
    const k = pointCorners[e]!
    if (k >= 0) edges[fill[k]!++] = e
  }
  const hold = HOLD * HOLD
  for (let sweep = 0; sweep < FIT_SWEEPS; sweep++) {
    for (let k = 0; k < m; k++) {
      const corner = cornerOf[k]!
      const h = heights[corner]!
      const rest = bedOf.get(corner) ?? h
      let g = hold * (h - rest)
      let a = hold
      for (let q = degree[k]!; q < degree[k + 1]!; q++) {
        const e = edges[q]!
        const w = pointWeights[e]!
        g += w * residual[(e / 3) | 0]!
        a += w * w
      }
      const step = Math.min(Math.max(h - g / a, lo[k]!), hi[k]!) - h
      if (Math.abs(step) < 1e-4) continue
      heights[corner] = h + step
      for (let q = degree[k]!; q < degree[k + 1]!; q++) {
        const e = edges[q]!
        residual[(e / 3) | 0]! += pointWeights[e]! * step
      }
    }
  }
  const size = field.size
  for (const corner of cornerOf) {
    const i = corner % size
    const j = (corner - i) / size
    field.refreshDiagonals(i - 1, j - 1, i, j)
  }
}

// A cut fades out at `CUT_FADE` metres per metre, so the bench meets the hillside in
// a slope, not a one-pixel cliff. The railway's bed only cuts: its embankments end at
// bridges the fill would bury.
function gradeTile(field: Heightfield, corridor: RoadCorridor, stamps: RoadCorridorTile, before: Map<number, number>): void {
  const heights = field.heights
  const size = field.size
  const m = field.metresPerPixel
  const reach = Math.ceil(GRADE_REACH / m)
  for (const c of stamps.grade) {
    const ci = c % size
    const cj = (c - ci) / size
    const natural = before.get(c)!
    let cutTo = Infinity
    let fillTo = -Infinity
    for (let j = Math.max(cj - reach, 0); j <= Math.min(cj + reach, size - 1); j++) {
      for (let i = Math.max(ci - reach, 0); i <= Math.min(ci + reach, size - 1); i++) {
        const road = corridor.cut.get(j * size + i)
        const source = road ?? corridor.railCut.get(j * size + i)
        if (source === undefined) continue
        const [sourceNatural, bed] = source
        const d = Math.hypot(i - ci, j - cj) * m
        const cut = sourceNatural - bed
        if (cut > 0 && natural > bed) cutTo = Math.min(cutTo, Math.max(bed, natural - (cut - CUT_FADE * d)))
        else if (road && cut < 0 && natural < bed) fillTo = Math.max(fillTo, Math.min(bed, natural + (-cut - FILL_FADE * d)))
      }
    }
    const cuts = cutTo < natural
    const fills = fillTo > natural
    // Between a cut and a fill, say between two hairpin legs, halfway.
    if (cuts && fills) heights[c] = (cutTo + fillTo) / 2
    else if (cuts) heights[c] = Math.min(heights[c]!, cutTo)
    else if (fills) heights[c] = Math.max(heights[c]!, fillTo)
  }
}

/** Never under a bridge, and never on ground the railway shaped, which may lie under its ballast. */
function floorOf(corridor: RoadCorridor, corner: number, target: number, sign: number): number {
  return sign === 0 && !corridor.firm.has(corner) ? target - DIP : target
}

function lowerTile(field: Heightfield, corridor: RoadCorridor, stamps: RoadCorridorTile, free: (c: number) => boolean): void {
  const heights = field.heights
  const size = field.size
  for (let round = 0; round < LOWER_ROUNDS; round++) {
    let moved = false
    for (let n = 0; n < stamps.checkX.length; n++) {
      const sign = stamps.checkSign[n]!
      const target = stamps.checkY[n]!
      const miss = coarseTriangle(field, stamps.checkX[n]!, stamps.checkZ[n]!) - target
      if (miss <= ABOVE_SLACK) continue
      let norm = 0
      let share = 0
      for (let c = 0; c < 3; c++) {
        const corner = corners[c]!
        const keep = !free(corner) || heights[corner]! <= floorOf(corridor, corner, target, sign) || (sign === -1 && corridor.deck.has(corner))
        if (keep) weights[c] = 0
        norm += weights[c]! * weights[c]!
        share += weights[c]!
      }
      // A point held mostly by corners that may not move would fling the others far.
      if (share < FREE_SHARE) continue
      for (let c = 0; c < 3; c++) {
        if (weights[c] === 0) continue
        const corner = corners[c]!
        heights[corner] = Math.max(heights[corner]! - (miss * weights[c]!) / norm, floorOf(corridor, corner, target, sign))
      }
      const q = corners[0]!
      const qi = q % size
      const qj = (q - qi) / size
      field.refreshDiagonals(qi - 1, qj - 1, qi + 1, qj + 1)
      moved = true
    }
    if (!moved) break
  }
}
