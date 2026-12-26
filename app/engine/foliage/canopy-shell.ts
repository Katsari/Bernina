/**
 * The far forest as one painted mass of tree tops: a surface over the
 * forest mask, raised to the crowns and bulging into overlapping round
 * domes, whose union gives a scalloped outline along every forest edge and
 * a row of humps on every ridge. It is built per square of a quadtree whose
 * squares and crowns grow with distance. No three.js; the system that draws
 * it is `systems/terrain/canopy-shell.ts`, its material
 * `materials/nodes/canopy-shell.ts`.
 */
import { WORLD } from '../geo'
import type { FoliageLevel } from './grass-map'
import type { Heightfield } from '../terrain/heightfield'
import type { Mask } from '../terrain/masks'
import { broadleafShare } from './south'
import { forestEdge, hash01, smoothNoise, TREELINE } from './placement'

/** One level of the quadtree: square side, grid step and crown radius, metres. */
export interface ShellLevel {
  size: number
  step: number
  crown: number
}

/**
 * Finest first. A hump is a clump of a few crowns, about 10 to 15 pixels
 * across where its level is drawn, spanning over three grid steps so the
 * geometry draws it, not a texture.
 */
export const SHELL_LEVELS: readonly ShellLevel[] = [
  { size: 1024, step: 8, crown: 13 },
  { size: 2048, step: 12, crown: 20 },
  { size: 4096, step: 28, crown: 42 },
]

/** Metres from the eye: the shell rises over `rise`, the far trees in the forest drop out over `trees`, and the shell sinks past `sink`. */
export interface ShellBand {
  rise: readonly [number, number]
  trees: readonly [number, number]
  sink: readonly [number, number]
}

const SHELL_SINK_BAND = [10500, 12500] as const

/**
 * Per foliage level. Single trees, near and as impostors, carry the forest
 * out to near their level's tree radius (`FOLIAGE_QUALITY`); the shell is
 * only the very far forest. The far trees drop out each at its own point of
 * `trees` while the shell rises under them, so the hand-off draws no ring.
 */
export const SHELL_BANDS: Readonly<Record<FoliageLevel, ShellBand>> = {
  ultra: { rise: [2900, 3500], trees: [3150, 3850], sink: SHELL_SINK_BAND },
  high: { rise: [2900, 3500], trees: [3150, 3850], sink: SHELL_SINK_BAND },
  medium: { rise: [2350, 2850], trees: [2550, 3100], sink: SHELL_SINK_BAND },
  low: { rise: [1800, 2200], trees: [1950, 2380], sink: SHELL_SINK_BAND },
}

/** A square is split into its four children when its nearest point is nearer than this, per level from the second. */
export const SHELL_SPLIT = [0, 2600, 6200] as const
/** Metres across the wander of the shell's outline, the same at every level so a level swap keeps it. */
export const SHELL_WANDER = 70
/** Squares whose nearest point is past this are not drawn; the ground's own treetop colour carries on. */
export const SHELL_REACH = SHELL_SINK_BAND[1]
/** Metres the shell's ragged rim and the skirts on square borders reach under the ground. */
export const SHELL_SINK = [2, 4, 7] as const
const SKIRT_METRES = 14

/** Crown top over the ground per species, metres, in `SPECIES` order: spruce, larch, stone pine, broadleaf. */
const CROWN_TOP = [26, 23, 15, 18] as const
/** Share of the crown tops that the closed canopy between crowns reaches, so deep forest shows no floor. */
const CANOPY_FLOOR = 0.62
/** Distance from the nearest crown's centre, in its radii, over which the canopy floor between crowns falls to the ground. */
const FLOOR_REACH = [1.3, 2] as const
/** Crown centres sit on a jittered grid this many crown radii apart, so neighbours overlap. */
const CROWN_SPACING = 1.25
/** How far the shell's normals lean with its crowns, past their true slope, so each hump has a lit and a shaded side. */
const CROWN_LEAN = 2.2
/** Metres the shell keeps from the track, roads and rivers, and the extra margin a crown keeps past its own radius. */
const RIBBON_CLEARANCE = 9
const CROWN_RIBBON_MARGIN = 5
/** Steepest ground a crown stands on, as the tree placement's limit inside mapped forest. */
const CROWN_SLOPE = Math.tan((50 * Math.PI) / 180)

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/**
 * Shares of spruce, larch, stone pine and broadleaf at an elevation, as the
 * tree placement picks them (`speciesAt`, `broadleafShare`), smoothed over
 * the placement's own spread so the bands do not follow a contour.
 */
