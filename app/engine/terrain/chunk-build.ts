/** No three.js and no DOM, so it runs in the chunk worker, the Node tests and on the main thread. */
import { palette } from '../palette'
import { encodeCurvature, TERRAIN_ELEVATION_RANGE, TERRAIN_ITEM_SIZE, TERRAIN_SHADE_RANGE } from './attributes'
import { splitsOnMain, type Heightfield } from './heightfield'
import type { Mask } from './masks'

export const CHUNK_PIXELS = 256
export const LOD_STEPS = [1, 2, 4, 8] as const
const MASK_THRESHOLD = 0.5
const MASK_SLOW_JITTER = 0.4
const MASK_VERTEX_JITTER = 0.2
const VERTEX_DRIFT = 0.05
/** A second noise a few facets across, so an edge along a slope contour does not read as a straight line. */
const FINE_NOISE_CELL = 50
const FINE_DRIFT = 0.09

/** Skirt depth per pixel of step, in metres. A coarse edge can sit far off the fine one next to it. */
const SKIRT_PER_STEP = 40
/** Metres above sea level. */
export const SNOWLINE = 2800
/** World Y plus this is metres above sea level. Kept here, not read from geo.ts, so the worker stays small. */
const ELEVATION_OFFSET = 400
/** Real pastures around Alp Gruem run to 35 and 40 degrees, so rock starts steeper than that. */
const ROCK_SLOPE = (40 * Math.PI) / 180
/** Rock holds no snow only this far past `ROCK_SLOPE`, in radians (5 degrees). */
const SNOW_SHED_MARGIN = (5 * Math.PI) / 180
const SCREE_SLOPE = (34 * Math.PI) / 180
/** Under forest the trees hold soil, so ground is rock only this far past `ROCK_SLOPE`, and never scree. */
const FOREST_ROCK_MARGIN = (6 * Math.PI) / 180
/** Below the treeline the rock and scree slopes rise by up to this much: the 20 m grid makes an embankment look steeper than it is. */
const LOWLAND_MARGIN = (6 * Math.PI) / 180
const LOWLAND_FULL = 1300
const LOWLAND_NONE = 1600
const ALPINE_ELEVATION = 2500
const ALPINE_SCREE_SLOPE = (24 * Math.PI) / 180
const SNOWLINE_JITTER = 160
const SNOWLINE_VERTEX_JITTER = 24

/** Crevasses are drawn up to this pixel step; on coarser levels a streak is thinner than a facet. */
const CREVASSE_MAX_STEP = 2
/** Heightmap pixels either side for the glacier flow direction (32 px is 640 m). */
const FLOW_REACH = 16
const CREVASSE_CELL = 600
const CREVASSE_PERIOD = 110
const CREVASSE_EMPTY = 0.45
/** Mean length of a crevasse along the flow, and its half width at the middle, in metres. */
const CREVASSE_LENGTH = 300
const CREVASSE_HALF_WIDTH = 22
const CREVASSE_STRENGTH = 1

/** Half-baseline of the slope used for colour classes, in metres. */
const SLOPE_REACH = 40
const NOISE_CELL = 260
const THRESHOLD_DRIFT = 0.07

export interface TerrainLayers {
  forest: Mask
  glacier: Mask
}

export function hash3(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 2147483647)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

export function valueNoise(x: number, z: number): number {
  const i = Math.floor(x)
  const j = Math.floor(z)
  const fx = x - i
  const fz = z - j
  const u = fx * fx * (3 - 2 * fx)
  const v = fz * fz * (3 - 2 * fz)
  const a = hash3(i, j, 11)
  const b = hash3(i + 1, j, 11)
  const c = hash3(i, j + 1, 11)
  const d = hash3(i + 1, j + 1, 11)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

export interface Rgb {
  r: number
  g: number
  b: number
}

/** sRGB hex to linear RGB, the conversion three.js applies to `Color.setHex`. */
export function toLinear(hex: number): Rgb {
  const channel = (v: number) => {
    const c = v / 255
    return c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4)
  }
  return { r: channel((hex >> 16) & 255), g: channel((hex >> 8) & 255), b: channel(hex & 255) }
}

