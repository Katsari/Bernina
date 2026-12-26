/**
 * The OSM ways of one waterway are chained before resampling, so a river is
 * one strip with no seam. Each cross-section is laid at the highest ground
 * under it, so the terrain never shows through the water. Where a river meets
 * a lake its last stretch blends into lake water and the end fades out.
 */
import { BufferAttribute, BufferGeometry } from 'three'
import type { Packed, PolygonHeader } from '../data/unpack'
import { WORLD } from '../geo'
import type { Heightfield } from '../terrain/heightfield'
import { postPlacements } from '../roads/furniture'
import { ROAD_FLAG, type RoadNetwork } from '../roads/network'
import type { TrackLine } from '../track/line'
import { FALL_SITES, type FallSite } from '../waterfalls/sites'
import { ATLAS_METRES, type DepthAtlas } from './depth-atlas'
import { channelSpeeds, flowCoordinates, glacialShare } from './flow'
import { riverFlowSpeed } from './flow'
import { DRAWN_RIVER_NAMES, MAX_WIDTH, SLIM_STEEP, WATERWAY, isSlim, profileWidth, riverProfiles, waterwayBank, waterwayDepth, waterwayHalfWidth, waterwayLift } from './river-width'
import { fitBounds } from '../bounds'

/** Spacing of the cross-sections along the line, in metres, per `WATERWAY` kind. */
const STEPS = [8, 5]
const BEND_REACH = 3
const BEND_FROM = 0.08
const BEND_FULL = 0.35

/** -1 to 1: positive when the line turns left, throwing the current against the right bank. */
export function bendAt(xs: ArrayLike<number>, zs: ArrayLike<number>, i: number, n: number): number {
  const a = Math.max(0, i - BEND_REACH)
  const b = Math.min(n - 1, i + BEND_REACH)
  if (a === i || b === i) return 0
  const inX = xs[i]! - xs[a]!
  const inZ = zs[i]! - zs[a]!
  const outX = xs[b]! - xs[i]!
  const outZ = zs[b]! - zs[i]!
  const turn = Math.atan2(inX * outZ - inZ * outX, inX * outX + inZ * outZ)
  const left = -turn
  const t = Math.min(Math.max((Math.abs(left) - BEND_FROM) / (BEND_FULL - BEND_FROM), 0), 1)
  return Math.sign(left) * t * t * (3 - 2 * t)
}
/** Height of the ribbon over the highest ground sample under it, in metres. */
export const LIFT = 0.3
const STEEP_FROM = 0.04
const STEEP_FULL = 0.14
/** Metres past a lake's shore the ribbon reaches, so its end has room to fade out. */
const INSIDE = 14
/** OSM often stops a waterway short of the lake; an end this close, in metres, is carried on into it. */
const MOUTH_REACHES = [24, 8]
const BLEND = 30
const FREE_FADE = [16, 6]
/** Way ends closer than this, in metres, are one waterway running on; the gap between them is drawn as water. */
const JOIN = 8
const CONFLUENCE_REACH = 30
/** A tributary's water where it meets the other stays this far under that one's surface, in metres, so they never fight. */
const CONFLUENCE_UNDER = 0.05
/** Metres past the ribbon's end the lake's foam stays held back: the DEM waterline can lie inside the mapped shore. */
const CALM_REACH = 40
/** Metres from open track's centre line to the water: the ballast foot is about 2.4 m out. A crossing runs through a culvert. */
export const TRACK_CLEAR = 4
/** Narrowest half-width kept beside the track, a road or a waterfall, in metres, per kind; nearer than that the section is dropped. */
const MIN_HALF = [1.5, 0.5]
const MIN_RUN = [16, 8]
const CULVERT_FADE = [6, 3]
/** Water under a bridge stays this far under the curve, in metres: the deck underside is 1.4 m down. */
export const UNDER_DECK = 1.7
/** Metres from a road's verge to the water, so no car or lamp stands in it; a crossing away from a bridge is a culvert. */
export const ROAD_CLEAR = 0.6
export const UNDER_ROAD_DECK = 1.4
/** A section this close to a bridge axis, in metres, can reach under its deck: widest half, deck half-width, one step. */
const DECK_REACH = MAX_WIDTH / 2 + 2.3 + STEPS[0]!
/** Rise of the water's cap per metre away from a bridge, over the river's own fall, and the metres it reaches. */
const CAP_SLOPE = 0.03
const CAP_REACH = 80
const FALL_CLEAR = 3
const CHUNK_GRID = 8

export interface RiverRibbon {
  name: string
  kind: number
  /** Terrain chunk every section of a stream ribbon lies in, or -1 for the rivers, which span the box. */
  chunk: number
  geometry: BufferGeometry
  ground: Float32Array
  widths: Float32Array
  centres: Float32Array
  grid: Map<number, number[]>
  /** Per cross-section, how far it has turned into lake water (0 to 1), and that lake's surface, or NaN. */
  mouth: Float32Array
  lakeY: Float32Array
  ceiling: Float32Array
  /** Per cross-section, the highest the water may stand, sloping gently to pass under a low deck; NaN where no bridge is near. */
  cap: Float32Array
  next: Uint8Array
  /** Per cross-section, water depth at the centre line and bank height over the water, in metres. */
  depth: Float32Array
  bank: Float32Array
  /** At a confluence, the waterway it runs into and that one's nearest cross-section; -1 elsewhere. */
  joinSection: Int32Array
  joinRibbon: (RiverRibbon | null)[]
  box: Float32Array
  /** Per cross-section, one bit per `ACROSS` sample that lies on the railway's bed or embankment, set by `terrain/shore.ts`. */
  onRailway: Uint8Array
}

export interface DrawnGround {
  height(x: number, z: number): number
}

/** Tunnel points are left out, since a river may run over a tunnel. */
export class TrackNear {
  private readonly cells = new Map<number, number[]>()
  /** Distance, kind (0 open, 2 bridge) and rail curve height of the last `find`. */
  distance = Infinity
  kind = 0
  y = 0

  constructor(private readonly line: TrackLine) {
    const p = line.points
    for (let k = 0; k < line.chainages.length; k++) {
      if (line.kinds[k] === 1) continue
      const key = cellKey(p[k * 3]!, p[k * 3 + 2]!)
      let list = this.cells.get(key)
      if (!list) this.cells.set(key, (list = []))
      list.push(k)
    }
  }

  /** Lowest rail curve height of a bridge point within `reach` metres, or the last `find` height when none. */
  lowestBridge(x: number, z: number, reach: number): number {
    const p = this.line.points
    const cx = Math.floor(x / GRID_CELL)
    const cz = Math.floor(z / GRID_CELL)
    let y = this.y
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const k of this.cells.get((cx + dx) * 100003 + cz + dz) ?? []) {
          if (this.line.kinds[k] === 2 && Math.hypot(p[k * 3]! - x, p[k * 3 + 2]! - z) < reach) y = Math.min(y, p[k * 3 + 1]!)
        }
      }
    }
    return y
  }

  find(x: number, z: number): void {
    const p = this.line.points
    const cx = Math.floor(x / GRID_CELL)
    const cz = Math.floor(z / GRID_CELL)
    this.distance = Infinity
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const k of this.cells.get((cx + dx) * 100003 + cz + dz) ?? []) {
          const d = Math.hypot(p[k * 3]! - x, p[k * 3 + 2]! - z)
          if (d < this.distance) {
            this.distance = d
            this.kind = this.line.kinds[k]!
            this.y = p[k * 3 + 1]!
          }
        }
      }
    }
  }
}

