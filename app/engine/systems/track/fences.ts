/**
 * Pasture fences. Swiss alpine pastures are fenced along the railway to keep
 * cattle off the track, on one side, a few metres past the ballast. Runs are
 * planned once from the land beside the line, then drawn as two instanced
 * meshes, fence segments and gates, both made here in code.
 */
import { Color, Vector3 } from 'three'
import { palette } from '../../palette'
import { GROUND_MEADOW, slopeClass } from '../../terrain/chunk-build'
import type { Heightfield } from '../../terrain/heightfield'
import type { TrackLine } from '../../track/line'
import type { WorldData } from '../../world-data'
import { MeshBuilder } from '../mesh-builder'

/** Distance from the centre line to the fence, in metres: 2.2 m of bed and shoulder plus about 2.5 m of verge. */
export const FENCE_OFFSET = 4.8
export const FENCE_SEGMENT = 3
const RUN_MIN = 50
const RUN_MAX = 300
const GAP_MIN = 30
const GAP_MAX = 200
/** No fence this close to a station, in metres of chainage: platforms and level crossings. */
const STATION_CLEAR = 90
/** No fence this close to a passing loop, which lies at 4.5 m beside the main track. */
const LOOP_CLEAR = 200
/** Open track needed this far past each end of a segment, in metres, so no fence runs onto a bridge or into a tunnel. */
const SPAN_CLEAR = 12
const NEAR_STATION = 700
/** World Y of 2000 m above sea level. */
const HIGH_PASTURE = 1600
const LOW_SHARE = 0.35
/** Largest step between the bed and the ground at the fence, in metres; past it the fence would be on a cutting face or an embankment. */
const MAX_STEP = 2.5
const GATE_RUN = 90
/** Fences further than this are not drawn, in metres. A 1.1 m fence is under a pixel past it. */
export const FENCE_DISTANCE = 1200

/** What the planner asks of the land beside the line. */
export interface FenceSite {
  field: Heightfield
  forest: { coverage(x: number, z: number): number }
  glacier: { coverage(x: number, z: number): number }
  lakes: { contains(x: number, z: number, margin: number): boolean }
  rivers?: { near(x: number, z: number, clearance: number): boolean }
  /** True when (x, z) is under a building footprint, widened by a few metres. */
  building(x: number, z: number): boolean
  /** Whether any pass of the line runs within `clearance` metres of (x, z). */
  track: { near(x: number, z: number, clearance: number): boolean }
}

export interface FenceRun {
  start: number
  end: number
  /** +1 on the right facing Tirano, -1 on the left. */
  side: 1 | -1
  gate: number
}

export interface FencePlan {
  runs: FenceRun[]
}

export interface FenceSegment {
  x0: number
  y0: number
  z0: number
  x1: number
  y1: number
  z1: number
}

