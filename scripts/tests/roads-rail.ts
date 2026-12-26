/** Road and railway checks for `roads.test.ts`, over the whole line. */
import { readFileSync } from 'node:fs'
import { planStreets } from '../../app/engine/buildings/streets'
import { postPlacements, railPlacements, pierPlacements } from '../../app/engine/roads/furniture'
import { RAIL_BENCH, ROAD_FLAG, type RoadPiece } from '../../app/engine/roads/network'
import { heightfieldFromLow, TILES, tilePath, writeTile } from '../../app/engine/terrain/heightfield'
import type { WorldData } from '../../app/engine/world-data'
import type { BuildingsHeader, Packed, StreetsHeader } from '../../app/engine/data/unpack'

type Check = (label: string, ok: boolean, detail?: string) => void

/** A thing this far over or under the rail passes it on a bridge, in metres. */
const APART_Y = 4.5
/** Slack for the simplified centre lines and the quantised widths, in metres. */
const SLACK = 0.3
/** Road sections this near a level crossing, along the road, may close in on the rail, in metres. */
const CROSSING_APPROACH = 40
/** A street at more than this angle to the rail crosses it, in degrees, and keeps its width within `STREET_CROSSING` metres. */
const CROSSING_ANGLE = 20
const STREET_CROSSING = 12
/** A street with the rail this near its centre, along it, carries the train, in metres. */
const STREET_SHARE = 1.5
/** A lone point this far over or under all its neighbours is a spike, in metres. */
const SPIKE = 3
/** A bench edge steeper than `CLIFF` rise per metre, and `CLIFF_OVER` steeper than the natural ground there, is a cliff. */
const CLIFF = 1.5
const CLIFF_OVER = 1
/** Most change of grade over 10 m: everywhere at worst and at the 99th percentile, then on village roads. */
const BEND_WORST = 0.08
const BEND_P99 = 0.05
const VILLAGE_BEND_WORST = 0.06
const VILLAGE_BEND_P99 = 0.04

interface Nearest {
  d: number
  y: number
  tx: number
  tz: number
}

function railIndex(data: WorldData): (x: number, z: number) => Nearest | null {
  const line = data.line
  const pts = line.points
  const cell = 40
  const grid = new Map<number, number[]>()
  const key = (cx: number, cz: number) => cx * 100003 + cz
  for (let k = 0; k + 1 < line.chainages.length; k++) {
    if (line.kinds[k] === 1 && line.kinds[k + 1] === 1) continue
    const cx = Math.floor(pts[k * 3]! / cell)
    const cz = Math.floor(pts[k * 3 + 2]! / cell)
    const list = grid.get(key(cx, cz))
    if (list) list.push(k)
    else grid.set(key(cx, cz), [k])
  }
  return (x, z) => {
    let best: Nearest | null = null
    const cx = Math.floor(x / cell)
    const cz = Math.floor(z / cell)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const k of grid.get(key(cx + dx, cz + dz)) ?? []) {
          const ax = pts[k * 3]!
          const az = pts[k * 3 + 2]!
          const sx = pts[k * 3 + 3]! - ax
          const sz = pts[k * 3 + 5]! - az
          const l2 = sx * sx + sz * sz || 1
          const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
          const d = Math.hypot(x - ax - t * sx, z - az - t * sz)
          if (best && d >= best.d) continue
          const l = Math.sqrt(l2)
          best = { d, y: pts[k * 3 + 1]! + (pts[k * 3 + 4]! - pts[k * 3 + 1]!) * t, tx: sx / l, tz: sz / l }
        }
      }
    }
    return best
  }
}

