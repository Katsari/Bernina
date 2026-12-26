/**
 * Rock read by its planes (`terrain/rock-planes.ts`): the plane normals stay
 * near the true slope, neighbouring planes on a smooth face differ little in
 * value under the sun, ledges, walls and overhangs keep their order of value,
 * the far rock colour still changes across Piz Lagalb with facing and strata,
 * and the strata turn from massif to massif instead of repeating one stripe.
 * Only steep rock is cut into planes, never gentle ground or loose stone, and
 * the cells never turn with the normal, which drew contour bands.
 *
 *   npx tsx scripts/tests/rock-planes.test.ts
 */
import { readFileSync } from 'node:fs'
import { Color } from 'three'
import { toWorld, WORLD } from '../../app/engine/geo'
import { palette } from '../../app/engine/palette'
import { decodePngRgba8 } from '../../app/engine/data/png16'
import { Heightfield, TILES, tilePath, writeTile } from '../../app/engine/terrain/heightfield'
import { fineCurvature } from '../../app/engine/terrain/chunk-build'
import { encodeCurvature } from '../../app/engine/terrain/attributes'
import { LAND_COVER_PATH, LandCover, type LandCoverSample } from '../../app/engine/terrain/land-cover'
import { NOISE_SIZE, noiseTexels } from '../../app/engine/materials/nodes/lib/noise'
import { ROCK_FIELD, ROCK_TINTS, shapeFromNormal, variantAt, variantField } from '../../app/engine/terrain/ground-variants'
import {
  PLANE_MAX_DEGREES, STRATA_NOISE_METRES, bendAt, facedColour, hash1, luminance, planeCoords, planeShare, planeTilt, strataBand, strataNormal, strataStep, type FacingLook, type Vec3,
} from '../../app/engine/terrain/rock-planes'
import { SURFACES_LOOK } from '../../app/engine/painterly/look/surfaces'
import heightmapMeta from '../../public/data/heightmap.json'

let failed = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}

const linear = (c: string | number): Vec3 => {
  const k = new Color(c)
  return [k.r, k.g, k.b]
}
const ROCK = SURFACES_LOOK.rock
const look: FacingLook = {
  ...ROCK,
  lichen: linear(SURFACES_LOOK.colours.lichen),
  grass: linear(palette.rockMoss),
  snow: linear(SURFACES_LOOK.colours.snow),
}
const rockLinear = linear(SURFACES_LOOK.colours.rock)
/** A summer snow line, metres; the facing checks place ledges well clear of it either way. */
const SNOW_LINE = 3000
/** Largest mean and 90th percentile value step between neighbouring planes on a smooth face, as a share of their mean. */
const BORDER_STEP_MEAN = 0.08
const BORDER_STEP_P90 = 0.16

// Plane normals: every cell's turn stays within the set angle, and most cells turn enough to read.
{
  let seed = 1
  const rnd = () => hash1((seed += 1.618))
  let worst = 0
  let sum = 0
  const count = 20000
  for (let k = 0; k < count; k++) {
    const y = 0.05 + 0.95 * rnd()
    const a = rnd() * Math.PI * 2
    const r = Math.sqrt(1 - y * y)
    const n: Vec3 = [r * Math.cos(a), y, r * Math.sin(a)]
    const t = planeTilt(n, [rnd(), rnd()], [rnd(), rnd()], rnd(), 1)
    const bent: Vec3 = [n[0] + t[0], n[1] + t[1], n[2] + t[2]]
    const angle = (Math.acos(Math.min(1, (bent[0] * n[0] + bent[1] * n[1] + bent[2] * n[2]) / Math.hypot(...bent))) * 180) / Math.PI
    worst = Math.max(worst, angle)
    sum += angle
  }
  const mean = sum / count
  check(`plane normals stay within ${PLANE_MAX_DEGREES} degrees of the true normal`, worst <= PLANE_MAX_DEGREES + 0.05, `largest ${worst.toFixed(2)} degrees`)
  check('planes turn far enough to read in the sun', mean > 10, `mean ${mean.toFixed(1)} degrees at full bend, ${(mean * ROCK.planeBend).toFixed(1)} at planeBend ${ROCK.planeBend}`)
}

