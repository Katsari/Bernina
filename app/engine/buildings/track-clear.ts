// Every part near the track also has its clearances capped, so no eaves or
// balcony hangs over it.
import { Vector3 } from 'three'
import type { BuildingsHeader, Packed } from '../data/unpack'
import type { TrackLine } from '../track/line'
import { chainageOfArc, type TrackFrame } from '../train/layout'
import { loopOffset, TURNOUT_LENGTH } from '../train/timetable'

/** Half the width of a car body, 2.65 m, in metres. */
const TRAIN_BODY_HALF_WIDTH = 1.33
/** Half the width a train sweeps: the body plus its overhang in curves, in metres. */
export const TRAIN_HALF_WIDTH = 1.9
export const TRACK_CLEARANCE = 1.2
export const TRACK_KEEP_OUT = TRAIN_HALF_WIDTH + TRACK_CLEARANCE
const STEP = 2
const MIN_SIDE = 3
/** A sliver reads wrong, so a deeper cut removes the part. */
const MAX_CUT = 0.5
const CUT_STEP = 0.25
const SPECK = 0.05
const CELL = 25

export interface TrackEnvelope {
  segments: Float32Array
  cells: Map<number, number[]>
}

const cellKey = (cx: number, cz: number) => (cz + 4096) * 8192 + (cx + 4096)

export function trackEnvelope(line: TrackLine, frame: TrackFrame): TrackEnvelope {
  const out: number[] = []
  const p = new Vector3()
  const q = new Vector3()
  const open = (arc: number) => line.kindAt(chainageOfArc(line, arc)) !== 'tunnel'
  for (let s = 0; s < line.length; s += STEP) {
    const e = Math.min(line.length, s + STEP)
    if (!open(s) && !open(e)) continue
    line.pointAt(s, p)
    line.pointAt(e, q)
    out.push(p.x, p.z, q.x, q.z)
  }
  const table = frame.table
  for (const middle of table.crossings) {
    const reach = table.loopHalf + TURNOUT_LENGTH
    for (let s = Math.max(0, middle - reach); s < Math.min(line.length, middle + reach); s += STEP) {
      const e = s + STEP
      if (loopOffset(table, s) === 0 && loopOffset(table, e) === 0) continue
      if (!open(s) && !open(e)) continue
      frame.point(s, -1, p)
      frame.point(e, -1, q)
      out.push(p.x, p.z, q.x, q.z)
    }
  }
  const segments = Float32Array.from(out)
  const cells = new Map<number, number[]>()
  for (let k = 0; k < segments.length / 4; k++) {
    const x0 = Math.floor(Math.min(segments[k * 4]!, segments[k * 4 + 2]!) / CELL)
    const x1 = Math.floor(Math.max(segments[k * 4]!, segments[k * 4 + 2]!) / CELL)
    const z0 = Math.floor(Math.min(segments[k * 4 + 1]!, segments[k * 4 + 3]!) / CELL)
    const z1 = Math.floor(Math.max(segments[k * 4 + 1]!, segments[k * 4 + 3]!) / CELL)
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const key = cellKey(cx, cz)
        const list = cells.get(key)
        if (list) list.push(k)
        else cells.set(key, [k])
      }
    }
  }
  return { segments, cells }
}

export interface Rectangle {
  x: number
  z: number
  ux: number
  uz: number
  hw: number
  hd: number
}

function pointToBox(u: number, v: number, hw: number, hd: number): number {
  const du = Math.max(0, Math.abs(u) - hw)
  const dv = Math.max(0, Math.abs(v) - hd)
  return Math.hypot(du, dv)
}

function pointToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax
  const dz = bz - az
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)))
  return Math.hypot(px - ax - t * dx, pz - az - t * dz)
}

/** True when the segment crosses the rectangle [-hw, hw] by [-hd, hd] (Liang and Barsky clipping). */
function segmentHitsBox(u0: number, v0: number, u1: number, v1: number, hw: number, hd: number): boolean {
  let t0 = 0
  let t1 = 1
  const du = u1 - u0
  const dv = v1 - v0
  for (const [p, q] of [[-du, u0 + hw], [du, hw - u0], [-dv, v0 + hd], [dv, hd - v0]] as const) {
    if (p === 0) {
      if (q < 0) return false
      continue
    }
    const r = q / p
    if (p < 0) t0 = Math.max(t0, r)
    else t1 = Math.min(t1, r)
    if (t0 > t1) return false
  }
  return true
}

