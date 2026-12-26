/**
 * The structures the racing eagle can touch, as capsules made from the same
 * numbers the meshes are built from: gallery pillars from each `GallerySpan`
 * every `PILLAR_SPACING` metres, catenary poles every `MAST_SPACING`
 * metres, and each coach between its bogies. Never a raycast against
 * meshes. Fixed capsules sit in a grid of cells; coaches are refilled each
 * frame near the eagle. Pure, no three.js scene, so it is tested in Node.
 *
 * Units: metres, world axes, Y up.
 */
import { Vector3 } from 'three'
import type { TrackLine } from '../track/line'
import { ARM_ABOVE_CONTACT, MAST_OFFSET, MAST_SPACING, POLE } from '../track/masts'
import { CONTACT_HEIGHT } from '../track/heights'
import { GALLERY_PILLAR, PILLAR_SPACING, sideAt, TUBE, type TunnelPlan } from '../track/tunnel-plan'
import { MAX_CARS } from '../train/layout'
import type { TrainsView } from '../train/pose'
import { SOLID_VEHICLE, type BoxSink, type SolidKind } from '../solid-boxes'
import type { Contact, ObstacleKind, ObstacleQuery } from './race'

/** Floats a capsule takes: ax, ay, az, bx, by, bz, radius, lift. */
const STRIDE = 8
const KINDS: readonly ObstacleKind[] = ['pillar', 'mast', 'coach']
/** Metres a side of a grid cell. */
const CELL = 24
/** A coach as a capsule: its axis this far over the track curve, its radius, and half the body's length less the radius. */
const COACH_AXIS = 2.1
const COACH_RADIUS = 1.45
/** Coaches farther than this from the eagle are left out of the frame's list, metres. */
const COACH_REACH = 250
/** Floats a box takes: x, bottom y, z, ux, uz, half length, half width, height. */
const BOX_STRIDE = 8
/** Box ids start here for walls and at twice this for vehicles, apart from the pillars', masts' and trains'. */
const BOX_IDS = 1_000_000
/** Golden-section steps for the point of a path nearest a box: the miss is under 0.001 of the path's length. */
const BOX_STEPS = 16
const GOLDEN = (Math.sqrt(5) - 1) / 2

export class ObstacleField implements ObstacleQuery, BoxSink {
  private shapes = new Float32Array(STRIDE * 256)
  private kinds = new Uint8Array(256)
  private ids = new Int32Array(256)
  private count = 0
  private readonly cells = new Map<number, number[]>()
  /** Coaches, refilled each frame. */
  private moving = new Float32Array(STRIDE * 64)
  private movingIds = new Int32Array(64)
  /** 1 for a train's leading car, whose front is the cab. */
  private movingLead = new Uint8Array(64)
  private movingCount = 0
  /** Upright boxes, refilled each frame through `box`. */
  private boxes = new Float32Array(BOX_STRIDE * 128)
  private boxKinds = new Uint8Array(128)
  private boxIds = new Int32Array(128)
  private boxCount = 0
  /** Marks the capsules seen in this query, so one in several cells is tested once. */
  private seen = new Uint32Array(256)
  private stamp = 0
  private readonly p = { x: 0, y: 0, z: 0 }
  private readonly q = { x: 0, y: 0, z: 0 }
  private readonly front = new Vector3()
  private readonly rear = new Vector3()

  /** Fixed capsules in the field. */
  get size(): number {
    return this.count
  }

  /** Coaches in this frame's list. */
  get coaches(): number {
    return this.movingCount
  }

  /** Boxes in this frame's list. */
  get solids(): number {
    return this.boxCount
  }

  /** Empties the boxes before a frame's are written through `box`. */
  clearBoxes(): void {
    this.boxCount = 0
  }