// Cell borders: on a smooth face neighbouring planes differ only by their normal under a noon sun, by a small step; a ridge keeps bolder planes.
{
  const sun: Vec3 = [0, Math.sin((55 * Math.PI) / 180), Math.cos((55 * Math.PI) / 180)]
  const face: Vec3 = (() => {
    const y = 0.45
    return [0, y, Math.sqrt(1 - y * y)]
  })()
  let seed = 7
  const rnd = () => hash1((seed += 2.718))
  const borderStep = (curvature: number) => {
    const bend = bendAt(curvature, ROCK.planeBend, ROCK.planeBendSmooth)
    const value = () => {
      const t = planeTilt(face, [rnd(), rnd()], [0, 0], 0, bend)
      const n: Vec3 = [face[0] + t[0], face[1] + t[1], face[2] + t[2]]
      const l = Math.hypot(...n)
      const lit = Math.max(0, (n[0] * sun[0] + n[1] * sun[1] + n[2] * sun[2]) / l) * 0.8 + 0.2
      return luminance(facedColour(rockLinear, n[1] / l, curvature, 2400, SNOW_LINE, 0.1, look)) * lit
    }
    const steps: number[] = []
    for (let k = 0; k < 4000; k++) {
      const a = value()
      const b = value()
      steps.push((2 * Math.abs(a - b)) / (a + b))
    }
    steps.sort((x, y) => x - y)
    return { mean: steps.reduce((x, y) => x + y, 0) / steps.length, p90: steps[Math.floor(steps.length * 0.9)]! }
  }
  const smooth = borderStep(0.5)
  const ridge = borderStep(0.75)
  check('neighbouring planes on a smooth face stay close in value', smooth.mean < BORDER_STEP_MEAN && smooth.p90 < BORDER_STEP_P90 && ridge.mean > smooth.mean * 1.5,
    `smooth face: mean step ${(smooth.mean * 100).toFixed(1)} %, 90th percentile ${(smooth.p90 * 100).toFixed(1)} % (limits ${BORDER_STEP_MEAN * 100}, ${BORDER_STEP_P90 * 100}); ridge: mean ${(ridge.mean * 100).toFixed(1)} %, 90th percentile ${(ridge.p90 * 100).toFixed(1)} %`)
}

// Planes only on steep rock: no bend on ground gentler than 35 degrees or on loose stone, and cells fixed to the world.
{
  let seed = 11
  const rnd = () => hash1((seed += 1.618))
  const degrees = (d: number) => (d * Math.PI) / 180
  let gentleMax = 0
  let looseMax = 0
  let steepMin = Infinity
  for (let k = 0; k < 4000; k++) {
    const az = rnd() * Math.PI * 2
    const normalAt = (slope: number): Vec3 => [Math.sin(slope) * Math.cos(az), Math.cos(slope), Math.sin(slope) * Math.sin(az)]
    const tiltAt = (n: Vec3, loose: number) => {
      const t = planeTilt(n, [rnd(), rnd()], [rnd(), rnd()], 1, bendAt(rnd(), ROCK.planeBend, ROCK.planeBendSmooth) * planeShare(n[1], loose))
      return Math.hypot(...t)
    }
    const gentle = normalAt(degrees(rnd() * 35))
    gentleMax = Math.max(gentleMax, tiltAt(gentle, 0))
    const steep = normalAt(degrees(46 + rnd() * 40))
    looseMax = Math.max(looseMax, tiltAt(steep, 0.5 + rnd() * 0.5))
    steepMin = Math.min(steepMin, planeShare(steep[1], 0))
  }
  check('no plane bend on ground gentler than 35 degrees', gentleMax === 0, `largest tilt ${gentleMax}`)
  check('no plane bend on scree, gravel or moraine', looseMax === 0, `largest tilt ${looseMax}`)
  check('full plane bend on bare rock steeper than 45 degrees', steepMin === 1, `smallest share ${steepMin}`)
  let turned = 0
  for (let k = 0; k < 2000; k++) {
    const p: Vec3 = [(rnd() - 0.5) * 40000, 1500 + rnd() * 2000, (rnd() - 0.5) * 40000]
    const slope = degrees(46 + rnd() * 30)
    const az = rnd() * Math.PI * 0.4 + Math.PI * 0.05
    const n: Vec3 = [Math.sin(slope) * Math.cos(az), Math.cos(slope), Math.sin(slope) * Math.sin(az)]
    const m: Vec3 = [n[0] + 0.02, n[1], n[2] - 0.02]
    const a = planeCoords(p, n)
    const b = planeCoords(p, m)
    const facing = (v: Vec3) => v.map(Math.abs).indexOf(Math.max(...v.map(Math.abs)))
    const sameAxis = facing(n) === facing(m)
    if (sameAxis && (a[0] !== b[0] || a[1] !== b[1])) turned++
  }
  check('plane cells stay put when the normal turns a little', turned === 0, `${turned} of 2000 far points moved`)
}

