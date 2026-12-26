/**
 * Rivers and streams cut into the ground. Each waterway's surface lies under
 * its banks: a river's comes from the heightmap, which already holds its
 * channel (`terrain/shore.ts`); a stream's lies a hand or two under the
 * ground the detail patches draw, swissALTI3D relief included. The detail
 * patches are then lowered under the channel's profile, a bed under the water
 * and a cut bank up to the meadow, and the bank strips draw that profile
 * finely (`systems/water/banks.ts`). No three.js.
 */
import { triangleAt, type Heightfield } from '../terrain/heightfield'
import type { RibbonPoints } from '../terrain/ribbons'
import type { TrackLine } from '../track/line'
import { FALL_SITES, FALL_SPACING, fallHalfWidth, fallLine, fallPool, type FallPool, type FallSite } from '../waterfalls/sites'
import { ACROSS, legacySurface, TrackNear, type CarvedSurface, type RiverRibbon } from './rivers'
import { WATERWAY, isSlim, waterwayBank, waterwayDepth } from './river-width'

/** Metres of the stream's own ground under which the water lies, for a slim stream `2 * half` metres wide. */
export function streamFreeboard(half: number): number {
  return 0.16 + 0.1 * 2 * half
}

/** The bank's height over the water, in metres. */
export function channelFreeboard(kind: number, half: number): number {
  return kind === WATERWAY.river || !isSlim(half) ? waterwayBank(kind, half) : streamFreeboard(half)
}

/** Metres across from the water's edge to the top of the cut bank: a stream cuts a steep little bank, a gravel river a slope of about 1 in 2. */
export function bankRun(kind: number, half: number): number {
  const freeboard = channelFreeboard(kind, half)
  return kind === WATERWAY.river ? freeboard / 0.5 : Math.max(0.25, freeboard / 1.1)
}

/**
 * The channel's ground in metres over its water surface, `d` metres from the
 * centre line: a rounded bed down to `depth` under the water, the waterline
 * at `half`, then the bank rising to `freeboard` over `run` metres with a
 * rounded top, and on gently past it so it meets higher ground.
 */
export function channelProfile(d: number, half: number, depth: number, freeboard: number, run: number): number {
  const a = Math.abs(d)
  if (a <= half) {
    const u = a / Math.max(half, 1e-3)
    return -0.02 - (depth - 0.02) * Math.pow(Math.max(0, 1 - u * u), 0.7)
  }
  const t = (a - half) / run
  if (t <= 1) return -0.02 + (freeboard + 0.02) * t * (2 - t)
  return freeboard + (a - half - run) * 0.35
}

/** A river's water stays this far under its lower bank, in metres, and sinks at most `RIVER_SINK_MAX` under the channel the heightmap holds for it. */
const RIVER_UNDER_BANK = 0.35
const RIVER_SINK_MAX = 1.5
/** Metres the ground stays under the channel profile at each carve point. */
export const CARVE_CLEAR = 0.04
/** Across offsets of the carve points, as shares of `half` inside the water and of the bank run past it. */
const CARVE_WATER = [0, 0.5, 1]
const CARVE_BANK = [0.5, 1]
/** Carve points keep this far from the railway's centre line, in metres: its bed and ballast are never lowered. */
const TRACK_KEEP = 3.2

/** A fall's sheet lies this far under the ground it pours over, in metres, in a notch cut for it; its bed a few centimetres under the sheet. */
const NOTCH_DEPTH = 0.7
const SHEET_THICKNESS = 0.08
/** Rise of a notch's rock walls per metre out from the sheet. */
export const NOTCH_WALL = 1.6
/** Metres from the sheet's edge to the top of the notch's wall, and a little past. */
export const NOTCH_RUN = NOTCH_DEPTH / NOTCH_WALL + 0.2
/** A plunge pool's water lies this far under the lowest ground round its rim, and this far under the fall's foot, in metres. */
const POOL_UNDER_RIM = 0.4
const POOL_UNDER_FOOT = 0.3
/** Metres past a pool's edge a stream leaving it still lies at the pool's surface. */
const POOL_OUTFLOW = 3