export const GROUND_MEADOW = 0
export const GROUND_SCREE = 1
export const GROUND_ROCK = 2

/**
 * The slope is taken over 80 m, not per facet: on the 20 m DEM a per-facet
 * slope flips the class every other facet. Boulders ask the same question,
 * so they lie on the scree and rock the ground shows.
 *
 * @param jitter Per-point noise in [-0.5, 0.5].
 * @param steeper Radians added to the rock slope, for a stricter test.
 */
export function slopeClass(field: Heightfield, x: number, z: number, jitter: number, steeper = 0): number {
  const elevation = field.sampleHeight(x, z) + ELEVATION_OFFSET
  const sx = (field.sampleHeight(x + SLOPE_REACH, z) - field.sampleHeight(x - SLOPE_REACH, z)) / (2 * SLOPE_REACH)
  const sz = (field.sampleHeight(x, z + SLOPE_REACH) - field.sampleHeight(x, z - SLOPE_REACH)) / (2 * SLOPE_REACH)
  const drift =
    (valueNoise(x / NOISE_CELL, z / NOISE_CELL) - 0.5) * 2 * THRESHOLD_DRIFT +
    (valueNoise(x / FINE_NOISE_CELL, z / FINE_NOISE_CELL) - 0.5) * 2 * FINE_DRIFT +
    jitter * VERTEX_DRIFT
  const lowland = LOWLAND_MARGIN * (1 - smooth(LOWLAND_FULL, LOWLAND_NONE, elevation))
  const angle = Math.atan(Math.sqrt(sx * sx + sz * sz)) + drift - lowland
  if (angle > ROCK_SLOPE + steeper) return GROUND_ROCK
  if (angle > SCREE_SLOPE || (elevation > ALPINE_ELEVATION && angle > ALPINE_SCREE_SLOPE)) return GROUND_SCREE
  return GROUND_MEADOW
}