export function railChecks(data: WorldData & { streets: Packed<StreetsHeader>; buildings: Packed<BuildingsHeader> }, check: Check): void {
  const network = data.roads
  const nearest = railIndex(data)
  const where = (x: number, z: number) => `${x.toFixed(0)},${z.toFixed(0)}`

  {
    const levels = network.crossings.filter((c) => c.kind === 'level')
    let sections = 0
    let short = 0
    let worst = Infinity
    let worstAt = ''
    for (const [p, piece] of network.pieces.entries()) {
      for (let i = 0; i < piece.n; i++) {
        const f = piece.flags[i]!
        if (f & (ROAD_FLAG.tunnel | ROAD_FLAG.passage | ROAD_FLAG.street)) continue
        const r = nearest(piece.x[i]!, piece.z[i]!)
        if (!r || Math.abs(piece.y[i]! - r.y) > APART_Y) continue
        const s = piece.along[i]!
        if (levels.some((c) => c.piece === p && s >= c.from - CROSSING_APPROACH && s <= c.to + CROSSING_APPROACH)) continue
        sections++
        const gap = r.d - piece.half[i]! - piece.shoulder[i]!
        if (gap < worst) {
          worst = gap
          worstAt = where(piece.x[i]!, piece.z[i]!)
        }
        if (gap < RAIL_BENCH - SLACK) short++
      }
    }
    const street = network.pieces.reduce((sum, piece) => sum + countFlag(piece, ROAD_FLAG.street), 0)
    check(
      'road verges keep off the rail bench',
      short === 0,
      `${short} of ${sections} sections beside the rail closer than ${RAIL_BENCH} m, least ${worst.toFixed(2)} m at ${worstAt}; ${levels.length} level crossings, ${(street * 2.5 / 1000).toFixed(2)} km with the train in the street`,
    )
  }

  {
    const onBench = (x: number, y: number, z: number, reach: number) => {
      const r = nearest(x, z)
      return !!r && r.d < RAIL_BENCH + reach - 0.05 && Math.abs(y - r.y) < APART_Y
    }
    const counts: string[] = []
    let total = 0
    const posts = postPlacements(network)
    const rails = railPlacements(network)
    const lamps = network.lamps
    let piers = 0
    let pierHits = 0
    for (const piece of network.pieces) {
      for (const pl of pierPlacements(piece, (x, z) => network.offRail(x, data.field.sampleHeight(x, z), z, 2.25))) {
        piers++
        if (onBench(pl.x, data.field.sampleHeight(pl.x, pl.z), pl.z, 2.25)) pierHits++
      }
    }
    for (const [name, list, reach] of [['posts', posts, 0], ['guard rails', rails, 2], ['lamps', lamps, 0]] as const) {
      let hits = 0
      let at = ''
      for (const pl of list) {
        if (onBench(pl.x, pl.y, pl.z, reach)) {
          hits++
          at = where(pl.x, pl.z)
        }
      }
      total += hits
      counts.push(`${name} ${hits} of ${list.length}${at ? ' (' + at + ')' : ''}`)
    }
    total += pierHits
    counts.push(`piers ${pierHits} of ${piers}`)
    check('no road furniture on the rail bench', total === 0, counts.join(', '))

    const stretches = planStreets(data.streets)
    let checked = 0
    let hits = 0
    let hitAt = ''
    for (const st of stretches) {
      const n = st.half.length
      const cross = new Float32Array(n).fill(Infinity)
      const info: (Nearest | null)[] = []
      for (let k = 0; k < n; k++) {
        const x = st.centre[k * 2]!
        const z = st.centre[k * 2 + 1]!
        const r = nearest(x, z)
        info.push(r)
        if (!r || r.d >= st.half[k]! + RAIL_BENCH) continue
        const a = Math.max(k - 1, 0)
        const b = Math.min(k + 1, n - 1)
        const hx = st.centre[b * 2]! - st.centre[a * 2]!
        const hz = st.centre[b * 2 + 1]! - st.centre[a * 2 + 1]!
        const cos = Math.abs(hx * r.tx + hz * r.tz) / (Math.hypot(hx, hz) || 1)
        if (cos < Math.cos((CROSSING_ANGLE * Math.PI) / 180)) cross[k] = 0
      }
      for (let k = 0; k < n; k++) {
        const r = info[k]
        if (!r) continue
        const x = st.centre[k * 2]!
        const z = st.centre[k * 2 + 1]!
        if (Math.abs(data.field.sampleHeight(x, z) - r.y) > APART_Y + 1) continue
        checked++
        if (r.d >= st.half[k]! + RAIL_BENCH - SLACK || r.d < STREET_SHARE) continue
        let atCrossing = false
        for (let q = 0; q < n && !atCrossing; q++) atCrossing = cross[q] === 0 && Math.abs(st.along[q]! - st.along[k]!) <= STREET_CROSSING + 3
        const endsHere = [0, n - 1].some((e) => (info[e]?.d ?? Infinity) < st.half[e]! + RAIL_BENCH && Math.abs(st.along[e]! - st.along[k]!) <= STREET_CROSSING)
        if (atCrossing || endsHere) continue
        hits++
        hitAt = where(x, z)
      }
    }
    check('no street or path on the rail bench outside crossings', hits === 0, `${hits} of ${checked} cross-sections${hitAt ? ', last at ' + hitAt : ''}`)
  }

  {
    const all: number[] = []
    const village: number[] = []
    let worstAt = ''
    let worst = 0
    let villageAt = ''
    let villageWorst = 0
    for (const piece of network.pieces) {
      const length = piece.along[piece.n - 1]!
      for (let s = 10; s + 10 <= length; s += 2) {
        const i = sectionOf(piece, s)
        if (piece.flags[i]! & ROAD_FLAG.tunnel) continue
        const change = Math.abs(heightAt(piece, s + 10) - 2 * heightAt(piece, s) + heightAt(piece, s - 10)) / 10
        all.push(change)
        if (piece.flags[i]! & ROAD_FLAG.village) {
          village.push(change)
          if (change > villageWorst) {
            villageWorst = change
            villageAt = where(piece.x[i]!, piece.z[i]!)
          }
        }
        if (change > worst) {
          worst = change
          worstAt = where(piece.x[i]!, piece.z[i]!)
        }
      }
    }
    const pct = (list: number[], q: number) => [...list].sort((a, b) => a - b)[Math.floor(q * (list.length - 1))]!
    check(
      'road profiles bend gently: change of grade over 10 m',
      worst <= BEND_WORST && pct(all, 0.99) <= BEND_P99,
      `worst ${(worst * 100).toFixed(1)} % at ${worstAt}, 99th percentile ${(pct(all, 0.99) * 100).toFixed(1)} % (limits ${BEND_WORST * 100} and ${BEND_P99 * 100} %)`,
    )
    check(
      'village roads are even: change of grade over 10 m',
      villageWorst <= VILLAGE_BEND_WORST && pct(village, 0.99) <= VILLAGE_BEND_P99,
      `worst ${(villageWorst * 100).toFixed(1)} % at ${villageAt}, 99th percentile ${(pct(village, 0.99) * 100).toFixed(1)} % over ${village.length} samples (limits ${VILLAGE_BEND_WORST * 100} and ${VILLAGE_BEND_P99 * 100} %)`,
    )
  }
}