export function trackDistance(envelope: TrackEnvelope, r: Rectangle, reach: number): number {
  const radius = Math.hypot(r.hw, r.hd) + reach
  const x0 = Math.floor((r.x - radius) / CELL)
  const x1 = Math.floor((r.x + radius) / CELL)
  const z0 = Math.floor((r.z - radius) / CELL)
  const z1 = Math.floor((r.z + radius) / CELL)
  const s = envelope.segments
  let best = reach
  for (let cz = z0; cz <= z1; cz++) {
    for (let cx = x0; cx <= x1; cx++) {
      for (const k of envelope.cells.get(cellKey(cx, cz)) ?? []) {
        const local = (x: number, z: number): [number, number] => [(x - r.x) * r.ux + (z - r.z) * r.uz, -(x - r.x) * r.uz + (z - r.z) * r.ux]
        const [u0, v0] = local(s[k * 4]!, s[k * 4 + 1]!)
        const [u1, v1] = local(s[k * 4 + 2]!, s[k * 4 + 3]!)
        if (segmentHitsBox(u0, v0, u1, v1, r.hw, r.hd)) return 0
        let d = Math.min(pointToBox(u0, v0, r.hw, r.hd), pointToBox(u1, v1, r.hw, r.hd))
        for (const [cu, cv] of [[-r.hw, -r.hd], [r.hw, -r.hd], [r.hw, r.hd], [-r.hw, r.hd]] as const) {
          d = Math.min(d, pointToSegment(cu, cv, u0, v0, u1, v1))
        }
        best = Math.min(best, d)
      }
    }
  }
  return best
}

export interface TrackClearing {
  trimmed: number[]
  removed: number[]
}

/** A building part the line runs through under its roof (`TrackLine.passages`): the track in the part's own frame. */
export interface TrackShed {
  /** A point on the track centreline and its unit direction, in the part frame: `u` along the width (+x), `v` along the depth (+z), metres. */
  u: number
  v: number
  du: number
  dv: number
  /** World Y of the rail inside the shed. */
  railY: number
}

/**
 * A track shed's doorway and walls, metres: half the doorway's width across
 * the track (the train's sweep plus a margin), its height over the rail, and
 * the least eaves height over the rail, which leaves room for a lintel and
 * the roof slab.
 */
export const SHED = { doorHalfWidth: TRAIN_HALF_WIDTH + 0.6, doorHeight: 5.2, eavesOverRail: 6 } as const

/** Metres between the track samples that find the parts over a passage. */
const SHED_STEP = 1

/**
 * The parts the track passes through inside `line.passages`, keyed by part
 * index. Landmark parts (`skip`) are left out.
 */
export function findTrackSheds(line: TrackLine, centres: Float32Array, size: Float32Array, angle: Float32Array, skip: (i: number) => boolean = () => false): Map<number, TrackShed> {
  const sheds = new Map<number, TrackShed>()
  if (line.passages.length === 0) return sheds
  const p = new Vector3()
  const t = new Vector3()
  const count = centres.length / 2
  for (const passage of line.passages) {
    const samples: number[] = []
    for (let s = passage.start; s <= passage.end; s += SHED_STEP) {
      line.pointAtChainage(s, p)
      samples.push(p.x, p.y, p.z)
    }
    line.tangentAtChainage((passage.start + passage.end) / 2, t)
    const tl = Math.hypot(t.x, t.z) || 1
    for (let i = 0; i < count; i++) {
      if (skip(i) || size[i * 2]! <= SPECK) continue
      const x = centres[i * 2]!
      const z = centres[i * 2 + 1]!
      const c = Math.cos(angle[i]!)
      const sn = Math.sin(angle[i]!)
      const hw = size[i * 2]! / 2
      const hd = size[i * 2 + 1]! / 2
      let inside = 0
      let railY = 0
      let u0 = 0
      let v0 = 0
      for (let k = 0; k < samples.length; k += 3) {
        const dx = samples[k]! - x
        const dz = samples[k + 2]! - z
        const u = dx * c + dz * sn
        const v = -dx * sn + dz * c
        if (Math.abs(u) > hw || Math.abs(v) > hd) continue
        if (inside === 0) [u0, v0] = [u, v]
        inside++
        railY += samples[k + 1]!
      }
      if (inside === 0) continue
      const du = (t.x * c + t.z * sn) / tl
      const dv = (-t.x * sn + t.z * c) / tl
      sheds.set(i, { u: u0, v: v0, du, dv, railY: railY / inside })
    }
  }
  return sheds
}

