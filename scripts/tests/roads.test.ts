// Run with `npm run test:roads`.
import { readFileSync } from 'node:fs'
import { unpack, type StreetsHeader } from '../../app/engine/data/unpack'
import { ROAD_FLAG, type RoadPiece } from '../../app/engine/roads/network'
import { loadWorldData } from '../../app/engine/world-data'

/** Ground this far over a deck point is hidden by the deck's depth bias, in metres. */
const THROUGH = 0.1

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
console.log(`world loaded in ${((performance.now() - started) / 1000).toFixed(1)} s`)
const field = data.field
const network = data.roads
const protect = data.roadCorridor.protect

function railOrWater(x: number, z: number): boolean {
  const size = field.size
  const i = Math.floor(field.pixelX(x))
  const j = Math.floor(field.pixelZ(z))
  for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
    const c = (j + dj) * size + i + di
    if (protect[c]) return true
  }
  return false
}

{
  let free = 0
  let within = 0
  let wall = 0
  let worstWall = 0
  let all = 0
  let through = 0
  let worstThrough = 0
  let fixed = 0
  let fixedWithin = 0
  for (const piece of network.pieces) {
    for (let i = 0; i < piece.n; i++) {
      const f = piece.flags[i]!
      if (f & (ROAD_FLAG.bridge | ROAD_FLAG.tunnel | ROAD_FLAG.passage)) continue
      const e = piece.half[i]! + piece.shoulder[i]!
      for (const o of [-e, -piece.half[i]! / 2, 0, piece.half[i]! / 2, e]) {
        const x = piece.x[i]! + piece.tz[i]! * o
        const z = piece.z[i]! - piece.tx[i]! * o
        const gap = piece.y[i]! - field.sampleHeight(x, z)
        all++
        if (gap < -THROUGH) {
          through++
          worstThrough = Math.max(worstThrough, -gap)
        }
        if (railOrWater(x, z)) {
          fixed++
          if (gap >= -THROUGH && gap <= 0.5) fixedWithin++
          continue
        }
        free++
        if (gap >= -THROUGH && gap <= 0.5) within++
        else if (gap > 0.5) {
          wall++
          worstWall = Math.max(worstWall, gap)
        }
      }
    }
  }
  const share = within / free
  check('ground stays under the deck', through / all <= 0.0005, `${through} of ${all} points more than ${THROUGH} m over it, worst ${worstThrough.toFixed(2)} m`)
  check('deck within 0.5 m of the ground', share >= 0.94, `${(share * 100).toFixed(1)} % of ${free} points on free ground, ${wall} on walls (worst ${worstWall.toFixed(1)} m); beside the railway and water ${(100 * fixedWithin / fixed).toFixed(1)} % of ${fixed}`)
}

{
  const packed = data.buildings
  const centres = packed.metres('centres').slice()
  const size = packed.metres('size').slice()
  const angle = packed.metres('angle')
  for (const t of network.trims) {
    centres[t.part * 2] = t.x
    centres[t.part * 2 + 1] = t.z
    size[t.part * 2] = t.width
    size[t.part * 2 + 1] = t.depth
  }
  const cell = 50
  const bins = new Map<number, number[]>()
  const key = (cx: number, cz: number) => cx * 100003 + cz
  for (let p = 0; p < centres.length / 2; p++) {
    if (size[p * 2]! <= 0.1) continue
    const k = key(Math.floor(centres[p * 2]! / cell), Math.floor(centres[p * 2 + 1]! / cell))
    const list = bins.get(k)
    if (list) list.push(p)
    else bins.set(k, [p])
  }
  const toPart = (p: number, x: number, z: number): number => {
    const c = Math.cos(angle[p]!)
    const s = Math.sin(angle[p]!)
    const dx = x - centres[p * 2]!
    const dz = z - centres[p * 2 + 1]!
    const u = Math.abs(dx * c + dz * s) - size[p * 2]! / 2
    const v = Math.abs(-dx * s + dz * c) - size[p * 2 + 1]! / 2
    return Math.hypot(Math.max(u, 0), Math.max(v, 0))
  }
  let hits = 0
  let closest = Infinity
  let where = ''
  for (const piece of network.pieces) {
    for (let i = 0; i < piece.n; i++) {
      if (piece.flags[i]! & (ROAD_FLAG.tunnel | ROAD_FLAG.passage)) continue
      const e = piece.half[i]! + piece.shoulder[i]!
      for (let o = -e; o <= e + 1e-6; o += e / 3) {
        const x = piece.x[i]! + piece.tz[i]! * o
        const z = piece.z[i]! - piece.tx[i]! * o
        const cx = Math.floor(x / cell)
        const cz = Math.floor(z / cell)
        for (let a = -1; a <= 1; a++) {
          for (let b = -1; b <= 1; b++) {
            for (const p of bins.get(key(cx + a, cz + b)) ?? []) {
              const d = toPart(p, x, z)
              if (d < closest) {
                closest = d
                where = `${x.toFixed(0)},${z.toFixed(0)}`
              }
              if (d < 0.05) {
                hits++
                if (hits <= 5) console.log(`     house ${p} at ${x.toFixed(1)},${z.toFixed(1)}: section ${i} of a piece, offset ${o.toFixed(2)}, half ${piece.half[i]!.toFixed(2)}, flags ${piece.flags[i]}`)
              }
            }
          }
        }
      }
    }
  }
  check('no house on the road', hits === 0, `${hits} deck points in a house; closest part ${closest.toFixed(2)} m at ${where}; ${network.trims.length} parts trimmed`)

  const kinds = new Map<string, number>()
  for (const c of network.crossings) kinds.set(c.kind, (kinds.get(c.kind) ?? 0) + 1)
  const line = data.line
  let onTrack = 0
  let trackWhere = ''
  for (let k = 0; k + 1 < line.chainages.length; k++) {
    if (line.kinds[k] === 1) continue
    const ax = line.points[k * 3]!
    const az = line.points[k * 3 + 2]!
    for (const piece of network.pieces) {
      if (ax < piece.box[0] || ax > piece.box[2] || az < piece.box[1] || az > piece.box[3]) continue
      for (let i = 0; i < piece.n; i++) {
        if (piece.flags[i]! & (ROAD_FLAG.tunnel | ROAD_FLAG.passage)) continue
        const d = Math.hypot(piece.x[i]! - ax, piece.z[i]! - az)
        if (d > piece.half[i]! + piece.shoulder[i]! + 1.5) continue
        const dy = Math.abs(piece.y[i]! - line.points[k * 3 + 1]!)
        // A bridge over or under is clear; so is a crossing the network settled.
        if (dy > 4.5) continue
        const s = piece.along[i]!
        const near = network.crossings.some((c) => network.pieces[c.piece] === piece && s >= c.from - 10 && s <= c.to + 10)
        if (!near) {
          onTrack++
          trackWhere = `${ax.toFixed(0)},${az.toFixed(0)}`
        }
      }
    }
  }
  check('no track on the road outside its crossings', onTrack === 0, `${onTrack} points${trackWhere ? ' at ' + trackWhere : ''}; crossings ${[...kinds].map(([k, v]) => `${k} ${v}`).join(', ')}`)
}