export interface FallCut {
  /** The sheet's surface at each point of `fallLine`, world Y, never rising downstream. */
  sheet: Float32Array
  pool: FallPool & { surface: number; depth: number }
}

/** The swissALTI3D relief the detail patches draw, before any channel is cut into it. */
export interface NaturalRelief {
  /** Metres at world (x, z): 0 where there is no patch data, NaN while the tile there is still loading. */
  at(x: number, z: number): number
}

interface Cached {
  surface: Float32Array
  /** The heightmap's height at each section's centre when its surface was worked out: a changed tile makes it stale. */
  coarse: Float32Array
}

const corners = [0, 0, 0]
const weights = [0, 0, 0]

function coarseHeight(field: Heightfield, x: number, z: number): number {
  return triangleAt(field, x, z, corners, weights)
}

/**
 * The water surface of every waterway where it is cut into the ground, and
 * the points each detail patch lowers its ground under. Surfaces are worked
 * out when first asked for and kept until the heightmap under them changes.
 */
export class ChannelPlan implements CarvedSurface {
  /** Null until the terrain has the detail index: streams are then drawn on the ground as before. */
  relief: NaturalRelief | null = null
  private readonly cache = new Map<RiverRibbon, Cached>()
  private readonly track: TrackNear | null
  private readonly fallCuts: (FallCut | null)[]
  /** The heightmap at each fall's lip when its cut was worked out. */
  private readonly fallCoarse: Float32Array
  private readonly fallBoxes: Float32Array

  constructor(
    private readonly ribbons: readonly RiverRibbon[],
    private readonly field: Heightfield,
    line: TrackLine | null,
    readonly falls: readonly FallSite[] = FALL_SITES,
  ) {
    this.track = line ? new TrackNear(line) : null
    this.fallCuts = falls.map(() => null)
    this.fallCoarse = new Float32Array(falls.length).fill(NaN)
    this.fallBoxes = new Float32Array(falls.length * 4)
    falls.forEach((site, f) => {
      const pool = fallPool(site)
      const reach = pool.radius + site.width + 3
      let x0 = pool.x - reach
      let z0 = pool.z - reach
      let x1 = pool.x + reach
      let z1 = pool.z + reach
      for (let k = 0; k < site.points.length; k += 2) {
        x0 = Math.min(x0, site.points[k]! - site.width - 3)
        z0 = Math.min(z0, site.points[k + 1]! - site.width - 3)
        x1 = Math.max(x1, site.points[k]! + site.width + 3)
        z1 = Math.max(z1, site.points[k + 1]! + site.width + 3)
      }
      this.fallBoxes.set([x0, z0, x1, z1], f * 4)
    })
    for (const ribbon of ribbons) {
      const n = ribbon.widths.length
      this.cache.set(ribbon, { surface: new Float32Array(n).fill(NaN), coarse: new Float32Array(n).fill(NaN) })
    }
  }

  /** True for a section that is never cut: in a lake's mouth or under a bridge deck, where the lake or the corridor holds the ground. */
  static uncut(ribbon: RiverRibbon, s: number): boolean {
    return ribbon.mouth[s]! > 0.3 || !Number.isNaN(ribbon.ceiling[s]!)
  }

  /**
   * How much the cut surface counts: the detail patch drawn at the section,
   * with its edge fade, since only a patch holds the cut. Past the patches a
   * river lies on the channel the heightmap holds and a stream on its ground.
   */
  weight(ribbon: RiverRibbon, s: number): number {
    if (ChannelPlan.uncut(ribbon, s)) return 0
    return this.field.detailWeight(ribbon.centres[s * 2]!, ribbon.centres[s * 2 + 1]!)
  }

