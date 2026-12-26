/**
 * Fish in a lake, with no three.js: schools that each keep a home area and
 * wander it slowly, each fish keeping its place in the school. Fish never
 * react to the swimmer; the swimmer only decides when a school far behind it
 * takes a new home ahead, well out of sight.
 * Every number is in metres and seconds. Allocates nothing per step.
 */
/** Brown trout, or the char body (Arctic char, and lake trout by `variant`). */
export type FishKind = 'trout' | 'char'

export interface LakeWater {
  /** World Y of the bed. */
  bed(x: number, z: number): number
  /** World Y of the surface. */
  surface: number
  /** Metres from the shore, positive on the water. */
  shore(x: number, z: number): number
}

export interface SchoolPlan {
  kind: FishKind
  /** 1 for a lake trout's colours on the char body. */
  variant: number
  count: number
  /** Body length range, metres. */
  length: [number, number]
  /** Metres under the surface the school likes to hold: shallow for trout, deeper for char. */
  depth: [number, number]
  /** Cruising speed, m/s. */
  cruise: number
  /** Metres between fish in the school. */
  spacing: number
}

/** Keep this far under the surface and over the bed, in metres. */
export const SURFACE_CLEAR = 0.45
export const BED_CLEAR = 0.3
/** Top speed as a share of a school's cruise. */
export const TOP_SPEED = 2
/** Metres of water from the shore a fish keeps. */
const SHORE_CLEAR = 3
/** Metres round its home a school wanders. */
export const HOME_RADIUS = 15
/** At the dive, homes lie this far from the swimmer, so fish are soon in sight. */
const FIRST_NEAR = 6
const FIRST_FAR = 35
/**
 * A school whose home is further than REHOME_FAR behind the swimmer, or
 * further than LOST in any direction, takes a new home REHOME_NEAR to
 * REHOME_MAX away, ahead. The clearest lake shows 30 m, so a school never
 * moves home while it could be seen.
 */
export const REHOME_FAR = 90
const LOST = 220
export const REHOME_NEAR = 60
const REHOME_MAX = 80
/** Radians per second a fish turns at most, and the speed under which it keeps its heading. */
export const TURN_RATE = 2.5
const STEER_SPEED = 0.06
/** Radians per second a school's course turns, and metres per second it climbs or sinks. */
const SCHOOL_TURN = 0.35
const SCHOOL_CLIMB = 0.12
/** Seconds ahead a fish looks for the bed, the surface and the shore. */
const LOOK_AHEAD = 0.8

