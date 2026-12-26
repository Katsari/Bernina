// Railway crossings are settled here, where the railway's final profile is known:
// a level crossing meets the rail head, a road bridge clears the catenary.
import type { Packed, RoadsHeader } from '../data/unpack'
import type { TrackLine } from '../track/line'

export const ROAD_FLAG = {
  bridge: 1,
  tunnel: 2,
  gallery: 4,
  village: 8,
  oneway: 16,
  narrow: 32,
  passage: 64,
  /** The train runs in the street here. */
  street: 128,
} as const

export const HIDDEN = ROAD_FLAG.tunnel | ROAD_FLAG.passage

export const SECTION_STEP = 2.5
/** Rail head over the railway's curve, in metres (`RAIL_TOP` in `models/consist.ts`). */
const RAIL_HEAD = 0.2
/** A level crossing's deck sits this far under the rail head, so the rails show. */
const CROSSING_SINK = 0.02
/** Least clearance from a road deck up to the rail head under it, and from a road up to a rail bridge's curve, in metres. */
const OVER_RAIL = 6.5
const UNDER_RAIL = 5.2
/** Most grade a crossing ramp takes, and its shortest half-length, in metres. */
const RAMP_GRADE = 0.07
const RAMP_MIN = 25
/** Most change of grade a ramp adds, per metre, on top of the road's own profile. */
const RAMP_BEND = 0.002
/** Half a coach and its swing on curves. */
const RAIL_REACH = 1.6

export interface RoadPiece {
  n: number
  x: Float32Array
  y: Float32Array
  z: Float32Array
  tx: Float32Array
  tz: Float32Array
  /** Asphalt half-width and the verge or gutter beyond it, in metres. */
  half: Float32Array
  shoulder: Float32Array
  /** Lane centre offset from the centre line, in metres; 0 where cars drive in the middle. */
  lane: Float32Array
  flags: Uint8Array
  sides: Uint8Array
  along: Float32Array
  klass: number
  /** Index into `RoadNetwork.rings` for a piece of a roundabout, else -1. */
  ring: number
  headOpen: boolean
  tailOpen: boolean
  box: [number, number, number, number]
}

export interface RouteDef {
  parts: { piece: number; reversed: boolean }[]
  trimStart: number
  trimEnd: number
}

export interface StreetLamp {
  x: number
  z: number
  y: number
  heading: number
}

/** Size 0 when the part was cleared. */
export interface PartTrim {
  part: number
  x: number
  z: number
  width: number
  depth: number
}

export interface RailCrossing {
  piece: number
  from: number
  to: number
  kind: 'level' | 'over' | 'under' | 'street'
}

/** A roundabout: its centre and its centre line's radius, in metres. Traffic goes round it counterclockwise seen from above. */
export interface RoadRing {
  x: number
  z: number
  radius: number
}

export interface RoadNetwork {
  pieces: RoadPiece[]
  rings: RoadRing[]
  routes: RouteDef[]
  lamps: StreetLamp[]
  trims: PartTrim[]
  crossings: RailCrossing[]
  header: RoadsHeader
  /** Always true when the network was planned without the line. */
  offRail: (x: number, y: number, z: number, reach?: number) => boolean
}

/** Half-width of the railway's bench from its centre, in metres: ballast foot, drain and masts (`RAIL_BENCH` in `scripts/roads.py`). */
export const RAIL_BENCH = 2.8
const RAIL_APART_Y = 4.5