/** Tunnel sections, and lamps on a bridge, are left out. */
class RoadNear {
  private readonly cells = new Map<number, number[]>()
  private readonly points = new Map<number, number[]>()
  distance = Infinity
  reach = 0
  bridge = false
  /** Lowest road surface of a bridge the last `find` can reach under, or NaN. */
  bridgeY = NaN
  /**
   * Room across the flow from the last `find` to the nearest lamp or post:
   * the distance off the river's line for one within a step along it, else
   * the straight distance.
   */
  pointDistance = Infinity

  constructor(private readonly network: RoadNetwork) {
    network.pieces.forEach((piece, p) => {
      for (let k = 0; k + 1 < piece.n; k++) {
        if (piece.flags[k]! & ROAD_FLAG.tunnel) continue
        const key = cellKey((piece.x[k]! + piece.x[k + 1]!) / 2, (piece.z[k]! + piece.z[k + 1]!) / 2)
        let list = this.cells.get(key)
        if (!list) this.cells.set(key, (list = []))
        list.push(p, k)
      }
    })
    const add = (x: number, z: number) => {
      const key = cellKey(x, z)
      let list = this.points.get(key)
      if (!list) this.points.set(key, (list = []))
      list.push(x, z)
    }
    for (const lamp of network.lamps) {
      this.find(lamp.x, lamp.z, 1, 0)
      if (!this.bridge) add(lamp.x, lamp.z)
    }
    for (const post of postPlacements(network)) add(post.x, post.z)
  }

  find(x: number, z: number, tx: number, tz: number): void {
    const cx = Math.floor(x / GRID_CELL)
    const cz = Math.floor(z / GRID_CELL)
    this.distance = Infinity
    this.pointDistance = Infinity
    this.bridgeY = NaN
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const points = this.points.get((cx + dx) * 100003 + cz + dz)
        for (let e = 0; points && e < points.length; e += 2) {
          const ox = points[e]! - x
          const oz = points[e + 1]! - z
          const along = ox * tx + oz * tz
          const room = Math.abs(along) <= STEPS[0]! ? Math.abs(ox * tz - oz * tx) : Math.hypot(ox, oz)
          if (room < this.pointDistance) this.pointDistance = room
        }
        const list = this.cells.get((cx + dx) * 100003 + cz + dz)
        if (!list) continue
        for (let e = 0; e < list.length; e += 2) {
          const piece = this.network.pieces[list[e]!]!
          const k = list[e + 1]!
          const ax = piece.x[k]!
          const az = piece.z[k]!
          const sx = piece.x[k + 1]! - ax
          const sz = piece.z[k + 1]! - az
          const l2 = sx * sx + sz * sz
          const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * sx + (z - az) * sz) / l2)) : 0
          const d = Math.hypot(x - ax - t * sx, z - az - t * sz)
          const reach = piece.half[k]! + piece.shoulder[k]!
          const bridge = (piece.flags[k]! & ROAD_FLAG.bridge) !== 0
          const y = piece.y[k]! + (piece.y[k + 1]! - piece.y[k]!) * t
          if (bridge && d < reach + MAX_WIDTH / 2 + STEPS[0]! && !(y >= this.bridgeY)) this.bridgeY = y
          if (d < this.distance) {
            this.distance = d
            this.reach = reach
            this.bridge = bridge
          }
        }
      }
    }
  }
}

class FallNear {
  private readonly cells = new Map<number, number[]>()

  constructor(private readonly falls: FallSite[]) {
    falls.forEach((fall, f) => {
      for (let k = 0; k + 1 < fall.points.length; k += 2) {
        const key = cellKey(fall.points[k]!, fall.points[k + 1]!)
        let list = this.cells.get(key)
        if (!list) this.cells.set(key, (list = []))
        list.push(f, k)
      }
    })
  }

  room(x: number, z: number): number {
    const cx = Math.floor(x / GRID_CELL)
    const cz = Math.floor(z / GRID_CELL)
    let room = Infinity
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = this.cells.get((cx + dx) * 100003 + cz + dz)
        for (let e = 0; list && e < list.length; e += 2) {
          const fall = this.falls[list[e]!]!
          const k = list[e + 1]!
          const d = Math.hypot(fall.points[k]! - x, fall.points[k + 1]! - z) - fall.width / 2 - FALL_CLEAR
          if (d < room) room = d
        }
      }
    }
    return room
  }
}

/**
 * Splits a run where it comes too near open track, a road or a waterfall, and
 * returns per point the widest half-width that keeps clear (Infinity when far)
 * and the water's ceiling under a bridge deck (NaN when not under one).
 */
function clearOfWays(
  run: Run,
  kind: number,
  minHalf: number,
  near: TrackNear | null,
  roads: RoadNear | null,
  falls: FallNear | null,
): Part[] {
  const parts: Part[] = []
  let part: (typeof parts)[number] | null = null
  for (let i = 0; i < run.xs.length; i++) {
    let limit = Infinity
    let ceiling = NaN
    let roadCeiling = NaN
    if (near) {
      near.find(run.xs[i]!, run.zs[i]!)
      const onBridge = near.kind === 2 && near.distance < DECK_REACH
      // The deck climbs along the line, so the lowest rail over any part of the water sets the ceiling.
      if (onBridge) ceiling = near.lowestBridge(run.xs[i]!, run.zs[i]!, waterwayHalfWidth(kind, 0, run.tag[i]!) + 3) - UNDER_DECK
      else limit = near.distance - TRACK_CLEAR
    }
    if (roads) {
      const i0 = Math.max(0, i - 1)
      const i1 = Math.min(run.xs.length - 1, i + 1)
      const fx = run.xs[i1]! - run.xs[i0]!
      const fz = run.zs[i1]! - run.zs[i0]!
      const fl = Math.hypot(fx, fz) || 1
      roads.find(run.xs[i]!, run.zs[i]!, fx / fl, fz / fl)
      // A stream under a road passes in a pipe: a road bridge's deck is too
      // low over the ground to show a stream's water under it.
      if (!Number.isNaN(roads.bridgeY) && kind === WATERWAY.river) {
        const under = roads.bridgeY - UNDER_ROAD_DECK
        ceiling = Number.isNaN(ceiling) ? under : Math.min(ceiling, under)
        roadCeiling = under
      } else if (!roads.bridge || kind !== WATERWAY.river) {
        limit = Math.min(limit, roads.distance - roads.reach - ROAD_CLEAR)
      }
      limit = Math.min(limit, roads.pointDistance - ROAD_CLEAR)
    }
    if (falls) limit = Math.min(limit, falls.room(run.xs[i]!, run.zs[i]!))
    if (limit < minHalf) {
      if (part) {
        part.cutEnd = true
        parts.push(part)
        part = null
      }
      continue
    }
    part ??= { run: { xs: [], zs: [], sh: [], rect: [], tag: [] }, limit: [], ceiling: [], roadCeiling: [], cutStart: i > 0 || run.cutStart === true, cutEnd: false }
    part.run.xs.push(run.xs[i]!)
    part.run.zs.push(run.zs[i]!)
    part.run.sh.push(run.sh[i]!)
    part.run.rect.push(run.rect[i]!)
    part.run.tag.push(run.tag[i]!)
    part.limit.push(limit)
    part.ceiling.push(ceiling)
    part.roadCeiling.push(roadCeiling)
  }
  if (part) {
    part.cutEnd = run.cutEnd === true
    parts.push(part)
  }
  return parts.filter((p) => p.run.xs.length >= 2)
}

interface Part {
  run: Run
  limit: number[]
  ceiling: number[]
  roadCeiling: number[]
  cutStart: boolean
  cutEnd: boolean
}

