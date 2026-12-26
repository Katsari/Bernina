/**
 * Paints the ground of the line's corridor, seen from above, as brush
 * strokes, and stores the painting as a lightness ratio over the unpainted
 * colour (`public/textures/painterly/strokes.webp`, layout in
 * `app/engine/terrain/painted-strokes.ts`). The terrain multiplies its live
 * colour by the ratio far from the eye, so the strokes keep the season,
 * snow and light of the moment and stay fixed to the world.
 *
 * The painting follows Hertzmann's "Painterly rendering with curved brush
 * strokes of multiple sizes" (SIGGRAPH 1998): layers from broad to fine
 * strokes, each placed where the canvas still differs from a blurred
 * reference, each grown step by step along a direction field until the
 * reference turns from its colour. Here the direction is the slope's fall
 * line, the contour on cliffs (the rock's layers) and along the valley on
 * flat ground, and each stroke is the kit's brush masks
 * (`kit-cut/brush-strokes/`) bent along its path.
 *
 *   npx tsx scripts/painterly/bake-strokes.ts renders/painterly/kit-cut
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { WORLD } from '../../app/engine/geo'
import { palette } from '../../app/engine/palette'
import { SURFACES_LOOK } from '../../app/engine/painterly/look/surfaces'
import { decodePngRgba8 } from '../../app/engine/data/png16'
import { unpack, type PolygonHeader, type TrackHeader } from '../../app/engine/data/unpack'
import { heightfieldFromLow, tilePath, TILES, writeTile, type Heightfield } from '../../app/engine/terrain/heightfield'
import { polygonMask, type Mask } from '../../app/engine/terrain/masks'
import { buildTrackLine } from '../../app/engine/track/line'
import { STROKE_RATIO } from '../../app/engine/terrain/painted-strokes'

const KIT = process.argv[2]
if (!KIT) throw new Error('usage: bake-strokes.ts <kit-cut folder>')

/** Tiles per side of the world box and texels per tile side: about 8.1 m a texel. */
const GRID = 5
const TILE = 1024
/** Texels painted round each tile so strokes from beyond its edge reach in. */
const MARGIN = 96
/** A tile is baked when the track passes within this many metres of it. */
const KEEP_METRES = 2500
/** Stroke layers, broad to fine: half width in texels, least and most steps of one half width, error threshold. */
const LAYERS = [
  { radius: 6, minSteps: 4, maxSteps: 12, threshold: 0 },
  { radius: 3.5, minSteps: 4, maxSteps: 12, threshold: 0.035 },
  { radius: 2.5, minSteps: 3, maxSteps: 10, threshold: 0.05 },
]
/** How far each step turns toward the field's direction, 1 sharp, lower smoother (Hertzmann's curvature filter). */
const CURVATURE = 0.6
/** Spread of a stroke's lightness over its reference, as a share. */
const PIGMENT_SPREAD = 0.06
/** The stored ratio's limits: where a stroke crosses into a much lighter or darker ground, the ratio would reach far past them. */
const RATIO_RANGE = [0.78, 1.25] as const
/** Slope (rise over run) past which strokes lie along the contour, and under which the ground counts as flat. */
const CLIFF_SLOPE = 0.75
const FLAT_SLOPE = 0.05

const tileMetres = WORLD.size / GRID
const texelMetres = tileMetres / TILE
const half = WORLD.size / 2

