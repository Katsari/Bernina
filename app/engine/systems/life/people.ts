/**
 * Hikers on the foot paths, people waiting on the platforms, station staff
 * pacing beside the track, and paragliders circling down from the highest
 * ground. Each person's gait phase comes from the distance walked, so the
 * feet keep to the ground.
 */
import { Color, Frustum, Matrix4, Vector3, type PerspectiveCamera } from 'three/webgpu'
import { planStreets, STREET_LIFT, type Stretch } from '../../buildings/streets'
import type { Packed, StreetsHeader } from '../../data/unpack'
import type { FoliageSite } from '../../foliage/placement'
import { HAIR_TONES, SKIN_TONES } from '../../materials/nodes/life'
import { palette } from '../../palette'
import type { TrackLine } from '../../track/line'
import { HUMAN_REACH, IDLE, legForward, strideLength } from '../../animals/gait'
import { placeGliders, placeHikers, placeStationPeople, railClearance, STAFF_PACE, stretchPoint, type GliderSite, type HikerParty, type StaffSpot, type StationSide, type WaitingHiker } from '../../life/placement'
import type { RailClearance } from '../../life/rails'
import type { LifeRules } from '../../life/rules'
import type { LifeReach } from '../../life/tiers'
import type { Draw } from './drawn'
import { HIKER_LOOKS } from './models/people'

/** The draws people fill: per look of `HIKER_LOOKS` and `STAFF_LOOKS`, near and far, and the paragliders. */
export interface PeopleDraws {
  hikers: Draw[]
  hikersNear: Draw[]
  staff: Draw[]
  staffNear: Draw[]
  gliders: Draw
  glidersNear: Draw
}

const GLIDER_FLIGHT = 720
export const GLIDER_CLEARANCE = 30
const GLIDER_CIRCLE = 70

const JACKETS = [palette.jacketRed, palette.jacketBlue, palette.jacketYellow, palette.jacketGreen, palette.jacketOrange, palette.rhbRed]

/** A hiker party's round: walking, then a pause of `HIKE_PAUSE`, with speed ramps of `RAMP` at both ends, in seconds. */
const HIKE_CYCLE = 110
const HIKE_PAUSE = 14
const RAMP = 1.2
/** Staff: turn, pace out, turn, pace back, turn to the track, then stand; seconds per round, per leg and per turn, and speed in m/s. */
const STAFF_CYCLE = 60
const STAFF_LEG = 6
const STAFF_TURN = 1.2
const STAFF_WALK = 0.85
/** Each foot's sole centre sits this far to the side of the body's centre line, in metres at 1.75 m tall. */
const FOOT_SIDE = 0.095
/** Below this walk amount both feet count as planted. */
const STANDING = 0.05
/** Slowing to a stop from this walk amount, a hiker on a side slope turns to face down it. */
const TURN_FROM = 0.3
/** A side slope that leaves a standing foot this far off the ground, in metres, is worth turning for. */
const TURN_ERROR = 0.01

export type PersonKind = 'hiker' | 'waiting' | 'staff'
/** Called for every person drawn, with where it stands. */
export type PersonProbe = (kind: PersonKind, x: number, y: number, z: number, yaw: number, walk: number, phase: number, size: number) => void

/** Longer strides when faster. */
function strideShare(speed: number): number {
  return Math.min(1, Math.max(0.55, 0.45 + 0.42 * speed))
}

/** The stride shrinks with the speed, so the steps keep one cadence and the gait phase follows time walking, not distance. */
function rampedWalk(t: number, span: number, out: { pace: number; moved: number; time: number }): void {
  out.time = Math.min(Math.max(t, 0), span)
  if (t <= 0) {
    out.pace = 0
    out.moved = 0
  } else if (t < RAMP) {
    out.pace = t / RAMP
    out.moved = (t * t) / (2 * RAMP)
  } else if (t < span - RAMP) {
    out.pace = 1
    out.moved = RAMP / 2 + t - RAMP
  } else if (t < span) {
    out.pace = (span - t) / RAMP
    out.moved = span - RAMP - (span - t) ** 2 / (2 * RAMP)
  } else {
    out.pace = 0
    out.moved = span - RAMP
  }
}