/** Cell size of the lookup grid, in metres. Wider than any ribbon. */
const GRID_CELL = 50

function cellKey(x: number, z: number): number {
  return Math.floor(x / GRID_CELL) * 100003 + Math.floor(z / GRID_CELL)
}

/** Metres under a river's surface, or negative outside every ribbon. Allocates nothing. */
export function riverDepthAt(ribbon: RiverRibbon, x: number, y: number, z: number): number {
  const b = ribbon.box
  if (x < b[0]! || z < b[1]! || x > b[2]! || z > b[3]!) return -1
  const position = ribbon.geometry.getAttribute('position') as BufferAttribute
  let depth = -1
  const cx = Math.floor(x / GRID_CELL)
  const cz = Math.floor(z / GRID_CELL)
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const list = ribbon.grid.get((cx + dx) * 100003 + cz + dz)
      if (!list) continue
      for (let k = 0; k < list.length; k++) {
        const s = list[k]!
        const ox = ribbon.centres[s * 2]! - x
        const oz = ribbon.centres[s * 2 + 1]! - z
        const half = ribbon.widths[s]! / 2
        if (ox * ox + oz * oz > half * half) continue
        const d = position.getY(s * 2) - y
        if (d > depth) depth = d
      }
    }
  }
  return depth
}

const HOUSE_CLEAR = 0.4
/** A waterway is narrowed for houses down to this half-width, in metres, per kind; a house still in the water then has to go. */
const HOUSE_MIN_HALF = [1.5, 0.5]

export function joinedToNext(ribbon: RiverRibbon, s: number): boolean {
  return ribbon.next[s] === 1
}

/**
 * Narrows the ribbons so the water stays `HOUSE_CLEAR` from every house.
 * Moves vertices in x and z only; the heights need `resnap` afterwards.
 *
 * @returns How many cross-sections were narrowed.
 */
export function narrowForHouses(
  ribbons: RiverRibbon[],
  inHouse: (x: number, z: number, margin: number) => boolean,
  /** False when no house stands within `reach` metres of (x, z) on either axis; true when unsure. */
  housesNear: (x: number, z: number, reach: number) => boolean = () => true,
): number {
  let narrowed = 0
  for (const ribbon of ribbons) {
    const position = ribbon.geometry.getAttribute('position') as BufferAttribute
    const g = ribbon.ground
    const c = ribbon.centres
    const n = ribbon.widths.length
    const least = HOUSE_MIN_HALF[ribbon.kind] ?? HOUSE_MIN_HALF[0]!
    const allowed = Float32Array.from(ribbon.widths, (w) => w / 2)
    let changed = false
    for (let s = 0; s < n; s++) {
      const half = ribbon.widths[s]! / 2
      if (half <= least) continue
      const ux = (g[s * 4]! - c[s * 2]!) / half
      const uz = (g[s * 4 + 1]! - c[s * 2 + 1]!) / half
      let along = 0
      for (const other of [s - 1, s + 1]) {
        if (other >= 0 && other < n) along = Math.max(along, Math.abs(c[other * 2]! - c[s * 2]!), Math.abs(c[other * 2 + 1]! - c[s * 2 + 1]!))
      }
      if (!housesNear(c[s * 2]!, c[s * 2 + 1]!, half + along / 2 + HOUSE_CLEAR)) continue
      for (const t of [-0.5, -0.25, 0, 0.25, 0.5]) {
        const other = t < 0 ? s - 1 : s + 1
        if (t !== 0 && (other < 0 || other >= n || !joinedToNext(ribbon, Math.min(s, other)))) continue
        const f = Math.abs(t)
        const x = c[s * 2]! + (t === 0 ? 0 : (c[other * 2]! - c[s * 2]!) * f)
        const z = c[s * 2 + 1]! + (t === 0 ? 0 : (c[other * 2 + 1]! - c[s * 2 + 1]!) * f)
        for (let d = 0; d <= half; d += 0.25) {
          if (!inHouse(x + ux * d, z + uz * d, HOUSE_CLEAR) && !inHouse(x - ux * d, z - uz * d, HOUSE_CLEAR)) continue
          const room = Math.max(least, d - 0.25)
          allowed[s] = Math.min(allowed[s]!, room)
          if (t !== 0) allowed[other] = Math.min(allowed[other]!, room)
          break
        }
      }
    }
    for (let s = 0; s < n; s++) {
      const half = ribbon.widths[s]! / 2
      const next = allowed[s]!
      if (next >= half) continue
      const ux = (g[s * 4]! - c[s * 2]!) / half
      const uz = (g[s * 4 + 1]! - c[s * 2 + 1]!) / half
      const lx = c[s * 2]! + ux * next
      const lz = c[s * 2 + 1]! + uz * next
      const rx = c[s * 2]! - ux * next
      const rz = c[s * 2 + 1]! - uz * next
      g.set([lx, lz, rx, rz], s * 4)
      position.setX(s * 2, lx)
      position.setZ(s * 2, lz)
      position.setX(s * 2 + 1, rx)
      position.setZ(s * 2 + 1, rz)
      ribbon.widths[s] = next * 2
      const river = ribbon.geometry.getAttribute('aRiver') as BufferAttribute
      river.setX(s * 2, next)
      river.setX(s * 2 + 1, next)
      river.needsUpdate = true
      narrowed++
      changed = true
    }
    if (changed) position.needsUpdate = true
  }
  return narrowed
}

export function onRibbons(ribbons: RiverRibbon[], x: number, z: number): boolean {
  return waterAt(ribbons, x, z, 0) !== null
}

const nearIndexes = new WeakMap<RiverRibbon[], { count: number; cells: Map<number, number[]> }>()

/** Per grid cell, in list order, the ribbons with a section in that cell or the eight around it. */
function ribbonsNear(ribbons: RiverRibbon[]): Map<number, number[]> {
  const known = nearIndexes.get(ribbons)
  if (known && known.count === ribbons.length) return known.cells
  const cells = new Map<number, number[]>()
  ribbons.forEach((ribbon, i) => {
    for (const key of ribbon.grid.keys()) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const near = key + dx * 100003 + dz
          let list = cells.get(near)
          if (!list) cells.set(near, (list = []))
          if (list[list.length - 1] !== i) list.push(i)
        }
      }
    }
  })
  nearIndexes.set(ribbons, { count: ribbons.length, cells })
  return cells
}

/** False when no ribbon can be found by `waterAt` within `reach` metres of (x, z) on either axis. */
export function ribbonsMayReach(ribbons: RiverRibbon[], x: number, z: number, reach: number): boolean {
  const cells = ribbonsNear(ribbons)
  for (let cz = Math.floor((z - reach) / GRID_CELL); cz <= Math.floor((z + reach) / GRID_CELL); cz++) {
    for (let cx = Math.floor((x - reach) / GRID_CELL); cx <= Math.floor((x + reach) / GRID_CELL); cx++) {
      if (cells.has(cx * 100003 + cz)) return true
    }
  }
  return false
}