{
  const main = network.pieces.every((p) => ['primary', 'secondary'].includes(network.header.classes[p.klass] ?? ''))
  check('markings only on main roads: every road body is a main road', main)
  const streets = unpack<StreetsHeader>(await fetchBytes('/data/streets.bin'))
  const { MAIN_ROADS } = await import('../../app/engine/buildings/streets')
  check('village streets draw no lines', MAIN_ROADS.length === 0, `street classes with lines: ${MAIN_ROADS.join(', ') || 'none'} of ${streets.header.classes.length}`)
}

{
  const { galleryRuns } = await import('../../app/engine/roads/furniture')
  let sections = 0
  let covered = 0
  let runs = 0
  for (const piece of network.pieces) {
    const spans = galleryRuns(piece)
    runs += spans.length
    for (let i = 0; i < piece.n; i++) {
      if (!(piece.flags[i]! & ROAD_FLAG.gallery)) continue
      sections++
      const s = piece.along[i]!
      if (spans.some((g) => s >= g.from - 1e-3 && s <= g.to + 1e-3)) covered++
    }
  }
  check('galleries covered', runs > 0 && covered === sections, `${runs} galleries, ${covered} of ${sections} sections under a roof`)
}

{
  const { railChecks, groundChecks } = await import('./roads-rail')
  railChecks(data, check)
  const { clearChecks } = await import('./roads-clear')
  clearChecks(data, check)
  await groundChecks(data, check)
}

{
  const { carGeometries } = await import('../../app/engine/systems/roads/vehicles')
  const { carDetailGeometries } = await import('../../app/engine/systems/roads/car-detail')
  const { VEHICLES } = await import('../../app/engine/roads/traffic')
  const counts = carGeometries().map((g) => g.getAttribute('position').count / 3)
  check('six far car bodies of 200 to 400 triangles', counts.length === 6 && counts.every((c) => c >= 200 && c <= 400), counts.map((c, t) => `${VEHICLES[t]!.name} ${c}`).join(', '))
  const near = carDetailGeometries()
  const nearCounts = near.map((g) => g.getAttribute('position').count / 3)
  check('six near car bodies of 1,500 to 5,000 triangles', nearCounts.every((c) => c >= 1500 && c <= 5000), nearCounts.map((c, t) => `${VEHICLES[t]!.name} ${c}`).join(', '))
  const fits = near.map((g, t) => {
    const v = VEHICLES[t]!
    g.computeBoundingBox()
    const b = g.boundingBox!
    const wheel = g.getAttribute('aWheel')
    const position = g.getAttribute('position')
    let lowestTyre = Infinity
    let wheels = 0
    for (let i = 0; i < wheel.count; i++) {
      if (wheel.getW(i) < 0.5) continue
      wheels++
      lowestTyre = Math.min(lowestTyre, position.getY(i))
    }
    // Mirrors stand out past the body and the bus mirrors ahead of it.
    const long = b.max.x - b.min.x <= v.length + 1
    const wide = b.max.z - b.min.z <= v.width + 0.8
    const tall = Math.abs(b.max.y - v.height) < 0.3
    return long && wide && tall && wheels > 0 && Math.abs(lowestTyre) < 0.01
  })
  check('near bodies fit their size and stand on their tyres', fits.every(Boolean), fits.map((f, t) => `${VEHICLES[t]!.name} ${f ? 'ok' : 'off'}`).join(', '))
  const nans = near.some((g) => [...(g.getAttribute('normal').array as Float32Array)].some((n) => !Number.isFinite(n)))
  check('near bodies have finite normals', !nans)
}

export { failures, network, data }
export type { RoadPiece }
if (process.argv[1]?.endsWith('roads.test.ts')) {
  const { trafficChecks } = await import('./roads-traffic')
  failures += await trafficChecks(data)
  console.log(failures === 0 ? 'all roads checks pass' : `${failures} roads checks failed`)
  process.exit(failures === 0 ? 0 : 1)
}