// Facing: every ledge is lighter than its wall, every wall lighter than its overhang and gully wall.
{
  const rows: string[] = []
  let ordered = true
  for (const [v, tint] of ROCK_TINTS.entries()) {
    const wall: Vec3 = [rockLinear[0] * tint[0], rockLinear[1] * tint[1], rockLinear[2] * tint[2]]
    const at = (up: number, curvature: number, elevation: number, patch: number) => luminance(facedColour(wall, up, curvature, elevation, SNOW_LINE, patch, look))
    const ledges = { bare: at(0.9, 0.5, 2300, 0.1), grass: at(0.9, 0.5, 2000, 0.9), lichen: at(0.9, 0.5, 2700, 0.9), snow: at(0.9, 0.5, 3200, 0.9) }
    const wallValue = at(0.4, 0.5, 2300, 0.5)
    const overhang = at(0, 0.5, 2300, 0.5)
    const gully = at(0.4, 0.1, 2300, 0.5)
    const lowestLedge = Math.min(...Object.values(ledges))
    ordered &&= lowestLedge > wallValue * 1.04 && wallValue > overhang * 1.15 && wallValue > gully * 1.1
    rows.push(`${['shaded', 'middle', 'sunny'][v]}: ledges ${Object.values(ledges).map((x) => x.toFixed(3)).join('/')}, wall ${wallValue.toFixed(3)}, gully ${gully.toFixed(3)}, overhang ${overhang.toFixed(3)}`)
  }
  check('ledge, wall and overhang keep their order of value', ordered, rows.join('; '))
}

const field = new Heightfield(heightmapMeta.size, heightmapMeta.metresPerPixel, new Float32Array(heightmapMeta.size * heightmapMeta.size))
async function bytes(path: string): Promise<ArrayBuffer> {
  const b = readFileSync(`public${path}`)
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}
for (let r = 0; r < TILES.grid; r++) for (let c = 0; c < TILES.grid; c++) await writeTile(field, r, c, await bytes(tilePath(r, c)))
const cover = LandCover.fromPng(await decodePngRgba8(await bytes(LAND_COVER_PATH)), WORLD.size)
const noise = noiseTexels()
/** The look noise read as the material reads it: bilinear, repeating, `metres` per tile. */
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

interface RockPoint { p: Vec3; n: Vec3; curvature: number; elevation: number; variant: 0 | 1 | 2 }
const land: LandCoverSample = { rock: 0, loose: 0, moraine: 0, dry: 0 }
function rockAt(i: number, j: number): RockPoint | null {
  const step = field.metresPerPixel
  const dx = (field.at(i + 1, j) - field.at(i - 1, j)) / (2 * step)
  const dz = (field.at(i, j + 1) - field.at(i, j - 1)) / (2 * step)
  const k = 1 / Math.hypot(dx, 1, dz)
  const n: Vec3 = [-dx * k, k, -dz * k]
  const x = field.worldX(i)
  const z = field.worldZ(j)
  cover.sample(x, z, land)
  const elevation = field.at(i, j) + WORLD.elevationOffset
  if (!((land.rock > 0.5 || k < 0.69) && elevation < 3000)) return null
  const curvature = encodeCurvature(fineCurvature(field, i, j)) / 65535
  const { south, steep } = shapeFromNormal(n[0], n[1], n[2])
  const shape = { south, steep, ridge: curvature - 0.5, dry: land.dry, broad: lookNoise(x, z, 1520, 0), fine: lookNoise(x, z, 331, 3) }
  return { p: [x, field.at(i, j), z], n, curvature, elevation, variant: variantAt(ROCK_FIELD, variantField(ROCK_FIELD, shape)) }
}
const strataAt = (x: number, z: number) => strataNormal(lookNoise(x, z, STRATA_NOISE_METRES, 1), lookNoise(x, z, STRATA_NOISE_METRES, 3))