export async function groundChecks(data: WorldData, check: Check): Promise<void> {
  const fetchBytes = async (path: string) => {
    const b = readFileSync(`public${path}`)
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
  }
  const natural = await heightfieldFromLow(await fetchBytes('/data/heightmap/low.png'))
  for (let r = 0; r < TILES.grid; r++) for (let c = 0; c < TILES.grid; c++) await writeTile(natural, r, c, await fetchBytes(tilePath(r, c)))
  const field = data.field
  const size = field.size
  const m = field.metresPerPixel
  const h = field.heights
  const g = natural.heights
  const bed = new Uint8Array(size * size)
  const shaped = new Uint8Array(size * size)
  // Water and the gullies under rail bridges hold their own shapes: a
  // river channel or a gully beside a bench is a bank, not a spike.
  const water = new Uint8Array(size * size)
  // Ground raised over a tunnel may stand high over the next pass below it.
  const cover = new Uint8Array(size * size)
  for (const c of data.shore.channel) water[c] = 1
  for (const lake of data.shore.lakes) if (lake) for (const c of lake.indices) water[c] = 1
  for (const tile of data.corridor.tiles) {
    for (let n = 0; n < tile.indices.length; n++) {
      shaped[tile.indices[n]!] = 1
      if (tile.modes[n] === 1) bed[tile.indices[n]!] = 1
      if (tile.modes[n] === 4) water[tile.indices[n]!] = 1
      if (tile.modes[n] === 3) cover[tile.indices[n]!] = 1
    }
  }
  const roadBed = new Uint8Array(size * size)
  for (const tile of data.roadCorridor.tiles) {
    for (let n = 0; n < tile.indices.length; n++) {
      shaped[tile.indices[n]!] = 1
      if (tile.modes[n] === 1) bed[tile.indices[n]!] = roadBed[tile.indices[n]!] = 1
    }
    for (const c of tile.grade) shaped[c] = 1
  }
  const ring = [-size - 1, -size, -size + 1, -1, 1, size - 1, size, size + 1]
  const lone = (a: Float32Array, k: number) => {
    let hi = -Infinity
    let lo = Infinity
    for (const d of ring) {
      hi = Math.max(hi, a[k + d]!)
      lo = Math.min(lo, a[k + d]!)
    }
    return Math.max(a[k]! - hi, lo - a[k]!)
  }
  let points = 0
  let spikes = 0
  let spikeAt = ''
  let edges = 0
  let cliffs = 0
  let cliffAt = ''
  for (let j = 1; j < size - 1; j++) {
    for (let i = 1; i < size - 1; i++) {
      const k = j * size + i
      if (!shaped[k] || water[k]) continue
      points++
      if (lone(h, k) > SPIKE && lone(g, k) < SPIKE / 3) {
        spikes++
        if (spikes <= 5) spikeAt += ` ${field.worldX(i).toFixed(0)},${field.worldZ(j).toFixed(0)} (${(h[k]! - g[k]!).toFixed(1)} m)`
      }
      if (!roadBed[k]) continue
      for (const d of [-1, 1, -size, size]) {
        const q = k + d
        if (bed[q] || water[q] || cover[q]) continue
        edges++
        const slope = Math.abs(h[q]! - h[k]!) / m
        if (slope > CLIFF && slope > Math.abs(g[q]! - g[k]!) / m + CLIFF_OVER) {
          cliffs++
          if (cliffs <= 5) cliffAt += ` ${field.worldX(q % size).toFixed(0)},${field.worldZ(Math.floor(q / size)).toFixed(0)}`
        }
      }
    }
  }
  check('no spikes in the shaped ground', spikes === 0, `${spikes} of ${points} shaped points over or under all neighbours by ${SPIKE} m${spikeAt ? ', at' + spikeAt : ''}`)
  check('no cliffs beside road benches', cliffs === 0, `${cliffs} of ${edges} road bed edges steeper than ${CLIFF} and ${CLIFF_OVER} over the natural ground${cliffAt ? ', at' + cliffAt : ''}`)
}

function countFlag(piece: RoadPiece, flag: number): number {
  let n = 0
  for (let i = 0; i < piece.n; i++) if (piece.flags[i]! & flag) n++
  return n
}

function sectionOf(piece: RoadPiece, s: number): number {
  let lo = 0
  let hi = piece.n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (piece.along[mid]! <= s) lo = mid
    else hi = mid
  }
  return lo
}

function heightAt(piece: RoadPiece, s: number): number {
  const i = sectionOf(piece, s)
  const j = Math.min(i + 1, piece.n - 1)
  const span = piece.along[j]! - piece.along[i]! || 1
  const t = Math.min(1, Math.max(0, (s - piece.along[i]!) / span))
  return piece.y[i]! + (piece.y[j]! - piece.y[i]!) * t
}