export function speciesShares(elevation: number, out: [number, number, number, number]): [number, number, number, number] {
  const broadleaf = broadleafShare(elevation)
  const pine = smooth(2040, 2160, elevation)
  const larchHigh = 0.33 + (Math.min(Math.max(elevation, 1400), 2100) - 1400) / 700 * 0.34
  const larch = 0.15 + (larchHigh - 0.15) * smooth(1340, 1460, elevation)
  const conifer = 1 - broadleaf
  out[0] = conifer * (1 - pine) * (1 - larch)
  out[1] = conifer * (1 - pine) * larch
  out[2] = conifer * pine
  out[3] = broadleaf
  return out
}

/**
 * How far inside the drawn forest a point lies, about -0.5 to 0.5: the mask's
 * coverage less the edge the ground and the trees use (`forestEdge`), moved
 * by a wander a few crowns across, so the outline does not follow the
 * mask's 20 m grid.
 */
export function forestInside(forest: Mask, x: number, z: number, wanderMetres: number): number {
  const wander = (smoothNoise(x / wanderMetres + 3.7, z / wanderMetres - 8.2, 41) - 0.5) * 0.22
    + (smoothNoise(x / (wanderMetres * 0.37) - 1.3, z / (wanderMetres * 0.37) + 4.4, 42) - 0.5) * 0.12
  return forest.coverage(x, z) - forestEdge(x, z) + wander
}

/**
 * Writes the map of where the shell stands for the far trees' hand-off:
 * 255 where `forestInside` is positive, `size` texels a side over the box,
 * row 0 at the north edge. Yields every few rows, so a caller can spread
 * the work over frames.
 */
export function* shellForestRows(forest: Mask, size: number, out: Uint8Array): Generator<void, void, void> {
  const box = forest.size * forest.metresPerPixel
  const texel = box / size
  for (let j = 0; j < size; j++) {
    const z = (j + 0.5) * texel - box / 2
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5) * texel - box / 2
      out[j * size + i] = forest.coverage(x, z) > 0.12 && forestInside(forest, x, z, SHELL_WANDER) > 0 ? 255 : 0
    }
    if (j % 32 === 31) yield
  }
}

/** A square of the quadtree: level, and column and row counted from the box's north-west corner. */
export interface ShellSquare {
  level: number
  i: number
  j: number
}

/** The arrays of one square's mesh. Vertices hold the ground's height; the vertex shader raises them by `lift`. */
export interface ShellArrays {
  /** x, ground y, z, world metres. */
  position: Float32Array
  /** Crown height over the ground, metres; 0 on the ragged rim, which sinks under the ground. */
  lift: Float32Array
  /** Unit normal of the raised surface, leaning with its crowns, as signed bytes. */
  normal: Int8Array
  /** Shares of spruce, larch, stone pine and broadleaf, half the crown's own species and half the area's, as bytes. */
  kind: Uint8Array
  /** The crown's seed, its dome (0 rim to 1 top), how deep in the forest (0 edge to 1 deep) and 1 on a skirt, as bytes. */
  crown: Uint8Array
  index: Uint32Array
  /** Lowest and highest corner of the raised mesh's box. */
  min: [number, number, number]
  max: [number, number, number]
}

interface Crown {
  x: number
  z: number
  r: number
  top: number
  species: number
  seed: number
}

/** World x or z of a square's west or north edge. */
export function squareOrigin(half: number, level: number, index: number): number {
  return -half + index * SHELL_LEVELS[level]!.size
}

/** Squares along a side of the box at a level. */
export function squaresPerSide(boxMetres: number, level: number): number {
  return Math.ceil(boxMetres / SHELL_LEVELS[level]!.size)
}