  box(kind: SolidKind, id: number, x: number, y: number, z: number, ux: number, uz: number, halfLength: number, halfWidth: number, height: number): void {
    if (this.boxCount === this.boxKinds.length) {
      const n = this.boxKinds.length * 2
      const boxes = new Float32Array(n * BOX_STRIDE)
      boxes.set(this.boxes)
      this.boxes = boxes
      const kinds = new Uint8Array(n)
      kinds.set(this.boxKinds)
      this.boxKinds = kinds
      const ids = new Int32Array(n)
      ids.set(this.boxIds)
      this.boxIds = ids
    }
    const k = this.boxCount++
    const o = k * BOX_STRIDE
    const b = this.boxes
    b[o] = x
    b[o + 1] = y
    b[o + 2] = z
    b[o + 3] = ux
    b[o + 4] = uz
    b[o + 5] = halfLength
    b[o + 6] = halfWidth
    b[o + 7] = height
    this.boxKinds[k] = kind
    this.boxIds[k] = (kind === SOLID_VEHICLE ? 2 * BOX_IDS : BOX_IDS) + id
  }

  /** Adds a fixed capsule from a to b of `radius`; `id` groups the capsules one pass counts once. */
  add(kind: ObstacleKind, id: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, radius: number): void {
    if (this.count === this.kinds.length) this.grow()
    const k = this.count++
    this.shapes.set([ax, ay, az, bx, by, bz, radius, 0], k * STRIDE)
    this.kinds[k] = KINDS.indexOf(kind)
    this.ids[k] = id
    const x0 = Math.floor((Math.min(ax, bx) - radius) / CELL)
    const x1 = Math.floor((Math.max(ax, bx) + radius) / CELL)
    const z0 = Math.floor((Math.min(az, bz) - radius) / CELL)
    const z1 = Math.floor((Math.max(az, bz) + radius) / CELL)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const key = cellKey(cx, cz)
        const list = this.cells.get(key)
        if (list) list.push(k)
        else this.cells.set(key, [k])
      }
    }
  }

  /** Replaces the coaches with those of `trains` within `COACH_REACH` metres of (x, z). */
  setCoaches(trains: TrainsView, x: number, z: number): void {
    this.movingCount = 0
    const front = this.front
    const rear = this.rear
    for (let t = 0; t < trains.positions.length; t++) {
      const pos = trains.positions[t]!
      if (!pos.active) continue
      const cars = trains.cars[t]!
      // The car whose front is farthest the way the train runs leads it.
      let lead = 0
      for (let c = 1; c < cars.length; c++) {
        if (pos.direction * pos.facing * (cars[c]!.front - cars[lead]!.front) > 0) lead = c
      }
      for (let c = 0; c < cars.length; c++) {
        const k = (t * MAX_CARS + c) * 3
        const cx = trains.carCentres[k]!
        const cz = trains.carCentres[k + 2]!
        if (Math.abs(cx - x) > COACH_REACH || Math.abs(cz - z) > COACH_REACH) continue
        const car = cars[c]!
        trains.frame.point(pos.middle + pos.facing * car.front, pos.direction, front)
        trains.frame.point(pos.middle + pos.facing * car.rear, pos.direction, rear)
        // From the bogies out to the body's ends, less the capsule's round caps.
        const half = Math.max(car.length / 2 - COACH_RADIUS, 0.5)
        const dx = front.x - rear.x
        const dy = front.y - rear.y
        const dz = front.z - rear.z
        const length = Math.hypot(dx, dy, dz) || 1
        const mx = (front.x + rear.x) / 2
        const my = (front.y + rear.y) / 2 + COACH_AXIS
        const mz = (front.z + rear.z) / 2
        if (this.movingCount === this.movingIds.length) {
          const shapes = new Float32Array(this.moving.length * 2)
          shapes.set(this.moving)
          this.moving = shapes
          const ids = new Int32Array(this.movingIds.length * 2)
          ids.set(this.movingIds)
          this.movingIds = ids
          const leads = new Uint8Array(this.movingLead.length * 2)
          leads.set(this.movingLead)
          this.movingLead = leads
        }
        const m = this.movingCount++
        const f = half / length
        this.moving.set([mx - dx * f, my - dy * f, mz - dz * f, mx + dx * f, my + dy * f, mz + dz * f, COACH_RADIUS, COACH_AXIS], m * STRIDE)
        this.movingIds[m] = t
        this.movingLead[m] = c === lead ? 1 : 0
      }
    }
  }

  nearest(ax: number, ay: number, az: number, bx: number, by: number, bz: number, reach: number, out: Contact): boolean {
    out.distance = Infinity
    if (++this.stamp === 0xffffffff) {
      this.seen.fill(0)
      this.stamp = 1
    }
    const x0 = Math.floor((Math.min(ax, bx) - reach) / CELL)
    const x1 = Math.floor((Math.max(ax, bx) + reach) / CELL)
    const z0 = Math.floor((Math.min(az, bz) - reach) / CELL)
    const z1 = Math.floor((Math.max(az, bz) + reach) / CELL)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const list = this.cells.get(cellKey(cx, cz))
        if (!list) continue
        for (const k of list) {
          if (this.seen[k] === this.stamp) continue
          this.seen[k] = this.stamp
          this.test(this.shapes, k, KINDS[this.kinds[k]!]!, this.ids[k]!, false, ax, ay, az, bx, by, bz, out)
        }
      }
    }
    for (let m = 0; m < this.movingCount; m++) this.test(this.moving, m, 'coach', this.movingIds[m]!, this.movingLead[m] === 1, ax, ay, az, bx, by, bz, out)
    for (let k = 0; k < this.boxCount; k++) this.testBox(k, ax, ay, az, bx, by, bz, reach, out)
    return out.distance < reach
  }

  /** The path from a to b against box `k`, in the box's own frame: x along its length, y up from its middle, z across. */
  private testBox(k: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, reach: number, out: Contact): void {
    const b = this.boxes
    const o = k * BOX_STRIDE
    const cx = b[o]!
    const cz = b[o + 2]!
    const ux = b[o + 3]!
    const uz = b[o + 4]!
    const hl = b[o + 5]!
    const hw = b[o + 6]!
    const hh = b[o + 7]! / 2
    const cy = b[o + 1]! + hh
    const r = Math.hypot(hl, hw, hh) + reach
    if (cx < Math.min(ax, bx) - r || cx > Math.max(ax, bx) + r || cz < Math.min(az, bz) - r || cz > Math.max(az, bz) + r || cy < Math.min(ay, by) - r || cy > Math.max(ay, by) + r) return
    const lax = (ax - cx) * ux + (az - cz) * uz
    const laz = (az - cz) * ux - (ax - cx) * uz
    const lay = ay - cy
    const dx = (bx - cx) * ux + (bz - cz) * uz - lax
    const dz = (bz - cz) * ux - (bx - cx) * uz - laz
    const dy = by - cy - lay
    // The signed distance to a box is convex, so along a straight path it has one least value.
    let lo = 0
    let hi = 1
    let t1 = hi - GOLDEN
    let t2 = lo + GOLDEN
    let f1 = boxDistance(lax + dx * t1, lay + dy * t1, laz + dz * t1, hl, hh, hw)
    let f2 = boxDistance(lax + dx * t2, lay + dy * t2, laz + dz * t2, hl, hh, hw)
    for (let i = 0; i < BOX_STEPS; i++) {
      if (f1 <= f2) {
        hi = t2
        t2 = t1
        f2 = f1
        t1 = hi - GOLDEN * (hi - lo)
        f1 = boxDistance(lax + dx * t1, lay + dy * t1, laz + dz * t1, hl, hh, hw)
      } else {
        lo = t1
        t1 = t2
        f1 = f2
        t2 = lo + GOLDEN * (hi - lo)
        f2 = boxDistance(lax + dx * t2, lay + dy * t2, laz + dz * t2, hl, hh, hw)
      }
    }
    let t = f1 <= f2 ? t1 : t2
    let distance = Math.min(f1, f2)
    const end = boxDistance(lax + dx, lay + dy, laz + dz, hl, hh, hw)
    if (end <= distance) {
      t = 1
      distance = end
    }
    const start = boxDistance(lax, lay, laz, hl, hh, hw)
    if (start < distance) {
      t = 0
      distance = start
    }
    if (distance >= out.distance) return
    const px = lax + dx * t
    const py = lay + dy * t
    const pz = laz + dz * t
    // The normal from the box toward the path: out of the nearest face from inside, from the nearest point outside.
    let nx = 0
    let ny = 0
    let nz = 0
    if (distance < 0) {
      const qx = Math.abs(px) - hl
      const qy = Math.abs(py) - hh
      const qz = Math.abs(pz) - hw
      if (qy >= qx && qy >= qz) ny = py < 0 ? -1 : 1
      else if (qx >= qz) nx = px < 0 ? -1 : 1
      else nz = pz < 0 ? -1 : 1
    } else {
      nx = px - clamp(px, -hl, hl)
      ny = py - clamp(py, -hh, hh)
      nz = pz - clamp(pz, -hw, hw)
      const l = Math.hypot(nx, ny, nz) || 1
      nx /= l
      ny /= l
      nz /= l
    }
    out.distance = distance
    out.kind = this.boxKinds[k] === SOLID_VEHICLE ? 'vehicle' : 'wall'
    out.id = this.boxIds[k]!
    out.lead = false
    out.nx = nx * ux - nz * uz
    out.ny = ny
    out.nz = nx * uz + nz * ux
    out.overRail = 0
  }

  private test(shapes: Float32Array, k: number, kind: ObstacleKind, id: number, lead: boolean, ax: number, ay: number, az: number, bx: number, by: number, bz: number, out: Contact): void {
    const o = k * STRIDE
    const radius = shapes[o + 6]!
    const d2 = closestBetween(ax, ay, az, bx, by, bz, shapes[o]!, shapes[o + 1]!, shapes[o + 2]!, shapes[o + 3]!, shapes[o + 4]!, shapes[o + 5]!, this.p, this.q)
    const length = Math.sqrt(d2)
    const distance = length - radius
    if (distance >= out.distance) return
    out.distance = distance
    out.kind = kind
    out.id = id
    out.lead = lead
    if (length > 1e-6) {
      out.nx = (this.p.x - this.q.x) / length
      out.ny = (this.p.y - this.q.y) / length
      out.nz = (this.p.z - this.q.z) / length
    } else {
      out.nx = 0
      out.ny = 1
      out.nz = 0
    }
    out.overRail = kind === 'coach' ? this.p.y - this.q.y + shapes[o + 7]! : 0
  }

  private grow(): void {
    const n = this.kinds.length * 2
    const shapes = new Float32Array(n * STRIDE)
    shapes.set(this.shapes)
    this.shapes = shapes
    const kinds = new Uint8Array(n)
    kinds.set(this.kinds)
    this.kinds = kinds
    const ids = new Int32Array(n)
    ids.set(this.ids)
    this.ids = ids
    const seen = new Uint32Array(n)
    seen.set(this.seen)
    this.seen = seen
  }
}