function turnToward(a: number, b: number, f: number): number {
  return a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * f
}

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

const WINGS = [palette.jacketRed, palette.jacketYellow, palette.jacketBlue, palette.jacketOrange, palette.jacketGreen]

export class People {
  stretches: Stretch[] = []
  parties: HikerParty[] = []
  gliders: GliderSite[] = []
  staff: StaffSpot[] = []
  waiting: WaitingHiker[] = []
  sides: StationSide[] = []
  /** For tests. */
  probe: PersonProbe | null = null
  private rails: RailClearance | null = null
  private placedFlag = false
  private rules: LifeRules | null = null
  /** Seconds on the people's clock, which the idle motions share through `clock`. */
  time = 0
  private readonly hikers: Draw[]
  private readonly hikersNear: Draw[]
  private readonly workers: Draw[]
  private readonly workersNear: Draw[]
  private readonly wings: Draw
  private readonly wingsNear: Draw
  private readonly colour = new Color()
  private skin = 0
  private hair = 0
  private readonly walk = { pace: 0, moved: 0, time: 0 }
  private readonly projection = new Matrix4()
  private readonly frustum = new Frustum()
  private readonly point = { x: 0, z: 0, dx: 0, dz: 0 }
  private carHazardActive = false
  private carHazardX = 0
  private carHazardZ = 0

  /** Keeps hikers stepping clear of a nearby driven car. */
  setCarHazard(x: number, z: number, active: boolean): void {
    this.carHazardX = x
    this.carHazardZ = z
    this.carHazardActive = active
  }
  private readonly glider = new Vector3()

  /** `heldAt`: seconds to hold the people's clock at, for fixed shots; null lets it run. */
  constructor(
    draws: PeopleDraws,
    private readonly groundAt: (x: number, z: number) => number,
    private readonly heldAt: number | null = null,
  ) {
    this.hikers = draws.hikers
    this.hikersNear = draws.hikersNear
    this.workers = draws.staff
    this.workersNear = draws.staffNear
    this.wings = draws.gliders
    this.wingsNear = draws.glidersNear
  }

  /** Every paraglider in the air, for tests. */
  gliderSpots(): { x: number; y: number; z: number; yaw: number }[] {
    const out: { x: number; y: number; z: number; yaw: number }[] = []
    const p = new Vector3()
    this.gliders.forEach((site, g) => {
      for (let k = 0; k < site.count; k++) {
        const yaw = this.gliderPosition(g, k, p)
        if (!Number.isNaN(yaw)) out.push({ x: p.x, y: p.y, z: p.z, yaw })
      }
    })
    return out
  }

  get placed(): boolean {
    return this.placedFlag
  }

  private planned: { streets: Packed<StreetsHeader>; stretches: Stretch[] } | null = null

  /** Plans the walks along the streets ahead of `place`, which then skips that part. The plan needs no heights. */
  planStreets(streets: Packed<StreetsHeader>): void {
    if (this.planned?.streets !== streets) this.planned = { streets, stretches: planStreets(streets) }
  }

  private placeStage = 0

  /**
   * When the full heights and the streets are in, call on each update until `placed`: every
   * call does one stage, so no frame takes all of it. `centres` holds the building footprint
   * centres, x then z.
   */
  place(site: FoliageSite, line: TrackLine, streets: Packed<StreetsHeader> | null, centres: Float32Array | null = null): void {
    const stage = this.placeStage++
    if (stage === 0) {
      this.rails = railClearance(line, site.field.half)
      if (streets) this.stretches = this.planned?.streets === streets ? this.planned.stretches : planStreets(streets)
    } else if (stage === 1) {
      if (streets) {
        const klass = streets.raw.klass as Uint8Array
        const classes = this.stretches.map((_, i) => streets.header.classes[klass[i]!]!)
        this.parties = placeHikers(site, this.stretches, classes, undefined, line)
      }
    } else if (stage === 2) {
      this.gliders = placeGliders(site, line)
    } else {
      const station = placeStationPeople(site, line, centres)
      this.staff = station.staff
      this.waiting = station.waiting
      this.sides = station.sides
      this.placedFlag = true
    }
  }