  /** The surface of section `s` in world Y, or NaN where it cannot be known yet (a stream whose relief is still loading). */
  surface(ribbon: RiverRibbon, s: number): number {
    const cached = this.cache.get(ribbon)
    if (!cached) return NaN
    const cx = ribbon.centres[s * 2]!
    const cz = ribbon.centres[s * 2 + 1]!
    const coarse = coarseHeight(this.field, cx, cz)
    const known = cached.surface[s]!
    if (!Number.isNaN(known) && Math.abs(cached.coarse[s]! - coarse) < 0.01) return known
    const y = ribbon.kind === WATERWAY.river || !isSlim(ribbon.widths[s]! / 2) ? this.riverSurface(ribbon, s) : this.streamSurface(ribbon, s)
    if (Number.isNaN(y)) return NaN
    cached.surface[s] = y
    cached.coarse[s] = coarse
    return y
  }

  /**
   * As the ribbon lays itself over the heightmap, which holds a river's
   * channel at 20 m, then sunk under the lower of its banks a bank's run
   * out from the water, which that grid is too coarse to hold.
   */
  private riverSurface(ribbon: RiverRibbon, s: number): number {
    const laid = legacySurface(ribbon, s, (x, z) => coarseHeight(this.field, x, z))
    const half = ribbon.widths[s]! / 2
    const cx = ribbon.centres[s * 2]!
    const cz = ribbon.centres[s * 2 + 1]!
    const ux = (ribbon.ground[s * 4]! - cx) / half
    const uz = (ribbon.ground[s * 4 + 1]! - cz) / half
    const reach = half + bankRun(ribbon.kind, half)
    const bank = Math.min(this.natural(cx + ux * reach, cz + uz * reach), this.natural(cx - ux * reach, cz - uz * reach))
    return Math.max(laid - RIVER_SINK_MAX, Math.min(laid, bank - RIVER_UNDER_BANK))
  }

  /**
   * The lowest ground across the stream and half a step up and down it, less
   * its freeboard, and the same for the sections either side, so one high
   * sample never lifts the water; then eased into a lake, a river it runs
   * into, or under a road deck as `legacySurface` does.
   */
  private streamSurface(ribbon: RiverRibbon, s: number): number {
    const relief = this.relief
    if (!relief) return NaN
    const n = ribbon.widths.length
    let low = Infinity
    for (const k of [s - 1, s, s + 1]) {
      if (k < 0 || k >= n) continue
      if (k === s - 1 && !ribbon.next[k]) continue
      if (k === s + 1 && !ribbon.next[s]) continue
      const g = this.naturalLow(ribbon, k, relief)
      if (Number.isNaN(g)) return NaN
      low = Math.min(low, g - channelFreeboard(ribbon.kind, ribbon.widths[k]! / 2))
    }
    let y = legacySurface(ribbon, s, (x, z) => coarseHeight(this.field, x, z) + (relief.at(x, z) || 0), low)
    // A stream leaving a plunge pool lies at the pool's surface until it is clear of it.
    const cx = ribbon.centres[s * 2]!
    const cz = ribbon.centres[s * 2 + 1]!
    for (let f = 0; f < this.falls.length; f++) {
      const b = this.fallBoxes
      if (cx < b[f * 4]! || cz < b[f * 4 + 1]! || cx > b[f * 4 + 2]! || cz > b[f * 4 + 3]!) continue
      const cut = this.fallCut(f)
      if (!cut) return NaN
      if (Math.hypot(cx - cut.pool.x, cz - cut.pool.z) < cut.pool.radius + POOL_OUTFLOW) y = Math.min(y, cut.pool.surface)
    }
    return y
  }