/**
 * Per level, 1 for each square with any forest in it, row by row, from the
 * mask's pixels. The coarser levels are the finer ones' union.
 */
export function forestSquares(forest: Mask): Uint8Array[] {
  const box = forest.size * forest.metresPerPixel
  const out = SHELL_LEVELS.map((_, level) => new Uint8Array(squaresPerSide(box, level) ** 2))
  const side0 = squaresPerSide(box, 0)
  const size0 = SHELL_LEVELS[0]!.size
  // A crown reaches a little past its centre, so a square takes forest standing just across its border too.
  const reach = SHELL_LEVELS[0]!.crown * 2
  for (let pz = 0; pz < forest.size; pz++) {
    for (let px = 0; px < forest.size; px++) {
      if (forest.data[pz * forest.size + px]! < 50) continue
      const x = (px + 0.5) * forest.metresPerPixel
      const z = (pz + 0.5) * forest.metresPerPixel
      for (const dx of [-reach, reach]) {
        for (const dz of [-reach, reach]) {
          const i = Math.floor((x + dx) / size0)
          const j = Math.floor((z + dz) / size0)
          if (i >= 0 && j >= 0 && i < side0 && j < side0) out[0]![j * side0 + i] = 1
        }
      }
    }
  }
  for (let level = 1; level < SHELL_LEVELS.length; level++) {
    const side = squaresPerSide(box, level)
    const finer = squaresPerSide(box, level - 1)
    for (let j = 0; j < finer; j++) {
      for (let i = 0; i < finer; i++) {
        if (out[level - 1]![j * finer + i]) out[level]![(j >> 1) * side + (i >> 1)] = 1
      }
    }
  }
  return out
}

/** Distance from (x, z) to the nearest point of a square, metres, on the ground plane. */
export function squareDistance(half: number, square: ShellSquare, x: number, z: number): number {
  const size = SHELL_LEVELS[square.level]!.size
  const x0 = squareOrigin(half, square.level, square.i)
  const z0 = squareOrigin(half, square.level, square.j)
  const dx = Math.max(x0 - x, 0, x - x0 - size)
  const dz = Math.max(z0 - z, 0, z - z0 - size)
  return Math.hypot(dx, dz)
}

/** Distance from (x, z) to the farthest corner of a square, metres. */
function squareFarthest(half: number, square: ShellSquare, x: number, z: number): number {
  const size = SHELL_LEVELS[square.level]!.size
  const x0 = squareOrigin(half, square.level, square.i)
  const z0 = squareOrigin(half, square.level, square.j)
  return Math.hypot(Math.max(Math.abs(x - x0), Math.abs(x - x0 - size)), Math.max(Math.abs(z - z0), Math.abs(z - z0 - size)))
}

/**
 * The squares to draw for an eye at (x, z): the coarsest squares within
 * reach, split while nearer than their level's split distance, leaving out
 * squares with no forest and squares wholly nearer than `nearest` metres,
 * where the trees stand (`ShellBand.rise`).
 * `split` holds the squares split last time, keyed by `squareKey`, so a
 * square near its split distance does not flicker between levels; it is
 * replaced by this call's.
 */
export function selectSquares(half: number, forest: Uint8Array[], x: number, z: number, split: Set<number>, nearest: number, hysteresis = 1.1): ShellSquare[] {
  const out: ShellSquare[] = []
  const nextSplit = new Set<number>()
  const top = SHELL_LEVELS.length - 1
  const side = squaresPerSide(half * 2, top)
  const visit = (square: ShellSquare) => {
    const sides = squaresPerSide(half * 2, square.level)
    if (square.i >= sides || square.j >= sides || !forest[square.level]![square.j * sides + square.i]) return
    const near = squareDistance(half, square, x, z)
    if (near > SHELL_REACH) return
    if (squareFarthest(half, square, x, z) < nearest) return
    const key = squareKey(square)
    const reach = SHELL_SPLIT[square.level] ?? 0
    if (square.level > 0 && near < reach * (split.has(key) ? hysteresis : 1)) {
      nextSplit.add(key)
      for (let k = 0; k < 4; k++) visit({ level: square.level - 1, i: square.i * 2 + (k & 1), j: square.j * 2 + (k >> 1) })
      return
    }
    out.push(square)
  }
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) visit({ level: top, i, j })
  split.clear()
  for (const key of nextSplit) split.add(key)
  return out
}

