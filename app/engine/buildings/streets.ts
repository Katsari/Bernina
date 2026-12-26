/**
 * Village streets, lanes, farm tracks and footpaths from `streets.bin`, as
 * stretches with their edges worked out, and a raster of the ground they
 * cover so houses' props, foliage and banks can keep off them.
 */
import type { Packed, StreetsHeader } from '../data/unpack'

export const STREET_DISTANCE = 1400
/** The ribbon lies this far over the ground, in metres. */
export const STREET_LIFT = 0.06
/** So the ribbon follows the ground between samples. */
const MAX_STEP = 2.5
const JOIN = 2.5
const MITRE = 1.15
/** Side of a cell of the `covers` raster, in metres, and cells per raster tile side. */
const COVER_CELL = 2
const COVER_TILE = 64

export const SURFACE = { asphalt: 0, cobbles: 1, gravel: 2, dirt: 3, footpath: 4 } as const
/** Empty: the main roads, the only ones with markings, are drawn by `roads/`. */
export const MAIN_ROADS: string[] = []

export const FLAG_BRIDGE = 1
/** On an end vertex: the stretch ends on a main road's verge, where it joins the road and does not fade. */
export const FLAG_JOINED = 2
export const FLAG_FORD = 4

export interface Stretch {
  centre: Float32Array
  half: Float32Array
  left: Float32Array
  right: Float32Array
  along: Float32Array
  surface: number
  main: boolean
  bridge: boolean
  openStart: boolean
  openEnd: boolean
  joinedStart: boolean
  joinedEnd: boolean
  ford: boolean
}

const planned = new WeakMap<Packed<StreetsHeader>, Stretch[]>()

/**
 * Interpolates linearly, so the ribbon never widens past the stored half-widths except by the
 * mitre at a bend. The plan of one file is made once and shared, so no caller may change it.
 */
/**
 * Raises a draped ribbon where the ground bulges between its vertices: at the
 * middle of each triangle and of each edge, the ribbon ends up at least
 * `lift` over `ground`. Vertices are only ever raised.
 *
 * @param position x, y, z per vertex, world metres; y is changed in place.
 * @param index Three vertices per triangle.
 * @param ground Drawn ground height at world (x, z).
 */
export function raiseOverGround(position: Float32Array, index: ArrayLike<number>, ground: (x: number, z: number) => number, lift: number): void {
  const raise = new Float32Array(position.length / 3)
  const at = (v: number, axis: number) => position[v * 3 + axis]!
  const edge = (p: number, q: number) => {
    const need = ground((at(p, 0) + at(q, 0)) / 2, (at(p, 2) + at(q, 2)) / 2) + lift - (at(p, 1) + at(q, 1)) / 2
    if (need > raise[p]!) raise[p] = need
    if (need > raise[q]!) raise[q] = need
  }
  for (let t = 0; t + 2 < index.length; t += 3) {
    const a = index[t]!
    const b = index[t + 1]!
    const c = index[t + 2]!
    const middle = ground((at(a, 0) + at(b, 0) + at(c, 0)) / 3, (at(a, 2) + at(b, 2) + at(c, 2)) / 3) + lift - (at(a, 1) + at(b, 1) + at(c, 1)) / 3
    if (middle > raise[a]!) raise[a] = middle
    if (middle > raise[b]!) raise[b] = middle
    if (middle > raise[c]!) raise[c] = middle
    edge(a, b)
    edge(b, c)
    edge(c, a)
  }
  for (let v = 0; v < raise.length; v++) position[v * 3 + 1]! += raise[v]!
}

export function planStreets(packed: Packed<StreetsHeader>): Stretch[] {
  const steps = planStreetsSteps(packed)
  for (let next = steps.next(); ; next = steps.next()) if (next.done) return next.value
}

/** Stretches per slice of `planStreetsSteps`: each slice stays within a few milliseconds. */
const SLICE = 800

