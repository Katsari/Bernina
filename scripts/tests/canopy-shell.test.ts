// Run with `npm run test:foliage`.
import { Heightfield } from '../../app/engine/terrain/heightfield'
import { Mask } from '../../app/engine/terrain/masks'
import {
  buildShellSquare, forestSquares, selectSquares, SHELL_BANDS, SHELL_LEVELS, SHELL_REACH, shellForestRows, speciesShares, squareDistance, squareOrigin,
} from '../../app/engine/foliage/canopy-shell'
import { WORLD } from '../../app/engine/geo'
import { FOLIAGE_QUALITY, IMPOSTOR_END } from '../../app/engine/foliage/layers'
import { SURFACES_LOOK } from '../../app/engine/painterly/look/surfaces'
import { BARE_SNOW_SHARE, WINTER_SNOW_COVER, WINTER_SNOW_UP } from '../../app/engine/materials/nodes/foliage-common'

let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`)
}

// A small world: 512 pixels of 20 m, a slope at 1600 m, forest in the west half only.
const SIZE = 512
const MPP = 20
const heights = new Float32Array(SIZE * SIZE)
for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) heights[j * SIZE + i] = 1600 - WORLD.elevationOffset + i * 0.8
const field = new Heightfield(SIZE, MPP, heights)
const forestData = new Uint8Array(SIZE * SIZE)
for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE / 2; i++) forestData[j * SIZE + i] = 255
const forest = new Mask(SIZE, MPP, forestData)

const shares: [number, number, number, number] = [0, 0, 0, 0]
let sumsOk = true
for (let e = 400; e <= 2400; e += 50) {
  speciesShares(e, shares)
  if (Math.abs(shares.reduce((a, b) => a + b, 0) - 1) > 1e-6 || shares.some((v) => v < 0)) sumsOk = false
}
check('species shares sum to 1 at every elevation', sumsOk)
speciesShares(1800, shares)
check('larch and spruce share the Engadin at 1800 m', shares[1]! > 0.4 && shares[0]! > 0.3 && shares[2]! === 0, shares.map((v) => v.toFixed(2)).join(' '))
speciesShares(700, shares)
check('broadleaves lead low in the south', shares[3]! > 0.5, shares[3]!.toFixed(2))

// A level-0 square well inside the forest, and one wholly outside it.
const inside = { level: 0, i: 1, j: 4 }
const t0 = performance.now()
const arrays = buildShellSquare(field, forest, inside)
buildShellSquare(field, forest, { level: 0, i: 2, j: 4 })
const ms = (performance.now() - t0) / 2
check('a square in the forest builds', arrays !== null, `${ms.toFixed(1)} ms`)
if (arrays) {
  const count = arrays.lift.length
  let maxLift = 0
  let rim = 0
  let unit = true
  for (let v = 0; v < count; v++) {
    maxLift = Math.max(maxLift, arrays.lift[v]!)
    if (arrays.lift[v] === 0) rim++
    const n = Math.hypot(arrays.normal[v * 3]!, arrays.normal[v * 3 + 1]!, arrays.normal[v * 3 + 2]!) / 127
    if (Math.abs(n - 1) > 0.03) unit = false
  }
  check('crowns stay under the tallest crown top', maxLift > 12 && maxLift < 34, maxLift.toFixed(1))
  check('normals are unit length', unit)
  let maxIndex = 0
  for (const k of arrays.index) maxIndex = Math.max(maxIndex, k)
  check('indices stay within the vertices', maxIndex < count && arrays.index.length % 3 === 0)
  check('skirt vertices hang on the border', rim > 0)
}
const outsideSquare = { level: 0, i: 8, j: 4 }
check('a square with no forest builds nothing', buildShellSquare(field, forest, outsideSquare) === null)

// The picked squares never overlap, stay in reach and leave out the trees' own range.
const flags = forestSquares(forest)
const eye = { x: -2500, z: 0 }
const nearest = 1200
const picked = selectSquares(field.half, flags, eye.x, eye.z, new Set(), nearest)
let overlap = false
for (let a = 0; a < picked.length; a++) {
  for (let b = a + 1; b < picked.length; b++) {
    const A = picked[a]!
    const B = picked[b]!
    const ax = squareOrigin(field.half, A.level, A.i), az = squareOrigin(field.half, A.level, A.j), as = SHELL_LEVELS[A.level]!.size
    const bx = squareOrigin(field.half, B.level, B.i), bz = squareOrigin(field.half, B.level, B.j), bs = SHELL_LEVELS[B.level]!.size
    if (ax < bx + bs && bx < ax + as && az < bz + bs && bz < az + as) overlap = true
  }
}
check('picked squares do not overlap', !overlap, `${picked.length} squares`)
check('picked squares are within reach', picked.every((q) => squareDistance(field.half, q, eye.x, eye.z) <= SHELL_REACH))
check('squares wholly within the trees\' range are left to the trees', picked.every((q) => squareDistance(field.half, q, eye.x, eye.z) + SHELL_LEVELS[q.level]!.size * Math.SQRT2 >= nearest))

// Single trees carry the forest far out on every level; the shell is only the very far forest.
for (const [level, band] of Object.entries(SHELL_BANDS) as [keyof typeof SHELL_BANDS, (typeof SHELL_BANDS)[keyof typeof SHELL_BANDS]][]) {
  const radius = FOLIAGE_QUALITY[level].trees.radius
  check(`${level}: the shell rises under the trees before they drop out`, band.rise[0] < band.trees[0] && band.rise[1] <= band.trees[1] && band.rise[1] > band.trees[0], `rise ${band.rise.join(' to ')}, trees ${band.trees.join(' to ')}`)
  check(`${level}: the trees hand over inside their own reach`, band.trees[1] <= radius * 0.92, `${band.trees[1]} m against a ${radius} m radius`)
  check(`${level}: the shell starts past two thirds of the trees' reach and far past the impostor swap`, band.rise[0] >= radius * 0.68 && band.rise[0] > IMPOSTOR_END * 2.5, `${band.rise[0]} m`)
}
check('high and ultra: single trees out to 3 km', SHELL_BANDS.high.trees[0] >= 3000 && SHELL_BANDS.ultra.trees[0] >= 3000)
// A split square's children reach up to a diagonal of the parent past the split distance.
check('fine squares near, coarse far', picked.filter((q) => q.level === 0).every((q) => squareDistance(field.half, q, eye.x, eye.z) < 2600 * 1.1 + SHELL_LEVELS[1]!.size * Math.SQRT2))