function smooth(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * Per-vertex values `GroundPainter.paintVertex` writes: r, g, b, snow flag,
 * snow elevation, softness (1 where the shading is smooth across facets, 0
 * where each facet keeps its own flat normal), and curvature in metres.
 */
export const VERTEX_FIELDS = 7

/** Height over the mean of the ground 20 and 40 m around pixel (i, j), in metres. Fixed in pixels, so every level paints the same value. */
export function fineCurvature(field: Heightfield, i: number, j: number): number {
  let ring = 0
  for (let r = 1; r <= 2; r++) {
    ring +=
      field.at(i - r, j) + field.at(i + r, j) + field.at(i, j - r) + field.at(i, j + r) +
      field.at(i - r, j - r) + field.at(i + r, j - r) + field.at(i - r, j + r) + field.at(i + r, j + r)
  }
  return field.at(i, j) - ring / 16
}

/**
 * Colour is decided per grid vertex, so a vertex has the same colour at every
 * level of detail and a level change moves no edge. Rock, scree and ice are
 * shaded per facet for the old engine's toon look, where smooth rock reads
 * as a blurred patch. The physically lit engine sets `smoothShading`, so no
 * 20 m facet shows as a flat plate.
 */
export class GroundPainter {
  readonly sun: { x: number; y: number; z: number }
  private readonly rock = toLinear(palette.rock)
  private readonly scree = toLinear(palette.scree)
  private readonly meadow = toLinear(palette.meadow)
  private readonly forest = toLinear(palette.forestFloor)
  private readonly glacier = toLinear(palette.glacier)
  private readonly crevasse = toLinear(palette.crevasse)

  constructor(
    private readonly field: Heightfield,
    private readonly layers: TerrainLayers,
    sun: { x: number; y: number; z: number },
    readonly smoothShading = false,
  ) {
    const len = Math.hypot(sun.x, sun.y, sun.z) || 1
    this.sun = { x: sun.x / len, y: sun.y / len, z: sun.z / len }
  }

  paintVertex(i: number, j: number, step: number, out: Float32Array, o: number): void {
    const field = this.field
    const x = field.worldX(i)
    const z = field.worldZ(j)
    const elevation = field.at(i, j) + ELEVATION_OFFSET
    const jitter = hash3(i, j, 3) - 0.5
    const slow = valueNoise(x / NOISE_CELL + 17.3, z / NOISE_CELL - 5.1) - 0.5
    const edge = MASK_THRESHOLD + slow * MASK_SLOW_JITTER + jitter * MASK_VERTEX_JITTER

    let colour: Rgb
    let snow = 1
    let crack = 0
    let soft = this.smoothShading ? 1 : 0
    if (this.layers.glacier.coverage(x, z) > edge) {
      snow = 0
      colour = this.glacier
      if (step <= CREVASSE_MAX_STEP) crack = this.crevasseAt(i, j, x, z, step)
    } else {
      const forest = this.layers.forest.coverage(x, z) > edge
      const margin = forest ? FOREST_ROCK_MARGIN : 0
      const cls = slopeClass(field, x, z, jitter, margin)
      if (cls === GROUND_ROCK) {
        colour = this.rock
        // Snow slides off only well past the rock slope, or a lone rock vertex shows as a dark hexagon in a snowfield.
        if (slopeClass(field, x, z, jitter, margin + SNOW_SHED_MARGIN) === GROUND_ROCK) snow = 0
      } else if (forest) {
        colour = this.forest
        soft = 1
      } else if (cls === GROUND_SCREE) {
        colour = this.scree
      } else {
        colour = this.meadow
        soft = 1
      }
    }
    const c = this.crevasse
    out[o] = colour.r + (c.r - colour.r) * crack
    out[o + 1] = colour.g + (c.g - colour.g) * crack
    out[o + 2] = colour.b + (c.b - colour.b) * crack
    out[o + 3] = snow
    const wander = (valueNoise(x / NOISE_CELL - 9.7, z / NOISE_CELL + 3.3) - 0.5) * SNOWLINE_JITTER
    out[o + 4] = elevation + wander + (hash3(i, j, 4) - 0.5) * SNOWLINE_VERTEX_JITTER
    out[o + 5] = soft
    out[o + 6] = fineCurvature(field, i, j)
  }

  smoothNormal(i: number, j: number, step: number, out: Float32Array, o: number): void {
    const field = this.field
    const run = 2 * step * field.metresPerPixel
    const gx = (field.at(i + step, j) - field.at(i - step, j)) / run
    const gz = (field.at(i, j + step) - field.at(i, j - step)) / run
    const len = Math.hypot(gx, 1, gz)
    out[o] = -gx / len
    out[o + 1] = 1 / len
    out[o + 2] = -gz / len
  }

  /**
   * Crevasse darkness at pixel (i, j), 0 to 1. Positions are measured from
   * the centre of a 600 m cell, not the world origin: far out, a small turn
   * of the flow would move an origin-based stripe by hundreds of metres.
   */
  private crevasseAt(i: number, j: number, x: number, z: number, step: number): number {
    const field = this.field
    const gx = field.at(i + FLOW_REACH, j) - field.at(i - FLOW_REACH, j)
    const gz = field.at(i, j + FLOW_REACH) - field.at(i, j - FLOW_REACH)
    const g = Math.hypot(gx, gz)
    if (g < 1e-3) return 0
    const fx = -gx / g
    const fz = -gz / g
    const cellX = Math.floor(x / CREVASSE_CELL)
    const cellZ = Math.floor(z / CREVASSE_CELL)
    const dx = x - (cellX + 0.5) * CREVASSE_CELL
    const dz = z - (cellZ + 0.5) * CREVASSE_CELL
    const across = -dx * fz + dz * fx
    const along = dx * fx + dz * fz
    const lane = Math.floor(across / CREVASSE_PERIOD)
    if (hash3(cellX, cellZ, 40 + lane * 3) < CREVASSE_EMPTY) return 0
    const centre = (lane + 0.5 + (hash3(cellX, cellZ, 41 + lane * 3) - 0.5) * 0.4) * CREVASSE_PERIOD
    const shape = hash3(cellX, cellZ, 42 + lane * 3)
    const length = CREVASSE_LENGTH * (0.6 + 0.8 * shape)
    const t = (along - (shape - 0.5) * CREVASSE_CELL * 0.4) / (length / 2)
    if (t <= -1 || t >= 1) return 0
    // At coarse steps the vertices are further apart than a crack is wide,
    // so the lens widens with the step or it would fall between them.
    const halfWidth = Math.max(CREVASSE_HALF_WIDTH, field.metresPerPixel * step) * Math.sqrt(1 - t * t)
    const off = Math.abs(across - centre)
    return off >= halfWidth ? 0 : CREVASSE_STRENGTH * (1 - off / halfWidth)
  }

  shade(nx: number, ny: number, nz: number, variation: number): number {
    const light = nx * this.sun.x + ny * this.sun.y + nz * this.sun.z
    const shade = 0.66 + 0.42 * light + variation * 0.06
    return shade < 0.5 ? 0.5 : shade > 1.1 ? 1.1 : shade
  }
}

/** Each corner of a grid vertex gets the same smooth values from every face around it, so soft ground shows no facet edges. */
export function softCorner(
  painter: GroundPainter, nx: number, ny: number, nz: number, shade: number,
  smooth: Float32Array, s: number, soft: number, out: { nx: number; ny: number; nz: number; shade: number },
): void {
  let mx = nx + (smooth[s]! - nx) * soft
  let my = ny + (smooth[s + 1]! - ny) * soft
  let mz = nz + (smooth[s + 2]! - nz) * soft
  const len = Math.hypot(mx, my, mz) || 1
  mx /= len
  my /= len
  mz /= len
  out.nx = mx
  out.ny = my
  out.nz = mz
  out.shade = shade + (painter.shade(smooth[s]!, smooth[s + 1]!, smooth[s + 2]!, 0) - shade) * soft
}

export interface ChunkArrays {
  position: Float32Array
  normal: Int8Array
  color: Uint16Array
  terrain: Uint16Array
}

/**
 * Positions are relative to the chunk centre for float precision far from
 * the origin. Every face has its own three vertices, because the toon
 * material has no flat shading switch.
 */
/**
 * Height of the chunk surface drawn at `step` pixels per quad, at world
 * (x, z), on the triangles `buildChunkArrays` writes. `level` is that chunk's
 * `levelHeights`, or null for the heightfield's own.
 */
export function drawnLevelHeight(field: Heightfield, step: number, x: number, z: number, level: Float32Array | null = null): number {
  const last = field.size - 1
  const px = Math.min(Math.max(field.pixelX(x), 0), last)
  const pz = Math.min(Math.max(field.pixelZ(z), 0), last)
  const ia = Math.min(Math.floor(px / step) * step, last - 1)
  const ja = Math.min(Math.floor(pz / step) * step, last - 1)
  const ib = Math.min(ia + step, last)
  const jb = Math.min(ja + step, last)
  const fx = (px - ia) / (ib - ia)
  const fz = (pz - ja) / (jb - ja)
  const side = CHUNK_PIXELS / step + 1
  const k = (ia % CHUNK_PIXELS) / step
  const l = (ja % CHUNK_PIXELS) / step
  const a = level ? level[l * side + k]! : field.at(ia, ja)
  const b = level ? level[l * side + k + 1]! : field.at(ib, ja)
  const c = level ? level[(l + 1) * side + k]! : field.at(ia, jb)
  const d = level ? level[(l + 1) * side + k + 1]! : field.at(ib, jb)
  if (splitsOnMain(ia, ja, a, b, c, d)) {
    return fx >= fz ? a + (b - a) * fx + (d - b) * fz : a + (c - a) * fz + (d - c) * fx
  }
  return fx + fz <= 1 ? a + (b - a) * fx + (c - a) * fz : d + (c - d) * (1 - fx) + (b - d) * (1 - fz)
}

export function buildChunkArrays(
  field: Heightfield,
  painter: GroundPainter,
  cx: number,
  cy: number,
  step: number,
  centre: { x: number; z: number },
  /** The level's own heights from `levelHeights`, row by row; null reads the heightfield. */
  level: Float32Array | null = null,
): ChunkArrays {
  const quads = CHUNK_PIXELS / step
  const side = quads + 1
  const faces = quads * quads * 2 + 4 * quads * 2
  const vertices = faces * 3
  const position = new Float32Array(vertices * 3)
  const normal = new Int8Array(vertices * 3)
  const color = new Uint16Array(vertices * 3)
  const terrain = new Uint16Array(vertices * TERRAIN_ITEM_SIZE)
  const last = field.size - 1
  const i0 = cx * CHUNK_PIXELS
  const j0 = cy * CHUNK_PIXELS
  const col = (k: number) => Math.min(i0 + k * step, last)
  const row = (l: number) => Math.min(j0 + l * step, last)

  const painted = new Float32Array(side * side * VERTEX_FIELDS)
  const smoothNormals = new Float32Array(side * side * 3)
  for (let l = 0; l < side; l++) {
    for (let k = 0; k < side; k++) {
      painter.paintVertex(col(k), row(l), step, painted, (l * side + k) * VERTEX_FIELDS)
      painter.smoothNormal(col(k), row(l), step, smoothNormals, (l * side + k) * 3)
    }
  }

  let v = 0
  const px = new Float64Array(3)
  const py = new Float64Array(3)
  const pz = new Float64Array(3)
  const corner = new Int32Array(3)

  const lit = { nx: 0, ny: 0, nz: 0, shade: 0 }

  function writeFace(nx: number, ny: number, nz: number, shade: number): void {
    for (let n = 0; n < 3; n++) {
      const p = corner[n]! * VERTEX_FIELDS
      const o = v * 3
      const t = v * TERRAIN_ITEM_SIZE
      softCorner(painter, nx, ny, nz, shade, smoothNormals, corner[n]! * 3, painted[p + 5]!, lit)
      const s = Math.round((lit.shade / TERRAIN_SHADE_RANGE) * 65535)
      position[o] = px[n]! - centre.x
      position[o + 1] = py[n]!
      position[o + 2] = pz[n]! - centre.z
      normal[o] = Math.round(lit.nx * 127)
      normal[o + 1] = Math.round(lit.ny * 127)
      normal[o + 2] = Math.round(lit.nz * 127)
      color[o] = Math.round(Math.min(painted[p]!, 1) * 65535)
      color[o + 1] = Math.round(Math.min(painted[p + 1]!, 1) * 65535)
      color[o + 2] = Math.round(Math.min(painted[p + 2]!, 1) * 65535)
      terrain[t] = s
      terrain[t + 1] = painted[p + 3]! > 0 ? 65535 : 0
      terrain[t + 2] = Math.round(Math.min(Math.max(painted[p + 4]! / TERRAIN_ELEVATION_RANGE, 0), 1) * 65535)
      terrain[t + 3] = encodeCurvature(painted[p + 6]!)
      v++
    }
  }

  function surfaceFace(variation: number): void {
    const ax = px[1]! - px[0]!
    const ay = py[1]! - py[0]!
    const az = pz[1]! - pz[0]!
    const bx = px[2]! - px[0]!
    const by = py[2]! - py[0]!
    const bz = pz[2]! - pz[0]!
    let nx = ay * bz - az * by
    let ny = az * bx - ax * bz
    let nz = ax * by - ay * bx
    const len = Math.hypot(nx, ny, nz)
    if (len > 1e-9) {
      nx /= len
      ny /= len
      nz /= len
    } else {
      nx = 0
      ny = 1
      nz = 0
    }
    writeFace(nx, ny, nz, painter.shade(nx, ny, nz, variation))
  }

  const put = (n: number, k: number, l: number, x: number, h: number, z: number) => {
    px[n] = x
    py[n] = h
    pz[n] = z
    corner[n] = l * side + k
  }

  for (let l = 0; l < quads; l++) {
    const ja = row(l)
    const jb = row(l + 1)
    const za = field.worldZ(ja)
    const zb = field.worldZ(jb)
    for (let k = 0; k < quads; k++) {
      const ia = col(k)
      const ib = col(k + 1)
      const xa = field.worldX(ia)
      const xb = field.worldX(ib)
      const ha = level ? level[l * side + k]! : field.at(ia, ja)
      const hb = level ? level[l * side + k + 1]! : field.at(ib, ja)
      const hc = level ? level[(l + 1) * side + k]! : field.at(ia, jb)
      const hd = level ? level[(l + 1) * side + k + 1]! : field.at(ib, jb)
      // The split is the one `Heightfield.sampleHeight` interpolates on, so at
      // full detail a height query lands on the drawn triangle.
      if (splitsOnMain(ia, ja, ha, hb, hc, hd)) {
        put(0, k, l, xa, ha, za); put(1, k + 1, l + 1, xb, hd, zb); put(2, k + 1, l, xb, hb, za)
        surfaceFace(hash3(ia, ja, 21) - 0.5)
        put(0, k, l, xa, ha, za); put(1, k, l + 1, xa, hc, zb); put(2, k + 1, l + 1, xb, hd, zb)
        surfaceFace(hash3(ia, ja, 22) - 0.5)
      } else {
        put(0, k, l, xa, ha, za); put(1, k, l + 1, xa, hc, zb); put(2, k + 1, l, xb, hb, za)
        surfaceFace(hash3(ia, ja, 21) - 0.5)
        put(0, k + 1, l, xb, hb, za); put(1, k, l + 1, xa, hc, zb); put(2, k + 1, l + 1, xb, hd, zb)
        surfaceFace(hash3(ia, ja, 22) - 0.5)
      }
    }
  }

  // Skirts carry the colours and normal of the terrain above, so a crack shows as more terrain, not a wall.
  const depth = SKIRT_PER_STEP * step
  const edges: [number, number, number, number][] = [
    [0, 0, 1, 0], // north edge, walking east
    [quads, 0, 0, 1], // east edge, walking south
    [0, quads, 1, 0], // south edge, walking east
    [0, 0, 0, 1], // west edge, walking south
  ]
  const outward = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ] as const
  for (let e = 0; e < 4; e++) {
    const [k0, l0, dk, dl] = edges[e]!
    const [ox, oz] = outward[e]!
    for (let t = 0; t < quads; t++) {
      const ka = k0 + dk * t
      const la = l0 + dl * t
      const kb = k0 + dk * (t + 1)
      const lb = l0 + dl * (t + 1)
      const ia = col(ka)
      const ja = row(la)
      const ib = col(kb)
      const jb = row(lb)
      const xa = field.worldX(ia)
      const za = field.worldZ(ja)
      const xb = field.worldX(ib)
      const zb = field.worldZ(jb)
      const ha = level ? level[la * side + ka]! : field.at(ia, ja)
      const hb = level ? level[lb * side + kb]! : field.at(ib, jb)
      const gx = (field.at(ia + step, ja) - field.at(ia - step, ja)) / (2 * step * field.metresPerPixel)
      const gz = (field.at(ia, ja + step) - field.at(ia, ja - step)) / (2 * step * field.metresPerPixel)
      const len = Math.hypot(gx, 1, gz)
      const nx = -gx / len
      const ny = 1 / len
      const nz = -gz / len
      const shade = painter.shade(nx, ny, nz, hash3(ia, ja, 23) - 0.5)
      const ex = xb - xa
      const ez = zb - za
      // (b - a) x (down) points along (-ez, 0, ex) up to sign.
      const flip = -ez * ox + ex * oz < 0
      if (!flip) {
        put(0, ka, la, xa, ha, za); put(1, ka, la, xa, ha - depth, za); put(2, kb, lb, xb, hb, zb)
        writeFace(nx, ny, nz, shade)
        put(0, kb, lb, xb, hb, zb); put(1, ka, la, xa, ha - depth, za); put(2, kb, lb, xb, hb - depth, zb)
        writeFace(nx, ny, nz, shade)
      } else {
        put(0, ka, la, xa, ha, za); put(1, kb, lb, xb, hb, zb); put(2, ka, la, xa, ha - depth, za)
        writeFace(nx, ny, nz, shade)
        put(0, kb, lb, xb, hb, zb); put(1, kb, lb, xb, hb - depth, zb); put(2, ka, la, xa, ha - depth, za)
        writeFace(nx, ny, nz, shade)
      }
    }
  }

  return { position, normal, color, terrain }
}