/** `planStreets` in slices: it yields between them and returns the shared plan. */
export function* planStreetsSteps(packed: Packed<StreetsHeader>): Generator<void, Stretch[]> {
  let stretches = planned.get(packed)
  if (!stretches) {
    stretches = yield* planStretches(packed)
    planned.set(packed, stretches)
  }
  return stretches
}

/** Stretches added to the cover per slice of `streetCoverSteps`. */
const COVER_SLICE = 400

const covering = new WeakMap<readonly Stretch[], { cover: StreetCover; next: number }>()

/**
 * The cover of a street plan, rasterised once and shared by every caller, in
 * slices: callers that step it in turn share the progress too.
 */
export function* streetCoverSteps(stretches: readonly Stretch[]): Generator<void, StreetCover> {
  let entry = covering.get(stretches)
  if (!entry) covering.set(stretches, (entry = { cover: new StreetCover(), next: 0 }))
  while (entry.next < stretches.length) {
    const end = Math.min(entry.next + COVER_SLICE, stretches.length)
    while (entry.next < end) entry.cover.add(stretches[entry.next++]!)
    if (entry.next < stretches.length) yield
  }
  return entry.cover
}

function* planStretches(packed: Packed<StreetsHeader>): Generator<void, Stretch[]> {
  const coords = packed.metres('coords')
  const halves = packed.metres('half')
  const offsets = packed.raw.offsets as Int32Array
  const vflags = packed.raw.vflags as Uint8Array
  const surfaces = packed.raw.surface as Uint8Array
  const klass = packed.raw.klass as Uint8Array
  const mainFrom = Math.min(...MAIN_ROADS.map((c) => packed.header.classes.indexOf(c)).filter((i) => i >= 0))

  // Every segment, from vertex v to the next, listed in each grid cell it
  // passes, to tell a junction from an open end: a long segment passes
  // cells none of its vertices is in.
  const cell = 16
  const grid = new Map<number, number[]>()
  const key = (x: number, z: number) => Math.floor(x / cell) * 100003 + Math.floor(z / cell)
  for (let s = 0; s < packed.header.count; s++) {
    if (s % SLICE === SLICE - 1) yield
    for (let v = offsets[s]!; v < offsets[s + 1]!; v++) {
      const ax = coords[v * 2]!
      const az = coords[v * 2 + 1]!
      const last = v + 1 >= offsets[s + 1]!
      const bx = last ? ax : coords[v * 2 + 2]!
      const bz = last ? az : coords[v * 2 + 3]!
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (cell / 2)))
      let previous = NaN
      for (let t = 0; t <= steps; t++) {
        const k = key(ax + ((bx - ax) * t) / steps, az + ((bz - az) * t) / steps)
        if (k === previous) continue
        previous = k
        const list = grid.get(k)
        if (!list) grid.set(k, [v])
        else if (list[list.length - 1] !== v) list.push(v)
      }
    }
  }
  const segOwner = new Int32Array(coords.length / 2)
  for (let s = 0; s < packed.header.count; s++) segOwner.fill(s, offsets[s]!, offsets[s + 1]!)
  const joined = (s: number, x: number, z: number): boolean => {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = grid.get((Math.floor(x / cell) + dx) * 100003 + Math.floor(z / cell) + dz)
        if (!list) continue
        for (const v of list) {
          const o = segOwner[v]!
          if (o === s) continue
          const ax = coords[v * 2]!
          const az = coords[v * 2 + 1]!
          const last = v + 1 >= offsets[o + 1]!
          const bx = last ? ax : coords[v * 2 + 2]!
          const bz = last ? az : coords[v * 2 + 3]!
          const dxs = bx - ax
          const dzs = bz - az
          const t = Math.max(0, Math.min(1, ((x - ax) * dxs + (z - az) * dzs) / (dxs * dxs + dzs * dzs || 1)))
          if (Math.hypot(x - ax - t * dxs, z - az - t * dzs) < JOIN + halves[v]!) return true
        }
      }
    }
    return false
  }

  const out: Stretch[] = []
  for (let s = 0; s < packed.header.count; s++) {
    if (s % SLICE === SLICE - 1) yield
    const a = offsets[s]!
    const b = offsets[s + 1]!
    if (b - a < 2) continue
    const cx: number[] = []
    const cz: number[] = []
    const ch: number[] = []
    for (let v = a; v < b - 1; v++) {
      const x0 = coords[v * 2]!
      const z0 = coords[v * 2 + 1]!
      const x1 = coords[v * 2 + 2]!
      const z1 = coords[v * 2 + 3]!
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / MAX_STEP))
      for (let k = 0; k < n; k++) {
        const t = k / n
        cx.push(x0 + (x1 - x0) * t)
        cz.push(z0 + (z1 - z0) * t)
        ch.push(halves[v]! + (halves[v + 1]! - halves[v]!) * t)
      }
    }
    cx.push(coords[(b - 1) * 2]!)
    cz.push(coords[(b - 1) * 2 + 1]!)
    ch.push(halves[b - 1]!)
    const n = cx.length
    const centre = new Float32Array(n * 2)
    const left = new Float32Array(n * 2)
    const right = new Float32Array(n * 2)
    const along = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const p = Math.max(0, i - 1)
      const q = Math.min(n - 1, i + 1)
      let ix = cx[i]! - cx[p]!
      let iz = cz[i]! - cz[p]!
      let ox = cx[q]! - cx[i]!
      let oz = cz[q]! - cz[i]!
      const il = Math.hypot(ix, iz)
      const ol = Math.hypot(ox, oz)
      if (il > 1e-6) [ix, iz] = [ix / il, iz / il]
      else [ix, iz] = [ox / (ol || 1), oz / (ol || 1)]
      if (ol > 1e-6) [ox, oz] = [ox / ol, oz / ol]
      else [ox, oz] = [ix, iz]
      let tx = ix + ox
      let tz = iz + oz
      const tl = Math.hypot(tx, tz) || 1
      tx /= tl
      tz /= tl
      const cos = Math.max(tx * ox + tz * oz, 1e-3)
      const w = ch[i]! * Math.min(1 / cos, MITRE)
      centre[i * 2] = cx[i]!
      centre[i * 2 + 1] = cz[i]!
      // Left of the direction of travel, with x east and z south.
      left[i * 2] = cx[i]! + tz * w
      left[i * 2 + 1] = cz[i]! - tx * w
      right[i * 2] = cx[i]! - tz * w
      right[i * 2 + 1] = cz[i]! + tx * w
      along[i] = i === 0 ? 0 : along[i - 1]! + il
    }
    out.push({
      centre,
      half: Float32Array.from(ch),
      left,
      right,
      along,
      surface: surfaces[s]!,
      main: klass[s]! >= mainFrom,
      bridge: (vflags[a]! & FLAG_BRIDGE) !== 0,
      openStart: (vflags[a]! & FLAG_JOINED) === 0 && !joined(s, cx[0]!, cz[0]!),
      openEnd: (vflags[b - 1]! & FLAG_JOINED) === 0 && !joined(s, cx[n - 1]!, cz[n - 1]!),
      joinedStart: (vflags[a]! & FLAG_JOINED) !== 0,
      joinedEnd: (vflags[b - 1]! & FLAG_JOINED) !== 0,
      ford: (vflags[a]! & FLAG_FORD) !== 0,
    })
  }
  return out
}