function cellKey(cx: number, cz: number): number {
  return (cx + 4096) * 8192 + (cz + 4096)
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

/** Signed distance from a point to a box of half extents (hx, hy, hz) round the origin; negative inside. */
function boxDistance(x: number, y: number, z: number, hx: number, hy: number, hz: number): number {
  const qx = Math.abs(x) - hx
  const qy = Math.abs(y) - hy
  const qz = Math.abs(z) - hz
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0))
  return outside + Math.min(Math.max(qx, qy, qz), 0)
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

/**
 * Squared distance between segments p1-q1 and p2-q2, with the closest
 * points written into `c1` (on the first) and `c2` (on the second).
 * After Ericson, "Real-Time Collision Detection", 5.1.9.
 */
export function closestBetween(
  p1x: number, p1y: number, p1z: number, q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number, q2x: number, q2y: number, q2z: number,
  c1: { x: number; y: number; z: number }, c2: { x: number; y: number; z: number },
): number {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z
  const a = d1x * d1x + d1y * d1y + d1z * d1z
  const e = d2x * d2x + d2y * d2y + d2z * d2z
  const f = d2x * rx + d2y * ry + d2z * rz
  let s = 0
  let t = 0
  if (a <= 1e-9 && e <= 1e-9) {
    s = t = 0
  } else if (a <= 1e-9) {
    t = clamp01(f / e)
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz
    if (e <= 1e-9) {
      s = clamp01(-c / a)
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z
      const denom = a * e - b * b
      s = denom > 1e-9 ? clamp01((b * f - c * e) / denom) : 0
      t = (b * s + f) / e
      if (t < 0) {
        t = 0
        s = clamp01(-c / a)
      } else if (t > 1) {
        t = 1
        s = clamp01((b - c) / a)
      }
    }
  }
  c1.x = p1x + d1x * s
  c1.y = p1y + d1y * s
  c1.z = p1z + d1z * s
  c2.x = p2x + d2x * t
  c2.y = p2y + d2y * t
  c2.z = p2z + d2z * t
  const dx = c1.x - c2.x
  const dy = c1.y - c2.y
  const dz = c1.z - c2.z
  return dx * dx + dy * dy + dz * dz
}

