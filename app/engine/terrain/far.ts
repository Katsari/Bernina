/**
 * Copernicus heights on a 236 m grid out to about 25 km past the box
 * (`scripts/far.py`). The edge nodes sit 4 m under the detailed heights and
 * the next ring well below, so a line of sight past the detailed edge always
 * lands on this mesh, never on the sky. The forest is a guess: the
 * OpenStreetMap forests stop at the box.
 */
import heightmapMeta from '../../../public/data/heightmap.json'
import type { Png16 } from '../data/png16'
import { palette } from '../palette'
import { encodeCurvature, TERRAIN_ELEVATION_RANGE, TERRAIN_ITEM_SIZE, TERRAIN_SHADE_RANGE } from './attributes'
import { hash3, toLinear, valueNoise, type ChunkArrays, type Rgb } from './chunk-build'

const FAR = heightmapMeta.far
const FLAT_CURVATURE = encodeCurvature(0)

export const FAR_PATH = `/data/${FAR.file}`

/** Full-detail cells kept outside each box edge, about 9.4 km. Beyond them cells are 2 by 2. */
const FINE_BAND_CELLS = 40
const EDGE_DROP = 4
const OVERLAP_DROP = 150
const FADE_START = 14000

/**
 * Slope limits, in degrees. Lower than the detailed terrain's 40 and 34: a
 * 236 m facet averages a cliff with the ledges around it, so the same rock
 * face comes out several degrees gentler here.
 */
const ROCK_SLOPE_DEG = 34
const SCREE_SLOPE_DEG = 28
const ALPINE_ELEVATION = 2500
const ALPINE_SCREE_SLOPE_DEG = 20
/** Mean treeline in metres above sea level and how far it wanders. Engadin and Valtellina larch and spruce stop near 2000 to 2200 m. */
const TREELINE = 2050
const TREELINE_WANDER = 250
const FOREST_SHARE = 0.6
const PATCH_CELL = 1400
const SNOWLINE_JITTER = 160
const NOISE_CELL = 260

function smoothstep(a: number, b: number, v: number): number {
  const t = v <= a ? 0 : v >= b ? 1 : (v - a) / (b - a)
  return t * t * (3 - 2 * t)
}

/**
 * @param half Half the side of the detailed box, in metres.
 * @param fogHex sRGB hex the outer border fades to; it follows the time of
 *   day, so the ring is rebuilt when the fog changes.
 */