  /** The highest drawn surface at (x, z): the ground, the ballast, and the path's ribbon or deck when `stretch` is given. */
  surfaceAt(x: number, z: number, stretch: Stretch | null = null, along = 0): number {
    const ground = this.groundAt(x, z)
    let y = ground
    const bed = this.rails ? this.rails.bedTop(x, z) : -Infinity
    if (bed > y) y = bed
    if (stretch) {
      let deck = ground
      if (stretch.bridge) {
        const c = stretch.centre
        const n = c.length / 2
        const length = stretch.along[n - 1]!
        const y0 = this.groundAt(c[0]!, c[1]!)
        const y1 = this.groundAt(c[(n - 1) * 2]!, c[(n - 1) * 2 + 1]!)
        const f = length > 0 ? Math.min(Math.max(along / length, 0), 1) : 0
        deck = Math.max(y0 + (y1 - y0) * f, ground)
      }
      deck += STREET_LIFT
      if (deck > y) y = deck
    }
    return y
  }

  /**
   * Height to stand a person at so the planted foot, where the walk shader
   * puts it, rests on the surface. Standing on a side slope, the two feet
   * split the difference.
   */
  footing(x: number, z: number, yaw: number, phase: number, walk: number, size: number, stretch: Stretch | null = null, along = 0): number {
    const fx = Math.sin(yaw)
    const fz = Math.cos(yaw)
    // The body's +x, the left leg's side.
    const sx = Math.cos(yaw)
    const sz = -Math.sin(yaw)
    const spread = FOOT_SIDE * size
    if (walk < STANDING) {
      const a = this.surfaceAt(x + sx * spread, z + sz * spread, stretch, along)
      const b = this.surfaceAt(x - sx * spread, z - sz * spread, stretch, along)
      return (a + b) / 2
    }
    const tau = 2 * Math.PI
    let q = (phase + Math.PI / 2) % tau
    if (q < 0) q += tau
    const left = q - Math.PI / 2 >= Math.PI / 2
    const ahead = walk * HUMAN_REACH * size * legForward(left ? phase : phase + Math.PI)
    const side = left ? spread : -spread
    return this.surfaceAt(x + fx * ahead + sx * side, z + fz * ahead + sz * side, stretch, along)
  }

  /**
   * Standing across a steep path, one foot would float and the other sink, since the
   * feet cannot step to different heights. So a hiker slowing to a stop turns a quarter
   * to face down the slope, fully turned by the time both feet are planted.
   */
  private stoppingYaw(x: number, z: number, yaw: number, walk: number, size: number, stretch: Stretch, along: number): number {
    if (walk >= TURN_FROM) return yaw
    const spread = FOOT_SIDE * size
    const fx = Math.sin(yaw) * spread
    const fz = Math.cos(yaw) * spread
    const left = this.surfaceAt(x + fz, z - fx, stretch, along)
    const right = this.surfaceAt(x - fz, z + fx, stretch, along)
    const across = Math.abs(left - right)
    if (across / 2 < TURN_ERROR || Math.abs(this.surfaceAt(x + fx, z + fz, stretch, along) - this.surfaceAt(x - fx, z - fz, stretch, along)) >= across) return yaw
    const t = Math.min((TURN_FROM - walk) / (TURN_FROM - STANDING), 1)
    // A quarter turn to +yaw faces the body's +x, the left side.
    return yaw + (left < right ? 1 : -1) * (Math.PI / 2) * t * t * (3 - 2 * t)
  }

  think(rules: LifeRules): void {
    this.rules = rules
  }