export function planRoads(packed: Packed<RoadsHeader>, line: TrackLine | null): RoadNetwork {
  const coords = packed.metres('coords')
  const offsets = packed.raw.offsets as Int32Array
  const halves = packed.metres('half')
  const lanes = packed.metres('lane')
  const flags = packed.raw.flags as Uint8Array
  const sides = packed.raw.sides as Uint8Array
  const klass = packed.raw.klass as Uint8Array
  const ends = packed.raw.ends as Uint8Array
  const ringOf = packed.raw.ring as Uint8Array | undefined
  const { shoulder, villageShoulder } = packed.header
  const pieces: RoadPiece[] = []
  for (let p = 0; p < packed.header.count; p++) {
    const a = offsets[p]!
    const b = offsets[p + 1]!
    const xs: number[] = []
    const ys: number[] = []
    const zs: number[] = []
    const hs: number[] = []
    const ls: number[] = []
    const fs: number[] = []
    const ss: number[] = []
    for (let v = a; v < b; v++) {
      const last = v === b - 1
      const x0 = coords[v * 3]!
      const y0 = coords[v * 3 + 1]!
      const z0 = coords[v * 3 + 2]!
      const steps = last ? 1 : Math.max(1, Math.ceil(Math.hypot(coords[v * 3 + 3]! - x0, coords[v * 3 + 5]! - z0) / SECTION_STEP))
      for (let k = 0; k < steps; k++) {
        const t = k / steps
        const w = last ? 0 : 1
        xs.push(x0 + (coords[v * 3 + 3 * w]! - x0) * t)
        ys.push(y0 + (coords[v * 3 + 1 + 3 * w]! - y0) * t)
        zs.push(z0 + (coords[v * 3 + 2 + 3 * w]! - z0) * t)
        hs.push(halves[v]! + (halves[v + w]! - halves[v]!) * t)
        ls.push(lanes[v]! + (lanes[v + w]! - lanes[v]!) * t)
        fs.push(flags[v]!)
        ss.push(sides[v]!)
      }
    }
    const n = xs.length
    const piece: RoadPiece = {
      n,
      x: Float32Array.from(xs),
      y: Float32Array.from(ys),
      z: Float32Array.from(zs),
      tx: new Float32Array(n),
      tz: new Float32Array(n),
      half: Float32Array.from(hs),
      shoulder: new Float32Array(n),
      lane: Float32Array.from(ls),
      flags: Uint8Array.from(fs),
      sides: Uint8Array.from(ss),
      along: new Float32Array(n),
      klass: klass[p]!,
      ring: (ringOf?.[p] ?? 0) - 1,
      headOpen: (ends[p]! & 1) !== 0,
      tailOpen: (ends[p]! & 2) !== 0,
      box: [Infinity, Infinity, -Infinity, -Infinity],
    }
    for (let i = 0; i < n; i++) {
      const pi = Math.max(0, i - 1)
      const qi = Math.min(n - 1, i + 1)
      const dx = piece.x[qi]! - piece.x[pi]!
      const dz = piece.z[qi]! - piece.z[pi]!
      const l = Math.hypot(dx, dz) || 1
      piece.tx[i] = dx / l
      piece.tz[i] = dz / l
      piece.along[i] = i === 0 ? 0 : piece.along[i - 1]! + Math.hypot(piece.x[i]! - piece.x[i - 1]!, piece.z[i]! - piece.z[i - 1]!)
      piece.shoulder[i] = piece.flags[i]! & ROAD_FLAG.village ? villageShoulder : shoulder
      const r = piece.half[i]! + piece.shoulder[i]! + 1
      piece.box[0] = Math.min(piece.box[0], piece.x[i]! - r)
      piece.box[1] = Math.min(piece.box[1], piece.z[i]! - r)
      piece.box[2] = Math.max(piece.box[2], piece.x[i]! + r)
      piece.box[3] = Math.max(piece.box[3], piece.z[i]! + r)
    }
    pieces.push(piece)
  }

  const routeOffsets = packed.raw.routeOffsets as Int32Array
  const routeParts = packed.raw.routeParts as Int32Array
  const routeTrim = packed.metres('routeTrim')
  const routes: RouteDef[] = []
  for (let r = 0; r < packed.header.routes; r++) {
    const parts: RouteDef['parts'] = []
    for (let k = routeOffsets[r]!; k < routeOffsets[r + 1]!; k++) {
      parts.push({ piece: routeParts[k]! >> 1, reversed: (routeParts[k]! & 1) === 1 })
    }
    routes.push({ parts, trimStart: routeTrim[r * 2]!, trimEnd: routeTrim[r * 2 + 1]! })
  }

  const offRail = line ? railClearance(line) : () => true
  const before = pieces.map((p) => p.y.slice())
  const crossings = line ? settleRailCrossings(pieces, line) : []
  if (crossings.length > 0) rejoinEnds(pieces, before)

  const lampXZ = packed.metres('lamps')
  const lampHeading = packed.metres('lampHeading')
  const lamps: StreetLamp[] = []
  for (let k = 0; k < lampHeading.length; k++) {
    const x = lampXZ[k * 2]!
    const z = lampXZ[k * 2 + 1]!
    const y = nearestDeck(pieces, x, z)
    if (offRail(x, y, z)) lamps.push({ x, z, y, heading: lampHeading[k]! })
  }

  const trimParts = packed.raw.trimParts as Int32Array
  const trimRects = packed.metres('trimRects')
  const trims: PartTrim[] = []
  for (let k = 0; k < trimParts.length; k++) {
    trims.push({ part: trimParts[k]!, x: trimRects[k * 4]!, z: trimRects[k * 4 + 1]!, width: trimRects[k * 4 + 2]!, depth: trimRects[k * 4 + 3]! })
  }
  const rings = (packed.header.rings ?? []).map(([x, z, radius]) => ({ x, z, radius }))
  return { pieces, rings, routes, lamps, trims, crossings, header: packed.header, offRail }
}