/** Metres a gallery pillar's capsules reach into the ground under the track curve, so a low pass over a slope still meets them. */
const PILLAR_FOOT = -3
/** A gallery pillar as two capsules side by side along the track, filling its 1.6 by 0.6 m footprint. */
const PILLAR_RADIUS = GALLERY_PILLAR.out / 2 + 0.03
/** A pole's foot under the track curve. */
const POLE_FOOT = -0.5
/** Metres the arm reaches past the track's centre, away from its pole. */
const ARM_REACH = 0.6

/**
 * Adds the gallery pillars of `plans` and the catenary poles along `line`
 * to `field`, where the track system draws them. Pillar ids are the
 * gallery's index, so a pass along a gallery counts once; pole ids are
 * 10,000 and up.
 */
export function addLineObstacles(field: ObstacleField, line: TrackLine, plans: readonly TunnelPlan[]): void {
  const p = new Vector3()
  const t = new Vector3()
  const side = new Vector3()
  let gallery = 0
  for (const plan of plans) {
    for (const g of plan.galleries) {
      gallery++
      const u = g.open * (TUBE.halfWidth - 0.05 + GALLERY_PILLAR.out / 2)
      for (let k = Math.ceil(g.start / PILLAR_SPACING); k * PILLAR_SPACING <= g.end; k++) {
        const s = k * PILLAR_SPACING
        if (s - g.start < GALLERY_PILLAR.half || g.end - s < GALLERY_PILLAR.half) continue
        line.pointAtChainage(s, p)
        sideAt(line, s, t, side)
        const ax = side.z
        const az = -side.x
        for (const e of [-1, 1]) {
          const along = e * (GALLERY_PILLAR.half - PILLAR_RADIUS)
          const x = p.x + side.x * u + ax * along
          const z = p.z + side.z * u + az * along
          field.add('pillar', gallery, x, p.y + PILLAR_FOOT, z, x, p.y + GALLERY_PILLAR.slabTop, z, PILLAR_RADIUS)
        }
      }
    }
  }
  let mast = 10_000
  for (let s = MAST_OFFSET; s < line.chainageLength; s += MAST_SPACING) {
    if (line.kindAt(s) === 'tunnel') continue
    line.pointAtChainage(s, p)
    line.tangentAtChainage(s, t)
    const l = Math.hypot(t.x, t.z) || 1
    // The mast's +x side, as the track system turns it: right of the way the chainage grows.
    const x = p.x + (t.z / l) * POLE.out
    const z = p.z - (t.x / l) * POLE.out
    field.add('mast', mast, x, p.y + POLE_FOOT, z, x, p.y + POLE.top, z, POLE.half * 1.4)
    // The arm over the track, out to just past the wires.
    const arm = p.y + CONTACT_HEIGHT + ARM_ABOVE_CONTACT
    field.add('mast', mast++, x, arm, z, p.x - (t.z / l) * ARM_REACH, arm, p.z + (t.x / l) * ARM_REACH, 0.1)
  }
}

/** Metres over the ground the forest's crowns count from for a soft graze: lower than the median spruce and larch (19 and 21 m) for gaps and smaller trees. */
export const CANOPY_TOP = 15
/** Forest share at a point from which its crowns count. */
const CANOPY_COVER = 0.5

/** World y of the forest's crowns at (x, z), or -Infinity outside forest, from the forest mask the foliage plants from. */
export function canopyLayer(coverage: (x: number, z: number) => number, heightAt: (x: number, z: number) => number): (x: number, z: number) => number {
  return (x, z) => (coverage(x, z) > CANOPY_COVER ? heightAt(x, z) + CANOPY_TOP : -Infinity)
}