  update(dt: number, camera: PerspectiveCamera, reach: LifeReach): void {
    const rules = this.rules
    if (!this.placedFlag || !rules) {
      for (const d of [...this.hikers, ...this.hikersNear, ...this.workers, ...this.workersNear, this.wings, this.wingsNear]) {
        d.begin(camera.position)
        d.end()
      }
      return
    }
    this.time = this.heldAt ?? this.time + dt
    camera.updateMatrixWorld()
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projection)
    const cam = camera.position
    this.updateHikers(cam, rules.hikers, reach)
    this.updateStaff(cam, rules.staff, reach)
    this.updateGliders(cam, rules.paragliders, reach)
  }

  private looks(seed: number, jacket: number): void {
    this.colour.setHex(jacket)
    this.skin = Math.floor(hash(seed) * SKIN_TONES.length)
    this.hair = Math.floor(hash(seed + 7.3) * HAIR_TONES.length)
  }

  private updateHikers(cam: Vector3, share: number, reach: LifeReach): void {
    for (const d of this.hikers) d.begin(cam)
    for (const d of this.hikersNear) d.begin(cam)
    const draw = reach.people
    const close = reach.peopleNear
    const out = Math.round(this.parties.length * share)
    const walk = this.walk
    for (let k = 0; k < out; k++) {
      const party = this.parties[k]!
      const stretch = this.stretches[party.stretch]!
      const length = party.to - party.from
      const clock = this.time + party.stretch * 13.7
      const rounds = Math.floor(clock / HIKE_CYCLE)
      rampedWalk(clock - rounds * HIKE_CYCLE, HIKE_CYCLE - HIKE_PAUSE, walk)
      const moved = rounds * (HIKE_CYCLE - HIKE_PAUSE - RAMP) + walk.moved
      const walking = rounds * (HIKE_CYCLE - HIKE_PAUSE) + walk.time
      const walked = party.start + party.speed * moved * party.direction
      const period = 2 * length
      let u = walked % period
      if (u < 0) u += period
      const outward = u < length
      const s0 = party.from + (outward ? u : period - u)
      const full = strideShare(party.speed)
      const still = 1 - walk.pace
      for (let m = 0; m < party.size; m++) {
        // The ones behind stay on the clear part of the path too.
        const s = Math.min(Math.max(s0 - m * 2.2 * (outward ? 1 : -1), party.from), party.to)
        stretchPoint(stretch, s, this.point)
        const p = this.point
        const rough = this.groundAt(p.x, p.z)
        const d = Math.hypot(p.x - cam.x, rough - cam.y, p.z - cam.z)
        if (d > draw || !this.hikers[0]!.inView(this.frustum, p.x, rough + 0.9, p.z, 1)) continue
        let px = p.x
        let pz = p.z
        if (this.carHazardActive) {
          const cdx = px - this.carHazardX
          const cdz = pz - this.carHazardZ
          const cd = Math.hypot(cdx, cdz)
          if (cd < 14 && cd > 1e-3) {
            const push = ((14 - cd) / 14) * 4.5
            px += (cdx / cd) * push
            pz += (cdz / cd) * push
          }
        }
        const seed = party.stretch * 5 + m
        const lookIndex = Math.floor(hash(seed + 1.1) * HIKER_LOOKS.length)
        const size = 0.93 + 0.13 * hash(seed + 2.9)
        const yaw = this.stoppingYaw(px, pz, Math.atan2(p.dx, p.dz) + (outward ? 0 : Math.PI), full * walk.pace, size, stretch, s)
        const phase = (2 * Math.PI * party.speed * walking) / strideLength(HUMAN_REACH * size, full) + m * 1.9
        const y = this.footing(px, pz, yaw, phase, full * walk.pace, size, stretch, s)
        this.looks(seed, JACKETS[(party.stretch + m) % JACKETS.length]!)
        const target = this.person(this.hikersNear, this.hikers, lookIndex, d < close)
        if (!target.add(px, y, pz, yaw, 0, 0, size, this.colour)) continue
        this.probe?.('hiker', px, y, pz, yaw, full * walk.pace, phase, size)
        const glance = still * 0.75 * Math.sin(this.time * 0.37 + seed) * Math.sin(this.time * 0.11 + seed * 2)
        const idle = HIKER_LOOKS[lookIndex]!.pack === 'none' ? IDLE.relaxed : IDLE.straps
        // Eyes on the path while walking, up at the view while stopped.
        target.setPose(phase, full * walk.pace, 0.1 * walk.pace - 0.06 * still, glance, 0, 0, idle, seed * 3.1)
        target.setTones(this.skin, this.hair)
      }
    }
    if (share > 0) this.updateWaiting(cam, reach)
    for (const d of this.hikers) d.end()
    for (const d of this.hikersNear) d.end()
  }

  private updateWaiting(cam: Vector3, reach: LifeReach): void {
    const draw = reach.people
    const close = reach.peopleNear
    for (let k = 0; k < this.waiting.length; k++) {
      const w = this.waiting[k]!
      const seed = 500 + k
      const size = 0.93 + 0.13 * hash(seed + 2.9)
      const y = this.footing(w.x, w.z, w.yaw, 0, 0, size)
      const d = Math.hypot(w.x - cam.x, y - cam.y, w.z - cam.z)
      if (d > draw || !this.hikers[0]!.inView(this.frustum, w.x, y + 0.9, w.z, 1)) continue
      const lookIndex = k % HIKER_LOOKS.length
      const target = this.person(this.hikersNear, this.hikers, lookIndex, d < close)
      this.looks(seed, JACKETS[(k * 2 + 1) % JACKETS.length]!)
      if (!target.add(w.x, y, w.z, w.yaw, 0, 0, size, this.colour)) continue
      this.probe?.('waiting', w.x, y, w.z, w.yaw, 0, 0, size)
      const glance = 0.8 * Math.sin(this.time * 0.23 + k * 1.7) * Math.sin(this.time * 0.09 + k)
      const idle = k % 3 === 1 ? IDLE.relaxed : IDLE.straps
      target.setPose(0, 0, -0.04 + 0.08 * Math.sin(this.time * 0.17 + k), glance, 0, 0, idle, seed)
      target.setTones(this.skin, this.hair)
    }
  }

  private updateStaff(cam: Vector3, on: boolean, reach: LifeReach): void {
    for (const d of this.workers) d.begin(cam)
    for (const d of this.workersNear) d.begin(cam)
    const draw = reach.people
    const close = reach.peopleNear
    const walk = this.walk
    const leg = STAFF_LEG - RAMP
    // The pace must fit the stretch of platform checked clear of the track.
    const stride = Math.min(STAFF_WALK, STAFF_PACE / leg)
    if (on) {
      for (let k = 0; k < this.staff.length; k++) {
        const s = this.staff[k]!
        const clock = this.time + k * 17
        const rounds = Math.floor(clock / STAFF_CYCLE)
        const t = clock - rounds * STAFF_CYCLE
        const out = Math.atan2(s.ax, s.az)
        const back = out + Math.PI
        const first = t - STAFF_TURN
        const second = t - 2 * STAFF_TURN - STAFF_LEG
        // Seconds spent walking so far, which drive the stride phase.
        let walking = rounds * 2 * STAFF_LEG
        let along = 0
        let yaw = s.yaw
        let pace = 0
        if (t < STAFF_TURN) {
          yaw = turnToward(s.yaw, out, t / STAFF_TURN)
        } else if (first < STAFF_LEG) {
          rampedWalk(first, STAFF_LEG, walk)
          along = walk.moved * stride
          yaw = out
          pace = walk.pace
          walking += walk.time
        } else if (second < 0) {
          along = leg * stride
          yaw = turnToward(out, back, (first - STAFF_LEG) / STAFF_TURN)
          walking += STAFF_LEG
        } else if (second < STAFF_LEG) {
          rampedWalk(second, STAFF_LEG, walk)
          along = (leg - walk.moved) * stride
          yaw = back
          pace = walk.pace
          walking += STAFF_LEG + walk.time
        } else {
          yaw = turnToward(back, s.yaw, Math.min(1, (second - STAFF_LEG) / STAFF_TURN))
          walking += 2 * STAFF_LEG
        }
        const x = s.x + s.ax * along
        const z = s.z + s.az * along
        const rough = this.groundAt(x, z)
        const d = Math.hypot(x - cam.x, rough - cam.y, z - cam.z)
        if (d > draw || !this.workers[0]!.inView(this.frustum, x, rough + 0.9, z, 1)) continue
        const lookIndex = k % this.workers.length
        const target = this.person(this.workersNear, this.workers, lookIndex, d < close)
        const size = 0.95 + 0.1 * hash(k + 40)
        const full = strideShare(stride)
        const phase = (2 * Math.PI * stride * walking) / strideLength(HUMAN_REACH * size, full)
        const y = this.footing(x, z, yaw, phase, full * pace, size)
        this.looks(k + 40, palette.staffNavy)
        if (!target.add(x, y, z, yaw, 0, 0, size, this.colour)) continue
        this.probe?.('staff', x, y, z, yaw, full * pace, phase, size)
        const glance = (1 - pace) * 0.8 * Math.sin(this.time * 0.29 + k) * Math.sin(this.time * 0.13 + k * 2.3)
        target.setPose(phase, full * pace, 0, glance, 0, 0, lookIndex === 0 ? IDLE.clasped : IDLE.relaxed, k * 5.3)
        target.setTones(this.skin, this.hair)
      }
    }
    for (const d of this.workers) d.end()
    for (const d of this.workersNear) d.end()
  }

  /** Returns the yaw, or NaN while on the ground between flights. */
  gliderPosition(g: number, k: number, out: Vector3): number {
    const site = this.gliders[g]!
    const t = this.time + (k * GLIDER_FLIGHT) / site.count + g * 97
    const u = (t % GLIDER_FLIGHT) / GLIDER_FLIGHT
    if (u > 0.97) return NaN
    const a = site.launch
    const b = site.landing
    const cx = a.x + (b.x - a.x) * u
    const cz = a.z + (b.z - a.z) * u
    // Circling in the lift while drifting down toward the landing field.
    const turn = t * 0.09 * (k % 2 === 0 ? 1 : -1)
    const r = GLIDER_CIRCLE * Math.min(1, u * 8) * (1 - u)
    const x = cx + Math.cos(turn) * r
    const z = cz + Math.sin(turn) * r
    const height = a.y + 60 + (b.y + GLIDER_CLEARANCE - a.y - 60) * Math.pow(u, 0.8)
    out.set(x, Math.max(height, this.groundAt(x, z) + GLIDER_CLEARANCE), z)
    const vx = (b.x - a.x) / GLIDER_FLIGHT - Math.sin(turn) * r * 0.09 * (k % 2 === 0 ? 1 : -1)
    const vz = (b.z - a.z) / GLIDER_FLIGHT + Math.cos(turn) * r * 0.09 * (k % 2 === 0 ? 1 : -1)
    return Math.atan2(vx, vz)
  }

  /** Radians, right wing down positive. */
  gliderBank(g: number, k: number): number {
    const site = this.gliders[g]!
    const t = this.time + (k * GLIDER_FLIGHT) / site.count + g * 97
    const u = (t % GLIDER_FLIGHT) / GLIDER_FLIGHT
    const circling = Math.min(1, u * 8) * (1 - u)
    // A growing `turn` swings east toward south, which is a right turn.
    const into = k % 2 === 0 ? 1 : -1
    return into * (0.08 + 0.2 * circling) * (1 + 0.25 * Math.sin(t * 0.21 + k))
  }

  private updateGliders(cam: Vector3, on: boolean, reach: LifeReach): void {
    const far = this.wings
    const near = this.wingsNear
    far.begin(cam)
    near.begin(cam)
    if (on) {
      const draw = reach.gliders
      const close = reach.glidersNear
      for (let g = 0; g < this.gliders.length; g++) {
        for (let k = 0; k < this.gliders[g]!.count; k++) {
          const yaw = this.gliderPosition(g, k, this.glider)
          const p = this.glider
          const d = p.distanceTo(cam)
          if (Number.isNaN(yaw) || d > draw || !far.inView(this.frustum, p.x, p.y - 3, p.z, 7)) continue
          this.colour.setHex(WINGS[(g * 3 + k) % WINGS.length]!)
          const pitch = 0.03 * Math.sin(this.time * 0.7 + k * 1.3)
          ;(d < close ? near : far).add(p.x, p.y, p.z, yaw, pitch, this.gliderBank(g, k), 1, this.colour)
        }
      }
    }
    far.end()
    near.end()
  }

  /** The detailed body when near and there is room, else the distant one. */
  private person(near: Draw[], far: Draw[], look: number, close: boolean): Draw {
    const detailed = near[look]!
    return close && !detailed.full ? detailed : far[look]!
  }

  drawn(): Record<string, number> {
    const sum = (list: Draw[]) => list.reduce((n, d) => n + d.count, 0)
    return {
      hikers: sum(this.hikers) + sum(this.hikersNear),
      staff: sum(this.workers) + sum(this.workersNear),
      peopleNear: sum(this.hikersNear) + sum(this.workersNear),
      paragliders: this.wings.count + this.wingsNear.count,
    }
  }
}