/** 0 to 1 from two integers and a channel, the same on every run. */
function runHash(i: number, j: number, channel: number): number {
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(j | 0, 0x165667b1) ^ Math.imul(channel + 1, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

/**
 * The same on every run: every choice is a hash of the run index.
 * @param loops Chainages of the passing loops, in metres.
 */
export function planFences(line: TrackLine, site: FenceSite, loops: readonly number[]): FencePlan {
  const field = site.field
  const n = Math.floor(line.chainageLength / FENCE_SEGMENT)
  const eligible = [new Uint8Array(n), new Uint8Array(n)]
  const p = new Vector3()
  const t = new Vector3()
  const crossing = (s: number) => line.stations.some((st) => Math.abs(st.chainage - s) < STATION_CLEAR)
  for (let k = 0; k < n; k++) {
    const s0 = k * FENCE_SEGMENT
    const s1 = s0 + FENCE_SEGMENT
    let open = true
    for (let s = s0 - SPAN_CLEAR; s <= s1 + SPAN_CLEAR && open; s += 3) {
      if (line.kindAt(Math.min(Math.max(s, 0), line.chainageLength)) !== 'open') open = false
    }
    if (!open || crossing(s0) || loops.some((chainage) => Math.abs(chainage - s0) < LOOP_CLEAR)) continue
    line.pointAtChainage((s0 + s1) / 2, p)
    line.tangentAtChainage((s0 + s1) / 2, t)
    const l = Math.hypot(t.x, t.z) || 1
    const rx = -t.z / l
    const rz = t.x / l
    for (let side = 0; side < 2; side++) {
      const sign = side === 0 ? -1 : 1
      const fx = p.x + rx * sign * FENCE_OFFSET
      const fz = p.z + rz * sign * FENCE_OFFSET
      // The pasture beyond the fence as well as the fence line itself.
      const bx = p.x + rx * sign * (FENCE_OFFSET + 8)
      const bz = p.z + rz * sign * (FENCE_OFFSET + 8)
      if (site.forest.coverage(fx, fz) > 0.15 || site.forest.coverage(bx, bz) > 0.3) continue
      if (site.glacier.coverage(fx, fz) > 0.05) continue
      if (slopeClass(field, fx, fz, 0) !== GROUND_MEADOW) continue
      if (site.lakes.contains(fx, fz, 3) || site.rivers?.near(fx, fz, 2) || site.building(fx, fz) || site.building(bx, bz)) continue
      if (Math.abs(field.sampleHeight(fx, fz) - (p.y - 0.35)) > MAX_STEP) continue
      // Another pass of the line within 4 m: a hairpin or the Brusio spiral.
      if (site.track.near(fx + rx * sign * 0.2, fz + rz * sign * 0.2, 4)) continue
      eligible[side]![k] = 1
    }
  }

  const runs: FenceRun[] = []
  let k = 0
  let index = 0
  while (k < n) {
    if (!eligible[0]![k] && !eligible[1]![k]) {
      k++
      continue
    }
    const want = Math.round((RUN_MIN + runHash(index, 1, 71) * (RUN_MAX - RUN_MIN)) / FENCE_SEGMENT)
    const reach = (side: number) => {
      let m = 0
      while (m < want && k + m < n && eligible[side]![k + m]) m++
      return m
    }
    const left = reach(0)
    const right = reach(1)
    const side = left === right ? (runHash(index, 2, 71) < 0.5 ? 0 : 1) : left > right ? 0 : 1
    const length = Math.max(left, right)
    const start = k * FENCE_SEGMENT
    const end = (k + length) * FENCE_SEGMENT
    if (end - start >= RUN_MIN) {
      line.pointAtChainage((start + end) / 2, p)
      const nearStation = line.stations.some((st) => Math.abs(st.chainage - start) < NEAR_STATION)
      if (nearStation || p.y > HIGH_PASTURE || runHash(index, 3, 71) < LOW_SHARE) {
        const gate = end - start >= GATE_RUN ? 1 + Math.floor(runHash(index, 4, 71) * (length - 2)) : -1
        runs.push({ start, end, side: side === 0 ? -1 : 1, gate })
      }
    }
    k += length + Math.round((GAP_MIN + runHash(index, 5, 71) * (GAP_MAX - GAP_MIN)) / FENCE_SEGMENT)
    index++
  }
  return { runs }
}

/** The segments of a run, post to post, standing on `field`. */
export function fenceSegments(line: TrackLine, field: Heightfield, run: FenceRun): FenceSegment[] {
  const p = new Vector3()
  const t = new Vector3()
  const posts: number[] = []
  for (let s = run.start; s <= run.end + 1e-3; s += FENCE_SEGMENT) {
    line.pointAtChainage(s, p)
    line.tangentAtChainage(s, t)
    const l = Math.hypot(t.x, t.z) || 1
    const x = p.x - (t.z / l) * run.side * FENCE_OFFSET
    const z = p.z + (t.x / l) * run.side * FENCE_OFFSET
    posts.push(x, field.sampleHeight(x, z), z)
  }
  const segments: FenceSegment[] = []
  for (let i = 0; i + 5 < posts.length; i += 3) {
    segments.push({ x0: posts[i]!, y0: posts[i + 1]!, z0: posts[i + 2]!, x1: posts[i + 3]!, y1: posts[i + 4]!, z1: posts[i + 5]! })
  }
  return segments
}

/** A bar of square section `half` metres from `a` to `b`, all four long faces and the top end. */
function bar(builder: MeshBuilder, a: readonly number[], b: readonly number[], half: number, color: Color): void {
  const dx = b[0]! - a[0]!
  const dy = b[1]! - a[1]!
  const dz = b[2]! - a[2]!
  const l = Math.hypot(dx, dy, dz) || 1
  const d = [dx / l, dy / l, dz / l]
  // Any direction not along the bar, then two across it.
  const ref = Math.abs(d[1]!) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  const cross = (u: number[], v: number[]) => [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!]
  const e1 = cross(d, ref)
  const n1 = Math.hypot(e1[0]!, e1[1]!, e1[2]!)
  const p = e1.map((x) => x / n1)
  const q = cross(d, p)
  const at = (o: readonly number[], su: number, sv: number) => [0, 1, 2].map((i) => o[i]! + (p[i]! * su + q[i]! * sv) * half)
  const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
  for (let f = 0; f < 4; f++) {
    const [u0, v0] = corners[f]!
    const [u1, v1] = corners[(f + 1) % 4]!
    const normal = [0, 1, 2].map((i) => p[i]! * (u0 + u1) + q[i]! * (v0 + v1))
    builder.quad(at(a, u0, v0), at(a, u1, v1), at(b, u1, v1), at(b, u0, v0), normal, color)
  }
  builder.quad(at(b, -1, -1), at(b, 1, -1), at(b, 1, 1), at(b, -1, 1), d, color)
}

/**
 * One fence segment, `FENCE_SEGMENT` long on z and centred on it: a larch
 * post at the -z end with a sloped top, and two split rails nailed to the
 * pasture side (+x).
 */
export function fenceBuilder(): MeshBuilder {
  const builder = new MeshBuilder()
  const post = new Color(palette.fenceWood).multiplyScalar(0.85)
  const rail = new Color(palette.fenceWood)
  const z0 = -FENCE_SEGMENT / 2
  builder.box(-0.05, 0.05, -0.15, 1.05, z0 - 0.05, z0 + 0.05, post, post)
  builder.quad([-0.05, 1.05, z0 - 0.05], [0.05, 1.12, z0 - 0.05], [0.05, 1.12, z0 + 0.05], [-0.05, 1.05, z0 + 0.05], [-0.57, 0.82, 0], post)
  for (const y of [0.45, 0.9]) builder.box(0.05, 0.09, y - 0.05, y + 0.05, z0, -z0, rail, rail, false)
  return builder
}

/** A gate in place of one segment: two posts, a frame of three bars and a brace. */
export function gateBuilder(): MeshBuilder {
  const builder = new MeshBuilder()
  const post = new Color(palette.fenceWood).multiplyScalar(0.85)
  const wood = new Color(palette.fenceWood).multiplyScalar(1.08)
  const z0 = -FENCE_SEGMENT / 2
  const z1 = FENCE_SEGMENT / 2
  for (const z of [z0, z1]) builder.box(-0.06, 0.06, -0.15, 1.2, z - 0.06, z + 0.06, post, post)
  const g0 = z0 + 0.12
  const g1 = z1 - 0.12
  for (const y of [0.2, 0.6, 1.0]) builder.box(0.06, 0.1, y - 0.045, y + 0.045, g0, g1, wood, wood, false)
  for (const z of [g0, g1]) builder.box(0.06, 0.1, 0.15, 1.05, z - 0.04, z + 0.04, wood, wood, false)
  bar(builder, [0.08, 0.22, g0 + 0.05], [0.08, 0.98, g1 - 0.05], 0.03, wood)
  return builder
}

/** Cell size of the lookup grids, metres; every clearance asked of them must be under it. */
const CELL = 25

/** Segments of polylines in a grid of `CELL` metre cells, for distance queries. */
class SegmentGrid {
  private readonly cells = new Map<number, number[]>()
  /** Per segment: x0, z0, x1, z1, half width. */
  private readonly segments: number[] = []

  add(x0: number, z0: number, x1: number, z1: number, half: number): void {
    const id = this.segments.length / 5
    this.segments.push(x0, z0, x1, z1, half)
    const c0 = Math.floor(Math.min(x0, x1) / CELL)
    const c1 = Math.floor(Math.max(x0, x1) / CELL)
    const r0 = Math.floor(Math.min(z0, z1) / CELL)
    const r1 = Math.floor(Math.max(z0, z1) / CELL)
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const key = r * 100_000 + c
        const list = this.cells.get(key)
        if (list) list.push(id)
        else this.cells.set(key, [id])
      }
    }
  }

  /** Whether any segment may lie in the world box, grown by a cell. True without looking for a box over 4,096 cells. */
  touches(x0: number, z0: number, x1: number, z1: number): boolean {
    const c0 = Math.floor(x0 / CELL) - 1
    const c1 = Math.floor(x1 / CELL) + 1
    const r0 = Math.floor(z0 / CELL) - 1
    const r1 = Math.floor(z1 / CELL) + 1
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > 4096) return true
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (this.cells.has(r * 100_000 + c)) return true
    return false
  }

  /** Whether (x, z) is within `clearance` metres of any segment's edge. */
  near(x: number, z: number, clearance: number): boolean {
    const cx = Math.floor(x / CELL)
    const cz = Math.floor(z / CELL)
    const s = this.segments
    for (let b = -1; b <= 1; b++) {
      for (let a = -1; a <= 1; a++) {
        const list = this.cells.get((cz + b) * 100_000 + cx + a)
        if (!list) continue
        for (const id of list) {
          const k = id * 5
          const ax = s[k]!
          const az = s[k + 1]!
          const ex = s[k + 2]! - ax
          const ez = s[k + 3]! - az
          const t = Math.min(Math.max(((x - ax) * ex + (z - az) * ez) / Math.max(ex * ex + ez * ez, 1e-6), 0), 1)
          if (Math.hypot(x - ax - ex * t, z - az - ez * t) - s[k + 4]! < clearance) return true
        }
      }
    }
    return false
  }
}

