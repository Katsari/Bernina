#!/usr/bin/env node
/**
 * Fails if any asset group is over its brotli size budget. Node's zlib at quality 5 is the same
 * encoder as `brotli -q 5`, which this machine lacks.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants } from 'node:zlib'

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const KB = 1024
const MB = 1024 * 1024

/** `limit` is bytes after compression; an entry names files by directory and predicate, or sums other entries. */
const BUDGETS = [
  {
    key: 'bundle',
    label: 'JS bundle (Three.js, app, Draco decoder)',
    limit: 1.3 * MB,
    dir: '.output/public',
    // The Draco decoder is served from this site rather than a CDN, so its
    // wrapper (.js) and its WebAssembly both count as code the page downloads.
    match: (p) => p.endsWith('.js') || p.endsWith('.mjs') || p.endsWith('.wasm'),
  },
  {
    key: 'heightmap',
    label: 'Heightmap, 64 tiles of 256 by 256, and the far ring',
    limit: 3.5 * MB,
    dir: 'public/data/heightmap',
    // The far ring is the same DEM, coarser and wider, loaded after the first
    // frame like the tiles, so it spends the same budget.
    match: (p) => (p.startsWith('tiles/') && p.endsWith('.png')) || p === 'far.png',
  },
  {
    key: 'heightmap-low',
    label: 'Low-res heightmap 512 by 512',
    limit: 250 * KB,
    dir: 'public/data/heightmap',
    match: (p) => /(^|\/)low(-res)?\.png$/.test(p),
  },
  {
    key: 'track',
    label: 'Track, stations, rivers, peak and village names',
    limit: 200 * KB,
    dir: 'public/data',
    match: (p) => /^(track|stations|rivers)\.bin$/.test(p) || p === 'places.json',
  },
  {
    key: 'water',
    label: 'Lakes, lake beds and glaciers',
    limit: 150 * KB,
    dir: 'public/data',
    match: (p) => /^(lakes|bathymetry|glaciers)\.bin$/.test(p),
  },
  {
    key: 'forests',
    label: 'Forest polygons',
    limit: 800 * KB,
    dir: 'public/data',
    match: (p) => p === 'forests.bin',
  },
  {
    key: 'buildings',
    label: 'Buildings, streets, paths and main roads',
    limit: 1.2 * MB,
    dir: 'public/data',
    match: (p) => p === 'buildings.bin' || p === 'building-heights.bin' || p === 'streets.bin' || p === 'roads.bin',
  },
  {
    key: 'models',
    label: 'All glTF models together (Draco)',
    limit: 3 * MB,
    dir: 'public/models',
    // `fixtures/` holds the test models `npm run models` generates. They are
    // git-ignored and never served, so they must not spend the budget.
    match: (p) => !p.startsWith('fixtures/') && /\.(glb|gltf|bin)$/.test(p),
  },
  {
    key: 'audio',
    label: 'Audio',
    limit: 1 * MB,
    dir: 'public/audio',
    match: () => true,
  },
  {
    key: 'map',
    label: 'Map sheet and names',
    limit: 1 * MB,
    dir: 'public/data/map',
    match: () => true,
  },
  {
    key: 'relief',
    label: 'Ground shape bake',
    limit: 1 * MB,
    dir: 'public/data',
    match: (p) => p === 'relief.png',
  },
  {
    key: 'land-cover',
    label: 'Land cover',
    limit: 3 * MB,
    dir: 'public/data',
    match: (p) => p === 'landcover.png',
  },
  {
    // The painted ground, plants, brush, clouds and colour tables, WebP and .cube.
    key: 'painted-kit',
    label: 'Painted kit textures',
    limit: 8 * MB,
    dir: 'public/textures/painterly',
    match: () => true,
  },
  {
    // swissALTI3D tiles, streamed near the camera and never in the first frame: total only.
    key: 'detail-terrain',
    label: 'Detail terrain, swissALTI3D tiles',
    limit: 12 * MB,
    dir: 'public/data/detail',
    match: () => true,
  },
  {
    // The page shell carries the loading screen inline (skyline, band,
    // lettering subset), so it paints before any other request returns.
    key: 'shell',
    label: 'Page shell with the loading screen',
    limit: 40 * KB,
    dir: '.output/public',
    match: (p) => p === 'index.html',
  },
  {
    // The loading screen's rendered frames, one per palette; a visit fetches one.
    key: 'loading',
    label: 'Loading screen frames',
    limit: 400 * KB,
    dir: 'public/loading',
    match: (p) => p.endsWith('.webp'),
  },
  {
    // Not a served group of its own. Counted inside `models` too, and listed
    // separately only because the first frame needs the dragon and nothing else.
    key: 'dragon',
    label: '  of which the dragon',
    limit: 3 * MB,
    dir: 'public/models',
    match: (p) => /^dragon[./-]/.test(p),
  },
  {
    // The loader's own first-frame list (`app/engine/data/first-frame.json`), with the largest
    // `nearestTiles` tiles as the worst case.
    key: 'first-frame-files',
    label: '  first-frame files and nearest tiles',
    limit: 4 * MB,
    firstFrame: true,
  },
  {
    key: 'first-frame',
    label: 'Total to first playable frame (worst case)',
    limit: 8 * MB,
    sum: ['bundle', 'first-frame-files', 'dragon'],
  },
  {
    key: 'total',
    label: 'Total for everything',
    limit: 64 * MB,
    sum: [
      'bundle',
      'heightmap',
      'heightmap-low',
      'track',
      'water',
      'forests',
      'buildings',
      'models',
      'audio',
      'relief',
      'land-cover',
      'painted-kit',
      'detail-terrain',
      'map',
      'shell',
      'loading',
    ],
  },
]