/** Allocates nothing on a miss. */
export function waterAt(ribbons: RiverRibbon[], x: number, z: number, margin: number): { ribbon: RiverRibbon; section: number } | null {
  const cx = Math.floor(x / GRID_CELL)
  const cz = Math.floor(z / GRID_CELL)
  const near = ribbonsNear(ribbons).get(cx * 100003 + cz)
  if (!near) return null
  for (let i = 0; i < near.length; i++) {
    const ribbon = ribbons[near[i]!]!
    const b = ribbon.box
    if (x < b[0]! - margin || z < b[1]! - margin || x > b[2]! + margin || z > b[3]! + margin) continue
    const c = ribbon.centres
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = ribbon.grid.get((cx + dx) * 100003 + cz + dz)
        if (!list) continue
        for (const s of list) {
          const joined = joinedToNext(ribbon, s)
          const ax = c[s * 2]!
          const az = c[s * 2 + 1]!
          const sx = joined ? c[s * 2 + 2]! - ax : 0
          const sz = joined ? c[s * 2 + 3]! - az : 0
          const l2 = sx * sx + sz * sz
          const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * sx + (z - az) * sz) / l2)) : 0
          const half = (ribbon.widths[s]! + ((joined ? ribbon.widths[s + 1]! : ribbon.widths[s]!) - ribbon.widths[s]!) * t) / 2
          const ox = x - ax - t * sx
          const oz = z - az - t * sz
          if (ox * ox + oz * oz < (half + margin) * (half + margin)) return { ribbon, section: t > 0.5 && joined ? s + 1 : s }
        }
      }
    }
  }
  return null
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

interface Run {
  xs: number[]
  zs: number[]
  sh: number[]
  rect: number[]
  tag: number[]
  cutStart?: boolean
  cutEnd?: boolean
}

/** @returns True when the end now reaches into a lake. */
function extendIntoLake(chain: Chain, atEnd: boolean, atlas: DepthAtlas, step: number): boolean {
  const { xs, zs, tag } = chain
  const n = xs.length
  const a = atEnd ? n - 1 : 0
  const b = atEnd ? n - 2 : 1
  const x0 = xs[a]!
  const z0 = zs[a]!
  const start = atlas.shoreSmooth(x0, z0)
  const reach = MOUTH_REACHES[chain.kind] ?? MOUTH_REACHES[1]!
  if (start.d <= -reach) return false
  if (start.d >= INSIDE) return true
  const len = Math.hypot(x0 - xs[b]!, z0 - zs[b]!) || 1
  // The line's own direction first. Where OSM ends a river running along
  // the shore, straight toward the water instead.
  const gx = atlas.shoreSmooth(x0 + 4, z0).d - atlas.shoreSmooth(x0 - 4, z0).d
  const gz = atlas.shoreSmooth(x0, z0 + 4).d - atlas.shoreSmooth(x0, z0 - 4).d
  const gl = Math.hypot(gx, gz) || 1
  const add =
    reachLake(x0, z0, (x0 - xs[b]!) / len, (z0 - zs[b]!) / len, start.d, atlas, step, reach) ??
    reachLake(x0, z0, gx / gl, gz / gl, start.d, atlas, step, reach)
  if (!add) return false
  const w = tag[a]!
  for (const [x, z] of add) {
    if (atEnd) {
      xs.push(x)
      zs.push(z)
      tag.push(w)
    } else {
      xs.unshift(x)
      zs.unshift(z)
      tag.unshift(w)
    }
  }
  return true
}

function reachLake(
  x0: number,
  z0: number,
  tx: number,
  tz: number,
  d0: number,
  atlas: DepthAtlas,
  step: number,
  reach: number,
): [number, number][] | null {
  const add: [number, number][] = []
  let last = 0
  for (let s = 2; s <= reach + 3 * INSIDE; s += 2) {
    const x = x0 + tx * s
    const z = z0 + tz * s
    const here = atlas.shoreSmooth(x, z)
    if (s - last >= step - 1 || here.d >= INSIDE) {
      add.push([x, z])
      last = s
    }
    if (here.d >= INSIDE) return add
    // Heading away from the water: the lake is off to one side, not ahead.
    if (s >= reach && here.d < d0) return null
  }
  return null
}

function cutAtLakes(chain: Chain, atlas: DepthAtlas): Run[] {
  const { xs, zs, tag } = chain
  const runs: Run[] = []
  let run: Run | null = null
  let prev = { d: -Infinity, rect: -1 }
  for (let i = 0; i < xs.length; i++) {
    const here = atlas.shoreSmooth(xs[i]!, zs[i]!)
    const keep = here.d <= INSIDE
    if (i > 0 && keep !== prev.d <= INSIDE) {
      const t = (INSIDE - prev.d) / (here.d - prev.d)
      const x = xs[i - 1]! + (xs[i]! - xs[i - 1]!) * t
      const z = zs[i - 1]! + (zs[i]! - zs[i - 1]!) * t
      const rect = keep ? here.rect : prev.rect
      if (run) {
        run.xs.push(x)
        run.zs.push(z)
        run.sh.push(INSIDE)
        run.rect.push(rect)
        run.tag.push(tag[i]!)
        runs.push(run)
        run = null
      } else {
        run = { xs: [x], zs: [z], sh: [INSIDE], rect: [rect], tag: [tag[i]!] }
      }
    }
    if (keep) {
      run ??= { xs: [], zs: [], sh: [], rect: [], tag: [], cutStart: i === 0 && chain.cutStart }
      run.xs.push(xs[i]!)
      run.zs.push(zs[i]!)
      run.sh.push(here.d)
      run.rect.push(here.rect)
      run.tag.push(tag[i]!)
    }
    prev = here
  }
  if (run) {
    run.cutEnd = chain.cutEnd
    runs.push(run)
  }
  return runs.filter((r) => r.xs.length >= 2)
}

interface Chain {
  kind: number
  name: string
  xs: number[]
  zs: number[]
  tag: number[]
  cutStart: boolean
  cutEnd: boolean
  lakeStart: boolean
  lakeEnd: boolean
  /** The chain this one runs into at its end, and the metres of its own line from there that lie in that one's water. */
  into: number
  intoReach: number
  intoFrom: number
}

interface Way {
  kind: number
  name: string
  xs: number[]
  zs: number[]
  /** Per point, the real width in metres, or 0 (`waterwayHalfWidth`). */
  ws: number[]
}

/** Every OSM vertex is kept, so the water never cuts a corner of the line placement keeps objects away from. */
function resample(xs: number[], zs: number[], tags: number[], step: number): { xs: number[]; zs: number[]; tag: number[] } {
  const ox = [xs[0]!]
  const oz = [zs[0]!]
  const ot = [tags[0]!]
  for (let v = 1; v < xs.length; v++) {
    const ax = xs[v - 1]!
    const az = zs[v - 1]!
    const len = Math.hypot(xs[v]! - ax, zs[v]! - az)
    if (len < 0.5) continue
    const n = Math.max(1, Math.ceil(len / step))
    const t0 = tags[v - 1]!
    const t1 = tags[v]!
    for (let k = 1; k <= n; k++) {
      ox.push(ax + ((xs[v]! - ax) * k) / n)
      oz.push(az + ((zs[v]! - az) * k) / n)
      ot.push(t0 > 0 && t1 > 0 ? t0 + ((t1 - t0) * k) / n : t1)
    }
  }
  return { xs: ox, zs: oz, tag: ot }
}

