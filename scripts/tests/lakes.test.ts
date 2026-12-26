/**
 * Lake beds against the published depths in `water/bathymetry.ts`, on the
 * heights as the game stamps them. Run with `npm run test:lakes`.
 */
import { readFileSync } from 'node:fs'
import { loadWorldData } from '../../app/engine/world-data'
import { ATLAS_METRES } from '../../app/engine/water/depth-atlas'
import { LAKE_FACTS } from '../../app/engine/water/bathymetry'
import { EDGE_KEEP } from '../../app/engine/terrain/shore'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const data = await loadWorldData(fetchBytes)
const { field, atlas, shore } = data
atlas.fillDepth(field)
const names = data.lakes.header.names

/** The outermost heightmap pixels keep the DEM for the far ring, lake or not. */
function atEdge(x: number, z: number): boolean {
  const i = field.pixelX(x)
  const j = field.pixelZ(z)
  return i < EDGE_KEEP + 1 || j < EDGE_KEEP + 1 || i > field.size - EDGE_KEEP - 2 || j > field.size - EDGE_KEEP - 2
}

function railwayOrRiverNear(x: number, z: number): boolean {
  const i = Math.floor(field.pixelX(x))
  const j = Math.floor(field.pixelZ(z))
  for (let b = -1; b <= 2; b++) {
    for (let a = -1; a <= 2; a++) {
      const index = (j + b) * field.size + i + a
      if (shore.fixed.has(index) || shore.channel.has(index)) return true
    }
  }
  return false
}

/** The 20 m grid draws a pit narrower than a quad shallower, so the drawn maximum may fall short of the published one by this share. */
const MAX_SHORT = 0.12
/** Share the drawn mean may miss the fitted mean by. */
const MEAN_MISS = 0.15
/** Metres from the shore past which the bed must lie under the surface: half a 20 m quad, since the bank pixels past the shore lift a quad that spans it. */
const DRY_FROM = 10

let lakesChecked = 0
let worstDry = Infinity
let worstLake = ''
for (let k = 0; k < atlas.rects.length; k++) {
  const r = atlas.rects[k]!
  const name = r.name
  let deepest = 0
  let sum = 0
  let count = 0
  for (let j = 0; j < r.h; j++) {
    for (let i = 0; i < r.w; i++) {
      const t = (r.v + j) * atlas.width + r.u + i
      const d = atlas.shore[t]!
      if (d <= 0) continue
      const x = r.x0 + i * ATLAS_METRES
      const z = r.z0 + j * ATLAS_METRES
      const depth = r.surface - field.sampleHeight(x, z)
      if (atEdge(x, z)) continue
      if (d >= DRY_FROM && !railwayOrRiverNear(x, z) && depth < worstDry) {
        worstDry = depth
        worstLake = `${names[r.lake] || `#${r.lake}`} at ${x.toFixed(0)}, ${z.toFixed(0)}`
      }
      deepest = Math.max(deepest, depth)
      sum += depth
      count++
    }
  }
  const mean = count > 0 ? sum / count : 0
  const facts = LAKE_FACTS[name]
  if (!facts) continue
  lakesChecked++
  const kind = r.grid ? 'measured' : 'shaped'
  console.log(`     ${name}: ${kind}, max ${deepest.toFixed(1)} m (table ${facts.max ?? 'unknown'}, used ${r.maxDepth}), mean ${mean.toFixed(1)} m (target ${r.meanDepth.toFixed(1)}), power ${r.power.toFixed(2)}, ${facts.water}, sight ${r.visibility} m`)
  check(`${name}: deepest point matches the maximum depth`, deepest <= r.maxDepth * 1.02 && deepest >= r.maxDepth * (1 - MAX_SHORT), `${deepest.toFixed(1)} of ${r.maxDepth} m`)
  if (facts.max !== null) check(`${name}: uses the published maximum`, r.maxDepth === facts.max)
  // A measured bed keeps its own mean; Lej da Segl is also cut by the edge of the box.
  if (!r.grid) check(`${name}: mean depth matches the fitted mean`, Math.abs(mean - r.meanDepth) <= r.meanDepth * MEAN_MISS, `${mean.toFixed(1)} of ${r.meanDepth.toFixed(1)} m`)
  else if (facts.mean !== null && name !== 'Lej da Segl') check(`${name}: measured mean near the published mean`, Math.abs(mean - facts.mean) <= facts.mean * 0.2, `${mean.toFixed(1)} of ${facts.mean} m`)
}
check('every lake in the table is in the data', lakesChecked === Object.keys(LAKE_FACTS).filter((n) => names.includes(n)).length && lakesChecked >= 12, `${lakesChecked}`)
check(`every lake bed ${DRY_FROM} m or more from the shore lies under the surface`, worstDry > 0.3, `shallowest ${worstDry.toFixed(2)} m, ${worstLake}`)

const clear = atlas.rects.filter((r) => r.water === 'clear')
const milky = atlas.rects.filter((r) => r.water === 'milky')
check('clear lakes see farther than milky ones', clear.length > 0 && milky.length > 0 && Math.min(...clear.map((r) => r.visibility)) > Math.max(...milky.map((r) => r.visibility)))
check('Lago Bianco is milky, Lago di Poschiavo clear, Lej da Staz a bog lake', LAKE_FACTS['Lago Bianco']!.water === 'milky' && LAKE_FACTS['Lago di Poschiavo']!.water === 'clear' && LAKE_FACTS['Lej da Staz']!.water === 'moor')

console.log(failures === 0 ? 'PASS' : `FAIL: ${failures} check(s)`)
process.exit(failures === 0 ? 0 : 1)