const read = (path: string): ArrayBuffer => {
  const bytes = readFileSync(join('public', path))
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

// ---- The world: heights, land cover, forests, glaciers, the track ----

const field = await heightfieldFromLow(read('/data/heightmap/low.png'))
for (let r = 0; r < TILES.grid; r++) for (let c = 0; c < TILES.grid; c++) await writeTile(field, r, c, read(tilePath(r, c)))
const cover = await decodePngRgba8(read('/data/landcover.png'))
const forest = polygonMask(unpack<PolygonHeader>(read('/data/forests.bin')), field)
const glacier = polygonMask(unpack<PolygonHeader>(read('/data/glaciers.bin')), field)
const track = buildTrackLine(unpack<TrackHeader>(read('/data/track.bin'))).points

/** Bilinear read of a square grid of `size` over the world box, row 0 north, `channels` per texel. */
function gridAt(data: ArrayLike<number>, size: number, channels: number, channel: number, x: number, z: number): number {
  const metres = WORLD.size / size
  let px = (x + half) / metres - 0.5
  let pz = (z + half) / metres - 0.5
  px = Math.min(Math.max(px, 0), size - 1.001)
  pz = Math.min(Math.max(pz, 0), size - 1.001)
  const i = Math.floor(px)
  const j = Math.floor(pz)
  const fx = px - i
  const fz = pz - j
  const at = (a: number, b: number) => data[((j + b) * size + i + a) * channels + channel]!
  return (at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fz) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fz
}
const heightAt = (f: Heightfield, x: number, z: number) => gridAt(f.heights, f.size, 1, 0, x, z)
const maskAt = (m: Mask, x: number, z: number) => gridAt(m.data, m.size, 1, 0, x, z) / 255
const coverAt = (channel: number, x: number, z: number) => gridAt(cover.data, cover.width, 4, channel, x, z) / 255

const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const linearHex = (hex: number): [number, number, number] => {
  const f = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return [f(((hex >> 16) & 255) / 255), f(((hex >> 8) & 255) / 255), f((hex & 255) / 255)]
}
const linearLook = (colour: string) => linearHex(Number.parseInt(colour.slice(1), 16))
const COLOURS = {
  meadow: linearLook(SURFACES_LOOK.colours.meadow),
  dry: linearHex(palette.dryGrass),
  rock: linearLook(SURFACES_LOOK.colours.rock),
  scree: linearLook(SURFACES_LOOK.colours.scree),
  forest: linearLook(SURFACES_LOOK.colours.conifer),
  ice: linearLook(SURFACES_LOOK.colours.glacierIce),
}

/** The summer ground's colour, linear RGB, as the terrain material weighs its grounds, without light or snow. */
function groundColour(x: number, z: number, out: Float32Array, o: number): void {
  const step = 20
  const gx = (heightAt(field, x + step, z) - heightAt(field, x - step, z)) / (2 * step)
  const gz = (heightAt(field, x, z + step) - heightAt(field, x, z - step)) / (2 * step)
  const up = 1 / Math.sqrt(1 + gx * gx + gz * gz)
  const ice = maskAt(glacier, x, z)
  const rock = Math.max(smooth(0.38, 0.62, coverAt(0, x, z)), smooth(0.74, 0.64, up)) * (1 - ice)
  const loose = smooth(0.26, 0.6, coverAt(1, x, z)) * (1 - rock) * (1 - ice)
  const dry = smooth(0.4, 0.8, coverAt(3, x, z)) * Math.max(0, 1 - rock - loose) * (1 - ice)
  const turf = Math.max(0, 1 - rock - loose - dry - ice)
  const trees = maskAt(forest, x, z) * turf
  const weights: [number, [number, number, number]][] = [
    [turf - trees, COLOURS.meadow], [trees, COLOURS.forest], [dry, COLOURS.dry], [rock, COLOURS.rock], [loose, COLOURS.scree], [ice, COLOURS.ice],
  ]
  let total = 1e-6
  out[o] = out[o + 1] = out[o + 2] = 0
  for (const [w, c] of weights) {
    total += w
    out[o] += c[0] * w
    out[o + 1] += c[1] * w
    out[o + 2] += c[2] * w
  }
  out[o] /= total
  out[o + 1] /= total
  out[o + 2] /= total
}

/** The stroke direction at (x, z), as an angle in the texture's x (east) and y (south) axes. */
function strokeAngle(x: number, z: number): number {
  const slope = (step: number) => [
    (heightAt(field, x + step, z) - heightAt(field, x - step, z)) / (2 * step),
    (heightAt(field, x, z + step) - heightAt(field, x, z - step)) / (2 * step),
  ] as const
  const [gx, gz] = slope(30)
  const s = Math.hypot(gx, gz)
  if (s > CLIFF_SLOPE) return Math.atan2(gx, -gz)
  if (s > FLAT_SLOPE) return Math.atan2(gz, gx)
  const [vx, vz] = slope(400)
  return Math.hypot(vx, vz) > 1e-4 ? Math.atan2(vx, -vz) : 0
}

// ---- The kit's long brush masks, each in its own principal frame ----

interface BrushMask {
  width: number
  height: number
  alpha: Float32Array
  centre: [number, number]
  major: [number, number]
  minor: [number, number]
  along: [number, number]
  across: [number, number]
}

async function longMasks(): Promise<BrushMask[]> {
  const folder = join(KIT, 'brush-strokes')
  const out: BrushMask[] = []
  for (const name of readdirSync(folder).filter((f) => f.endsWith('.png')).sort()) {
    const { data, info } = await sharp(join(folder, name)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const alpha = new Float32Array(info.width * info.height)
    let n = 0
    let mx = 0
    let my = 0
    for (let k = 0; k < alpha.length; k++) {
      alpha[k] = data[k * 4 + 3]! / 255
      if (alpha[k]! > 0.5) {
        n++
        mx += k % info.width
        my += Math.floor(k / info.width)
      }
    }
    if (n < alpha.length * 0.05) continue
    mx /= n
    my /= n
    let xx = 0
    let yy = 0
    let xy = 0
    for (let k = 0; k < alpha.length; k++) {
      if (alpha[k]! <= 0.5) continue
      const dx = (k % info.width) - mx
      const dy = Math.floor(k / info.width) - my
      xx += dx * dx
      yy += dy * dy
      xy += dx * dy
    }
    const theta = 0.5 * Math.atan2(2 * xy, xx - yy)
    const major: [number, number] = [Math.cos(theta), Math.sin(theta)]
    const minor: [number, number] = [-major[1], major[0]]
    const along: [number, number] = [Infinity, -Infinity]
    const across: [number, number] = [Infinity, -Infinity]
    for (let k = 0; k < alpha.length; k++) {
      if (alpha[k]! <= 0.1) continue
      const dx = (k % info.width) - mx
      const dy = Math.floor(k / info.width) - my
      const a = dx * major[0] + dy * major[1]
      const b = dx * minor[0] + dy * minor[1]
      along[0] = Math.min(along[0], a)
      along[1] = Math.max(along[1], a)
      across[0] = Math.min(across[0], b)
      across[1] = Math.max(across[1], b)
    }
    const length = along[1] - along[0]
    const width = across[1] - across[0]
    // Long and filled: a bar, not an s or a c, whose box it would barely fill.
    if (length / width >= 2.2 && n / (length * width) > 0.45) {
      out.push({ width: info.width, height: info.height, alpha, centre: [mx, my], major, minor, along, across })
    }
  }
  if (out.length === 0) throw new Error(`no long brush masks in ${folder}`)
  return out
}

function maskAlpha(m: BrushMask, s: number, t: number): number {
  const a = m.along[0] + s * (m.along[1] - m.along[0])
  const b = m.across[0] + (t * 0.5 + 0.5) * (m.across[1] - m.across[0])
  const px = m.centre[0] + a * m.major[0] + b * m.minor[0]
  const py = m.centre[1] + a * m.major[1] + b * m.minor[1]
  const i = Math.floor(px)
  const j = Math.floor(py)
  if (i < 0 || j < 0 || i + 1 >= m.width || j + 1 >= m.height) return 0
  const fx = px - i
  const fy = py - j
  const at = (u: number, v: number) => m.alpha[(j + v) * m.width + i + u]!
  return (at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fy) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fy
}

// ---- Painting one tile ----

/** A seeded random, 0 to 1. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function gaussian(rand: () => number): number {
  return Math.sqrt(-2 * Math.log(Math.max(rand(), 1e-9))) * Math.cos(2 * Math.PI * rand())
}

/** Three passes of a box blur of `radius` texels on each of the three channels. */
function blurred(source: Float32Array, size: number, radius: number): Float32Array {
  let a = source.slice()
  let b = new Float32Array(a.length)
  const r = Math.max(1, Math.round(radius))
  for (let pass = 0; pass < 3; pass++) {
    for (const vertical of [false, true]) {
      for (let line = 0; line < size; line++) {
        for (let c = 0; c < 3; c++) {
          let sum = 0
          const index = (k: number) => ((vertical ? k * size + line : line * size + k) * 3 + c)
          for (let k = -r; k <= r; k++) sum += a[index(Math.min(Math.max(k, 0), size - 1))]!
          for (let k = 0; k < size; k++) {
            b[index(k)] = sum / (2 * r + 1)
            sum += a[index(Math.min(k + r + 1, size - 1))]! - a[index(Math.max(k - r, 0))]!
          }
        }
      }
      ;[a, b] = [b, a]
    }
  }
  return a
}

const luma = (c: Float32Array, o: number) => 0.2126 * c[o]! + 0.7152 * c[o + 1]! + 0.0722 * c[o + 2]!

function paintTile(row: number, column: number, masks: BrushMask[]): Uint8Array {
  const size = TILE + 2 * MARGIN
  const left = -half + column * tileMetres - MARGIN * texelMetres
  const top = -half + row * tileMetres - MARGIN * texelMetres
  const world = (i: number) => [left + (i % size + 0.5) * texelMetres, top + (Math.floor(i / size) + 0.5) * texelMetres] as const

  const reference = new Float32Array(size * size * 3)
  const angle = new Float32Array(size * size)
  for (let i = 0; i < size * size; i++) {
    const [x, z] = world(i)
    groundColour(x, z, reference, i * 3)
    angle[i] = strokeAngle(x, z)
  }
  const canvas = blurred(reference, size, 24)
  const rand = random(row * 7919 + column * 104729 + 17)
  const strokeAlpha = new Float32Array(size * size)

  for (const layer of LAYERS) {
    const target = blurred(reference, size, layer.radius * 0.5)
    const spacing = Math.max(1, Math.round(layer.radius))
    const seeds: number[] = []
    for (let gy = 0; gy < size; gy += spacing) {
      for (let gx = 0; gx < size; gx += spacing) {
        let sum = 0
        let worst = -1
        let at = 0
        for (let y = gy; y < Math.min(gy + spacing, size); y++) {
          for (let x = gx; x < Math.min(gx + spacing, size); x++) {
            const o = (y * size + x) * 3
            const e = Math.hypot(canvas[o]! - target[o]!, canvas[o + 1]! - target[o + 1]!, canvas[o + 2]! - target[o + 2]!)
            sum += e
            if (e > worst) {
              worst = e
              at = y * size + x
            }
          }
        }
        if (layer.threshold === 0 || sum / (spacing * spacing) > layer.threshold) seeds.push(at)
      }
    }
    // Hertzmann paints a layer's strokes in random order, so none lies over all its neighbours.
    for (let k = seeds.length - 1; k > 0; k--) {
      const j = Math.floor(rand() * (k + 1))
      ;[seeds[k], seeds[j]] = [seeds[j]!, seeds[k]!]
    }
    for (const seed of seeds) {
      paintStroke(seed, layer, size, canvas, target, angle, strokeAlpha, masks[Math.floor(rand() * masks.length)]!, Math.exp(gaussian(rand) * PIGMENT_SPREAD))
    }
  }

  const ratios = new Float32Array(TILE * TILE)
  let logSum = 0
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const o = ((y + MARGIN) * size + x + MARGIN) * 3
      const ratio = Math.min(RATIO_RANGE[1], Math.max(RATIO_RANGE[0], luma(canvas, o) / Math.max(luma(reference, o), 1e-4)))
      ratios[y * TILE + x] = ratio
      logSum += Math.log(ratio)
    }
  }
  // The painting may lighten or darken a stroke, never the ground as a whole.
  const mean = Math.exp(logSum / ratios.length)
  const out = new Uint8Array(TILE * TILE)
  for (let k = 0; k < ratios.length; k++) {
    out[k] = Math.round(Math.min(255, Math.max(0, STROKE_RATIO.centre + (ratios[k]! / mean - 1) * STROKE_RATIO.perUnit)))
  }
  return out
}