function chainWays(packed: Packed<PolygonHeader>, field: Heightfield, atlas: DepthAtlas): Chain[] {
  const coords = packed.metres('coords')
  const offsets = packed.raw.offsets as Int32Array
  const header = packed.header
  const names = header.names
  const kinds = header.waterways ?? names.map((n) => (LEGACY_RIVERS.has(n) ? WATERWAY.river : WATERWAY.stream))
  const culverts = header.culverts ?? []
  const tags = header.widths ?? []
  const profiles = riverProfiles(packed)

  const ways: Way[] = []
  const culvertEnds: number[] = []
  for (let p = 0; p + 1 < offsets.length; p++) {
    const a = offsets[p]!
    const b = offsets[p + 1]!
    if (b - a < 2) continue
    if (culverts[p]) {
      culvertEnds.push(coords[a * 2]!, coords[a * 2 + 1]!, coords[b * 2 - 2]!, coords[b * 2 - 1]!)
      continue
    }
    const kind = kinds[p] ?? WATERWAY.stream
    const xs: number[] = [coords[a * 2]!]
    const zs: number[] = [coords[a * 2 + 1]!]
    const ws: number[] = []
    let along = 0
    const measured = kind === WATERWAY.river && (profiles.offsets?.[p + 1] ?? 0) > (profiles.offsets?.[p] ?? 0)
    const widthAt = (s: number) => (measured ? profileWidth(profiles, p, s) : (tags[p] ?? 0))
    ws.push(widthAt(0))
    for (let v = a + 1; v < b; v++) {
      const x0 = coords[v * 2 - 2]!
      const z0 = coords[v * 2 - 1]!
      const len = Math.hypot(coords[v * 2]! - x0, coords[v * 2 + 1]! - z0)
      // Points every profile step, so the width follows the narrows between OSM vertices.
      const pieces = measured ? Math.max(1, Math.ceil(len / profiles.step)) : 1
      for (let k = 1; k <= pieces; k++) {
        xs.push(x0 + ((coords[v * 2]! - x0) * k) / pieces)
        zs.push(z0 + ((coords[v * 2 + 1]! - z0) * k) / pieces)
        ws.push(widthAt(along + (len * k) / pieces))
      }
      along += len
    }
    // OSM draws waterways downstream, but a way can be reversed. The heights
    // decide only where they clearly disagree; on the flat, OSM knows better.
    if (field.sampleHeight(xs[0]!, zs[0]!) + 3 < field.sampleHeight(xs[xs.length - 1]!, zs[zs.length - 1]!)) {
      xs.reverse()
      zs.reverse()
      ws.reverse()
    }
    if (kind === WATERWAY.river && names[p]) DRAWN_RIVER_NAMES.add(names[p]!)
    ways.push({ kind, name: names[p] ?? '', xs, zs, ws })
  }

  const starts = new Map<number, number[]>()
  ways.forEach((w, i) => {
    const key = cellKey(w.xs[0]!, w.zs[0]!)
    const list = starts.get(key)
    if (list) list.push(i)
    else starts.set(key, [i])
  })
  const next = new Int32Array(ways.length).fill(-1)
  const prev = new Int32Array(ways.length).fill(-1)
  ways.forEach((w, i) => {
    const ex = w.xs[w.xs.length - 1]!
    const ez = w.zs[w.zs.length - 1]!
    let best = -1
    let bestScore = Infinity
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const j of starts.get((Math.floor(ex / GRID_CELL) + dx) * 100003 + Math.floor(ez / GRID_CELL) + dz) ?? []) {
          const o = ways[j]!
          if (j === i || o.kind !== w.kind || prev[j] !== -1) continue
          const d = Math.hypot(o.xs[0]! - ex, o.zs[0]! - ez)
          if (d > JOIN) continue
          // The same name first: a renamed way at a border still runs on.
          const score = d + (o.name === w.name ? 0 : JOIN)
          if (score < bestScore) {
            bestScore = score
            best = j
          }
        }
      }
    }
    if (best >= 0) {
      next[i] = best
      prev[best] = i
    }
  })
  const nearCulvert = (x: number, z: number) => {
    for (let e = 0; e < culvertEnds.length; e += 2) if (Math.hypot(culvertEnds[e]! - x, culvertEnds[e + 1]! - z) < JOIN) return true
    return false
  }

  const chains: Chain[] = []
  const used = new Uint8Array(ways.length)
  const follow = (first: number) => {
    const xs: number[] = []
    const zs: number[] = []
    const tag: number[] = []
    for (let i = first; i >= 0 && !used[i]; i = next[i]!) {
      used[i] = 1
      const w = ways[i]!
      for (let v = 0; v < w.xs.length; v++) {
        if (v === 0 && xs.length > 0 && Math.hypot(w.xs[0]! - xs[xs.length - 1]!, w.zs[0]! - zs[zs.length - 1]!) < 1) continue
        xs.push(w.xs[v]!)
        zs.push(w.zs[v]!)
        tag.push(w.ws[v]!)
      }
    }
    const w = ways[first]!
    const r = resample(xs, zs, tag, STEPS[w.kind] ?? STEPS[1]!)
    chains.push({
      kind: w.kind,
      name: w.name,
      ...r,
      cutStart: nearCulvert(r.xs[0]!, r.zs[0]!),
      cutEnd: nearCulvert(r.xs[r.xs.length - 1]!, r.zs[r.zs.length - 1]!),
      lakeStart: false,
      lakeEnd: false,
      into: -1,
      intoReach: 0,
      intoFrom: r.xs.length,
    })
  }
  ways.forEach((_, i) => {
    if (prev[i] === -1) follow(i)
  })
  ways.forEach((_, i) => {
    if (!used[i]) follow(i)
  })

  // Rivers before streams, so a tributary always finds the water it runs into.
  chains.sort((a, b) => a.kind - b.kind)
  for (const chain of chains) {
    const step = STEPS[chain.kind] ?? STEPS[1]!
    chain.lakeStart = !chain.cutStart && extendIntoLake(chain, false, atlas, step)
    chain.lakeEnd = !chain.cutEnd && extendIntoLake(chain, true, atlas, step)
  }

  const points = new Map<number, number[]>()
  chains.forEach((c, k) => {
    for (let i = 0; i < c.xs.length; i++) {
      const key = cellKey(c.xs[i]!, c.zs[i]!)
      const list = points.get(key)
      if (list) list.push(k, i)
      else points.set(key, [k, i])
    }
  })
  chains.forEach((chain, k) => {
    if (chain.cutEnd || chain.lakeEnd) return
    const n = chain.xs.length
    const ex = chain.xs[n - 1]!
    const ez = chain.zs[n - 1]!
    let best = Infinity
    let target = -1
    let tx = 0
    let tz = 0
    let ti = 0
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = points.get((Math.floor(ex / GRID_CELL) + dx) * 100003 + Math.floor(ez / GRID_CELL) + dz)
        for (let e = 0; list && e < list.length; e += 2) {
          const o = list[e]!
          if (o === k || chains[o]!.kind > chain.kind) continue
          const c = chains[o]!
          const i = list[e + 1]!
          const d = Math.hypot(c.xs[i]! - ex, c.zs[i]! - ez)
          if (d < best) {
            best = d
            target = o
            tx = c.xs[i]!
            tz = c.zs[i]!
            ti = i
          }
        }
      }
    }
    if (target < 0) return
    const other = chains[target]!
    const half = waterwayHalfWidth(other.kind, field.sampleHeight(tx, tz) + WORLD.elevationOffset, other.tag[ti] ?? 0)
    if (best > half + CONFLUENCE_REACH) return
    chain.into = target
    chain.intoReach = half
    chain.intoFrom = n
    const step = STEPS[chain.kind] ?? STEPS[1]!
    const count = Math.ceil(best / step)
    for (let q = 1; q <= count; q++) {
      chain.xs.push(ex + ((tx - ex) * q) / count)
      chain.zs.push(ez + ((tz - ez) * q) / count)
      chain.tag.push(chain.tag[n - 1]!)
    }
  })
  return chains
}

/** Names drawn as rivers from a `rivers.bin` that predates the `waterways` list. */
const LEGACY_RIVERS = new Set(['Poschiavino', 'Torrente Poschiavino', 'Ova da Bernina'])

