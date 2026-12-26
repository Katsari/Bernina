/**
 * The painted rock and meadow variants (`terrain/ground-variants.ts`) on the
 * real terrain: no variant covers more than 60 % of the open rock or meadow
 * in the world sample, the far colour changes across a mountainside, and
 * every variant's tint keeps the ground inside its palette rule.
 *
 *   npx tsx scripts/tests/ground-variants.test.ts
 */
import { readFileSync } from 'node:fs'
import { Color } from 'three'
import { toWorld, WORLD } from '../../app/engine/geo'
import { decodePngRgba8 } from '../../app/engine/data/png16'
import { Heightfield, TILES, tilePath, writeTile } from '../../app/engine/terrain/heightfield'
import { fineCurvature } from '../../app/engine/terrain/chunk-build'
import { encodeCurvature } from '../../app/engine/terrain/attributes'
import { LAND_COVER_PATH, LandCover, type LandCoverSample } from '../../app/engine/terrain/land-cover'
import { NOISE_SIZE, noiseTexels } from '../../app/engine/materials/nodes/lib/noise'
import { MEADOW_FIELD, MEADOW_TINTS, ROCK_FIELD, ROCK_TINTS, shapeFromNormal, variantAt, variantField, type GroundShape } from '../../app/engine/terrain/ground-variants'
import { SURFACES } from '../../app/engine/painterly/look/palette'
import { PAINTED_GROUND } from '../../app/engine/terrain/painted-ground'
import { SURFACES_LOOK } from '../../app/engine/painterly/look/surfaces'
import heightmapMeta from '../../public/data/heightmap.json'

let failed = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}

async function bytes(path: string): Promise<ArrayBuffer> {
  const b = readFileSync(`public${path}`)
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}

const field = new Heightfield(heightmapMeta.size, heightmapMeta.metresPerPixel, new Float32Array(heightmapMeta.size * heightmapMeta.size))
for (let r = 0; r < TILES.grid; r++) for (let c = 0; c < TILES.grid; c++) await writeTile(field, r, c, await bytes(tilePath(r, c)))
const cover = LandCover.fromPng(await decodePngRgba8(await bytes(LAND_COVER_PATH)), WORLD.size)

/** The look noise read as the material reads it: bilinear, repeating, `metres` per tile. */
const noise = noiseTexels()
function lookNoise(x: number, z: number, metres: number, channel: number): number {
  const u = (x / metres) * NOISE_SIZE - 0.5
  const v = (z / metres) * NOISE_SIZE - 0.5
  const i = Math.floor(u)
  const j = Math.floor(v)
  const fu = u - i
  const fv = v - j
  const w = (n: number) => ((n % NOISE_SIZE) + NOISE_SIZE) % NOISE_SIZE
  const at = (a: number, b: number) => noise[(w(b) * NOISE_SIZE + w(a)) * 4 + channel]! / 255
  return (at(i, j) * (1 - fu) + at(i + 1, j) * fu) * (1 - fv) + (at(i, j + 1) * (1 - fu) + at(i + 1, j + 1) * fu) * fv
}

interface Point {
  shape: GroundShape
  up: number
  elevation: number
  land: LandCoverSample
}

const land: LandCoverSample = { rock: 0, loose: 0, moraine: 0, dry: 0 }
function pointAt(i: number, j: number): Point {
  const step = field.metresPerPixel
  const dx = (field.at(i + 1, j) - field.at(i - 1, j)) / (2 * step)
  const dz = (field.at(i, j + 1) - field.at(i, j - 1)) / (2 * step)
  const n = 1 / Math.hypot(dx, 1, dz)
  const { south, steep } = shapeFromNormal(-dx * n, n, -dz * n)
  const x = field.worldX(i)
  const z = field.worldZ(j)
  cover.sample(x, z, land)
  const ridge = encodeCurvature(fineCurvature(field, i, j)) / 65535 - 0.5
  return {
    shape: { south, steep, ridge, dry: land.dry, broad: lookNoise(x, z, 1520, 0), fine: lookNoise(x, z, 331, 3) },
    up: n,
    elevation: field.at(i, j) + WORLD.elevationOffset,
    land: { ...land },
  }
}

const isRock = (p: Point) => (p.land.rock > 0.5 || p.up < 0.69) && p.elevation < 3000
const isMeadow = (p: Point) => p.land.rock < 0.3 && p.land.loose < 0.3 && p.up > 0.74 && p.elevation > 1700 && p.elevation < 2600