  /**
   * Fall `f`'s sheet and pool, cut into the ground: the sheet a notch's depth
   * under the lowest ground across it, never rising downstream; the pool
   * under the lowest ground round its rim and under the foot. Null while the
   * relief there is still loading.
   */
  fallCut(f: number): FallCut | null {
    const site = this.falls[f]!
    const lip = coarseHeight(this.field, site.points[0]!, site.points[1]!)
    const known = this.fallCuts[f]
    if (known && Math.abs(this.fallCoarse[f]! - lip) < 0.01) return known
    const relief = this.relief
    if (!relief) return null
    const natural = (x: number, z: number) => {
      const r = relief.at(x, z)
      return Number.isNaN(r) ? NaN : coarseHeight(this.field, x, z) + r
    }
    const line = fallLine(site)
    const count = line.length / 2
    const sheet = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      const a = Math.max(0, i - 1)
      const b = Math.min(count - 1, i + 1)
      const dx = line[b * 2]! - line[a * 2]!
      const dz = line[b * 2 + 1]! - line[a * 2 + 1]!
      const dl = Math.hypot(dx, dz) || 1
      const half = fallHalfWidth(site, i / (count - 1))
      const x = line[i * 2]!
      const z = line[i * 2 + 1]!
      let low = Infinity
      for (const u of [-1, 0, 1]) low = Math.min(low, natural(x - (dz / dl) * half * u, z + (dx / dl) * half * u))
      if (Number.isNaN(low)) return null
      sheet[i] = Math.min(low - NOTCH_DEPTH, i > 0 ? sheet[i - 1]! : Infinity)
    }
    const pool = fallPool(site)
    let rim = Infinity
    for (let k = 0; k < 16; k++) {
      const angle = (k / 16) * Math.PI * 2
      rim = Math.min(rim, natural(pool.x + Math.cos(angle) * (pool.radius + 1.2), pool.z + Math.sin(angle) * (pool.radius + 1.2)))
    }
    if (Number.isNaN(rim)) return null
    const cut: FallCut = {
      sheet,
      pool: { ...pool, surface: Math.min(rim - POOL_UNDER_RIM, sheet[count - 1]! - POOL_UNDER_FOOT), depth: 0.9 + 0.06 * site.width },
    }
    this.fallCuts[f] = cut
    this.fallCoarse[f] = lip
    return cut
  }

  /** Height of fall `f` at point `i` of its line and `across` (-1 to 1 on the sheet, past that the notch's walls), or NaN where it is not cut yet. */
  fallSurface(f: number, i: number, across: number): number {
    const cut = this.fallCut(f)
    if (!cut) return NaN
    const site = this.falls[f]!
    const half = fallHalfWidth(site, i / (cut.sheet.length - 1))
    const d = Math.abs(across) * half
    return cut.sheet[i]! + (d <= half ? 0 : Math.min(NOTCH_DEPTH, (d - half) * NOTCH_WALL))
  }

  /** Lowest natural ground across section `k`, at the centre and at every `ACROSS` sample. */
  private naturalLow(ribbon: RiverRibbon, k: number, relief: NaturalRelief): number {
    const g = ribbon.ground
    let low = Infinity
    for (const u of ACROSS) {
      const f = (u + 1) / 2
      const x = g[k * 4]! + (g[k * 4 + 2]! - g[k * 4]!) * f
      const z = g[k * 4 + 1]! + (g[k * 4 + 3]! - g[k * 4 + 1]!) * f
      const r = relief.at(x, z)
      if (Number.isNaN(r)) return NaN
      low = Math.min(low, coarseHeight(this.field, x, z) + r)
    }
    return low
  }

  /**
   * Points in the box, `along` metres apart down each channel, that the drawn
   * ground stays under: x, z and the channel's profile less `CARVE_CLEAR`.
   * Sections whose surface is not known yet give none.
   */
  points(x0: number, z0: number, x1: number, z1: number, along: number): RibbonPoints {
    const out: number[] = []
    for (const ribbon of this.ribbons) {
      const b = ribbon.box
      if (b[2]! < x0 - 20 || b[0]! > x1 + 20 || b[3]! < z0 - 20 || b[1]! > z1 + 20) continue
      const n = ribbon.widths.length
      const c = ribbon.centres
      const g = ribbon.ground
      for (let s = 0; s + 1 < n; s++) {
        if (!ribbon.next[s]) continue
        const ax = c[s * 2]!
        const az = c[s * 2 + 1]!
        const bx = c[s * 2 + 2]!
        const bz = c[s * 2 + 3]!
        const reach = Math.max(ribbon.widths[s]!, ribbon.widths[s + 1]!) / 2 + 4
        if (Math.max(ax, bx) < x0 - reach || Math.min(ax, bx) > x1 + reach || Math.max(az, bz) < z0 - reach || Math.min(az, bz) > z1 + reach) continue
        if (ChannelPlan.uncut(ribbon, s) || ChannelPlan.uncut(ribbon, s + 1)) continue
        const w0 = this.surface(ribbon, s)
        const w1 = this.surface(ribbon, s + 1)
        if (Number.isNaN(w0) || Number.isNaN(w1)) continue
        const length = Math.hypot(bx - ax, bz - az)
        const steps = Math.max(1, Math.ceil(length / along))
        const last = s + 2 === n || !ribbon.next[s + 1] ? steps : steps - 1
        for (let q = 0; q <= last; q++) {
          const t = q / steps
          const half = (ribbon.widths[s]! + (ribbon.widths[s + 1]! - ribbon.widths[s]!) * t) / 2
          const w = w0 + (w1 - w0) * t
          const cx = ax + (bx - ax) * t
          const cz = az + (bz - az) * t
          // Unit across, toward the left bank (`ground` holds left then right).
          const lx = g[s * 4]! + (g[s * 4 + 4]! - g[s * 4]!) * t - cx
          const lz = g[s * 4 + 1]! + (g[s * 4 + 5]! - g[s * 4 + 1]!) * t - cz
          const ll = Math.hypot(lx, lz) || 1
          const ux = lx / ll
          const uz = lz / ll
          const depth = waterwayDepth(ribbon.kind, half)
          const freeboard = channelFreeboard(ribbon.kind, half)
          const run = bankRun(ribbon.kind, half)
          const put = (d: number) => {
            const x = cx + ux * d
            const z = cz + uz * d
            if (x < x0 || x > x1 || z < z0 || z > z1) return
            if (this.track) {
              this.track.find(x, z)
              if (this.track.distance < TRACK_KEEP) return
            }
            out.push(x, z, w + channelProfile(d, half, depth, freeboard, run) - CARVE_CLEAR)
          }
          for (const f of CARVE_WATER) {
            put(f * half)
            if (f > 0) put(-f * half)
          }
          for (const f of CARVE_BANK) {
            put(half + f * run)
            put(-half - f * run)
          }
        }
      }
    }
    this.fallPoints(x0, z0, x1, z1, along, out)
    return Float32Array.from(out)
  }

  /** The notch under each fall's sheet and its walls, and the bowl of its pool, as `points` gives them. */
  private fallPoints(x0: number, z0: number, x1: number, z1: number, along: number, out: number[]): void {
    const put = (x: number, z: number, y: number) => {
      if (x >= x0 && x <= x1 && z >= z0 && z <= z1) out.push(x, z, y - CARVE_CLEAR)
    }
    for (let f = 0; f < this.falls.length; f++) {
      const b = this.fallBoxes
      if (b[f * 4 + 2]! < x0 || b[f * 4]! > x1 || b[f * 4 + 3]! < z0 || b[f * 4 + 1]! > z1) continue
      const cut = this.fallCut(f)
      if (!cut) continue
      const site = this.falls[f]!
      const line = fallLine(site)
      const count = line.length / 2
      const every = Math.max(1, Math.round(along / FALL_SPACING))
      for (let i = 0; i < count; i += every) {
        const a = Math.max(0, i - 1)
        const c = Math.min(count - 1, i + 1)
        const dx = line[c * 2]! - line[a * 2]!
        const dz = line[c * 2 + 1]! - line[a * 2 + 1]!
        const dl = Math.hypot(dx, dz) || 1
        const ux = -dz / dl
        const uz = dx / dl
        const half = fallHalfWidth(site, i / (count - 1))
        const x = line[i * 2]!
        const z = line[i * 2 + 1]!
        const bed = cut.sheet[i]! - SHEET_THICKNESS
        for (const u of [0, 0.5, 1, -0.5, -1]) put(x + ux * half * u, z + uz * half * u, bed)
        for (const e of [0.5, 1]) {
          const wall = cut.sheet[i]! + Math.min(NOTCH_DEPTH, e * NOTCH_RUN * NOTCH_WALL)
          put(x + ux * (half + e * NOTCH_RUN), z + uz * (half + e * NOTCH_RUN), wall)
          put(x - ux * (half + e * NOTCH_RUN), z - uz * (half + e * NOTCH_RUN), wall)
        }
      }
      const pool = cut.pool
      for (const r of [0, 0.35, 0.7, 1]) {
        const around = r === 0 ? 1 : Math.round(8 + 16 * r)
        for (let k = 0; k < around; k++) {
          const angle = (k / around) * Math.PI * 2
          put(pool.x + Math.cos(angle) * r * pool.radius, pool.z + Math.sin(angle) * r * pool.radius, pool.surface - pool.depth * (1 - r * r))
        }
      }
      for (let k = 0; k < 28; k++) {
        const angle = (k / 28) * Math.PI * 2
        put(pool.x + Math.cos(angle) * (pool.radius + 1), pool.z + Math.sin(angle) * (pool.radius + 1), pool.surface + 0.35)
      }
    }
  }

  /** River centre lines about every `along` metres, with no height: the coarse chunk levels keep under the heightmap there, which holds the channel. */
  riverLines(along: number): RibbonPoints {
    const out: number[] = []
    for (const ribbon of this.ribbons) {
      if (ribbon.kind !== WATERWAY.river) continue
      const c = ribbon.centres
      for (let s = 0; s < ribbon.widths.length; s++) {
        if (ChannelPlan.uncut(ribbon, s)) continue
        out.push(c[s * 2]!, c[s * 2 + 1]!, NaN)
        if (!ribbon.next[s]) continue
        const steps = Math.floor(Math.hypot(c[s * 2 + 2]! - c[s * 2]!, c[s * 2 + 3]! - c[s * 2 + 1]!) / along)
        for (let q = 1; q < steps; q++) {
          const t = q / steps
          out.push(c[s * 2]! + (c[s * 2 + 2]! - c[s * 2]!) * t, c[s * 2 + 1]! + (c[s * 2 + 3]! - c[s * 2 + 1]!) * t, NaN)
        }
      }
    }
    return Float32Array.from(out)
  }

  /** The ground before any channel is cut into it: the heightmap and, where it is known, the detail relief. */
  natural(x: number, z: number): number {
    return coarseHeight(this.field, x, z) + (this.relief?.at(x, z) || 0)
  }

  /** True when a detail tile's box, with a margin, holds a section of any waterway: only those patches need the relief round them before they are built. */
  touches(x0: number, z0: number, x1: number, z1: number): boolean {
    const b = this.fallBoxes
    for (let f = 0; f < this.falls.length; f++) {
      if (b[f * 4 + 2]! >= x0 - 30 && b[f * 4]! <= x1 + 30 && b[f * 4 + 3]! >= z0 - 30 && b[f * 4 + 1]! <= z1 + 30) return true
    }
    for (const ribbon of this.ribbons) {
      const b = ribbon.box
      if (b[2]! >= x0 - 30 && b[0]! <= x1 + 30 && b[3]! >= z0 - 30 && b[1]! <= z1 + 30) return true
    }
    return false
  }
}