// The far colour across Piz Lagalb, now with facing on the true slope and the strata tone.
{
  const centre = toWorld(46.428, 10.035)
  const lights: number[] = []
  for (let dz = -1000; dz <= 1000; dz += 40) {
    for (let dx = -1000; dx <= 1000; dx += 40) {
      const r = rockAt(Math.round(field.pixelX(centre.x + dx)), Math.round(field.pixelZ(centre.z + dz)))
      if (!r) continue
      const t = ROCK_TINTS[r.variant]
      const tone = 1 + strataStep(strataBand(r.p, strataAt(r.p[0], r.p[2]), ROCK.strataMetres)) * ROCK.strataTone
      const wall: Vec3 = [rockLinear[0] * t[0] * tone, rockLinear[1] * t[1] * tone, rockLinear[2] * t[2] * tone]
      lights.push(luminance(facedColour(wall, r.n[1], r.curvature, r.elevation, SNOW_LINE, lookNoise(r.p[0], r.p[2], 97, 1), look)))
    }
  }
  const mean = lights.reduce((a, b) => a + b, 0) / lights.length
  const spread = Math.sqrt(lights.reduce((a, b) => a + (b - mean) ** 2, 0) / lights.length) / mean
  check('the far rock colour still varies across Piz Lagalb', lights.length > 100 && spread > 0.12, `${lights.length} points, spread ${(spread * 100).toFixed(0)} % of the mean`)
}

// Strata: the dip direction turns across the world's rock, dips differ, and down any face the tones never fall into one short repeat.
{
  let sx = 0
  let sz = 0
  let count = 0
  const dips: number[] = []
  let transects = 0
  let repeating = 0
  let allTones = 0
  for (let j = 8; j < field.size - 8; j += 6) {
    for (let i = 8; i < field.size - 8; i += 6) {
      const r = rockAt(i, j)
      if (!r) continue
      const s = strataAt(r.p[0], r.p[2])
      const across = Math.hypot(s[0], s[2])
      sx += s[0] / across
      sz += s[2] / across
      dips.push((Math.acos(s[1]) * 180) / Math.PI)
      count++
      if (count % 25 !== 0) continue
      // Twenty-four bands down a face.
      const steps: number[] = []
      for (let k = 0; k < 24; k++) {
        const p: Vec3 = [r.p[0], r.p[1] - (k * ROCK.strataMetres) / Math.max(s[1], 0.5), r.p[2]]
        steps.push(strataStep(strataBand(p, s, ROCK.strataMetres)))
      }
      transects++
      if (new Set(steps).size === 3) allTones++
      const periodic = [1, 2, 3].some((period) => steps.every((v, k) => k < period || v === steps[k - period]))
      if (periodic) repeating++
    }
  }
  const resultant = Math.hypot(sx, sz) / count
  dips.sort((a, b) => a - b)
  const dipSpan = dips[Math.floor(dips.length * 0.9)]! - dips[Math.floor(dips.length * 0.1)]!
  check('strata dip in many directions across the world', count > 500 && resultant < 0.5, `${count} rock points, mean direction length ${resultant.toFixed(2)} (1 would be one direction)`)
  check('strata dips differ from massif to massif', dipSpan > 10, `10th to 90th percentile dip ${dips[Math.floor(dips.length * 0.1)]!.toFixed(0)} to ${dips[Math.floor(dips.length * 0.9)]!.toFixed(0)} degrees`)
  check('strata never repeat one short stripe down a face', transects > 20 && repeating === 0 && allTones >= transects * 0.9, `${transects} faces, ${allTones} with all three tones, ${repeating} periodic`)
}

if (failed > 0) {
  console.log(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log('\nall rock plane checks passed')