export function buildFarArrays(
  png: Png16,
  half: number,
  sun: { x: number; y: number; z: number },
  elevationOffset: number,
  fogHex: number = palette.fogNoon,
): ChunkArrays {
  const nodes = FAR.nodes
  if (png.width !== nodes || png.height !== nodes) {
    throw new Error(`far.png is ${png.width} by ${png.height}, not ${nodes}`)
  }
  const pad = FAR.padCells
  const inner = FAR.innerCells
  const p = FAR.spacingMetres
  const { scale, offset } = FAR.encoding
  const lo = pad
  const hi = pad + inner
  const fine0 = pad - FINE_BAND_CELLS
  const fine1 = hi + FINE_BAND_CELLS
  if (fine0 % 2 !== 0 || fine1 % 2 !== 0 || FAR.cells % 2 !== 0) throw new Error('far ring bands must sit on even nodes')
  const outer = pad * p

  const h = new Float32Array(nodes * nodes)
  for (let k = 0; k < h.length; k++) h[k] = png.data[k]! / scale - offset - elevationOffset
  const at = (i: number, j: number) => j * nodes + i
  // Colours read the real heights: the dropped edge and overlap nodes would
  // paint a ring of false cliffs along the box edge.
  const raw = h.slice()
  const onRing = (i: number, j: number, a: number, b: number) =>
    i >= a && i <= b && j >= a && j <= b && (i === a || i === b || j === a || j === b)

  for (let j = lo; j <= hi; j++) {
    for (let i = lo; i <= hi; i++) {
      if (onRing(i, j, lo, hi)) h[at(i, j)]! -= EDGE_DROP
      else if (onRing(i, j, lo + 1, hi - 1)) h[at(i, j)]! -= OVERLAP_DROP
    }
  }
  // Odd nodes on the fine band's outer ring go on the coarse edge's line.
  for (let k = fine0 + 1; k < fine1; k += 2) {
    h[at(k, fine0)] = (h[at(k - 1, fine0)]! + h[at(k + 1, fine0)]!) / 2
    h[at(k, fine1)] = (h[at(k - 1, fine1)]! + h[at(k + 1, fine1)]!) / 2
    h[at(fine0, k)] = (h[at(fine0, k - 1)]! + h[at(fine0, k + 1)]!) / 2
    h[at(fine1, k)] = (h[at(fine1, k - 1)]! + h[at(fine1, k + 1)]!) / 2
  }

  const drawnFine = (i: number, j: number) =>
    i >= fine0 && i < fine1 && j >= fine0 && j < fine1 && !(i > lo && i < hi - 1 && j > lo && j < hi - 1)
  let cells = 0
  for (let j = fine0; j < fine1; j++) for (let i = fine0; i < fine1; i++) if (drawnFine(i, j)) cells++
  const coarse = FAR.cells / 2
  const inFine = (a: number) => a * 2 >= fine0 && a * 2 < fine1
  for (let b = 0; b < coarse; b++) for (let a = 0; a < coarse; a++) if (!(inFine(a) && inFine(b))) cells++

  const vertices = cells * 6
  const position = new Float32Array(vertices * 3)
  const normal = new Int8Array(vertices * 3)
  const color = new Uint16Array(vertices * 3)
  const terrain = new Uint16Array(vertices * TERRAIN_ITEM_SIZE)

  const len = Math.hypot(sun.x, sun.y, sun.z) || 1
  const sx = sun.x / len
  const sy = sun.y / len
  const sz = sun.z / len
  const rock = toLinear(palette.rock)
  const scree = toLinear(palette.scree)
  const meadow = toLinear(palette.meadow)
  const forest = toLinear(palette.forestFloor)
  const fog = toLinear(fogHex)
  const rad = (d: number) => (d * Math.PI) / 180
  const wx = (i: number) => (i - pad) * p - half

  // Colour per node, so a face blends between its corners instead of showing single coarse triangles.
  const painted = new Float32Array(nodes * nodes * 5)
  const last = nodes - 1
  for (let j = 0; j < nodes; j++) {
    for (let i = 0; i < nodes; i++) {
      const x = wx(i)
      const z = wx(j)
      const centre = raw[at(i, j)]!
      const e = i < last ? raw[at(i + 1, j)]! - centre : centre - raw[at(i - 1, j)]!
      const w = i > 0 ? centre - raw[at(i - 1, j)]! : e
      const s2 = j < last ? raw[at(i, j + 1)]! - centre : centre - raw[at(i, j - 1)]!
      const n2 = j > 0 ? centre - raw[at(i, j - 1)]! : s2
      const slope =
        (Math.hypot(e, s2) + Math.hypot(e, n2) + Math.hypot(w, s2) + Math.hypot(w, n2)) / (4 * p)
      const jitter = hash3(i, j, 5) - 0.5
      const angle =
        Math.atan(slope) + (valueNoise(x / NOISE_CELL, z / NOISE_CELL) - 0.5) * 0.14 + jitter * 0.06
      const elevation = centre + elevationOffset
      let c: Rgb
      let snow = 1
      if (angle > rad(ROCK_SLOPE_DEG)) {
        c = rock
        snow = 0
      } else if (angle > rad(SCREE_SLOPE_DEG) || (elevation > ALPINE_ELEVATION && angle > rad(ALPINE_SCREE_SLOPE_DEG))) {
        c = scree
      } else {
        const treeline = TREELINE + (valueNoise(x / 5000 + 3.1, z / 5000 - 7.4) - 0.5) * 2 * TREELINE_WANDER
        const patch = valueNoise(x / PATCH_CELL - 11.2, z / PATCH_CELL + 4.6)
        c = elevation < treeline && patch < FOREST_SHARE ? forest : meadow
      }
      const fade = smoothstep(FADE_START, outer, Math.max(Math.abs(x), Math.abs(z)) - half)
      const o = at(i, j) * 5
      painted[o] = c.r + (fog.r - c.r) * fade
      painted[o + 1] = c.g + (fog.g - c.g) * fade
      painted[o + 2] = c.b + (fog.b - c.b) * fade
      painted[o + 3] = snow * (1 - fade)
      const wander = (valueNoise(x / NOISE_CELL - 9.7, z / NOISE_CELL + 3.3) - 0.5) * SNOWLINE_JITTER
      painted[o + 4] = elevation + wander
    }
  }

  const px = new Float64Array(3)
  const py = new Float64Array(3)
  const pz = new Float64Array(3)
  const node = new Int32Array(3)
  let v = 0
  const set = (slot: number, i: number, j: number) => {
    px[slot] = wx(i)
    py[slot] = h[at(i, j)]!
    pz[slot] = wx(j)
    node[slot] = at(i, j)
  }

  function face(): void {
    const ax = px[1]! - px[0]!
    const ay = py[1]! - py[0]!
    const az = pz[1]! - pz[0]!
    const bx = px[2]! - px[0]!
    const by = py[2]! - py[0]!
    const bz = pz[2]! - pz[0]!
    let nx = ay * bz - az * by
    let ny = az * bx - ax * bz
    let nz = ax * by - ay * bx
    const n = Math.hypot(nx, ny, nz) || 1
    nx /= n
    ny /= n
    nz /= n
    const cx = (px[0]! + px[1]! + px[2]!) / 3
    const cz = (pz[0]! + pz[1]! + pz[2]!) / 3
    const variation = hash3(Math.round(cx), Math.round(cz), 5) - 0.5
    let shade = 0.66 + 0.42 * (nx * sx + ny * sy + nz * sz) + variation * 0.06
    shade = shade < 0.5 ? 0.5 : shade > 1.1 ? 1.1 : shade
    const fade = smoothstep(FADE_START, outer, Math.max(Math.abs(cx), Math.abs(cz)) - half)
    shade += (1 - shade) * fade
    const is = Math.round((shade / TERRAIN_SHADE_RANGE) * 65535)
    const inx = Math.round(nx * 127)
    const iny = Math.round(ny * 127)
    const inz = Math.round(nz * 127)
    for (let k = 0; k < 3; k++) {
      const o = v * 3
      const q = node[k]! * 5
      position[o] = px[k]!
      position[o + 1] = py[k]!
      position[o + 2] = pz[k]!
      normal[o] = inx
      normal[o + 1] = iny
      normal[o + 2] = inz
      color[o] = Math.round(Math.min(painted[q]!, 1) * 65535)
      color[o + 1] = Math.round(Math.min(painted[q + 1]!, 1) * 65535)
      color[o + 2] = Math.round(Math.min(painted[q + 2]!, 1) * 65535)
      const t = v * TERRAIN_ITEM_SIZE
      terrain[t] = is
      terrain[t + 1] = Math.round(painted[q + 3]! * 65535)
      terrain[t + 2] = Math.round(Math.min(Math.max(painted[q + 4]! / TERRAIN_ELEVATION_RANGE, 0), 1) * 65535)
      terrain[t + 3] = FLAT_CURVATURE
      v++
    }
  }

  /** The diagonal joins the corners closer in height, so a ridge along a diagonal stays one line, not a zigzag. */
  function cell(i0: number, j0: number, i1: number, j1: number): void {
    const ha = h[at(i0, j0)]!
    const hb = h[at(i1, j0)]!
    const hc = h[at(i0, j1)]!
    const hd = h[at(i1, j1)]!
    if (Math.abs(hb - hc) <= Math.abs(ha - hd)) {
      set(0, i0, j0); set(1, i0, j1); set(2, i1, j0); face()
      set(0, i1, j0); set(1, i0, j1); set(2, i1, j1); face()
    } else {
      set(0, i0, j0); set(1, i0, j1); set(2, i1, j1); face()
      set(0, i0, j0); set(1, i1, j1); set(2, i1, j0); face()
    }
  }

  for (let j = fine0; j < fine1; j++) for (let i = fine0; i < fine1; i++) if (drawnFine(i, j)) cell(i, j, i + 1, j + 1)
  for (let b = 0; b < coarse; b++) {
    for (let a = 0; a < coarse; a++) {
      if (!(inFine(a) && inFine(b))) cell(a * 2, b * 2, a * 2 + 2, b * 2 + 2)
    }
  }
  return { position, normal, color, terrain }
}