/** Calls `visit` with x, z, y triples of the track, road and river points in a world rectangle; a point may come in more than one call. */
export type RibbonsInRect = (x0: number, z0: number, x1: number, z1: number, visit: (points: Float32Array) => void) => void

/** Builds squares off the main thread: the terrain worker, which holds the same heights and forest mask. */
export interface ShellBuilder {
  buildShell(square: ShellSquare): Promise<ShellArrays | null>
}

/** A number unique to a square. */
export function squareKey(square: ShellSquare): number {
  return (square.level * 4096 + square.j) * 4096 + square.i
}

/**
 * Builds one square's mesh, or null when no crown stands in it. Reads the
 * ground from `field` and the forest from `forest`; deterministic, so a
 * square built again matches its neighbours.
 */
export function buildShellSquare(field: Heightfield, forest: Mask, square: ShellSquare, ribbons?: RibbonsInRect): ShellArrays | null {
  const { size, step, crown } = SHELL_LEVELS[square.level]!
  const sink = SHELL_SINK[square.level]!
  const x0 = squareOrigin(field.half, square.level, square.i)
  const z0 = squareOrigin(field.half, square.level, square.j)
  const n = Math.round(size / step)
  // Samples run one step past each side, for the normals at the border.
  const s = n + 3
  const sample = (k: number) => (k - 1) * step

  const spacing = crown * CROWN_SPACING
  const wanderMetres = SHELL_WANDER
  const cell0x = Math.floor((x0 - step - crown * 1.5) / spacing)
  const cell0z = Math.floor((z0 - step - crown * 1.5) / spacing)
  const cells = Math.ceil((size + 2 * step + crown * 3) / spacing) + 2
  const crowns: (Crown | null)[] = new Array(cells * cells).fill(null)
  const shares: [number, number, number, number] = [0, 0, 0, 0]
  let any = false
  for (let cj = 0; cj < cells; cj++) {
    for (let ci = 0; ci < cells; ci++) {
      const gi = cell0x + ci
      const gj = cell0z + cj
      const level = square.level + 1
      const cx = (gi + 0.15 + 0.7 * hash01(gi, gj, 60 + level)) * spacing
      const cz = (gj + 0.15 + 0.7 * hash01(gi, gj, 63 + level)) * spacing
      if (forestInside(forest, cx, cz, wanderMetres) <= 0) continue
      // The trees thin in slow patches inside the forest (`TREES` in the placement); crowns drop with them, so stands and glades show.
      if (hash01(gi, gj, 78 + level) > 0.55 + smoothNoise(cx / 140, cz / 140, 7) * 0.6) continue
      const elevation = field.sampleHeight(cx, cz) + WORLD.elevationOffset
      if (elevation >= TREELINE) continue
      const sx = field.sampleHeight(cx + 10, cz) - field.sampleHeight(cx - 10, cz)
      const sz = field.sampleHeight(cx, cz + 10) - field.sampleHeight(cx, cz - 10)
      if (Math.hypot(sx, sz) / 20 > CROWN_SLOPE) continue
      speciesShares(elevation, shares)
      let u = hash01(gi, gj, 66 + level)
      let species = 0
      while (species < 3 && u >= shares[species]!) u -= shares[species++]!
      // Near the treeline the trees thin and shrink, as the placement's do.
      const high = 1 - 0.45 * smooth(TREELINE - 250, TREELINE, elevation)
      crowns[cj * cells + ci] = {
        x: cx,
        z: cz,
        r: crown * (0.8 + 0.4 * hash01(gi, gj, 69 + level)) * high,
        top: CROWN_TOP[species]! * (0.82 + 0.3 * hash01(gi, gj, 72 + level)) * high,
        species,
        seed: hash01(gi, gj, 75 + level),
      }
      any = true
    }
  }
  if (!any) return null

  // Open a lane along the track, roads and rivers: crowns near them go, and the canopy between crowns drops to the ground.
  const clear = new Uint8Array(s * s)
  ribbons?.(x0 - step - crown * 2, z0 - step - crown * 2, x0 + size + step + crown * 2, z0 + size + step + crown * 2, (points) => {
    for (let p = 0; p < points.length; p += 3) {
      const px = points[p]!
      const pz = points[p + 1]!
      const ci = Math.floor(px / spacing) - cell0x
      const cj = Math.floor(pz / spacing) - cell0z
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const k = (cj + dj) * cells + ci + di
          const c = ci + di >= 0 && cj + dj >= 0 && ci + di < cells && cj + dj < cells ? crowns[k] : null
          if (c && Math.hypot(px - c.x, pz - c.z) < c.r + CROWN_RIBBON_MARGIN) crowns[k] = null
        }
      }
      const reach = Math.ceil(RIBBON_CLEARANCE / step)
      const a0 = Math.round((px - x0) / step) + 1
      const b0 = Math.round((pz - z0) / step) + 1
      for (let b = b0 - reach; b <= b0 + reach; b++) {
        for (let a = a0 - reach; a <= a0 + reach; a++) {
          if (a < 0 || b < 0 || a >= s || b >= s) continue
          if (Math.hypot(x0 + (a - 1) * step - px, z0 + (b - 1) * step - pz) < RIBBON_CLEARANCE) clear[b * s + a] = 1
        }
      }
    }
  })

  const ground = new Float32Array(s * s)
  const lift = new Float32Array(s * s)
  const dome = new Float32Array(s * s)
  const inside = new Float32Array(s * s)
  const winner = new Int32Array(s * s).fill(-1)
  for (let b = 0; b < s; b++) {
    for (let a = 0; a < s; a++) {
      const x = x0 + sample(a)
      const z = z0 + sample(b)
      const k = b * s + a
      ground[k] = field.sampleHeight(x, z)
      const depth = forestInside(forest, x, z, wanderMetres)
      inside[k] = depth
      const gi = Math.floor(x / spacing) - cell0x
      const gj = Math.floor(z / spacing) - cell0z
      let best = 0
      let bestTop = 0
      let bestDome = 0
      let nearest = Infinity
      let nearestTop = 0
      // A crown reaches under one cell from its centre, so the cells round the sample hold every crown over it.
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const ci = gi + di
          const cj = gj + dj
          if (ci < 0 || cj < 0 || ci >= cells || cj >= cells) continue
          const c = crowns[cj * cells + ci]
          if (!c) continue
          const t = Math.hypot(x - c.x, z - c.z) / c.r
          if (t < nearest) {
            nearest = t
            nearestTop = c.top
            if (best === 0) winner[k] = cj * cells + ci
          }
          if (t >= 1) continue
          const cap = Math.sqrt(1 - t * t)
          const h = c.top * (0.55 + 0.45 * cap)
          if (h > best) {
            best = h
            bestTop = c.top
            bestDome = cap
            winner[k] = cj * cells + ci
          }
        }
      }
      // The floor spans the gaps between crowns only: it follows the nearest crown's height and opens in glades and past the treeline.
      const reach = 1 - smooth(FLOOR_REACH[0], FLOOR_REACH[1], nearest)
      const floor = depth > 0 && !clear[k] ? CANOPY_FLOOR * (bestTop || nearestTop) * reach * smooth(0.03, 0.16, depth) : 0
      lift[k] = Math.max(best, floor)
      dome[k] = best >= floor ? bestDome : 0
    }
  }

  // Vertices are the inner (n + 1) squared samples; a quad is drawn where a corner stands raised.
  const used = new Int32Array(s * s).fill(-1)
  const quads: number[] = []
  for (let b = 1; b <= n; b++) {
    for (let a = 1; a <= n; a++) {
      const k = b * s + a
      if (lift[k]! > 0 || lift[k + 1]! > 0 || lift[k + s]! > 0 || lift[k + s + 1]! > 0) quads.push(k)
    }
  }
  if (quads.length === 0) return null
  let vertices = 0
  for (const k of quads) for (const v of [k, k + 1, k + s, k + s + 1]) if (used[v]! < 0) used[v] = vertices++
  // Each border quad edge gets a skirt of two more vertices.
  const borderEdges: [number, number][] = []
  for (const k of quads) {
    const a = k % s
    const b = Math.floor(k / s)
    if (b === 1) borderEdges.push([k, k + 1])
    if (b === n) borderEdges.push([k + s + 1, k + s])
    if (a === 1) borderEdges.push([k + s, k])
    if (a === n) borderEdges.push([k + 1, k + s + 1])
  }
  const total = vertices + borderEdges.length * 2
  const position = new Float32Array(total * 3)
  const liftOut = new Float32Array(total)
  const normal = new Int8Array(total * 3)
  const kind = new Uint8Array(total * 4)
  const crownOut = new Uint8Array(total * 4)
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  const byte = (v: number) => Math.round(Math.min(Math.max(v, 0), 1) * 255)
  const writeVertex = (o: number, k: number, skirt: boolean) => {
    const a = k % s
    const b = Math.floor(k / s)
    const x = x0 + sample(a)
    const z = z0 + sample(b)
    const y = ground[k]!
    const raised = skirt ? 0 : lift[k]!
    position[o * 3] = x
    position[o * 3 + 1] = y
    position[o * 3 + 2] = z
    liftOut[o] = raised
    const top = y + raised
    const bottom = y - (skirt ? SKIRT_METRES : sink)
    min[0] = Math.min(min[0], x); max[0] = Math.max(max[0], x)
    min[1] = Math.min(min[1], bottom); max[1] = Math.max(max[1], top)
    min[2] = Math.min(min[2], z); max[2] = Math.max(max[2], z)
    const gx = (ground[k + 1]! - ground[k - 1]! + CROWN_LEAN * (lift[k + 1]! - lift[k - 1]!)) / (2 * step)
    const gz = (ground[k + s]! - ground[k - s]! + CROWN_LEAN * (lift[k + s]! - lift[k - s]!)) / (2 * step)
    const len = Math.hypot(gx, 1, gz)
    normal[o * 3] = Math.round((-gx / len) * 127)
    normal[o * 3 + 1] = Math.round((1 / len) * 127)
    normal[o * 3 + 2] = Math.round((-gz / len) * 127)
    const w = winner[k]!
    const c = w >= 0 ? crowns[w]! : null
    speciesShares(y + WORLD.elevationOffset, shares)
    for (let q = 0; q < 4; q++) kind[o * 4 + q] = byte(shares[q]! * 0.5 + (c ? (c.species === q ? 0.5 : 0) : shares[q]! * 0.5))
    crownOut[o * 4] = byte(c ? c.seed : 0.5)
    crownOut[o * 4 + 1] = byte(dome[k]!)
    crownOut[o * 4 + 2] = byte(inside[k]! / 0.25)
    crownOut[o * 4 + 3] = skirt ? 255 : 0
  }
  for (let k = 0; k < s * s; k++) if (used[k]! >= 0) writeVertex(used[k]!, k, false)
  const index = new Uint32Array(quads.length * 6 + borderEdges.length * 6)
  let w = 0
  for (const k of quads) {
    const v00 = used[k]!
    const v10 = used[k + 1]!
    const v01 = used[k + s]!
    const v11 = used[k + s + 1]!
    index.set([v00, v01, v10, v10, v01, v11], w)
    w += 6
  }
  let o = vertices
  for (const [p, q] of borderEdges) {
    writeVertex(o, p, true)
    writeVertex(o + 1, q, true)
    // The edge runs with the shell's inside on its left seen from above; the skirt hangs from it.
    index.set([used[p]!, o, used[q]!, used[q]!, o, o + 1], w)
    w += 6
    o += 2
  }
  return { position, lift: liftOut, normal, kind, crown: crownOut, index, min, max }
}