/** `skip` parts are drawn by a landmark and left alone. `clearance` is four per part: +width, -width, +depth, -depth. */
export function clearTrackParts(
  envelope: TrackEnvelope,
  centres: Float32Array,
  size: Float32Array,
  angle: Float32Array,
  height: Float32Array,
  clearance: Float32Array | null,
  skip: (i: number) => boolean = () => false,
): TrackClearing {
  return drain(clearTrackPartsSteps(envelope, centres, size, angle, height, clearance, skip))
}

/** Parts per slice of the stepped clearing: each slice stays within a few milliseconds. */
const SLICE = 500

function drain<T>(steps: Generator<void, T>): T {
  for (let next = steps.next(); ; next = steps.next()) if (next.done) return next.value
}

/** `clearTrackParts` in slices: it yields between them. */
export function* clearTrackPartsSteps(
  envelope: TrackEnvelope,
  centres: Float32Array,
  size: Float32Array,
  angle: Float32Array,
  height: Float32Array,
  clearance: Float32Array | null,
  skip: (i: number) => boolean = () => false,
): Generator<void, TrackClearing> {
  const result: TrackClearing = { trimmed: [], removed: [] }
  const count = centres.length / 2
  const r: Rectangle = { x: 0, z: 0, ux: 1, uz: 0, hw: 0, hd: 0 }
  const load = (i: number) => {
    r.x = centres[i * 2]!
    r.z = centres[i * 2 + 1]!
    r.ux = Math.cos(angle[i]!)
    r.uz = Math.sin(angle[i]!)
    r.hw = size[i * 2]! / 2
    r.hd = size[i * 2 + 1]! / 2
  }
  for (let i = 0; i < count; i++) {
    if (i % SLICE === SLICE - 1) yield
    if (skip(i) || size[i * 2]! <= SPECK || size[i * 2 + 1]! <= SPECK) continue
    load(i)
    const distance = trackDistance(envelope, r, TRACK_KEEP_OUT)
    if (distance >= TRACK_KEEP_OUT) continue
    // A train would run through it: the footprint is a platform roof or does not match the track, so it goes.
    const cut = distance < TRAIN_BODY_HALF_WIDTH ? null : bestCut(envelope, r)
    if (!cut) {
      size[i * 2] = SPECK
      size[i * 2 + 1] = SPECK
      height[i] = SPECK
      result.removed.push(i)
      continue
    }
    const [side, amount] = cut
    const alongWidth = side < 2
    const sign = side % 2 === 0 ? 1 : -1
    // Cutting the + side moves the centre toward -, and the other way round.
    const shift = (-sign * amount) / 2
    const ax = alongWidth ? r.ux : -r.uz
    const az = alongWidth ? r.uz : r.ux
    centres[i * 2] = r.x + ax * shift
    centres[i * 2 + 1] = r.z + az * shift
    size[i * 2 + (alongWidth ? 0 : 1)] = size[i * 2 + (alongWidth ? 0 : 1)]! - amount
    result.trimmed.push(i)
  }
  if (clearance) yield* capClearances(envelope, centres, size, angle, clearance, skip)
  return result
}

/**
 * Call before the buildings are placed from `packed`; changes its arrays in place.
 * @param landmarks The `idHash` of every part a landmark model replaces; those keep their footprints.
 * @param sheds Filled with the parts the line runs through under their roof (`findTrackSheds`); those keep their footprints too.
 */
export function keepTrackClear(packed: Packed<BuildingsHeader>, line: TrackLine, frame: TrackFrame, landmarks: ReadonlySet<number>, sheds: Map<number, TrackShed> = new Map()): TrackClearing {
  return drain(keepTrackClearSteps(packed, line, frame, landmarks, sheds))
}