class RibbonBuilder {
  readonly pos: number[] = []
  readonly water: number[] = []
  readonly flow: number[] = []
  readonly bends: number[] = []
  readonly river: number[] = []
  readonly mouthAttr: number[] = []
  readonly uvs: number[] = []
  readonly depthAttr: number[] = []
  readonly ground: number[] = []
  readonly widths: number[] = []
  readonly centres: number[] = []
  readonly mouth: number[] = []
  readonly lakeY: number[] = []
  readonly ceilings: number[] = []
  readonly caps: number[] = []
  readonly next: number[] = []
  readonly depth: number[] = []
  readonly bank: number[] = []
  readonly index: number[] = []
  readonly into: number[] = []
  open = false

  constructor(
    readonly name: string,
    readonly kind: number,
    readonly chunk: number,
  ) {}

  get count(): number {
    return this.widths.length
  }
}

interface Section {
  x: number
  z: number
  lx: number
  lz: number
  rx: number
  rz: number
  half: number
  along: number
  steep: number
  tx: number
  tz: number
  bend: number
  /** Flow coordinate in metres (`water/flow.ts`), how much faster than its reach the water runs here (0 to 1), and how milky it is. */
  flowU: number
  fast: number
  glacial: number
  k: number
  fade: number
  milky: number
  rect: number
  lakeY: number
  ceiling: number
  cap: number
  depth: number
  bank: number
  into: number
}

function addSection(b: RibbonBuilder, s: Section, atlas: DepthAtlas, continues: boolean): void {
  const base = b.pos.length / 3
  if (b.open) {
    const a = base - 2
    b.index.push(a, a + 1, base, base, a + 1, base + 1)
    b.next[b.next.length - 1] = 1
  }
  b.pos.push(s.lx, 0, s.lz, s.rx, 0, s.rz)
  b.ground.push(s.lx, s.lz, s.rx, s.rz)
  b.widths.push(s.half * 2)
  b.centres.push(s.x, s.z)
  b.mouth.push(s.k)
  b.lakeY.push(s.lakeY)
  b.ceilings.push(s.ceiling)
  b.caps.push(s.cap)
  b.next.push(0)
  b.depth.push(s.depth)
  b.bank.push(s.bank)
  b.into.push(s.into)
  b.depthAttr.push(s.depth, s.depth)
  b.mouthAttr.push(s.k, s.fade, s.milky, s.k, s.fade, s.milky)
  const r = s.rect >= 0 ? atlas.rects[s.rect]! : null
  if (r) {
    // Texel centres sit at whole texel coordinates, hence the half texel.
    for (const [x, z] of [
      [s.lx, s.lz],
      [s.rx, s.rz],
    ]) {
      b.uvs.push((r.u + (x! - r.x0) / ATLAS_METRES + 0.5) / atlas.width, (r.v + (z! - r.z0) / ATLAS_METRES + 0.5) / atlas.height)
    }
  } else {
    b.uvs.push(0, 0, 0, 0)
  }
  b.water.push(s.along, -1, s.steep, s.along, 1, s.steep)
  b.flow.push(s.tx, s.tz, s.tx, s.tz)
  b.bends.push(s.bend, s.bend)
  b.river.push(s.half, s.flowU, s.glacial, s.fast, s.half, s.flowU, s.glacial, s.fast)
  b.open = continues
}

function finishRibbon(b: RibbonBuilder): RiverRibbon {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(b.pos), 3))
  geometry.setAttribute('aWater', new BufferAttribute(new Float32Array(b.water), 3))
  geometry.setAttribute('aFlow', new BufferAttribute(new Float32Array(b.flow), 2))
  geometry.setAttribute('aBend', new BufferAttribute(new Float32Array(b.bends), 1))
  geometry.setAttribute('aRiver', new BufferAttribute(new Float32Array(b.river), 4))
  geometry.setAttribute('aMouth', new BufferAttribute(new Float32Array(b.mouthAttr), 3))
  geometry.setAttribute('aDepth', new BufferAttribute(new Float32Array(b.depthAttr), 1))
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(b.uvs), 2))
  geometry.setIndex(b.index)
  const grid = new Map<number, number[]>()
  const box = new Float32Array([Infinity, Infinity, -Infinity, -Infinity])
  for (let s = 0; s < b.count; s++) {
    const key = cellKey(b.centres[s * 2]!, b.centres[s * 2 + 1]!)
    let list = grid.get(key)
    if (!list) grid.set(key, (list = []))
    list.push(s)
    for (let e = 0; e < 4; e += 2) {
      box[0] = Math.min(box[0]!, b.ground[s * 4 + e]!)
      box[1] = Math.min(box[1]!, b.ground[s * 4 + e + 1]!)
      box[2] = Math.max(box[2]!, b.ground[s * 4 + e]!)
      box[3] = Math.max(box[3]!, b.ground[s * 4 + e + 1]!)
    }
  }
  return {
    name: b.name,
    kind: b.kind,
    chunk: b.chunk,
    grid,
    geometry,
    ground: new Float32Array(b.ground),
    widths: new Float32Array(b.widths),
    centres: new Float32Array(b.centres),
    mouth: new Float32Array(b.mouth),
    lakeY: new Float32Array(b.lakeY),
    ceiling: new Float32Array(b.ceilings),
    cap: new Float32Array(b.caps),
    next: Uint8Array.from(b.next),
    depth: new Float32Array(b.depth),
    bank: new Float32Array(b.bank),
    joinSection: new Int32Array(b.count).fill(-1),
    joinRibbon: new Array<RiverRibbon | null>(b.count).fill(null),
    box,
    onRailway: new Uint8Array(b.count),
  }
}

/**
 * @param atlas Filled with the calm water at every river mouth; upload `atlas.calm` afterwards.
 * @param line Null draws the ribbons without regard to the track.
 */
