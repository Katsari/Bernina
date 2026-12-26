/**
 * The painted kit as served (`public/textures/painterly/`, packed by
 * `scripts/painterly/pack-kit.py`) matches the layout the engine reads:
 * every atlas holds its layers at the cell size the code expects, the
 * ground means are the textures' own, and every ground layer but the
 * treetops is flat paint: its lightness stays in a narrow band round its
 * mean, with no dark blob left from a painted pebble, bloom or crack.
 *
 *   npx tsx scripts/tests/painterly-kit.test.ts
 */
import { existsSync } from 'node:fs'
import sharp from 'sharp'
import { PAINTED_GROUND, PAINTED_GROUND_CELL, PAINTED_GROUND_FILE } from '../../app/engine/terrain/painted-ground'
import { MEADOW_CELL, MEADOW_EXTENTS, MEADOW_FILE, MEADOW_KIT, MEADOW_LAYERS } from '../../app/engine/foliage/painted-kit'

let failed = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}

const linear = (byte: number) => {
  const c = byte / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

async function decode(path: string): Promise<{ width: number; height: number; data: Buffer } | null> {
  const file = `public${path}`
  if (!existsSync(file)) {
    check(`${path} is served`, false, 'missing: run scripts/painterly/pack-kit.py')
    return null
  }
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data }
}

function holds(name: string, image: { width: number; height: number }, cell: number, layers: number): void {
  const cells = Math.floor(image.width / cell) * Math.floor(image.height / cell)
  check(`${name} holds its ${layers} cells of ${cell}`, image.width % cell === 0 && image.height % cell === 0 && cells >= layers, `${image.width} by ${image.height}`)
}

/** A texel this far under its layer's mean lightness is a painted shadow. */
const DARK_RATIO = 0.85
/** About 20 cm across on the meadow at 512 texels to 14 m. */
const DARK_BLOB_TEXELS = 48

const ground = await decode(PAINTED_GROUND_FILE)
if (ground) {
  const layers = Object.values(PAINTED_GROUND)
  holds('ground', ground, PAINTED_GROUND_CELL, layers.length)
  check('ground layers are numbered in order', layers.every((g, k) => g.layer === k))
  const columns = ground.width / PAINTED_GROUND_CELL
  for (const [name, { layer, mean }] of Object.entries(PAINTED_GROUND)) {
    const sum = [0, 0, 0]
    const left = (layer % columns) * PAINTED_GROUND_CELL
    const top = Math.floor(layer / columns) * PAINTED_GROUND_CELL
    // Every fourth texel each way is plenty for a mean.
    let n = 0
    for (let y = top; y < top + PAINTED_GROUND_CELL; y += 4) {
      for (let x = left; x < left + PAINTED_GROUND_CELL; x += 4) {
        const o = (y * ground.width + x) * 4
        for (let c = 0; c < 3; c++) sum[c] += linear(ground.data[o + c]!)
        n++
      }
    }
    const worst = Math.max(...sum.map((s, c) => Math.abs(s / n - mean[c]!) / mean[c]!))
    check(`${name} mean is the texture's own`, worst < 0.03, `off by ${(worst * 100).toFixed(1)} %`)
    if (name !== 'forestTop') flatPaint(name, ground, left, top, mean)
  }
}

/** Lightness of a layer's texel as a ratio to its mean, outside 0.85 to 1.15 for at most 5 % of texels, and no dark blob over `DARK_BLOB_TEXELS`. */
function flatPaint(name: string, image: { width: number; data: Buffer }, left: number, top: number, mean: readonly number[]): void {
  const cell = PAINTED_GROUND_CELL
  const meanLum = luma(mean[0]!, mean[1]!, mean[2]!)
  const ratio = new Float32Array(cell * cell)
  for (let y = 0; y < cell; y++) {
    for (let x = 0; x < cell; x++) {
      const o = ((top + y) * image.width + left + x) * 4
      ratio[y * cell + x] = luma(linear(image.data[o]!), linear(image.data[o + 1]!), linear(image.data[o + 2]!)) / meanLum
    }
  }
  const sorted = Float32Array.from(ratio).sort()
  const low = sorted[Math.floor(sorted.length * 0.05)]!
  const high = sorted[Math.floor(sorted.length * 0.95)]!
  check(`${name} lightness stays in 0.85 to 1.15 at the 5th and 95th percentiles`, low >= 0.85 && high <= 1.15, `${low.toFixed(3)} to ${high.toFixed(3)}`)
  const blob = largestBlob(ratio, cell, (r) => r < DARK_RATIO)
  check(`${name} has no dark blob over ${DARK_BLOB_TEXELS} texels`, blob <= DARK_BLOB_TEXELS, `largest ${blob} texels darker than ${DARK_RATIO}`)
}

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Texels in the largest 4-connected region where `inside` holds. */
function largestBlob(values: Float32Array, size: number, inside: (v: number) => boolean): number {
  const seen = new Uint8Array(values.length)
  const stack: number[] = []
  let largest = 0
  for (let start = 0; start < values.length; start++) {
    if (seen[start] || !inside(values[start]!)) continue
    seen[start] = 1
    stack.push(start)
    let count = 0
    while (stack.length > 0) {
      const k = stack.pop()!
      count++
      const x = k % size
      for (const next of [x > 0 ? k - 1 : -1, x < size - 1 ? k + 1 : -1, k - size, k + size]) {
        if (next < 0 || next >= values.length || seen[next] || !inside(values[next]!)) continue
        seen[next] = 1
        stack.push(next)
      }
    }
    largest = Math.max(largest, count)
  }
  return largest
}

const ORDER = ['meadow', 'meadowB', 'meadowC', 'scree', 'rockA', 'rockB', 'rockC', 'snow', 'snow2', 'forestTop']
check('ground layers in the order the terrain reads them, no pasture flowers', JSON.stringify(Object.keys(PAINTED_GROUND)) === JSON.stringify(ORDER), Object.keys(PAINTED_GROUND).join(' '))
const lums = Object.entries(PAINTED_GROUND).map(([name, { mean }]) => [name, luma(mean[0], mean[1], mean[2])] as const)
const snowLum = Math.min(...lums.filter(([name]) => name.startsWith('snow')).map(([, l]) => l))
check('snow is the lightest ground', lums.every(([name, l]) => name.startsWith('snow') || l < snowLum))


const meadow = await decode(MEADOW_FILE)
if (meadow) holds('meadow', meadow, MEADOW_CELL, MEADOW_LAYERS)
check('meadow has an extent per layer', MEADOW_EXTENTS.length === MEADOW_LAYERS)
check('meadow groups lie inside its layers', Object.values(MEADOW_KIT).every(([first, count]) => first >= 0 && first + count <= MEADOW_LAYERS))
check('every extent lies inside its cell', MEADOW_EXTENTS.every(([l, t, r, b]) => l >= 0 && t >= 0 && r <= 1 && b <= 1 && r > l && b > t))

console.log(failed === 0 ? '\nall passed' : `\n${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