/**
 * The fence site from the loaded world: its forest and glacier masks, lakes
 * from the depth atlas, the drawn rivers and every pass of the line.
 * @param covered True where a house, street or road stands (`SystemContext.covered`).
 */
export function worldFenceSite(data: WorldData, covered: (x: number, z: number) => boolean): FenceSite {
  const track = new SegmentGrid()
  const points = data.line.points
  for (let i = 0; i + 1 < points.length / 3; i++) track.add(points[i * 3]!, points[i * 3 + 2]!, points[i * 3 + 3]!, points[i * 3 + 5]!, 0)
  // Only water within a cell or two of the line can reach a fence, and the ribbons hold over 100,000 sections.
  const rivers = new SegmentGrid()
  for (const ribbon of data.ribbons) {
    const box = ribbon.box
    if (!track.touches(box[0]!, box[1]!, box[2]!, box[3]!)) continue
    const c = ribbon.centres
    for (let k = 0; k + 1 < ribbon.widths.length; k++) {
      const x0 = c[k * 2]!
      const z0 = c[k * 2 + 1]!
      const x1 = c[k * 2 + 2]!
      const z1 = c[k * 2 + 3]!
      // `next` is 0 where the ribbon's next section starts another piece, often kilometres away.
      if (!ribbon.next[k]) continue
      if (track.touches(Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1))) rivers.add(x0, z0, x1, z1, ribbon.widths[k]! / 2)
    }
  }
  return {
    field: data.field,
    forest: data.forest,
    glacier: data.glacier,
    lakes: { contains: (x, z, margin) => data.atlas.shoreSmooth(x, z).d > -margin },
    rivers,
    building: covered,
    track,
  }
}
