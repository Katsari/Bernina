// Run with `npm run test:water`. Rivers and streams are cut into the ground:
// every stream on a detail tile gets a surface under its banks, the detail
// patches at both spacings stay under each channel's profile, and the coarse
// chunk levels stay under the river channels the heightmap holds.
import { readFileSync } from 'node:fs'
import { shapedPixels } from '../../app/engine/systems/terrain/detail'
import { LocalChunkBuilder } from '../../app/engine/terrain/builder'
import { CHUNK_PIXELS, drawnLevelHeight } from '../../app/engine/terrain/chunk-build'
import { decodeDetailTile, DETAIL_STEPS } from '../../app/engine/terrain/detail-build'
import type { DetailIndex } from '../../app/engine/terrain/detail-field'
import { ReliefTiles } from '../../app/engine/terrain/relief-tiles'
import { levelHeights, RibbonIndex, ROAD_COARSEST } from '../../app/engine/terrain/ribbons'
import { bankRun, channelFreeboard, channelProfile, ChannelPlan } from '../../app/engine/water/channel'
import { legacySurface } from '../../app/engine/water/rivers'
import { triangleAt } from '../../app/engine/terrain/heightfield'
import { WATERWAY, isSlim, waterwayDepth } from '../../app/engine/water/river-width'
import { loadWorldData } from '../../app/engine/world-data'
import { patchHeight } from './patch-surface'

/** Ground over a carve point, in metres, that still counts as under it: the patch's own rounding. */
const TOLERANCE = 0.02
/** On the coarse levels, drawn from 1.2 km out. */
const LEVEL_TOLERANCE = 0.05
/** Detail tiles checked, spread over the line; building them all takes minutes. */
const TILES_CHECKED = 48

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const started = performance.now()
const data = await loadWorldData(fetchBytes)
const field = data.field
const plan = data.channels
const index = JSON.parse(readFileSync('public/data/detail/index.json', 'utf8')) as DetailIndex
const tp = index.tilePixels
const n = index.perPixel
const shore = data.shore
const shaped = shapedPixels(field.size, [...data.corridor.tiles, ...shore.lakes, ...shore.rivers, ...data.roadCorridor.shaped], [...shore.fixed, ...shore.channel])
const relief = new ReliefTiles(field, index.grid, tp, n, index.tiles, shaped)
const builder = new LocalChunkBuilder(field, { forest: data.forest, glacier: data.glacier }, { x: -0.45, y: 0.8, z: 0.35 })
builder.detailShape(shaped.slice())
for (const [tr, tc] of index.tiles) {
  const bytes = await fetchBytes(`/data/detail/r${tr}c${tc}.png`)
  relief.add(tr, tc, await decodeDetailTile(bytes.slice(0), index.encoding, index.samples))
  builder.detailData(tr * index.grid + tc, bytes, index.encoding, index.samples)
}
plan.relief = relief
console.log(`world and ${index.tiles.length} relief tiles loaded in ${((performance.now() - started) / 1000).toFixed(1)} s`)

const onTile = (x: number, z: number) => {
  const tc = Math.floor(field.pixelX(x) / tp)
  const tr = Math.floor(field.pixelZ(z) / tp)
  return index.tiles.some(([r, c]) => r === tr && c === tc)
}

// Surfaces: every stream section on a detail tile has one, and both banks stand over it.
{
  let streams = 0
  let known = 0
  let banked = 0
  let rivers = 0
  let riverBanked = 0
  let riverHeld = 0
  for (const ribbon of data.ribbons) {
    for (let s = 0; s < ribbon.widths.length; s++) {
      if (ChannelPlan.uncut(ribbon, s)) continue
      const half = ribbon.widths[s]! / 2
      const cx = ribbon.centres[s * 2]!
      const cz = ribbon.centres[s * 2 + 1]!
      const stream = ribbon.kind !== WATERWAY.river && isSlim(half)
      if (stream && !onTile(cx, cz)) continue
      const w = plan.surface(ribbon, s)
      if (stream) streams++
      else rivers++
      if (Number.isNaN(w)) continue
      if (stream) known++
      const ux = (ribbon.ground[s * 4]! - cx) / half
      const uz = (ribbon.ground[s * 4 + 1]! - cz) / half
      const reach = half + bankRun(ribbon.kind, half)
      const left = plan.natural(cx + ux * reach, cz + uz * reach)
      const right = plan.natural(cx - ux * reach, cz - uz * reach)
      if (!stream && Math.max(left, right) >= w + 0.05) riverHeld++
      if (Math.min(left, right) >= w + 0.05) {
        if (stream) banked++
        else riverBanked++
      }
    }
  }
  check('every stream section on a detail tile has a cut surface', streams > 0 && known === streams, `${known} of ${streams}`)
  check('stream water lies under both its banks', banked >= 0.95 * known, `${banked} of ${known} sections`)
  // On a hillside the downhill bank is lower than any water the heightmap's channel allows; a low bank strip holds it there.
  check('river water lies under both its banks in most places', riverBanked >= 0.65 * rivers, `${riverBanked} of ${rivers} sections`)
  check('river water lies under its higher bank almost everywhere', riverHeld >= 0.95 * rivers, `${riverHeld} of ${rivers} sections`)
}