function random(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

export class FishSchools {
  /** Per fish: position x, y, z. */
  readonly position: Float32Array
  readonly velocity: Float32Array
  /** Per fish: body length, wave phase, wave strength, school index. */
  readonly length: Float32Array
  readonly phase: Float32Array
  readonly beat: Float32Array
  readonly school: Int16Array
  /** Per fish: heading about y, radians, 0 facing +z; and pitch, positive nose up. Eased, so a fish turns rather than flips. */
  readonly yaw: Float32Array
  readonly pitch: Float32Array
  /** Schools given a new home since the first placing: their fish move there in one step, out of sight. */
  respawns = 0
  /** Metres from the swimmer to the closest school, old place or new, that moved home; Infinity before any. */
  closestRehome = Infinity
  readonly kind: FishKind[]
  readonly variant: Float32Array
  readonly count: number
  /** Per school: home x, z; centre x, y, z (NaN until it has water). */
  readonly home: Float32Array
  readonly centre: Float32Array
  /** Per school: course heading, wander target x, y, z, and seconds to the next target. */
  private readonly course: Float32Array
  private readonly target: Float32Array
  private readonly retarget: Float32Array
  /** Per fish: its place in the school, as an offset. */
  private readonly slot: Float32Array
  private readonly rand: () => number
  /** The swimmer's last position and eased velocity, m/s, which say which way is ahead. */
  private eyeX = NaN
  private eyeZ = NaN
  private eyeVX = 0
  private eyeVZ = 0
  placed = false

  constructor(readonly plans: readonly SchoolPlan[], seed = 7) {
    this.rand = random(seed)
    const n = plans.reduce((sum, p) => sum + p.count, 0)
    this.count = n
    this.position = new Float32Array(n * 3)
    this.velocity = new Float32Array(n * 3)
    this.length = new Float32Array(n)
    this.phase = new Float32Array(n)
    this.beat = new Float32Array(n)
    this.school = new Int16Array(n)
    this.yaw = new Float32Array(n)
    this.pitch = new Float32Array(n)
    this.variant = new Float32Array(n)
    this.kind = []
    this.slot = new Float32Array(n * 3)
    this.home = new Float32Array(plans.length * 2)
    this.centre = new Float32Array(plans.length * 3).fill(NaN)
    this.course = new Float32Array(plans.length)
    this.target = new Float32Array(plans.length * 3)
    this.retarget = new Float32Array(plans.length)
    let k = 0
    plans.forEach((plan, s) => {
      for (let i = 0; i < plan.count; i++, k++) {
        this.school[k] = s
        this.kind.push(plan.kind)
        this.variant[k] = plan.variant
        this.length[k] = plan.length[0] + (plan.length[1] - plan.length[0]) * this.rand()
        this.phase[k] = this.rand() * Math.PI * 2
        // A loose lens-shaped school: wide, a little deep, long.
        const a = this.rand() * Math.PI * 2
        const r = Math.sqrt(this.rand()) * plan.spacing * Math.sqrt(plan.count) * 0.6
        this.slot[k * 3] = Math.cos(a) * r
        this.slot[k * 3 + 1] = (this.rand() - 0.5) * plan.spacing * 1.2
        this.slot[k * 3 + 2] = Math.sin(a) * r * 1.4
      }
    })
  }

  /** The depth band a school holds at (x, z): world Y low and high, or false where the water is too shallow. */
  private band(water: LakeWater, plan: SchoolPlan, x: number, z: number, out: [number, number]): boolean {
    if (water.shore(x, z) < SHORE_CLEAR) return false
    const bed = water.bed(x, z) + BED_CLEAR + 0.2
    const top = water.surface - SURFACE_CLEAR - 0.2
    if (top - bed < 0.4) return false
    out[0] = Math.max(bed, water.surface - plan.depth[1])
    out[1] = Math.min(top, water.surface - plan.depth[0])
    if (out[0] > out[1]) {
      // The lake is shallower than the school likes: the middle of what there is.
      const mid = (bed + top) / 2
      out[0] = out[1] = mid
    }
    return true
  }

  private readonly bandScratch: [number, number] = [0, 0]
  private readonly pick = new Float32Array(3)

  /** Finds a point in the school's water `near` to `far` metres from (x, z), within `spread` radians of `heading`, and writes it to `pick`. */
  private pickPoint(water: LakeWater, s: number, x: number, z: number, near: number, far: number, heading = 0, spread = Math.PI): boolean {
    const plan = this.plans[s]!
    for (let tries = 0; tries < 16; tries++) {
      const a = heading + (this.rand() * 2 - 1) * spread
      const r = near + (far - near) * this.rand()
      const px = x + Math.sin(a) * r
      const pz = z + Math.cos(a) * r
      if (!this.band(water, plan, px, pz, this.bandScratch)) continue
      this.pick[0] = px
      this.pick[1] = this.bandScratch[0] + (this.bandScratch[1] - this.bandScratch[0]) * this.rand()
      this.pick[2] = pz
      return true
    }
    return false
  }

  /** Gives every school a home round (x, z), each in its own direction. A school that finds no water tries again, out of sight, on later steps. */
  place(water: LakeWater, x: number, z: number): void {
    const n = this.plans.length
    const turn = this.rand() * Math.PI * 2
    for (let s = 0; s < n; s++) {
      if (this.pickPoint(water, s, x, z, FIRST_NEAR, FIRST_FAR, turn + (s / n) * Math.PI * 2, Math.PI / n) || this.pickPoint(water, s, x, z, FIRST_NEAR, FIRST_FAR)) {
        this.settle(water, s)
      }
    }
    this.eyeX = x
    this.eyeZ = z
    this.placed = true
  }

  /** Makes `pick` the school's home and puts its fish there, cruising. */
  private settle(water: LakeWater, s: number): void {
    const plan = this.plans[s]!
    this.home[s * 2] = this.pick[0]!
    this.home[s * 2 + 1] = this.pick[2]!
    this.centre.set(this.pick, s * 3)
    this.target.set(this.pick, s * 3)
    this.retarget[s] = 0
    const course = this.rand() * Math.PI * 2
    this.course[s] = course
    for (let k = 0; k < this.count; k++) {
      if (this.school[k] !== s) continue
      const o = k * 3
      for (let c = 0; c < 3; c++) this.position[o + c] = this.centre[s * 3 + c]! + this.slot[o + c]!
      this.clampFish(water, k)
      this.velocity[o] = Math.sin(course) * plan.cruise
      this.velocity[o + 1] = 0
      this.velocity[o + 2] = Math.cos(course) * plan.cruise
      this.yaw[k] = course
      this.pitch[k] = 0
    }
  }

  /** True when the school has water to swim in. */
  active(s: number): boolean {
    return !Number.isNaN(this.centre[s * 3 + 1]!)
  }

  /** Moves every school and fish on by `dt` seconds. The swimmer at (eyeX, eyeZ) never steers a fish; it only says which homes are far behind. */
  step(dt: number, water: LakeWater, eyeX: number, eyeZ: number): void {
    if (!(dt > 0)) return
    dt = Math.min(dt, 0.1)
    this.followEye(dt, eyeX, eyeZ)
    const moving = Math.hypot(this.eyeVX, this.eyeVZ) > 0.3
    const ahead = moving ? Math.atan2(this.eyeVX, this.eyeVZ) : 0
    for (let s = 0; s < this.plans.length; s++) {
      if (!this.active(s)) {
        if (this.pickPoint(water, s, eyeX, eyeZ, REHOME_NEAR, REHOME_MAX)) this.moveHome(water, s, eyeX, eyeZ)
        continue
      }
      const hx = this.home[s * 2]! - eyeX
      const hz = this.home[s * 2 + 1]! - eyeZ
      const away = Math.hypot(hx, hz)
      const behind = hx * this.eyeVX + hz * this.eyeVZ < 0
      if ((away > LOST || (away > REHOME_FAR && behind)) && this.pickPoint(water, s, eyeX, eyeZ, REHOME_NEAR, REHOME_MAX, ahead, moving ? 1 : Math.PI)) {
        this.moveHome(water, s, eyeX, eyeZ)
        continue
      }
      this.wander(dt, water, s)
    }

    const p = this.position
    const v = this.velocity
    for (let k = 0; k < this.count; k++) {
      const s = this.school[k]!
      if (!this.active(s)) continue
      const plan = this.plans[s]!
      const o = k * 3
      // Steer toward the fish's place in the school.
      let ax = (this.centre[s * 3]! + this.slot[o]! - p[o]!) * 0.8 - v[o]! * 0.9
      let ay = (this.centre[s * 3 + 1]! + this.slot[o + 1]! - p[o + 1]!) * 0.8 - v[o + 1]! * 0.9
      let az = (this.centre[s * 3 + 2]! + this.slot[o + 2]! - p[o + 2]!) * 0.8 - v[o + 2]! * 0.9
      // Steer clear of the bed, the surface and the shore ahead, so the hard limits below never have to jump a fish.
      const aheadX = p[o]! + v[o]! * LOOK_AHEAD
      const aheadZ = p[o + 2]! + v[o + 2]! * LOOK_AHEAD
      const floor = Math.max(water.bed(aheadX, aheadZ), water.bed(p[o]!, p[o + 2]!)) + BED_CLEAR + 0.25
      const ceiling = water.surface - SURFACE_CLEAR - 0.25
      const y = p[o + 1]! + v[o + 1]! * LOOK_AHEAD * 0.5
      if (y < floor) ay += (floor - y) * 6
      if (y > ceiling) ay -= (y - ceiling) * 6
      if (water.shore(aheadX, aheadZ) < SHORE_CLEAR) {
        const cx = this.centre[s * 3]! - p[o]!
        const cz = this.centre[s * 3 + 2]! - p[o + 2]!
        const c = Math.hypot(cx, cz) || 1
        ax += (cx / c) * 3
        az += (cz / c) * 3
      }
      v[o] = v[o]! + ax * dt
      v[o + 1] = v[o + 1]! + ay * dt
      v[o + 2] = v[o + 2]! + az * dt
      const sp = Math.hypot(v[o]!, v[o + 1]!, v[o + 2]!)
      const most = plan.cruise * TOP_SPEED
      if (sp > most) {
        v[o] = (v[o]! / sp) * most
        v[o + 1] = (v[o + 1]! / sp) * most
        v[o + 2] = (v[o + 2]! / sp) * most
      }
      p[o] = p[o]! + v[o]! * dt
      p[o + 1] = p[o + 1]! + v[o + 1]! * dt
      p[o + 2] = p[o + 2]! + v[o + 2]! * dt
      this.clampFish(water, k)
      this.turn(k, dt)
      // Tail beats about three times a second at cruise per body length per second.
      const lengths = Math.min(sp, most) / this.length[k]!
      const rate = 1.6 + 2.2 * lengths
      this.phase[k] = (this.phase[k]! + rate * Math.PI * 2 * dt) % (Math.PI * 200)
      this.beat[k] = Math.min(1, 0.35 + 0.35 * lengths)
    }
  }

  private followEye(dt: number, x: number, z: number): void {
    if (!Number.isNaN(this.eyeX)) {
      const vx = (x - this.eyeX) / dt
      const vz = (z - this.eyeZ) / dt
      // A teleport is not a swim.
      if (Math.hypot(vx, vz) < 30) {
        const ease = Math.min(1, dt * 2)
        this.eyeVX += (vx - this.eyeVX) * ease
        this.eyeVZ += (vz - this.eyeVZ) * ease
      }
    }
    this.eyeX = x
    this.eyeZ = z
  }

  private moveHome(water: LakeWater, s: number, eyeX: number, eyeZ: number): void {
    this.respawns++
    let closest = Math.hypot(this.pick[0]! - eyeX, this.pick[2]! - eyeZ)
    for (let k = 0; k < this.count; k++) {
      if (this.school[k] === s && this.active(s)) closest = Math.min(closest, Math.hypot(this.position[k * 3]! - eyeX, this.position[k * 3 + 2]! - eyeZ))
    }
    this.closestRehome = Math.min(this.closestRehome, closest)
    this.settle(water, s)
  }

  /** Cruises the school's centre toward a target in its home area, turning and climbing at a school's rate. */
  private wander(dt: number, water: LakeWater, s: number): void {
    const plan = this.plans[s]!
    const c = this.centre
    const t = this.target
    const cx = c[s * 3]!
    const cz = c[s * 3 + 2]!
    this.retarget[s] = this.retarget[s]! - dt
    if (this.retarget[s]! <= 0 || Math.hypot(t[s * 3]! - cx, t[s * 3 + 2]! - cz) < 2.5) {
      if (this.pickPoint(water, s, this.home[s * 2]!, this.home[s * 2 + 1]!, 0, HOME_RADIUS)) t.set(this.pick, s * 3)
      this.retarget[s] = 8 + 8 * this.rand()
    }
    let d = Math.atan2(t[s * 3]! - cx, t[s * 3 + 2]! - cz) - this.course[s]!
    d = Math.atan2(Math.sin(d), Math.cos(d))
    const most = SCHOOL_TURN * dt
    const course = this.course[s]! + Math.max(-most, Math.min(most, d))
    this.course[s] = course
    c[s * 3] = cx + Math.sin(course) * plan.cruise * dt
    c[s * 3 + 2] = cz + Math.cos(course) * plan.cruise * dt
    let want = t[s * 3 + 1]!
    if (this.band(water, plan, c[s * 3]!, c[s * 3 + 2]!, this.bandScratch)) want = Math.max(this.bandScratch[0], Math.min(this.bandScratch[1], want))
    const climb = SCHOOL_CLIMB * dt
    c[s * 3 + 1] = c[s * 3 + 1]! + Math.max(-climb, Math.min(climb, want - c[s * 3 + 1]!))
  }

  /** Keeps a fish in the water: under the surface, over the bed. */
  private clampFish(water: LakeWater, k: number): void {
    const p = this.position
    const o = k * 3
    const top = water.surface - SURFACE_CLEAR
    const bed = water.bed(p[o]!, p[o + 2]!) + BED_CLEAR
    if (p[o + 1]! > top) {
      p[o + 1] = top
      if (this.velocity[o + 1]! > 0) this.velocity[o + 1] = 0
    }
    if (p[o + 1]! < bed) {
      p[o + 1] = Math.min(bed, top)
      if (this.velocity[o + 1]! < 0) this.velocity[o + 1] = 0
    }
  }

  /** Eases a fish's heading and pitch toward its motion, at a fish's turning rate. */
  private turn(k: number, dt: number): void {
    const v = this.velocity
    const o = k * 3
    const flat = Math.hypot(v[o]!, v[o + 2]!)
    if (flat < STEER_SPEED) return
    let d = Math.atan2(v[o]!, v[o + 2]!) - this.yaw[k]!
    d = Math.atan2(Math.sin(d), Math.cos(d))
    const most = TURN_RATE * dt
    this.yaw[k] = this.yaw[k]! + Math.max(-most, Math.min(most, d))
    const pitch = Math.max(-0.5, Math.min(0.5, Math.atan2(v[o + 1]!, flat)))
    this.pitch[k] = this.pitch[k]! + (pitch - this.pitch[k]!) * Math.min(1, dt * 3)
  }
}

/**
 * Who lives in which lake, from angling surveys and fishing guides (the
 * sources are in `bathymetry.ts` next to each lake): brown trout in the
 * shallows, Arctic char in schools deeper down, lake trout stocked in Lago
 * Bianco and the Engadin lakes. A lake with no survey gets trout and char.
 */
export function schoolPlans(lakeName: string, mobile: boolean): SchoolPlan[] {
  const trout = (count: number): SchoolPlan => ({ kind: 'trout', variant: 0, count, length: [0.28, 0.48], depth: [0.8, 6], cruise: 0.45, spacing: 1.4 })
  const char = (count: number): SchoolPlan => ({ kind: 'char', variant: 0, count, length: [0.22, 0.34], depth: [3, 18], cruise: 0.55, spacing: 0.7 })
  const lakeTrout = (count: number): SchoolPlan => ({ kind: 'char', variant: 1, count, length: [0.4, 0.62], depth: [4, 25], cruise: 0.4, spacing: 1.8 })
  const scale = (plans: SchoolPlan[]) => (mobile ? plans.map((p) => ({ ...p, count: Math.max(2, Math.round(p.count * 0.45)) })) : plans)
  switch (lakeName) {
    case 'Lago Bianco':
      return scale([lakeTrout(3), lakeTrout(2), char(7)])
    case 'St. Moritzersee/Lej da San Murezzan':
    case 'Lej da Silvaplauna':
    case 'Lej da Segl':
    case 'Lej da Champfèr':
      return scale([char(10), char(8), trout(3), lakeTrout(2)])
    case 'Lago di Poschiavo':
      return scale([char(12), char(9), trout(4), trout(3)])
    case 'Lej Nair':
    case 'Lej Pitschen':
    case 'Lej da Staz':
      return scale([trout(4), trout(3)])
    default:
      return scale([char(8), trout(3), trout(2)])
  }
}
