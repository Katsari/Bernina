/**
 * Writes `app/engine/waterfalls/sites.json`: the waterfalls `findFalls` finds
 * on the served data in `public/data/`. Rerun after `npm run data`;
 * `npm run test:falls` fails while the file is stale.
 *
 *   npm run falls
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { loadWorldData } from '../app/engine/world-data'
import { findFallsIn } from '../app/engine/waterfalls/sites'

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const data = await loadWorldData(fetchBytes)
const sites = findFallsIn(data)
const lines = sites.map((s) => JSON.stringify(s))
writeFileSync('app/engine/waterfalls/sites.json', `[\n${lines.join(',\n')}\n]\n`)
for (const s of sites) console.log(`${s.name.padEnd(32)} drop ${s.drop.toFixed(1).padStart(6)} m  length ${((s.points.length / 2 - 1) * 5).toString().padStart(4)} m  width ${s.width} m`)
console.log(`${sites.length} falls`)