export function buildRivers(
  packed: Packed<PolygonHeader>,
  field: Heightfield,
  atlas: DepthAtlas,
  milky: Uint8Array,
  line: TrackLine | null = null,
  roads: RoadNetwork | null = null,
  falls: FallSite[] = FALL_SITES,
): RiverRibbon[] {
  const mouths: { rect: number; line: number[] }[] = []
  const near = line ? new TrackNear(line) : null
  const roadNear = roads ? new RoadNear(roads) : null
  const fallNear = falls.length > 0 ? new FallNear(falls) : null
  const chains = chainWays(packed, field, atlas)

  const builders = new Map<number, RibbonBuilder>()
  const builderFor = (kind: number, x: number, z: number): RibbonBuilder => {
    let chunk = -1
    if (kind !== WATERWAY.river) {
      const per = field.size / CHUNK_GRID
      const cx = Math.min(CHUNK_GRID - 1, Math.max(0, Math.floor(field.pixelX(x) / per)))
      const cz = Math.min(CHUNK_GRID - 1, Math.max(0, Math.floor(field.pixelZ(z) / per)))
      chunk = cz * CHUNK_GRID + cx
    }
    const key = kind * 1000 + chunk + 1
    let b = builders.get(key)
    if (!b) builders.set(key, (b = new RibbonBuilder(chunk < 0 ? 'rivers' : `streams-${chunk}`, kind, chunk)))
    return b
  }
  const placed = chains.map(() => [] as { b: RibbonBuilder; s: number; x: number; z: number }[])

  chains.forEach((chain, chainIndex) => {
    const kind = chain.kind
    const minHalf = MIN_HALF[kind] ?? MIN_HALF[1]!
    const parts = cutAtLakes(chain, atlas).flatMap((run) =>
      near || roadNear || fallNear
        ? clearOfWays(run, kind, minHalf, near, roadNear, fallNear)
        : [{ run, limit: [], ceiling: [], roadCeiling: [], cutStart: run.cutStart === true, cutEnd: run.cutEnd === true }],
    )
    const intoX = chain.into >= 0 ? chain.xs[chain.xs.length - 1]! : NaN
    const intoZ = chain.into >= 0 ? chain.zs[chain.zs.length - 1]! : NaN
    const freeFade = FREE_FADE[kind] ?? FREE_FADE[1]!
    const culvertFade = CULVERT_FADE[kind] ?? CULVERT_FADE[1]!
    for (const { run, limit, ceiling, roadCeiling, cutStart, cutEnd } of parts) {
      const n = run.xs.length
      const rx = run.xs
      const rz = run.zs
      const along: number[] = [0]
      for (let i = 1; i < n; i++) along.push(along[i - 1]! + Math.hypot(rx[i]! - rx[i - 1]!, rz[i]! - rz[i - 1]!))
      const total = along[n - 1]!
      // A scrap of water between two cuts would only flicker.
      if (total < (MIN_RUN[kind] ?? MIN_RUN[1]!)) continue
      const heights = rx.map((x, i) => field.sampleHeight(x, rz[i]!))
      const halves = heights.map((h, i) => Math.min(waterwayHalfWidth(kind, h + WORLD.elevationOffset, run.tag[i]!), limit[i] ?? Infinity))
      // A road bridge is low over its river, so the water slopes down to pass
      // under it. A railway bridge clears its river, or the corridor cuts the
      // ground under it (`terrain/corridor.ts`).
      const caps = ceiling.slice()
      for (let i = 0; i < n; i++) {
        const c = roadCeiling[i] ?? NaN
        if (Number.isNaN(c)) continue
        for (let j = 0; j < n; j++) {
          const d = Math.abs(along[j]! - along[i]!)
          if (d > CAP_REACH) continue
          const cap = c + Math.max(heights[j]! - heights[i]!, 0) + CAP_SLOPE * d
          if (!(cap >= caps[j]!)) caps[j] = cap
        }
      }
      const endsFree = [
        !cutStart && run.xs[0] === chain.xs[0] && !chain.lakeStart,
        !cutEnd && run.xs[n - 1] === chain.xs[chain.xs.length - 1] && !chain.lakeEnd && chain.into < 0,
      ]
      const k = new Array<number>(n).fill(0)
      const fade = new Array<number>(n).fill(0)
      const lake = new Array<number>(n).fill(-1)
      for (const first of [true, false]) {
        const e = first ? 0 : n - 1
        const dir = first ? 1 : -1
        if (run.sh[e]! > 0) {
          let c = e
          while (c + dir >= 0 && c + dir < n && run.sh[c]! > 0) c += dir
          const prevShore = run.sh[c - dir]!
          const t = run.sh[c]! > 0 ? 1 : prevShore / (prevShore - run.sh[c]! || 1)
          const cross = along[c - dir]! + (along[c]! - along[c - dir]!) * t
          const span = Math.max(Math.abs(along[e]! - cross), 4)
          const rect = run.rect[e]!
          const calm: number[] = []
          for (let q = 0; q < n; q++) {
            const i = first ? n - 1 - q : q
            const s = first ? cross - along[i]! : along[i]! - cross
            const kk = smoothstep(-BLEND, 0, s)
            if (kk > k[i]!) {
              k[i] = kk
              lake[i] = rect
            }
            // The fade starts a little onto the lake: on the shore line itself
            // the ground, not the lake, can lie under the ribbon.
            fade[i] = Math.max(fade[i]!, smoothstep(2, span, s))
            if (s > -BLEND) calm.push(rx[i]!, rz[i]!, halves[i]!)
          }
          const l = calm.length
          if (l >= 6) {
            const ex = calm[l - 3]! - calm[l - 6]!
            const ez = calm[l - 2]! - calm[l - 5]!
            const el = Math.hypot(ex, ez) || 1
            calm.push(calm[l - 3]! + (ex / el) * CALM_REACH, calm[l - 2]! + (ez / el) * CALM_REACH, calm[l - 1]!)
            mouths.push({ rect, line: calm })
          }
        } else if (endsFree[first ? 0 : 1]) {
          for (let i = 0; i < n; i++) {
            const s = first ? along[i]! : total - along[i]!
            fade[i] = Math.max(fade[i]!, 1 - Math.min(1, s / freeFade))
          }
        }
        if (first ? cutStart : cutEnd) {
          for (let i = 0; i < n; i++) {
            const s = first ? along[i]! : total - along[i]!
            fade[i] = Math.max(fade[i]!, 1 - Math.min(1, s / culvertFade))
          }
        }
      }

      const grades = heights.map((_, i) => {
        // Grade over about 40 m either side, so one noisy DEM pixel is not a waterfall.
        const k0 = Math.max(0, i - 5)
        const k1 = Math.min(n - 1, i + 5)
        const gradeRun = Math.max(STEPS[kind]!, along[k1]! - along[k0]!)
        return Math.abs(heights[k0]! - heights[k1]!) / gradeRun
      })
      const steeps = grades.map((g) => smoothstep(STEEP_FROM, STEEP_FULL, g))
      const speeds = channelSpeeds(halves, steeps)
      const flowU = flowCoordinates(along, speeds)
      const glacial = glacialShare(chain.name)

      let b: RibbonBuilder | null = null
      for (let i = 0; i < n; i++) {
        const i0 = Math.max(0, i - 1)
        const i1 = Math.min(n - 1, i + 1)
        let tx = rx[i1]! - rx[i0]!
        let tz = rz[i1]! - rz[i0]!
        const tl = Math.hypot(tx, tz) || 1
        tx /= tl
        tz /= tl
        const half = halves[i]!
        const slim = isSlim(half)
        const r = lake[i]! >= 0 ? atlas.rects[lake[i]!]! : null
        const inWater = chain.into >= 0 && Math.hypot(rx[i]! - intoX, rz[i]! - intoZ) < chain.intoReach
        const section: Section = {
          x: rx[i]!,
          z: rz[i]!,
          lx: rx[i]! + tz * half,
          lz: rz[i]! - tx * half,
          rx: rx[i]! - tz * half,
          rz: rz[i]! + tx * half,
          half,
          along: along[i]!,
          // A slim stream runs as fast as its grade, but breaks white only where it drops.
          steep: slim ? smoothstep(SLIM_STEEP[0], SLIM_STEEP[1], grades[i]!) : steeps[i]!,
          flowU: flowU[i]!,
          fast: slim ? 0 : Math.min(1, Math.max(0, speeds[i]! / riverFlowSpeed(steeps[i]!) - 1)),
          glacial,
          tx,
          tz,
          bend: bendAt(rx, rz, i, n),
          k: k[i]!,
          fade: fade[i]!,
          milky: r ? milky[lake[i]!]! : 0,
          rect: lake[i]!,
          lakeY: r ? r.surface : NaN,
          ceiling: ceiling[i] ?? NaN,
          cap: caps[i] ?? NaN,
          depth: waterwayDepth(kind, half),
          bank: waterwayBank(kind, half),
          into: inWater ? chain.into : -1,
        }
        const target = builderFor(kind, section.x, section.z)
        if (b && target !== b) {
          // A stream crossing into the next terrain chunk: this section ends
          // the run in the old ribbon and starts it in the new one, so the
          // water has no gap at the seam.
          addSection(b, section, atlas, false)
          placed[chainIndex]!.push({ b, s: b.count - 1, x: section.x, z: section.z })
        }
        b = target
        addSection(b, section, atlas, i + 1 < n)
        placed[chainIndex]!.push({ b, s: b.count - 1, x: section.x, z: section.z })
      }
    }
  })

  const ribbons: RiverRibbon[] = []
  const byBuilder = new Map<RibbonBuilder, RiverRibbon>()
  for (const b of [...builders.values()].sort((p, q) => p.kind - q.kind || p.chunk - q.chunk)) {
    if (b.count === 0) continue
    const ribbon = finishRibbon(b)
    byBuilder.set(b, ribbon)
    ribbons.push(ribbon)
  }
  for (const b of builders.values()) {
    const ribbon = byBuilder.get(b)
    if (!ribbon) continue
    for (let s = 0; s < b.count; s++) {
      const into = b.into[s]!
      if (into < 0) continue
      let best = Infinity
      for (const p of placed[into]!) {
        const d = Math.hypot(p.x - b.centres[s * 2]!, p.z - b.centres[s * 2 + 1]!)
        if (d < best) {
          best = d
          ribbon.joinRibbon[s] = byBuilder.get(p.b) ?? null
          ribbon.joinSection[s] = p.s
        }
      }
    }
  }
  for (const ribbon of ribbons) resnap(ribbon, field)
  atlas.calmMouths(mouths)
  return ribbons
}