// The world sample: every fourth heightmap pixel, about 80 m apart, away from the box edge.
{
  const rock = [0, 0, 0]
  const meadow = [0, 0, 0]
  for (let j = 8; j < field.size - 8; j += 4) {
    for (let i = 8; i < field.size - 8; i += 4) {
      const p = pointAt(i, j)
      if (isRock(p)) rock[variantAt(ROCK_FIELD, variantField(ROCK_FIELD, p.shape))]!++
      else if (isMeadow(p)) meadow[variantAt(MEADOW_FIELD, variantField(MEADOW_FIELD, p.shape))]!++
    }
  }
  const shares = (counts: number[]) => counts.map((c) => c / counts.reduce((a, b) => a + b, 0))
  const pc = (s: number[]) => s.map((v) => `${(v * 100).toFixed(0)} %`).join(', ')
  const r = shares(rock)
  const m = shares(meadow)
  check('no rock variant covers more than 60 % of open rock', Math.max(...r) <= 0.6 && Math.min(...r) >= 0.1, `shaded, middle, sunny: ${pc(r)} of ${rock.reduce((a, b) => a + b)}`)
  check('no meadow variant covers more than 60 % of open meadow', Math.max(...m) <= 0.6 && Math.min(...m) >= 0.1, `lush, middle, dry: ${pc(m)} of ${meadow.reduce((a, b) => a + b)}`)
}

// The far colour across a mountainside: Piz Lagalb's slopes above Lago Bianco, 2 km square.
{
  const rockLinear = new Color(SURFACES_LOOK.colours.rock)
  const centre = toWorld(46.428, 10.035)
  const lights: number[] = []
  const seen = [0, 0, 0]
  for (let dz = -1000; dz <= 1000; dz += 40) {
    for (let dx = -1000; dx <= 1000; dx += 40) {
      const i = Math.round(field.pixelX(centre.x + dx))
      const j = Math.round(field.pixelZ(centre.z + dz))
      const p = pointAt(i, j)
      if (!isRock(p)) continue
      const v = variantAt(ROCK_FIELD, variantField(ROCK_FIELD, p.shape))
      const t = ROCK_TINTS[v]
      seen[v]!++
      lights.push(0.2126 * rockLinear.r * t[0] + 0.7152 * rockLinear.g * t[1] + 0.0722 * rockLinear.b * t[2])
    }
  }
  const mean = lights.reduce((a, b) => a + b, 0) / lights.length
  const spread = Math.sqrt(lights.reduce((a, b) => a + (b - mean) ** 2, 0) / lights.length) / mean
  check('the far rock colour varies across Piz Lagalb', lights.length > 100 && spread > 0.12 && seen.filter((n) => n > lights.length * 0.1).length >= 2,
    `${lights.length} points, spread ${(spread * 100).toFixed(0)} % of the mean, shaded ${seen[0]}, middle ${seen[1]}, sunny ${seen[2]}`)
}

/** Linear sRGB to OKLab lightness, chroma and hue in degrees (Ottosson's matrices). */
function oklch(r: number, g: number, b: number): { L: number; C: number; h: number } {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return { L, C: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 }
}
const f = (n: number) => n.toFixed(3)

for (const [k, t] of ROCK_TINTS.entries()) {
  const c = new Color(SURFACES_LOOK.colours.rock)
  const o = oklch(c.r * t[0], c.g * t[1], c.b * t[2])
  const rule = SURFACES.rock
  const ok = o.L >= rule.L[0] && o.L <= rule.L[1] && o.C >= rule.C[0] && o.C <= rule.C[1] && (o.C < 0.012 || (o.h >= rule.h[0] && o.h <= rule.h[1]))
  check(`rock variant ${k} inside the rock rule`, ok, `L ${f(o.L)} C ${f(o.C)} h ${o.h.toFixed(0)}`)
}
for (const [k, t] of MEADOW_TINTS.entries()) {
  const lush = new Color(SURFACES_LOOK.colours.meadow)
  const dry = new Color(SURFACES_LOOK.colours.meadowDry)
  const rule = SURFACES.meadowLit
  for (const base of [0, 0.3, 0.6]) {
    const d = Math.min(Math.max(base + t.dry, 0), 1)
    const o = oklch((lush.r + (dry.r - lush.r) * d) * t.value, (lush.g + (dry.g - lush.g) * d) * t.value, (lush.b + (dry.b - lush.b) * d) * t.value)
    const ok = o.L >= rule.L[0] && o.L <= rule.L[1] && o.C <= rule.C[1] && o.h >= rule.h[0] && o.h <= rule.h[1]
    check(`meadow variant ${k} at dryness ${base} inside the lit meadow rule`, ok, `L ${f(o.L)} C ${f(o.C)} h ${o.h.toFixed(0)}`)
  }
}

// The kit layers sit in the variant order this file names, darkest first.
const meanLum = (g: keyof typeof PAINTED_GROUND) => {
  const [r, gr, b] = PAINTED_GROUND[g].mean
  return 0.2126 * r + 0.7152 * gr + 0.0722 * b
}
check('rock kit layers lighten shaded, middle, sunny (rock-b, rock-a, rock-c)', meanLum('rockB') < meanLum('rockA') && meanLum('rockA') < meanLum('rockC'))
check('meadow kit layers lighten lush, middle, dry (meadow-b, meadow, meadow-c)', meanLum('meadowB') < meanLum('meadow') && meanLum('meadow') < meanLum('meadowC'))

console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
