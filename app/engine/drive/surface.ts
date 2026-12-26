// Spatial road, railway, and terrain surface query for Drive Mode.
// Indexes all open RoadPieces in a 32 m grid with Fritsch-Carlson monotone cubic
// Hermite vertical splines across every segment joint so independent 4-corner
// suspension never jolts on C0 road seams. Also resolves gravel shoulders,
// metre-gauge railway ballast/rail profiles, and off-road land cover (grass,
// gravel/scree, rock, snow, mud, water) with zero per-frame allocations.
import type { Season, Weather } from '../api/state'
import type { Packed, StreetsHeader } from '../data/unpack'
import { HIDDEN, ROAD_FLAG, type RoadPiece } from '../roads/network'
import { BALLAST_TOP_V, BED_HALF, BALLAST_SLOPE_RUN } from '../track/ballast'
import type { TrackLine } from '../track/line'
import type { LandCover, LandCoverSample } from '../terrain/land-cover'
import type { DriveSurfaceKind } from './config'

const CELL = 32
const TRACK_CELL = 32
const STREET_CELL = 32
const STREET_LIFT = 0.04
const RAIL_GAUGE_HALF = 0.50 // RhB Bernina metre-gauge half-track, metres.
const RAIL_HEIGHT = 0.075
const CROSSING_RAIL_BUMP = 0.018

export interface SurfaceSample {
  y: number
  nx: number
  ny: number
  nz: number
  kind: DriveSurfaceKind
  onRoad: boolean
  /** Signed distance from road centre line (+ is right of tangent). */
  lateralOffset: number
  /** Distance from road centre line, Infinity when off-road. */
  roadDist: number
  /** Road forward unit tangent at nearest point. */
  tx: number
  tz: number
  /** Water surface Y if in water, else -Infinity. */
  waterY: number
  /** True when the tire is directly rolling over railway rails or ballast. */
  onTrack: boolean
}

export interface RoadPose {
  x: number
  y: number
  z: number
  yaw: number
  /** Optional road grade pitch in radians so spawns/resets sit flush on steep hills. */
  pitch?: number
}

export type HeightSampler = (x: number, z: number) => number

export interface WaterSample {
  /** Water surface Y, or -Infinity when dry. */
  surfaceY: number
  /** Lake or river bed Y (below surfaceY), or -Infinity when dry. */
  bedY: number
}

export type WaterBedSampler = (x: number, z: number, out: WaterSample) => void

export interface SurfaceTerrainContext {
  landCover?: LandCover | null
  snowLineY?: number
  weather?: Weather
  season?: Season
}

// Fallback scenic spawn on the Bernina Pass road near Ospizio Bernina if no road is nearby.
const DEFAULT_SPAWN: RoadPose = { x: 0, y: 2253, z: 0, yaw: 0 }

interface SegmentRef {
  piece: RoadPiece
  slopes: Float32Array
  index: number
}

interface TrackSeg {
  ax: number
  ay: number
  az: number
  dx: number
  dy: number
  dz: number
  len: number
  s0: number
}

interface StreetSeg {
  ax: number
  az: number
  dx: number
  dz: number
  lenSq: number
  half: number
  paved: boolean
}

function cellKey(cx: number, cz: number): number {
  return (cx + 4096) * 8192 + (cz + 4096)
}

/**
 * Computes C1-continuous Fritsch-Carlson monotone cubic Hermite vertical slopes
 * (dy / ds) at every vertex of a RoadPiece. Eliminates vertical acceleration spikes
 * at polyline segment joints without ever overshooting flat-to-ramp transitions.
 */