function paintStroke(
  seed: number, layer: (typeof LAYERS)[number], size: number, canvas: Float32Array, target: Float32Array, angle: Float32Array,
  alpha: Float32Array, mask: BrushMask, value: number,
): void {
  const colour = [target[seed * 3]! * value, target[seed * 3 + 1]! * value, target[seed * 3 + 2]! * value]
  const r = layer.radius
  let x = (seed % size) + 0.5
  let y = Math.floor(seed / size) + 0.5
  const path: [number, number][] = [[x, y]]
  let dx = 0
  let dy = 0
  for (let step = 1; step <= layer.maxSteps; step++) {
    const i = Math.floor(y) * size + Math.floor(x)
    if (step > layer.minSteps) {
      const o = i * 3
      const toCanvas = Math.hypot(target[o]! - canvas[o]!, target[o + 1]! - canvas[o + 1]!, target[o + 2]! - canvas[o + 2]!)
      const toStroke = Math.hypot(target[o]! - colour[0]!, target[o + 1]! - colour[1]!, target[o + 2]! - colour[2]!)
      if (toCanvas < toStroke) break
    }
    let ux = Math.cos(angle[i]!)
    let uy = Math.sin(angle[i]!)
    // A direction has no sign: keep going the way the stroke already runs.
    if (ux * dx + uy * dy < 0) {
      ux = -ux
      uy = -uy
    }
    if (step > 1) {
      ux = CURVATURE * ux + (1 - CURVATURE) * dx
      uy = CURVATURE * uy + (1 - CURVATURE) * dy
    }
    const l = Math.hypot(ux, uy) || 1
    dx = ux / l
    dy = uy / l
    x += dx * r
    y += dy * r
    if (x < 1 || y < 1 || x >= size - 1 || y >= size - 1) break
    path.push([x, y])
  }
  if (path.length < 2) {
    path.push([path[0]![0] + r, path[0]![1]])
  }

  // Bend the mask along the path: each texel near a segment reads the mask at its distance along and across the stroke.
  const lengths = [0]
  for (let k = 1; k < path.length; k++) lengths.push(lengths[k - 1]! + Math.hypot(path[k]![0] - path[k - 1]![0], path[k]![1] - path[k - 1]![1]))
  const total = lengths[lengths.length - 1]! + r
  let x0 = size
  let y0 = size
  let x1 = 0
  let y1 = 0
  for (const [px, py] of path) {
    x0 = Math.min(x0, Math.floor(px - 2 * r))
    y0 = Math.min(y0, Math.floor(py - 2 * r))
    x1 = Math.max(x1, Math.ceil(px + 2 * r))
    y1 = Math.max(y1, Math.ceil(py + 2 * r))
  }
  x0 = Math.max(0, x0)
  y0 = Math.max(0, y0)
  x1 = Math.min(size - 1, x1)
  y1 = Math.min(size - 1, y1)
  for (let k = 0; k + 1 < path.length; k++) {
    const [ax, ay] = path[k]!
    const [bx, by] = path[k + 1]!
    const l = Math.hypot(bx - ax, by - ay) || 1
    const ux = (bx - ax) / l
    const uy = (by - ay) / l
    const reach = r * 0.5
    const sx0 = Math.max(x0, Math.floor(Math.min(ax, bx) - r - reach))
    const sx1 = Math.min(x1, Math.ceil(Math.max(ax, bx) + r + reach))
    const sy0 = Math.max(y0, Math.floor(Math.min(ay, by) - r - reach))
    const sy1 = Math.min(y1, Math.ceil(Math.max(ay, by) + r + reach))
    for (let py = sy0; py <= sy1; py++) {
      for (let px = sx0; px <= sx1; px++) {
        const qx = px + 0.5 - ax
        const qy = py + 0.5 - ay
        const t = qx * ux + qy * uy
        if (t < -reach || t > l + reach) continue
        const across = (qy * ux - qx * uy) / r
        if (across < -1 || across > 1) continue
        const s = Math.min(1, Math.max(0, (lengths[k]! + t + r * 0.5) / total))
        const a = maskAlpha(mask, s, across)
        const i = py * size + px
        if (a > alpha[i]!) alpha[i] = a
      }
    }
  }
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const i = py * size + px
      const a = alpha[i]!
      if (a <= 0) continue
      const o = i * 3
      canvas[o] += (colour[0]! - canvas[o]!) * a
      canvas[o + 1] += (colour[1]! - canvas[o + 1]!) * a
      canvas[o + 2] += (colour[2]! - canvas[o + 2]!) * a
      alpha[i] = 0
    }
  }
}