export const ACROSS = [-1, -0.5, 0, 0.5, 1]
const ALL_ACROSS = (1 << ACROSS.length) - 1
/** Metres a river's edge may lie under the ground at its bank. */
const EDGE_UNDER_BANK = 0.6

/**
 * The water height of section `s` laid over `height`: the highest ground
 * across it and halfway to its neighbours, so no bump covers the water, plus
 * its lift; or `base` in its place when given. Near a mouth it blends to the
 * lake's surface, at a confluence it stays under the other water, and near a
 * low bridge it keeps under the deck.
 */
export function legacySurface(ribbon: RiverRibbon, s: number, height: (x: number, z: number) => number, base = NaN): number {
  const g = ribbon.ground
  const c = ribbon.centres
  const cx = c[s * 2]!
  const cz = c[s * 2 + 1]!
  const half = ribbon.widths[s]! / 2
  let y = base
  if (Number.isNaN(y)) {
    let top = -Infinity
    let edge = -Infinity
    const railway = ribbon.onRailway[s]!
    for (let a = 0; a < ACROSS.length; a++) {
      const u = ACROSS[a]!
      // The railway's embankment runs into the water there, so the river is
      // not lifted onto it; wholly in the railway's ground, it keeps to the centre.
      if (railway === ALL_ACROSS ? u !== 0 : railway & (1 << a)) continue
      const f = (u + 1) / 2
      const h = height(g[s * 4]! + (g[s * 4 + 2]! - g[s * 4]!) * f, g[s * 4 + 1]! + (g[s * 4 + 3]! - g[s * 4 + 1]!) * f)
      if (Math.abs(u) < 1) top = Math.max(top, h)
      else edge = Math.max(edge, h)
    }
    // A river's edge may run into a bank, which then covers it; lifting the
    // whole river onto it would leave the water hanging over the far bank.
    top = Math.max(top, ribbon.kind === WATERWAY.river ? edge - EDGE_UNDER_BANK : edge)
    if (top === -Infinity) top = edge
    // Half a step up and down the flow, whether or not the run goes on: a
    // section that ends one stream ribbon and starts the next at a chunk's
    // edge is then laid at the same height in both.
    const reach = (STEPS[ribbon.kind] ?? STEPS[1]!) / 2
    const fx = (-(g[s * 4 + 1]! - cz) / half) * reach
    const fz = ((g[s * 4]! - cx) / half) * reach
    if (isSlim(half)) {
      // A slim stream lies close on its ground, lifted only where the ground
      // bulges over the straight water between this section and the next.
      const centre = height(cx, cz)
      const ahead = height(cx + fx, cz + fz) - (centre + height(cx + 2 * fx, cz + 2 * fz)) / 2
      const behind = height(cx - fx, cz - fz) - (centre + height(cx - 2 * fx, cz - 2 * fz)) / 2
      top += Math.max(0, ahead, behind)
    } else {
      top = Math.max(top, height(cx + fx, cz + fz), height(cx - fx, cz - fz))
    }
    y = top + waterwayLift(half, LIFT)
  }
  const lake = ribbon.lakeY[s]!
  if (!Number.isNaN(lake)) {
    // Never under the ground at the centre: where the DEM holds the bank
    // above the lake the lake is hidden too, and the river runs on to it.
    y = Math.max(y + (lake - y) * ribbon.mouth[s]!, height(cx, cz) + 0.1)
  }
  const into = ribbon.joinRibbon[s]
  if (into) {
    const under = (into.geometry.getAttribute('position') as BufferAttribute).getY(ribbon.joinSection[s]! * 2) - CONFLUENCE_UNDER
    if (under < y) y = under
  }
  // Under a deck the ceiling holds. Near one, the water only slopes down to
  // it where the channel was cut for that; where the railway's bench holds
  // the ground up instead, the water stays on the ground.
  const cap = ribbon.cap[s]!
  if (cap < y && (!Number.isNaN(ribbon.ceiling[s]!) || cap > height(cx, cz) + 0.25)) y = cap
  return y
}

/** Where waterways are cut into the ground (`water/channel.ts`): the surface there, and how much it counts over the water laid on the drawn ground. */
export interface CarvedSurface {
  /** World Y, or NaN where it is not known. */
  surface(ribbon: RiverRibbon, s: number): number
  /** 0 to 1: 1 where the ground drawn at the section is cut for it. */
  weight(ribbon: RiverRibbon, s: number): number
}

/**
 * Lays each section in the box at `legacySurface` over the drawn ground,
 * or at its carved surface where the ground there is cut for it.
 *
 * @returns True when any vertex moved.
 */
export function resnap(
  ribbon: RiverRibbon,
  field: Heightfield,
  minX = -Infinity,
  minZ = -Infinity,
  maxX = Infinity,
  maxZ = Infinity,
  drawn?: DrawnGround,
  carved?: CarvedSurface,
): boolean {
  const b = ribbon.box
  if (b[2]! < minX || b[0]! > maxX || b[3]! < minZ || b[1]! > maxZ) return false
  const position = ribbon.geometry.getAttribute('position') as BufferAttribute
  const c = ribbon.centres
  const height = drawn ? (x: number, z: number) => drawn.height(x, z) : (x: number, z: number) => field.sampleHeight(x, z)
  const n = ribbon.widths.length
  let first = n
  let last = -1
  for (let s = 0; s < n; s++) {
    const cx = c[s * 2]!
    const cz = c[s * 2 + 1]!
    if (cx < minX || cx > maxX || cz < minZ || cz > maxZ) continue
    const weight = carved ? carved.weight(ribbon, s) : 0
    const cut = weight > 0 ? carved!.surface(ribbon, s) : NaN
    let y = weight >= 1 && !Number.isNaN(cut) ? cut : legacySurface(ribbon, s, height)
    if (!Number.isNaN(cut) && weight < 1) y += (cut - y) * weight
    position.setY(s * 2, y)
    position.setY(s * 2 + 1, y)
    first = Math.min(first, s)
    last = s
  }
  if (last < 0) return false
  position.addUpdateRange(first * 6, (last - first + 1) * 6)
  position.needsUpdate = true
  fitBounds(ribbon.geometry)
  return true
}