function computeMonotoneSlopes(piece: RoadPiece): Float32Array {
  const n = piece.n
  const m = new Float32Array(n)
  if (n < 2) return m

  const delta = new Float32Array(n - 1)
  for (let i = 0; i < n - 1; i++) {
    const ds = Math.hypot(piece.x[i + 1]! - piece.x[i]!, piece.z[i + 1]! - piece.z[i]!)
    delta[i] = ds > 1e-4 ? (piece.y[i + 1]! - piece.y[i]!) / ds : 0
  }

  m[0] = delta[0]!
  m[n - 1] = delta[n - 2]!
  for (let i = 1; i < n - 1; i++) {
    const d0 = delta[i - 1]!
    const d1 = delta[i]!
    if (d0 * d1 <= 0) {
      // Smooth crest or trough: horizontal tangent prevents any overshoot.
      m[i] = 0
    } else {
      // Weighted harmonic mean for uneven segment spacing (Fritsch-Carlson).
      const h0 = Math.hypot(piece.x[i]! - piece.x[i - 1]!, piece.z[i]! - piece.z[i - 1]!) || 1
      const h1 = Math.hypot(piece.x[i + 1]! - piece.x[i]!, piece.z[i + 1]! - piece.z[i]!) || 1
      const w0 = 2 * h1 + h0
      const w1 = h1 + 2 * h0
      m[i] = (w0 + w1) / (w0 / d0 + w1 / d1)
    }
  }

  // Clamp tangents to preserve monotonicity (alpha^2 + beta^2 <= 9).
  for (let i = 0; i < n - 1; i++) {
    const d = delta[i]!
    if (Math.abs(d) < 1e-6) {
      m[i] = 0
      m[i + 1] = 0
      continue
    }
    const a = m[i]! / d
    const b = m[i + 1]! / d
    const r2 = a * a + b * b
    if (r2 > 9) {
      const tau = 3 / Math.sqrt(r2)
      m[i] = tau * a * d
      m[i + 1] = tau * b * d
    }
  }
  return m
}

export class RoadSurfaceIndex {
  private readonly cells = new Map<number, SegmentRef[]>()
  private readonly trackCells = new Map<number, TrackSeg[]>()
  private readonly streetCells = new Map<number, StreetSeg[]>()
  private streetsIndexed = false
  private readonly pieces: readonly RoadPiece[]
  private readonly pieceSlopes: Float32Array[]
  private readonly waterScratch: WaterSample = { surfaceY: -Infinity, bedY: -Infinity }
  private readonly coverScratch: LandCoverSample = { rock: 0, loose: 0, moraine: 0, dry: 0 }