// ---- The corridor's tiles, painted and packed ----

const masks = await longMasks()
console.log(`${masks.length} long brush masks`)
const layerOf: number[] = []
const painted: Uint8Array[] = []
for (let row = 0; row < GRID; row++) {
  for (let column = 0; column < GRID; column++) {
    const x0 = -half + column * tileMetres - KEEP_METRES
    const z0 = -half + row * tileMetres - KEEP_METRES
    const x1 = x0 + tileMetres + 2 * KEEP_METRES
    const z1 = z0 + tileMetres + 2 * KEEP_METRES
    let near = false
    for (let k = 0; k < track.length && !near; k += 3) near = track[k]! > x0 && track[k]! < x1 && track[k + 2]! > z0 && track[k + 2]! < z1
    if (!near) {
      layerOf.push(-1)
      continue
    }
    const started = Date.now()
    painted.push(paintTile(row, column, masks))
    layerOf.push(painted.length - 1)
    console.log(`tile r${row}c${column}: layer ${painted.length - 1}, ${((Date.now() - started) / 1000).toFixed(1)} s`)
  }
}

const COLUMNS = 4
const rows = Math.ceil(painted.length / COLUMNS)
const atlas = new Uint8Array(COLUMNS * TILE * rows * TILE)
painted.forEach((tile, k) => {
  const ox = (k % COLUMNS) * TILE
  const oy = Math.floor(k / COLUMNS) * TILE
  for (let y = 0; y < TILE; y++) atlas.set(tile.subarray(y * TILE, (y + 1) * TILE), (oy + y) * COLUMNS * TILE + ox)
})
const file = 'public/textures/painterly/strokes.webp'
const info = await sharp(atlas, { raw: { width: COLUMNS * TILE, height: rows * TILE, channels: 1 } }).webp({ quality: 80, effort: 6 }).toFile(file)
console.log(`${file}: ${info.width} x ${info.height}, ${info.size} bytes`)

const layout = `/**
 * The baked stroke painting of the line's corridor in
 * \`public/textures/painterly/strokes.webp\`: a grid of tiles over the world
 * box, each a square layer of lightness ratios. Written by
 * \`scripts/painterly/bake-strokes.ts\` with \`STROKE_RATIO\`; edit only the
 * ratio scale here, then bake again.
 */
export const PAINTED_STROKES_FILE = '/textures/painterly/strokes.webp'
/** Tiles per side of the world box. */
export const STROKE_GRID = ${GRID}
/** Texels per tile side. */
export const STROKE_TILE = ${TILE}
/** The layer of each tile, rows from the north edge, columns from the west, or -1 where the corridor does not reach. */
export const STROKE_TILES = [${layerOf.join(', ')}] as const
export const STROKE_LAYERS = ${painted.length}
/** A texel's byte is \`centre + (ratio - 1) * perUnit\`. */
export const STROKE_RATIO = { centre: ${STROKE_RATIO.centre}, perUnit: ${STROKE_RATIO.perUnit} } as const
`
writeFileSync('app/engine/terrain/painted-strokes.ts', layout)