/** `keepTrackClear` in slices: it yields between them. */
export function* keepTrackClearSteps(packed: Packed<BuildingsHeader>, line: TrackLine, frame: TrackFrame, landmarks: ReadonlySet<number>, sheds: Map<number, TrackShed> = new Map()): Generator<void, TrackClearing> {
  const hashes = packed.raw.idHash as Int32Array
  const isLandmark = (i: number) => landmarks.has(hashes[i]! >>> 0)
  for (const [i, shed] of findTrackSheds(line, packed.metres('centres'), packed.metres('size'), packed.metres('angle'), isLandmark)) sheds.set(i, shed)
  const envelope = trackEnvelope(line, frame)
  yield
  return yield* clearTrackPartsSteps(
    envelope,
    packed.metres('centres'),
    packed.metres('size'),
    packed.metres('angle'),
    packed.metres('height'),
    packed.raw.clearance ? packed.metres('clearance') : null,
    (i) => isLandmark(i) || sheds.has(i),
  )
}

/** Side is 0 +width, 1 -width, 2 +depth, 3 -depth. */
function bestCut(envelope: TrackEnvelope, r: Rectangle): [number, number] | null {
  let best: [number, number] | null = null
  let bestLoss = Infinity
  const trial: Rectangle = { ...r }
  for (let side = 0; side < 4; side++) {
    const alongWidth = side < 2
    const sign = side % 2 === 0 ? 1 : -1
    const full = 2 * (alongWidth ? r.hw : r.hd)
    for (let amount = CUT_STEP; full - amount >= Math.max(MIN_SIDE, full * (1 - MAX_CUT)); amount += CUT_STEP) {
      const shift = (-sign * amount) / 2
      const ax = alongWidth ? r.ux : -r.uz
      const az = alongWidth ? r.uz : r.ux
      trial.x = r.x + ax * shift
      trial.z = r.z + az * shift
      trial.hw = alongWidth ? r.hw - amount / 2 : r.hw
      trial.hd = alongWidth ? r.hd : r.hd - amount / 2
      if (trackDistance(envelope, trial, TRACK_KEEP_OUT) < TRACK_KEEP_OUT) continue
      const loss = amount * 2 * (alongWidth ? r.hd : r.hw)
      if (loss < bestLoss) {
        bestLoss = loss
        best = [side, amount]
      }
      break
    }
  }
  return best
}

function* capClearances(
  envelope: TrackEnvelope,
  centres: Float32Array,
  size: Float32Array,
  angle: Float32Array,
  clearance: Float32Array,
  skip: (i: number) => boolean,
): Generator<void, void> {
  const count = centres.length / 2
  const wall: Rectangle = { x: 0, z: 0, ux: 1, uz: 0, hw: 0, hd: 0 }
  const reach = TRACK_KEEP_OUT + 3
  for (let i = 0; i < count; i++) {
    if (i % SLICE === SLICE - 1) yield
    if (skip(i) || size[i * 2]! <= SPECK) continue
    const ux = Math.cos(angle[i]!)
    const uz = Math.sin(angle[i]!)
    const hw = size[i * 2]! / 2
    const hd = size[i * 2 + 1]! / 2
    const x = centres[i * 2]!
    const z = centres[i * 2 + 1]!
    // Each wall as a thin rectangle, one metre longer at both ends as the roof corners reach.
    for (let side = 0; side < 4; side++) {
      const alongWidth = side < 2
      const sign = side % 2 === 0 ? 1 : -1
      const off = alongWidth ? hw : hd
      const ax = alongWidth ? ux : -uz
      const az = alongWidth ? uz : ux
      wall.x = x + ax * off * sign
      wall.z = z + az * off * sign
      wall.ux = ux
      wall.uz = uz
      wall.hw = alongWidth ? 0.01 : hw + 1
      wall.hd = alongWidth ? hd + 1 : 0.01
      const d = trackDistance(envelope, wall, reach)
      if (d >= reach) continue
      const free = Math.max(0, d - TRACK_KEEP_OUT)
      clearance[i * 4 + side] = Math.min(clearance[i * 4 + side]!, free)
    }
  }
}
