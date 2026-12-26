/**
 * Round-trip check: the TypeScript reader must agree with what pack.py wrote.
 * Run with `npx tsx scripts/tests/unpack.test.ts` after `npm run data`.
 */
import { readFileSync, existsSync } from 'node:fs'

import { unpack, type BuildingsHeader, type PolygonHeader, type TrackHeader } from '../../app/engine/data/unpack'
import type { MapMeta } from '../../app/data/map'

function load(path: string) {
  const buf = readFileSync(path)
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const track = unpack<TrackHeader>(load('public/data/track.bin'))
check('track kind', track.header.kind === 'track')
check('track relation is the Berninabahn', track.header.relation === 89842)
check(
  'track length 58 to 64 km',
  track.header.lengthMetres > 58_000 && track.header.lengthMetres < 64_000,
  `${(track.header.lengthMetres / 1000).toFixed(2)} km`,
)
const pts = track.metres('points')
check('points are a multiple of 3', pts.length % 3 === 0, `${pts.length / 3} points`)
const dist = track.metres('distances')
check('one distance per point', dist.length === pts.length / 3)
check(
  'distances rise by the resample step',
  Math.abs(dist[1] - dist[0] - track.header.resampleMetres) < 0.2,
)
check('first station is St. Moritz', track.header.stations[0].name.startsWith('St. Moritz'))
check('last station is Tirano', track.header.stations.at(-1)!.name.startsWith('Tirano'))
check('tunnels are ordered and non-empty', track.header.tunnels.every((t, i, a) => t.end > t.start && (i === 0 || t.start >= a[i - 1].end)))

for (const [file, minCount] of [['lakes.bin', 1], ['glaciers.bin', 1], ['forests.bin', 1], ['rivers.bin', 1]] as const) {
  const path = `public/data/${file}`
  if (!existsSync(path)) {
    check(`${file} present`, false, 'missing, run npm run data')
    continue
  }
  const p = unpack<PolygonHeader>(load(path))
  const offsets = p.raw.offsets as Int32Array
  const coords = p.metres('coords')
  check(`${file} count matches offsets`, p.header.count === offsets.length - 1, `${p.header.count}`)
  check(`${file} offsets end at the coordinate count`, offsets[offsets.length - 1] === coords.length / 2)
  check(`${file} has at least ${minCount}`, p.header.count >= minCount)
  if (file === 'forests.bin') checkNoForestWedges(coords, offsets)
}

/**
 * A multipolygon closed across a gap in its boundary shows up as an edge
 * kilometres long. Real forest edges in the box stay under about 1 km; edges
 * along the world box border are skipped because clipping makes them long.
 */
function checkNoForestWedges(coords: Float32Array | Float64Array, offsets: Int32Array) {
  const limit = 1500
  const half = JSON.parse(readFileSync('public/data/heightmap.json', 'utf8')).world.sizeMetres / 2 - 5
  const onBorder = (a: number, b: number) => Math.abs(a) > half && Math.abs(b) > half
  const wedges: string[] = []
  for (let k = 0; k < offsets.length - 1; k++) {
    const start = offsets[k]!
    const end = offsets[k + 1]!
    for (let i = start; i < end; i++) {
      const j = i + 1 < end ? i + 1 : start
      const ax = coords[2 * i]!, az = coords[2 * i + 1]!
      const bx = coords[2 * j]!, bz = coords[2 * j + 1]!
      if (onBorder(ax, bx) || onBorder(az, bz)) continue
      const length = Math.hypot(bx - ax, bz - az)
      if (length > limit) {
        wedges.push(`#${k} ${Math.round(length)} m at ${Math.round(ax)},${Math.round(az)}`)
        break
      }
    }
  }
  check(`forests.bin has no edge over ${limit} m (broken wedge rings)`, wedges.length === 0, wedges.slice(0, 5).join('; '))
}

if (existsSync('public/data/buildings.bin')) {
  const b = unpack<BuildingsHeader>(load('public/data/buildings.bin'))
  const centres = b.metres('centres')
  const height = b.metres('height')
  check('buildings count matches centres', centres.length / 2 === b.header.count, `${b.header.count}`)
  check('every building has a positive height', height.every((h) => h > 0))
  check('some buildings carry a height tag', b.header.withHeightTag > 0, `${b.header.withHeightTag}`)
} else {
  check('buildings.bin present', false, 'missing, run npm run data')
}

/** Width and height from a WebP file's header: lossy (VP8), lossless (VP8L) or extended (VP8X). */
function webpSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null
  const chunk = buf.toString('ascii', 12, 16)
  if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff }
  if (chunk === 'VP8L') {
    const bits = buf.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
  }
  if (chunk === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 }
  return null
}

if (existsSync('public/data/map/map.json')) {
  const meta = JSON.parse(readFileSync('public/data/map/map.json', 'utf8')) as MapMeta
  const world = JSON.parse(readFileSync('public/data/heightmap.json', 'utf8')).world as { sizeMetres: number }
  const half = world.sizeMetres / 2
  const e = meta.extent
  check('map extent is the world box', [e.maxX, e.maxZ, -e.minX, -e.minZ].every((v) => Math.abs(v - half) < 0.01), JSON.stringify(e))
  check('map metres per pixel match its size', Math.abs(meta.metresPerPixel * meta.size - world.sizeMetres) < 0.01)
  const imagePath = `public/data/map/${meta.image}`
  const dims = existsSync(imagePath) ? webpSize(readFileSync(imagePath)) : null
  check('map sheet is a WebP of the size map.json names', dims !== null && dims.width === meta.size && dims.height === meta.size, JSON.stringify(dims))
  check('map sheet at least 2000 px for a sharp 1080p view', meta.size >= 2000, `${meta.size}`)
  check('every map label inside the sheet', meta.labels.every((l) => l.x > e.minX && l.x < e.maxX && l.z > e.minZ && l.z < e.maxZ))
  check('map labels ordered by rank', meta.labels.every((l, i, a) => i === 0 || l.rank >= a[i - 1]!.rank))
  const stationNames = meta.labels.filter((l) => l.kind === 'station').map((l) => l.name)
  check('every station is on the map', track.header.stations.every((s) => stationNames.includes(s.name)), `${stationNames.length} of ${track.header.stations.length}`)
  const tirano = track.header.stations.at(-1)!
  const tiranoLabel = meta.labels.find((l) => l.kind === 'station' && l.name === tirano.name)
  check('map stations sit where track.bin puts them', !!tiranoLabel && Math.hypot(tiranoLabel.x - tirano.world[0]!, tiranoLabel.z - tirano.world[2]!) < 1)
  const bernina = meta.labels.find((l) => l.kind === 'peak' && l.name === 'Piz Bernina')
  check('Piz Bernina named with its height', bernina?.ele === 4049, JSON.stringify(bernina))
  const passes = meta.labels.filter((l) => l.kind === 'pass')
  check('the Bernina pass is named', passes.some((l) => /Bernina/.test(l.name)), passes.slice(0, 3).map((l) => l.name).join(', '))
  for (const kind of ['town', 'village', 'lake', 'glacier'] as const) check(`map names ${kind}s`, meta.labels.some((l) => l.kind === kind))
  const firstPeak = meta.labels.findIndex((l) => l.kind === 'peak')
  const firstHamlet = meta.labels.findIndex((l) => l.kind === 'hamlet')
  check('stations and towns outrank hamlets', meta.labels.findIndex((l) => l.kind === 'town') < firstHamlet && firstPeak < firstHamlet)
} else {
  check('map.json present', false, 'missing, run npm run data:offline -- --map-only')
}

console.log(failures === 0 ? '\nall checks pass' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