function walk(dir) {
  const out = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

function compressedSize(file) {
  const raw = readFileSync(file)
  const compressed = brotliCompressSync(raw, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 5,
      [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
    },
  })
  return compressed.length
}

function measure(entry) {
  const base = resolve(root, entry.dir)
  let exists = true
  try {
    statSync(base)
  } catch {
    exists = false
  }
  if (!exists) return { bytes: 0, files: 0, present: false }

  let bytes = 0
  let files = 0
  for (const file of walk(base)) {
    const rel = relative(base, file).split('\\').join('/')
    if (!entry.match(rel)) continue
    bytes += compressedSize(file)
    files++
  }
  return { bytes, files, present: files > 0 }
}

function human(bytes) {
  if (bytes >= MB) return `${(bytes / MB).toFixed(2)} MB`
  if (bytes >= KB) return `${(bytes / KB).toFixed(1)} KB`
  return `${bytes} B`
}

/**
 * A second guard behind the plugin in `nuxt.config.ts`: a rewrite that stopped matching would put
 * 278 KB of unused Draco copies back while the total still passed.
 *
 * @returns 1 if any stray copy was found, 0 otherwise.
 */
function reportStrayDracoCopies() {
  const nuxtDir = resolve(root, '.output/public/_nuxt')
  const stray = walk(nuxtDir)
    .map((file) => relative(nuxtDir, file).split('\\').join('/'))
    .filter((rel) => /(^|\/)draco/i.test(rel))
  if (stray.length === 0) return 0

  console.error(
    `\n${stray.length} stray Draco file(s) in .output/public/_nuxt:\n` +
      stray.map((rel) => `  _nuxt/${rel}`).join('\n') +
      '\nThe site serves its decoder from /draco/, so these are never fetched.' +
      '\nCheck the bernina-draco-from-public-only plugin in nuxt.config.ts.',
  )
  return 1
}

function measureFirstFrameFiles() {
  const manifest = JSON.parse(readFileSync(resolve(root, 'app/engine/data/first-frame.json'), 'utf8'))
  let bytes = 0
  let files = 0
  for (const path of manifest.files) {
    bytes += compressedSize(resolve(root, 'public' + path))
    files++
  }
  const tiles = walk(resolve(root, 'public/data/heightmap/tiles'))
    .filter((file) => file.endsWith('.png'))
    .map((file) => compressedSize(file))
    .sort((a, b) => b - a)
    .slice(0, manifest.nearestTiles)
  for (const size of tiles) bytes += size
  files += tiles.length
  return { bytes, files, present: files > 0 }
}

/** Under `nuxt dev` the JS is unbundled, so a dev shot's data bytes are added to the built bundle instead. */
function measuredFirstFrame(bundleBytes) {
  const shots = walk(resolve(root, 'renders'))
    .filter((file) => file.endsWith('.json'))
    .map((file) => ({ file, time: statSync(file).mtimeMs }))
    .sort((a, b) => b.time - a.time)
  for (const { file } of shots) {
    let json
    try {
      json = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    const first = json.firstFrame
    if (!first || !json.worldView) continue
    const bytes = first.served === 'built' ? first.brotliBytes : first.dataBrotliBytes + bundleBytes
    return { bytes, file: relative(root, file), served: first.served, files: first.files }
  }
  return null
}

const results = new Map()

for (const entry of BUDGETS) {
  if (entry.sum) continue
  results.set(entry.key, { entry, ...(entry.firstFrame ? measureFirstFrameFiles() : measure(entry)) })
}

for (const entry of BUDGETS) {
  if (!entry.sum) continue
  let bytes = 0
  let files = 0
  let present = false
  for (const key of entry.sum) {
    const part = results.get(key)
    if (!part) continue
    bytes += part.bytes
    files += part.files
    present ||= part.present
  }
  results.set(entry.key, { entry, bytes, files, present })
}

const rows = []
let failed = 0

for (const entry of BUDGETS) {
  const result = results.get(entry.key)
  const over = result.bytes > entry.limit
  if (over) failed++
  rows.push({
    Asset: entry.label,
    Size: result.present ? human(result.bytes) : 'not present',
    Limit: human(entry.limit),
    Used: entry.limit > 0 && result.present
      ? `${Math.round((result.bytes / entry.limit) * 100)}%`
      : '-',
    Files: result.files,
    Status: over ? 'OVER' : result.present ? 'ok' : 'skipped',
  })
}

console.log('Size budget, brotli quality 5, as served\n')
console.table(rows)

if (!results.get('bundle').present) {
  console.log('\nNote: no build output found. Run `npm run build` first to check the JS bundle.')
}

const measured = measuredFirstFrame(results.get('bundle').bytes)
if (measured) {
  const over = measured.bytes > 4 * MB
  console.log(
    `\nFirst frame as fetched: ${human(measured.bytes)} of ${human(4 * MB)} ` +
      `(${measured.files} files, ${measured.served} server, ${measured.file}) ${over ? 'OVER' : 'ok'}`,
  )
  if (over) failed++
} else {
  console.log('\nFirst frame as fetched: no world shot JSON yet. Run `npm run shots -- alpgrum --built`.')
}

failed += reportStrayDracoCopies()

if (failed > 0) {
  console.error(`\n${failed} budget(s) over the limit.`)
  process.exit(1)
}

console.log('\nAll budgets pass.')