  constructor(pieces: readonly RoadPiece[], trackLine?: TrackLine | null) {
    this.pieces = pieces
    this.pieceSlopes = pieces.map((p) => computeMonotoneSlopes(p))

    for (let pi = 0; pi < pieces.length; pi++) {
      const piece = pieces[pi]!
      const slopes = this.pieceSlopes[pi]!
      for (let i = 0; i + 1 < piece.n; i++) {
        const f0 = piece.flags[i]!
        const f1 = piece.flags[i + 1]!
        if ((f0 & HIDDEN) && (f1 & HIDDEN)) continue
        const reach = Math.max(piece.half[i]! + piece.shoulder[i]!, piece.half[i + 1]! + piece.shoulder[i + 1]!) + 1.5
        const x0 = Math.min(piece.x[i]!, piece.x[i + 1]!) - reach
        const x1 = Math.max(piece.x[i]!, piece.x[i + 1]!) + reach
        const z0 = Math.min(piece.z[i]!, piece.z[i + 1]!) - reach
        const z1 = Math.max(piece.z[i]!, piece.z[i + 1]!) + reach
        const ref: SegmentRef = { piece, slopes, index: i }
        for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
          for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
            const key = cellKey(cx, cz)
            const list = this.cells.get(key)
            if (list) list.push(ref)
            else this.cells.set(key, [ref])
          }
        }
      }
    }

    if (trackLine) {
      this.indexTrackLine(trackLine)
    }
  }

  /**
   * Indexes draped village streets (asphalt, cobbles, gravel, dirt) from `streets.bin`
   * so village lanes match their drawn road surface instead of falling back to meadow/mud.
   * Safe to call lazily once deferred street data streams in.
   */
  indexStreets(packed: Packed<StreetsHeader>): void {
    if (this.streetsIndexed) return
    this.streetsIndexed = true
    const coords = packed.metres('coords')
    const halves = packed.metres('half')
    const offsets = packed.raw.offsets as Int32Array
    const surfaces = packed.raw.surface as Uint8Array
    const count = packed.header.count
    for (let s = 0; s < count; s++) {
      const surf = surfaces[s]!
      // Skip narrow footpaths (4); keep asphalt (0), cobbles (1), gravel (2), dirt (3).
      if (surf >= 4) continue
      const paved = surf <= 1
      const a = offsets[s]!
      const b = offsets[s + 1]!
      for (let v = a; v + 1 < b; v++) {
        const ax = coords[v * 2]!
        const az = coords[v * 2 + 1]!
        const bx = coords[(v + 1) * 2]!
        const bz = coords[(v + 1) * 2 + 1]!
        const dx = bx - ax
        const dz = bz - az
        const lenSq = dx * dx + dz * dz
        if (lenSq < 1e-4) continue
        const half = Math.max(1.4, (halves[v]! + halves[v + 1]!) * 0.5)
        const seg: StreetSeg = { ax, az, dx, dz, lenSq, half, paved }
        const reach = half + 0.5
        const x0 = Math.min(ax, bx) - reach
        const x1 = Math.max(ax, bx) + reach
        const z0 = Math.min(az, bz) - reach
        const z1 = Math.max(az, bz) + reach
        for (let cx = Math.floor(x0 / STREET_CELL); cx <= Math.floor(x1 / STREET_CELL); cx++) {
          for (let cz = Math.floor(z0 / STREET_CELL); cz <= Math.floor(z1 / STREET_CELL); cz++) {
            const key = cellKey(cx, cz)
            const list = this.streetCells.get(key)
            if (list) list.push(seg)
            else this.streetCells.set(key, [seg])
          }
        }
      }
    }
  }

  private sampleStreet(x: number, z: number): { hit: boolean; paved: boolean; dist: number } {
    if (this.streetCells.size === 0) return { hit: false, paved: false, dist: Infinity }
    const list = this.streetCells.get(cellKey(Math.floor(x / STREET_CELL), Math.floor(z / STREET_CELL)))
    if (!list) return { hit: false, paved: false, dist: Infinity }
    let bestDistSq = Infinity
    let bestPaved = false
    let hit = false
    for (let k = 0; k < list.length; k++) {
      const s = list[k]!
      const t = Math.min(1, Math.max(0, ((x - s.ax) * s.dx + (z - s.az) * s.dz) / s.lenSq))
      const ex = x - (s.ax + s.dx * t)
      const ez = z - (s.az + s.dz * t)
      const distSq = ex * ex + ez * ez
      if (distSq > s.half * s.half) continue
      // Prefer paved street over unpaved lane when both overlap at a junction.
      if (!hit || (s.paved && !bestPaved) || (s.paved === bestPaved && distSq < bestDistSq)) {
        hit = true
        bestDistSq = distSq
        bestPaved = s.paved
      }
    }
    return { hit, paved: bestPaved, dist: hit ? Math.sqrt(bestDistSq) : Infinity }
  }

  private indexTrackLine(line: TrackLine): void {
    const pts = line.points
    const ch = line.chainages
    const kinds = line.kinds
    const count = ch.length
    const reach = BED_HALF + BALLAST_SLOPE_RUN + 0.8
    for (let i = 0; i + 1 < count; i++) {
      // Only open track (kind === 0) can be crossed on the ground by a car.
      if (kinds[i]! !== 0 && kinds[i + 1]! !== 0) continue
      const ax = pts[i * 3]!
      const ay = pts[i * 3 + 1]!
      const az = pts[i * 3 + 2]!
      const bx = pts[(i + 1) * 3]!
      const by = pts[(i + 1) * 3 + 1]!
      const bz = pts[(i + 1) * 3 + 2]!
      const dx = bx - ax
      const dy = by - ay
      const dz = bz - az
      const len = Math.hypot(dx, dz)
      if (len < 1e-4) continue
      const seg: TrackSeg = { ax, ay, az, dx, dy, dz, len, s0: ch[i]! }
      const x0 = Math.min(ax, bx) - reach
      const x1 = Math.max(ax, bx) + reach
      const z0 = Math.min(az, bz) - reach
      const z1 = Math.max(az, bz) + reach
      for (let cx = Math.floor(x0 / TRACK_CELL); cx <= Math.floor(x1 / TRACK_CELL); cx++) {
        for (let cz = Math.floor(z0 / TRACK_CELL); cz <= Math.floor(z1 / TRACK_CELL); cz++) {
          const key = cellKey(cx, cz)
          const list = this.trackCells.get(key)
          if (list) list.push(seg)
          else this.trackCells.set(key, [seg])
        }
      }
    }
  }

  /**
   * Evaluates railway ballast & twin metre-gauge rail profile near (x, z).
   * Returns vertical height offset above track datum if inside the bench, else -Infinity.
   */
  private sampleTrackBump(x: number, z: number, refY: number, onRoad: boolean): { hit: boolean; y: number; bump: number } {
    if (this.trackCells.size === 0) return { hit: false, y: -Infinity, bump: 0 }
    const list = this.trackCells.get(cellKey(Math.floor(x / TRACK_CELL), Math.floor(z / TRACK_CELL)))
    if (!list) return { hit: false, y: -Infinity, bump: 0 }

    const benchOuter = BED_HALF + BALLAST_SLOPE_RUN
    let bestDistSq = benchOuter * benchOuter
    let bestLat = Infinity
    let bestTrackY = -Infinity
    let bestAlong = 0
    let hit = false

    for (let k = 0; k < list.length; k++) {
      const s = list[k]!
      const lenSq = s.len * s.len
      const t = Math.min(1, Math.max(0, ((x - s.ax) * s.dx + (z - s.az) * s.dz) / lenSq))
      const px = s.ax + s.dx * t
      const pz = s.az + s.dz * t
      const ex = x - px
      const ez = z - pz
      const distSq = ex * ex + ez * ez
      if (distSq >= bestDistSq) continue
      const ty = s.ay + s.dy * t
      if (Math.abs(ty - refY) > 1.8) continue
      bestDistSq = distSq
      bestLat = Math.sqrt(distSq)
      bestTrackY = ty
      bestAlong = s.s0 + s.len * t
      hit = true
    }

    if (!hit) return { hit: false, y: -Infinity, bump: 0 }

    // Twin metre-gauge steel rails at ±0.50 m from track centreline.
    const railDist = Math.abs(bestLat - RAIL_GAUGE_HALF)
    const railPulse = railDist < 0.14 ? Math.cos((railDist / 0.14) * Math.PI * 0.5) : 0
    const railBump = railPulse * railPulse * (onRoad ? CROSSING_RAIL_BUMP : RAIL_HEIGHT)

    if (onRoad) {
      return { hit: railDist < 0.14, y: bestTrackY, bump: railBump }
    }

    // Open railway bench: sloped crushed granite ballast bed + wooden sleepers + steel rails.
    const slopeShare = bestLat <= BED_HALF ? 1 : Math.max(0, 1 - (bestLat - BED_HALF) / BALLAST_SLOPE_RUN)
    const ballastY = bestTrackY + BALLAST_TOP_V * slopeShare - (1 - slopeShare) * 0.35
    const sleeperBump = bestLat < 1.0 ? Math.max(0, Math.sin((bestAlong / 0.65) * Math.PI * 2)) * 0.016 : 0
    return { hit: true, y: ballastY + sleeperBump + railBump, bump: sleeperBump + railBump }
  }

  /**
   * Samples the ground or road surface at (x, z) near reference height `refY`,
   * writing into `out` without allocating.
   */
  sample(
    x: number,
    z: number,
    refY: number,
    terrainHeight: HeightSampler,
    waterHeight: HeightSampler | null,
    out: SurfaceSample,
    waterBed?: WaterBedSampler | null,
    terrainCtx?: SurfaceTerrainContext | null,
  ): SurfaceSample {
    const list = this.cells.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)))
    let bestDistSq = Infinity
    let bestY = -Infinity
    let bestNx = 0
    let bestNy = 1
    let bestNz = 0
    let bestTx = 0
    let bestTz = 1
    let bestLateral = 0
    let bestHalf = 0
    let bestBridge = false
    let foundRoad = false

    if (list) {
      for (let k = 0; k < list.length; k++) {
        const { piece: p, slopes, index: i } = list[k]!
        const ax = p.x[i]!
        const ay = p.y[i]!
        const az = p.z[i]!
        const dx = p.x[i + 1]! - ax
        const dy = p.y[i + 1]! - ay
        const dz = p.z[i + 1]! - az
        const lenSq = dx * dx + dz * dz
        const t = lenSq > 1e-6 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / lenSq)) : 0
        const px = ax + dx * t
        const pz = az + dz * t
        const ex = x - px
        const ez = z - pz
        const distSq = ex * ex + ez * ez
        const halfW = p.half[i]! + (p.half[i + 1]! - p.half[i]!) * t
        const shoulderW = p.shoulder[i]! + (p.shoulder[i + 1]! - p.shoulder[i]!) * t
        const reach = halfW + shoulderW
        if (distSq > reach * reach) continue

        // Smooth C1 cubic Hermite road height and analytical longitudinal slope.
        const segLen = Math.sqrt(lenSq) || 1
        const m0 = slopes[i]!
        const m1 = slopes[i + 1]!
        const t2 = t * t
        const t3 = t2 * t
        const h00 = 2 * t3 - 3 * t2 + 1
        const h10 = t3 - 2 * t2 + t
        const h01 = -2 * t3 + 3 * t2
        const h11 = t3 - t2
        const by = ay + dy
        let py = h00 * ay + h10 * segLen * m0 + h01 * by + h11 * segLen * m1
        const tx = dx / segLen
        const tz = dz / segLen
        const dh00 = 6 * t2 - 6 * t
        const dh10 = 3 * t2 - 4 * t + 1
        const dh01 = -6 * t2 + 6 * t
        const dh11 = 3 * t2 - 2 * t
        let slope = (dh00 * ay + dh01 * by) / segLen + dh10 * m0 + dh11 * m1

        // On the outside of a bend where projection clamps to an interior vertex (t === 0 or 1),
        // project along the vertex's smoothed tangent so elevation glides continuously instead of flat-spotting.
        if (t === 0 && i > 0) {
          const vtx = p.tx[i]!
          const vtz = p.tz[i]!
          const dsAlong = Math.max(-segLen * 0.45, Math.min(segLen * 0.45, (x - ax) * vtx + (z - az) * vtz))
          py = ay + m0 * dsAlong
          slope = m0
        } else if (t === 1 && i + 1 < p.n - 1) {
          const vtx = p.tx[i + 1]!
          const vtz = p.tz[i + 1]!
          const bx = p.x[i + 1]!
          const bz = p.z[i + 1]!
          const dsAlong = Math.max(-segLen * 0.45, Math.min(segLen * 0.45, (x - bx) * vtx + (z - bz) * vtz))
          py = by + m1 * dsAlong
          slope = m1
        }

        // Ignore a bridge deck far above the car (car is driving underneath it).
        if (py > refY + 2.8) continue
        // Only use refY to separate genuinely vertically stacked decks (bridge over road);
        // on a single continuous road, always pick the strictly nearest segment so uphill vertices never step early.
        const verticallySplit = foundRoad && Math.abs(py - bestY) > 1.0
        const better =
          !foundRoad ||
          (verticallySplit ? Math.abs(py - refY) < Math.abs(bestY - refY) : distSq < bestDistSq)
        if (better) {
          foundRoad = true
          bestDistSq = distSq
          bestY = py
          const nLen = Math.hypot(slope, 1)
          bestNx = (-tx * slope) / nLen
          bestNy = 1 / nLen
          bestNz = (-tz * slope) / nLen
          bestTx = tx
          bestTz = tz
          // Right vector of (tx, tz) in Y-up is (-tz, tx).
          bestLateral = ex * -tz + ez * tx
          bestHalf = halfW
          bestBridge = ((p.flags[i]! | p.flags[i + 1]!) & ROAD_FLAG.bridge) !== 0
        }
      }
    }

    let waterY = -Infinity
    let bedY = -Infinity
    if (waterBed) {
      this.waterScratch.surfaceY = -Infinity
      this.waterScratch.bedY = -Infinity
      waterBed(x, z, this.waterScratch)
      waterY = this.waterScratch.surfaceY
      bedY = this.waterScratch.bedY
    } else if (waterHeight) {
      waterY = waterHeight(x, z)
    }

    if (foundRoad) {
      const roadDist = Math.sqrt(bestDistSq)
      const onShoulder = !bestBridge && roadDist > bestHalf + 0.08
      const rail = this.sampleTrackBump(x, z, bestY, true)
      // Gravel verge sits ~1.5 cm below the asphalt edge so wheels feel leaving the tarmac.
      const shoulderDrop = onShoulder ? -Math.min(0.02, (roadDist - bestHalf) * 0.03) : 0
      const deckY = bestY + 0.005 + shoulderDrop + rail.bump
      out.y = deckY
      out.nx = bestNx
      out.ny = bestNy
      out.nz = bestNz
      out.kind = bestBridge ? 'bridge' : onShoulder ? 'gravel' : 'asphalt'
      out.onRoad = !onShoulder
      out.lateralOffset = bestLateral
      out.roadDist = roadDist
      out.tx = bestTx
      out.tz = bestTz
      // Bridges and dry paved road decks sit above rivers/culverts and must not trigger underwater drag.
      out.waterY = bestBridge || waterY < deckY + 0.15 ? -Infinity : waterY
      out.onTrack = rail.hit
      return out
    }

    // Off-road: sample terrain heightfield and compute finite-difference normal.
    const h = terrainHeight(x, z)
    const inWater = waterY > -1e5 && (bedY > -1e5 ? waterY > bedY + 0.05 : waterY > h + 0.08)
    let effectiveY = inWater && bedY > -1e5 ? bedY : h
    const eps = 1.0
    const hx0 = terrainHeight(x - eps, z)
    const hx1 = terrainHeight(x + eps, z)
    const hz0 = terrainHeight(x, z - eps)
    const hz1 = terrainHeight(x, z + eps)
    const dhdX = (hx1 - hx0) / (2 * eps)
    const dhdZ = (hz1 - hz0) / (2 * eps)
    const invLen = 1 / Math.hypot(dhdX, 1, dhdZ)

    // Check open railway bench when off-road so the car physically rolls over ballast & rails.
    let onTrack = false
    if (!inWater) {
      const rail = this.sampleTrackBump(x, z, effectiveY, false)
      if (rail.hit && rail.y > effectiveY - 0.35) {
        effectiveY = Math.max(effectiveY, rail.y)
        onTrack = true
      }
    }

    // Classify off-road surface per wheel from water, track ballast, village streets, snow line, land cover, and weather.
    let kind: DriveSurfaceKind = 'grass'
    let onStreet = false
    if (inWater) {
      kind = 'water'
    } else if (onTrack) {
      kind = 'gravel'
    } else {
      const street = this.sampleStreet(x, z)
      if (street.hit) {
        kind = street.paved ? 'asphalt' : 'gravel'
        onStreet = street.paved
        effectiveY += STREET_LIFT
      } else {
        const weather = terrainCtx?.weather
        const season = terrainCtx?.season
        const snowLineY = terrainCtx?.snowLineY ?? 2350
        let rockShare = 0
        let looseShare = 0
        if (terrainCtx?.landCover) {
          const c = terrainCtx.landCover.sample(x, z, this.coverScratch)
          rockShare = c.rock
          looseShare = c.loose + c.moraine * 0.5
        }
        const snowCovered =
          season === 'winter' ||
          weather === 'snow' ||
          effectiveY >= snowLineY
        const wetSoft =
          weather === 'rain' ||
          weather === 'storm' ||
          (waterY > -1e5 && waterY > effectiveY - 0.45)

        if (rockShare > 0.48 || invLen < 0.72) {
          kind = 'rock'
        } else if (snowCovered && rockShare < 0.55) {
          kind = 'snow'
        } else if (looseShare > 0.38) {
          kind = 'gravel'
        } else if (wetSoft) {
          kind = 'mud'
        } else {
          kind = 'grass'
        }
      }
    }

    out.y = effectiveY
    out.nx = -dhdX * invLen
    out.ny = invLen
    out.nz = -dhdZ * invLen
    out.kind = kind
    out.onRoad = onStreet
    out.lateralOffset = 0
    out.roadDist = onStreet ? 0 : Infinity
    out.tx = 0
    out.tz = 1
    out.waterY = onStreet && waterY < effectiveY + 0.15 ? -Infinity : waterY
    out.onTrack = onTrack
    return out
  }

  /**
   * Finds the nearest open road lane pose to (x, z), for initial spawn or R-reset.
   * Faces the road direction closest to `preferYaw` when supplied.
   */
  nearestRoadPose(x: number, z: number, preferYaw?: number, maxRadius = 600): RoadPose | null {
    const preferSin = preferYaw !== undefined ? Math.sin(preferYaw) : 0
    const preferCos = preferYaw !== undefined ? Math.cos(preferYaw) : 0
    let bestDistSq = maxRadius * maxRadius
    let best: RoadPose | null = null

    for (let pi = 0; pi < this.pieces.length; pi++) {
      const p = this.pieces[pi]!
      const slopes = this.pieceSlopes[pi]!
      if (x < p.box[0] - maxRadius || x > p.box[2] + maxRadius || z < p.box[1] - maxRadius || z > p.box[3] + maxRadius) {
        continue
      }
      for (let i = 0; i + 1 < p.n; i++) {
        if ((p.flags[i]! & HIDDEN) || (p.flags[i + 1]! & HIDDEN)) continue
        const ax = p.x[i]!
        const az = p.z[i]!
        const dx = p.x[i + 1]! - ax
        const dz = p.z[i + 1]! - az
        const lenSq = dx * dx + dz * dz
        if (lenSq < 1e-4) continue
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / lenSq))
        const px = ax + dx * t
        const pz = az + dz * t
        const distSq = (x - px) * (x - px) + (z - pz) * (z - pz)
        if (distSq >= bestDistSq) continue

        bestDistSq = distSq
        const segLen = Math.sqrt(lenSq)
        let tx = dx / segLen
        let tz = dz / segLen
        const oneway = (p.flags[i]! & ROAD_FLAG.oneway) !== 0
        if (!oneway && preferYaw !== undefined && tx * preferSin + tz * preferCos < 0) {
          tx = -tx
          tz = -tz
        }
        // Right-hand lane offset in Y-up: right of (tx, tz) is (-tz, tx).
        const lane = p.lane[i]! + (p.lane[i + 1]! - p.lane[i]!) * t
        const t2 = t * t
        const t3 = t2 * t
        const ay = p.y[i]!
        const by = p.y[i + 1]!
        const py =
          (2 * t3 - 3 * t2 + 1) * ay +
          (t3 - 2 * t2 + t) * segLen * slopes[i]! +
          (-2 * t3 + 3 * t2) * by +
          (t3 - t2) * segLen * slopes[i + 1]!
        const dh00 = 6 * t2 - 6 * t
        const dh10 = 3 * t2 - 4 * t + 1
        const dh01 = -6 * t2 + 6 * t
        const dh11 = 3 * t2 - 2 * t
        const rawSlope = (dh00 * ay + dh01 * by) / segLen + dh10 * slopes[i]! + dh11 * slopes[i + 1]!
        const dirSign = tx * (dx / segLen) + tz * (dz / segLen) < 0 ? -1 : 1
        best = {
          x: px + -tz * lane,
          y: py,
          z: pz + tx * lane,
          yaw: Math.atan2(tx, tz),
          pitch: Math.atan(rawSlope * dirSign),
        }
      }
    }

    return best
  }

  /** Returns a reliable road pose anywhere on the network (used if far from roads). */
  fallbackPose(): RoadPose {
    const nearOrigin = this.nearestRoadPose(0, 0, 0, 20000)
    return nearOrigin ?? { ...DEFAULT_SPAWN }
  }
}

export function createSurfaceSample(): SurfaceSample {
  return {
    y: 0,
    nx: 0,
    ny: 1,
    nz: 0,
    kind: 'grass',
    onRoad: false,
    lateralOffset: 0,
    roadDist: Infinity,
    tx: 0,
    tz: 1,
    waterY: -Infinity,
    onTrack: false,
  }
}