/** Open track and bridges count, tunnels do not. */
export function railClearance(line: TrackLine): RoadNetwork['offRail'] {
  const cell = 40
  const grid = new Map<number, number[]>()
  const key = (cx: number, cz: number) => cx * 100003 + cz
  const pts = line.points
  const count = line.chainages.length
  for (let k = 0; k + 1 < count; k++) {
    if (line.kinds[k] === 1 && line.kinds[k + 1] === 1) continue
    const cx = Math.floor(pts[k * 3]! / cell)
    const cz = Math.floor(pts[k * 3 + 2]! / cell)
    const list = grid.get(key(cx, cz))
    if (list) list.push(k)
    else grid.set(key(cx, cz), [k])
  }
  return (x, y, z, reach = 0) => {
    const cx = Math.floor(x / cell)
    const cz = Math.floor(z / cell)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const k of grid.get(key(cx + dx, cz + dz)) ?? []) {
          const ax = pts[k * 3]!
          const az = pts[k * 3 + 2]!
          const sx = pts[k * 3 + 3]! - ax
          const sz = pts[k * 3 + 5]! - az
          const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / (sx * sx + sz * sz || 1)))
          if (Math.hypot(x - ax - t * sx, z - az - t * sz) >= RAIL_BENCH + reach) continue
          const railY = pts[k * 3 + 1]! + (pts[k * 3 + 4]! - pts[k * 3 + 1]!) * t
          if (Math.abs(y - railY) < RAIL_APART_Y) return false
        }
      }
    }
    return true
  }
}

/** Load time only: it scans every piece. */
export function nearestDeck(pieces: RoadPiece[], x: number, z: number): number {
  let best = Infinity
  let y = 0
  for (const p of pieces) {
    if (x < p.box[0] - 30 || x > p.box[2] + 30 || z < p.box[1] - 30 || z > p.box[3] + 30) continue
    for (let i = 0; i < p.n; i++) {
      const d = (p.x[i]! - x) ** 2 + (p.z[i]! - z) ** 2
      if (d < best) {
        best = d
        y = p.y[i]!
      }
    }
  }
  return y
}