/** A cell counts when its centre is within the half-width plus half a cell of the centre line. */
export class StreetCover {
  private readonly tiles = new Map<number, Uint32Array>()

  constructor(stretches: readonly Pick<Stretch, 'centre' | 'half'>[] = []) {
    for (const s of stretches) this.add(s)
  }

  /** Marks the cells one more stretch covers. */
  add(s: Pick<Stretch, 'centre' | 'half'>): void {
    for (let i = 0; i + 1 < s.half.length; i++) this.segment(s, i)
  }

  private segment(s: Pick<Stretch, 'centre' | 'half'>, i: number): void {
    const ax = s.centre[i * 2]!
    const az = s.centre[i * 2 + 1]!
    const bx = s.centre[i * 2 + 2]!
    const bz = s.centre[i * 2 + 3]!
    const r = Math.max(s.half[i]!, s.half[i + 1]!) * MITRE + COVER_CELL / 2
    const dx = bx - ax
    const dz = bz - az
    const l2 = dx * dx + dz * dz || 1
    const length = Math.sqrt(l2)
    for (let cz = Math.floor((Math.min(az, bz) - r) / COVER_CELL); cz <= Math.floor((Math.max(az, bz) + r) / COVER_CELL); cz++) {
      const pz = (cz + 0.5) * COVER_CELL
      // Only the cells of this row within r of the segment can pass the test below, and they
      // form one run: the end circles and the band along the segment, cut by the row.
      let x0 = Infinity
      let x1 = -Infinity
      for (const [ex, ez] of [[ax, az], [bx, bz]] as const) {
        const h = r * r - (pz - ez) * (pz - ez)
        if (h < 0) continue
        x0 = Math.min(x0, ex - Math.sqrt(h))
        x1 = Math.max(x1, ex + Math.sqrt(h))
      }
      let b0 = dx === 0 && dz === 0 ? Infinity : -Infinity
      let b1 = Infinity
      if (dz !== 0) {
        const mid = ax + ((pz - az) * dx) / dz
        const reach = (r * length) / Math.abs(dz)
        b0 = mid - reach
        b1 = mid + reach
      } else if (Math.abs(pz - az) > r) b0 = Infinity
      if (dx !== 0) {
        const t0 = ax - ((pz - az) * dz) / dx
        const t1 = ax + (l2 - (pz - az) * dz) / dx
        b0 = Math.max(b0, Math.min(t0, t1))
        b1 = Math.min(b1, Math.max(t0, t1))
      } else if ((pz - az) * dz < 0 || (pz - az) * dz > l2) b0 = Infinity
      if (b0 <= b1) {
        x0 = Math.min(x0, b0)
        x1 = Math.max(x1, b1)
      }
      if (x0 > x1) continue
      for (let cx = Math.floor(x0 / COVER_CELL) - 1; cx <= Math.floor(x1 / COVER_CELL) + 1; cx++) {
        const px = (cx + 0.5) * COVER_CELL
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2))
        const h = s.half[i]! + (s.half[i + 1]! - s.half[i]!) * t + COVER_CELL / 2
        const ox = px - ax - t * dx
        const oz = pz - az - t * dz
        if (ox * ox + oz * oz > h * h) continue
        this.set(cx, cz)
      }
    }
  }

  private lastKey = NaN
  private lastBits: Uint32Array | null = null

  private tileKey(tx: number, tz: number): number {
    return (tx + 4096) * 8192 + tz + 4096
  }

  private set(cx: number, cz: number): void {
    const tx = Math.floor(cx / COVER_TILE)
    const tz = Math.floor(cz / COVER_TILE)
    const k = this.tileKey(tx, tz)
    let bits = k === this.lastKey ? this.lastBits : this.tiles.get(k)
    if (!bits) this.tiles.set(k, (bits = new Uint32Array((COVER_TILE * COVER_TILE) / 32)))
    this.lastKey = k
    this.lastBits = bits
    const b = (cz - tz * COVER_TILE) * COVER_TILE + (cx - tx * COVER_TILE)
    bits[b >>> 5]! |= 1 << (b & 31)
  }

  covers(x: number, z: number): boolean {
    const cx = Math.floor(x / COVER_CELL)
    const cz = Math.floor(z / COVER_CELL)
    const tx = Math.floor(cx / COVER_TILE)
    const tz = Math.floor(cz / COVER_TILE)
    const bits = this.tiles.get(this.tileKey(tx, tz))
    if (!bits) return false
    const b = (cz - tz * COVER_TILE) * COVER_TILE + (cx - tx * COVER_TILE)
    return (bits[b >>> 5]! & (1 << (b & 31))) !== 0
  }
}