// Patches: the ground drawn at both spacings stays under every channel point.
{
  const touched = index.tiles.filter(([tr, tc]) => plan.touches(field.worldX(tc * tp), field.worldZ(tr * tp), field.worldX((tc + 1) * tp), field.worldZ((tr + 1) * tp)))
  const every = Math.max(1, Math.floor(touched.length / TILES_CHECKED))
  const picked = touched.filter((_, k) => k % every === 0)
  for (let level = 0; level < DETAIL_STEPS.length; level++) {
    const step = DETAIL_STEPS[level]!
    let points = 0
    let over = 0
    let worst = -Infinity
    let at = ''
    let centres = 0
    let dry = 0
    for (const [tr, tc] of picked) {
      const x0 = field.worldX(tc * tp)
      const z0 = field.worldZ(tr * tp)
      const x1 = field.worldX((tc + 1) * tp)
      const z1 = field.worldZ((tr + 1) * tp)
      const channel = plan.points(x0 - 12, z0 - 12, x1 + 12, z1 + 12, step)
      const arrays = await builder.buildDetail({ tr, tc, level, perPixel: n, tilePixels: tp, centreX: 0, centreZ: 0, channel })
      for (let p = 0; p < channel.length; p += 3) {
        const x = channel[p]!
        const z = channel[p + 1]!
        if (x < x0 || x >= x1 || z < z0 || z >= z1) continue
        const h = patchHeight(field, tp, n, arrays.position, step, tr, tc, x, z)
        if (h === -Infinity) continue
        points++
        const miss = h - channel[p + 2]!
        if (miss > TOLERANCE) over++
        if (miss > worst) {
          worst = miss
          at = `${x.toFixed(0)}, ${z.toFixed(0)}`
        }
      }
      // The water: the drawn ground at each section's centre lies under its surface.
      for (const ribbon of data.ribbons) {
        for (let s = 0; s < ribbon.widths.length; s++) {
          const cx = ribbon.centres[s * 2]!
          const cz = ribbon.centres[s * 2 + 1]!
          if (cx < x0 || cx >= x1 || cz < z0 || cz >= z1 || ChannelPlan.uncut(ribbon, s)) continue
          const w = plan.surface(ribbon, s)
          if (Number.isNaN(w)) continue
          const h = patchHeight(field, tp, n, arrays.position, step, tr, tc, cx, cz)
          if (h === -Infinity) continue
          centres++
          if (h > w - 0.02) dry++
        }
      }
    }
    check(`patches at ${step === 1 ? 'full' : 'half'} spacing stay under the channel profile`, points > 0 && over <= points * 0.005,
      `${over} of ${points} points over by more than ${TOLERANCE * 100} cm, worst ${(worst * 100).toFixed(1)} cm at ${at}, ${picked.length} tiles`)
    check(`patches at ${step === 1 ? 'full' : 'half'} spacing hold the water in the channel`, centres > 0 && dry <= centres * 0.005, `${dry} of ${centres} section centres dry`)
  }
}

// Coarse levels: the half and quarter levels keep under the river channels, as the chunk worker lowers them.
// Past the patches a river lies on the heightmap's channel, not its cut surface.
{
  const corners = [0, 0, 0]
  const weights = [0, 0, 0]
  const coarse = (x: number, z: number) => triangleAt(field, x, z, corners, weights)
  const ribbons = new RibbonIndex(field, CHUNK_PIXELS)
  ribbons.add(plan.riverLines(4), ROAD_COARSEST)
  const levels = new Map<number, Float32Array>()
  for (const step of [2, 4]) {
    let samples = 0
    let over = 0
    let worst = -Infinity
    for (const ribbon of data.ribbons) {
      if (ribbon.kind !== WATERWAY.river) continue
      for (let s = 0; s < ribbon.widths.length; s += 3) {
        if (ChannelPlan.uncut(ribbon, s)) continue
        const x = ribbon.centres[s * 2]!
        const z = ribbon.centres[s * 2 + 1]!
        const cx = Math.floor(field.pixelX(x) / CHUNK_PIXELS)
        const cy = Math.floor(field.pixelZ(z) / CHUNK_PIXELS)
        const key = (cy * 64 + cx) * 8 + step
        let level = levels.get(key)
        if (!level) levels.set(key, (level = levelHeights(field, ribbons, cx, cy, step, CHUNK_PIXELS)))
        const miss = drawnLevelHeight(field, step, x, z, level) - legacySurface(ribbon, s, coarse)
        samples++
        if (miss > LEVEL_TOLERANCE) over++
        worst = Math.max(worst, miss)
      }
    }
    check(`the ${step === 2 ? 'half' : 'quarter'} level keeps under the river water`, samples > 0 && over <= samples * 0.005, `${over} of ${samples} over by more than 5 cm, worst ${(worst * 100).toFixed(0)} cm`)
  }
}

// The profile: a bed under the water, the waterline at the edge, a bank up to the freeboard.
{
  const half = 0.5
  const depth = waterwayDepth(WATERWAY.stream, half)
  const freeboard = channelFreeboard(WATERWAY.stream, half)
  const run = bankRun(WATERWAY.stream, half)
  check('the channel is deepest at its centre', channelProfile(0, half, depth, freeboard, run) < channelProfile(0.3, half, depth, freeboard, run) && channelProfile(0, half, depth, freeboard, run) <= -depth + 1e-6)
  check('the waterline meets the bank at the edge', Math.abs(channelProfile(half, half, depth, freeboard, run)) < 0.05)
  check('the bank reaches its freeboard at the end of its run', Math.abs(channelProfile(half + run, half, depth, freeboard, run) - freeboard) < 1e-6)
}

console.log(failures === 0 ? 'channels: all ok' : `channels: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