/** A rail tunnel under a road asks nothing. */
function settleRailCrossings(pieces: RoadPiece[], line: TrackLine): RailCrossing[] {
  const cell = 40
  const grid = new Map<number, number[]>()
  const key = (cx: number, cz: number) => cx * 100003 + cz
  const pts = line.points
  const count = line.chainages.length
  for (let k = 0; k + 1 < count; k++) {
    const cx = Math.floor(pts[k * 3]! / cell)
    const cz = Math.floor(pts[k * 3 + 2]! / cell)
    const list = grid.get(key(cx, cz))
    if (list) list.push(k)
    else grid.set(key(cx, cz), [k])
  }
  const crossings: RailCrossing[] = []
  pieces.forEach((piece, p) => {
    const events: { along: number; target: number; mode: 1 | -1 | 0; kind: RailCrossing['kind'] }[] = []
    for (let i = 0; i < piece.n; i++) {
      const x = piece.x[i]!
      const z = piece.z[i]!
      let best = Infinity
      let bestK = -1
      let bestT = 0
      const cx = Math.floor(x / cell)
      const cz = Math.floor(z / cell)
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = grid.get(key(cx + dx, cz + dz))
          if (!list) continue
          for (const k of list) {
            const ax = pts[k * 3]!
            const az = pts[k * 3 + 2]!
            const bx = pts[k * 3 + 3]!
            const bz = pts[k * 3 + 5]!
            const sx = bx - ax
            const sz = bz - az
            const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / (sx * sx + sz * sz || 1)))
            const d = Math.hypot(x - ax - t * sx, z - az - t * sz)
            if (d < best) {
              best = d
              bestK = k
              bestT = t
            }
          }
        }
      }
      if (bestK < 0 || best > piece.half[i]! + piece.shoulder[i]! + RAIL_REACH) continue
      const kind = line.kinds[bestT < 0.5 ? bestK : bestK + 1]!
      if (kind === 1) continue
      const railY = pts[bestK * 3 + 1]! + (pts[bestK * 3 + 4]! - pts[bestK * 3 + 1]!) * bestT
      const f = piece.flags[i]!
      if (f & (ROAD_FLAG.tunnel | ROAD_FLAG.passage)) continue
      const head = railY + RAIL_HEAD - CROSSING_SINK
      // Where the train runs in the street, road and rail share one deck, bridges included.
      if (f & ROAD_FLAG.street) events.push({ along: piece.along[i]!, target: head, mode: 0, kind: 'street' })
      else if (f & ROAD_FLAG.bridge) events.push({ along: piece.along[i]!, target: railY + RAIL_HEAD + OVER_RAIL, mode: 1, kind: 'over' })
      else if (kind === 2) events.push({ along: piece.along[i]!, target: railY - UNDER_RAIL, mode: -1, kind: 'under' })
      else events.push({ along: piece.along[i]!, target: head, mode: 0, kind: 'level' })
    }
    let run: RailCrossing | null = null
    for (const e of events) {
      if (run && run.kind === e.kind && e.along - run.to <= 10) run.to = e.along
      else {
        run = { piece: p, from: e.along, to: e.along, kind: e.kind }
        crossings.push(run)
      }
    }
    for (const e of events) {
      const i = sectionAt(piece, e.along)
      const miss = e.target - piece.y[i]!
      if ((e.mode === 1 && miss <= 0) || (e.mode === -1 && miss >= 0)) continue
      const reach = rampReach(miss)
      for (let k = 0; k < piece.n; k++) {
        const d = Math.abs(piece.along[k]! - e.along)
        if (d >= reach) continue
        const t = 1 - d / reach
        const w = t * t * (3 - 2 * t)
        const want = piece.y[k]! + miss * w
        // Ramps of neighbouring events overlap; each keeps what the stricter one asked.
        if (e.mode === 1) piece.y[k] = Math.max(piece.y[k]!, want)
        else if (e.mode === -1) piece.y[k] = Math.min(piece.y[k]!, want)
        else piece.y[k] = want
      }
    }
  })
  return crossings
}

/** So the decks join without a step where a ramp moved one piece's end. */
function rejoinEnds(pieces: RoadPiece[], before: Float32Array[]): void {
  const groups = new Map<string, { piece: number; end: number }[]>()
  pieces.forEach((p, i) => {
    for (const end of [0, p.n - 1]) {
      const k = `${Math.round(p.x[end]! * 2)},${Math.round(p.z[end]! * 2)}`
      const list = groups.get(k)
      if (list) list.push({ piece: i, end })
      else groups.set(k, [{ piece: i, end }])
    }
  })
  for (const members of groups.values()) {
    if (members.length < 2) continue
    let lead = members[0]!
    let moved = 0
    for (const m of members) {
      const d = Math.abs(pieces[m.piece]!.y[m.end]! - before[m.piece]![m.end]!)
      if (d > moved) {
        moved = d
        lead = m
      }
    }
    if (moved < 0.01) continue
    const target = pieces[lead.piece]!.y[lead.end]!
    for (const m of members) {
      const p = pieces[m.piece]!
      const miss = target - p.y[m.end]!
      if (Math.abs(miss) < 0.01) continue
      const reach = rampReach(miss)
      const from = p.along[m.end]!
      for (let k = 0; k < p.n; k++) {
        const d = Math.abs(p.along[k]! - from)
        if (d >= reach) continue
        const t = 1 - d / reach
        p.y[k] = p.y[k]! + miss * t * t * (3 - 2 * t)
      }
    }
  }
}

/** Steepest grade is 1.5 miss / reach, sharpest bend 6 miss / reach squared. */
function rampReach(miss: number): number {
  const m = Math.abs(miss)
  return Math.max(RAMP_MIN, (1.5 * m) / RAMP_GRADE, Math.sqrt((6 * m) / RAMP_BEND))
}

export function sectionAt(piece: RoadPiece, along: number): number {
  let lo = 0
  let hi = piece.n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (piece.along[mid]! <= along) lo = mid
    else hi = mid
  }
  return lo
}