// Winter forests read white and painted, never brown: the far trees' and the shell's winter colours, in OKLCH.
{
  const toLinear = (hex: string) => [1, 3, 5].map((k) => {
    const c = Number.parseInt(hex.slice(k, k + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  const oklch = ([r, g, b]: [number, number, number]) => {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    return { L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, C: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 }
  }
  const mixLinear = (a: [number, number, number], b: [number, number, number], t: number) => a.map((v, k) => v + (b[k]! - v) * t) as [number, number, number]
  const smooth = (e0: number, e1: number, x: number) => {
    const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1)
    return t * t * (3 - 2 * t)
  }
  const colours = SURFACES_LOOK.colours
  const snow = toLinear(colours.snow)
  // Brown: a warm hue (orange to olive) with some colour, and dark.
  const brown = (c: { L: number; C: number; h: number }) => c.C > 0.03 && c.h > 30 && c.h < 100 && c.L < 0.7
  const show = (c: { L: number; C: number; h: number }) => `L ${c.L.toFixed(2)} C ${c.C.toFixed(3)} h ${c.h.toFixed(0)}`
  const conifer = toLinear(colours.conifer)
  const top = oklch(mixLinear(conifer, snow, WINTER_SNOW_COVER * smooth(WINTER_SNOW_UP[0], WINTER_SNOW_UP[1], 0.8)))
  const under = oklch(mixLinear(conifer, snow, WINTER_SNOW_COVER * smooth(WINTER_SNOW_UP[0], WINTER_SNOW_UP[1], -0.3)))
  check('winter: a conifer crown\'s top is white with snow', top.L >= 0.85, show(top))
  check('winter: a conifer crown\'s underside keeps its dark green', under.L < 0.55 && under.h > 100 && under.h < 180, show(under))
  const bare = oklch(toLinear(colours.bareWinter))
  check('winter: bare larch and broadleaf woods are a light grey, not brown', bare.L >= 0.5 && bare.C <= 0.03 && !brown(bare), show(bare))
  const larchWood = oklch(mixLinear(toLinear(colours.larchSummer), toLinear(colours.bareWinter), 0.9))
  const snowyLarch = oklch(mixLinear(mixLinear(toLinear(colours.larchSummer), toLinear(colours.bareWinter), 0.9), snow, WINTER_SNOW_COVER * BARE_SNOW_SHARE))
check('winter: a larch wood in the shell is not brown, and its snowy tops are light', !brown(larchWood) && larchWood.L >= 0.5 && snowyLarch.L >= 0.75, `${show(larchWood)}; tops ${show(snowyLarch)}`)
}

const map = new Uint8Array(64 * 64)
for (const _ of shellForestRows(forest, 64, map)) { /* runs through */ }
check('the hand-off map marks the forest half', map[32 * 64 + 8] === 255 && map[32 * 64 + 56] === 0)

if (failed > 0) {
  console.error(`${failed} canopy shell check(s) failed`)
  process.exit(1)
}
