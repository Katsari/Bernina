/**
 * The eagle on its feet: walking where the player points, each foot
 * planted on the surface and swung to its next place, never sliding; a
 * stop at an edge or a step too high; a hop onto a step; and on a roof
 * ridge, walking along the ridge only. Works in any
 * frame that has a surface to stand on (the ground, or a train roof in the
 * car's own frame). Pure, no three.js, tested in Node (`npm run test:bird`).
 *
 * The eagle walks with the body upright as when standing and the head
 * level, looking ahead, with no head bob (Necker on head bobbing), and hops
 * with bent legs (San Diego Zoo fact sheet); stride and cadence are not
 * published, so they are chosen from the leg's length (Unknown in the
 * sources). Walking, golden eagles take great strides with a rolling body
 * (Birds of the World); hurrying, they run with the wings opened wide.
 *
 * Units: metres, seconds, radians. Headings as in `flight.ts`.
 */
import { STAND_HEIGHT } from './pose'

/** What the eagle stands and walks on. */
export interface Surface {
  /** Height of the standing surface at (x, z), metres; NaN where there is none, as past a roof's edge. */
  heightAt(x: number, z: number): number
  /** True where the eagle must not step: water, a road, the track. */
  blocked(x: number, z: number): boolean
  /** A line the eagle keeps to, such as a roof ridge with steep slopes either side: a point on it and its direction, unit. Absent where it may walk anywhere. */
  line?: { x: number; z: number; dirX: number; dirZ: number }
}

export const WALK = {
  /** Walking speed at full stick, m/s. */
  speed: 1,
  /** Fastest turn, rad/s. */
  turnRate: 2.6,
  /** Strides a second (one full cycle of each foot) at a crawl and at full speed: the cadence falls less than the speed, so slow steps are short rather than slow. */
  cadenceSlow: 0.9,
  cadence: 1.6,
  /** Longest stride, metres: one foot from touchdown to its next touchdown. Faster than that, the cadence rises instead. */
  maxStride: 0.66,
  /** Share of a stride each foot stands on the ground; over half, so both feet are down at each change of support. */
  duty: 0.62,
  /** Metres the middle of each foot's stance sits ahead of its hip: the foot reaches far forward and lifts soon after it passes under the body, as birds walk. */
  reach: 0.035,
  /** How high a swinging foot lifts at full speed, metres. */
  lift: 0.085,
  /** Seconds a settling step takes when the eagle stands. */
  settleSwing: 0.3,
  /** Feet stand this far either side of the middle, metres. */
  hipWidth: 0.07,
  /** Highest step walked up and farthest walked down, metres; beyond, the eagle stops. */
  stepUp: 0.13,
  stepDown: 0.3,
  /** Steepest ground walked, as a tangent. */
  slope: 0.75,
  /** A hop: highest step, how far ahead it lands, metres, and its time, seconds. */
  hopUp: 0.9,
  hopAhead: 0.5,
  hopTime: 0.45,
  /** A foot this far from its place at rest takes a settling step, metres. */
  settle: 0.035,
  /** Body roll over the supporting leg at full speed, radians: the rolling walk of a long-strided eagle. */
  sway: 0.11,
  /** Rise and fall of the body twice a stride, highest over each supporting foot, metres at full speed. */
  bob: 0.009,
  /** How much lower the body rides at full walking speed, metres: bent legs reach a long stride. */
  crouch: 0.03,
  /** On a line (a ridge), the most the asked direction may differ from it, radians; asked farther across, the eagle only turns. */
  lineTurn: Math.PI / 3,
} as const

/** Bounding on the ground, the run asked for with Shift: both feet push off and land together. */
/**
 * Running, asked for with Shift: the legs still alternate, as in large
 * ground birds, but each foot pushes off into a leap and the eagle lands on
 * the other, wings opened wide and beating (Birds of the World). The bound
 * with both feet together belongs to the take-off.
 */
export const RUN = {
  /** Speed at full stick, m/s. */
  speed: 2.5,
  /** Strides a second; each stride is two leaps, one off each foot. */
  rate: 1.55,
  /** Share of a stride each foot is on the ground; under half, so between the feet the eagle is in the air. */
  contact: 0.18,
  /** How high a swinging foot lifts, and how high the body rises over its landing dip in each leap, metres. */
  lift: 0.12,
  bounce: 0.05,
  /** How far the feet start and stop over the ground through the swing rather than travel with the body, 0 to 1. */
  ease: 0.7,
} as const

/** Stiffness of the spring that carries the body's height, per second: quick enough to keep most of a leap's arc. */
const BODY_SPRING = 40

/** Below this speed, m/s, the gait stops and the feet settle. */
const GAIT_FROM = 0.05

export interface Foot {
  x: number
  y: number
  z: number
  /** 0 planted; 0 to 1 through a swing. */
  swing: number
  fromX: number
  fromY: number
  fromZ: number
  toX: number
  toY: number
  toZ: number
}

function newFoot(): Foot {
  return { x: 0, y: 0, z: 0, swing: 0, fromX: 0, fromY: 0, fromZ: 0, toX: 0, toY: 0, toZ: 0 }
}

/** What the player asks for on the ground. */
export interface WalkInput {
  /** Wanted direction and share of full speed in the walking frame, a vector of length 0 to 1. */
  x: number
  z: number
  /** True on the frame a hop is asked for. */
  hop: boolean
  /** True while the run (Shift) is held. */
  run?: boolean
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

function smootherstep(t: number): number {
  return t * t * t * (t * (6 * t - 15) + 10)
}

function frac(x: number): number {
  return x - Math.floor(x)
}

/** Height of a swinging foot through its swing, 0 to 1 and back: it rises quickly, clears the ground highest at 40 % and reaches down to land. */
export function footArc(u: number): number {
  return (Math.sin(Math.PI * u) * (1 + 0.35 * Math.cos(Math.PI * u))) / 1.0542
}

function wrap(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a))
}

export class Walker {
  /** The point on the surface under the body's middle. */
  x = 0
  y = 0
  z = 0
  heading = 0
  /** Speed along the heading, m/s. */
  speed = 0
  /** The body's middle height over the surface, eased, metres. */
  bodyY = STAND_HEIGHT
  /** Left foot then right, in the walking frame. */
  readonly feet: [Foot, Foot] = [newFoot(), newFoot()]
  /** The ground's slope under the body along the heading, nose up (+), radians, eased. */
  slope = 0
  /** Body roll toward the planted foot, right side down (+), radians. */
  roll = 0
  /** True when the last step asked for was refused: an edge, a step too high, water. */
  blocked = false
  /** The side carrying the weight: 0 left, 1 right, -1 both. */
  support = -1
  /** What the feet are doing: settling at rest, walking one foot after the other, or running in leaps from one foot to the other. */
  gait: 'still' | 'walk' | 'run' = 'still'
  /** Walking or running, the left foot's place in its stride, 0 at touchdown, the right half a stride behind. */
  phase = 0
  /** 0 to 1 through a hop, or -1 when not hopping. */
  hop = -1
  /** True while the run (Shift) is asked for and possible. */
  running = false
  /** Seconds walking without a stop, for the gait to ease in. */
  private walking = 0
  private still = 0
  /** The walk's rock, -1 (over the right foot) to 1 (over the left), and how much of it shows, 0 to 1. */
  private rock = 0
  private rocking = 0
  /** Vertical speed of the body's middle over its point, m/s. */
  private bodyRise = 0
  /** Seconds a settling or stopping swing takes, each foot. */
  private readonly swingTime: [number, number] = [WALK.settleSwing, WALK.settleSwing]
  private readonly probe = newFoot()
  /** The stride's phase at which each swinging foot lifted. */
  private readonly liftAt: [number, number] = [0, 0]
  private hopFrom = { x: 0, y: 0, z: 0 }
  private hopTo = { x: 0, y: 0, z: 0 }
  private hopPeak = 0
  private readonly next = { x: 0, z: 0 }

  /** Stands the eagle at (x, z) on `surface`, facing `heading`, feet at rest; `fallback` is the height where the surface has none there. */
  place(surface: Surface, x: number, z: number, heading: number, fallback = 0): void {
    this.x = x
    this.z = z
    const h = surface.heightAt(x, z)
    this.y = Number.isNaN(h) ? fallback : h
    this.heading = heading
    this.speed = 0
    this.hop = -1
    this.running = false
    this.bodyY = STAND_HEIGHT
    this.slope = 0
    this.roll = 0
    this.gait = 'still'
    this.phase = 0
    this.rock = 0
    this.rocking = 0
    this.bodyRise = 0
    for (let side = 0; side < 2; side++) {
      const f = this.feet[side]!
      this.rest(side, surface, f)
      f.x = f.toX
      f.y = f.toY
      f.z = f.toZ
      f.swing = 0
    }
  }

  /** Where foot `side` (0 left) stands at rest, written into its `to` fields. */
  private rest(side: number, surface: Surface, f: Foot, aheadX = 0, aheadZ = 0): void {
    const s = side === 0 ? 1 : -1
    // The bird's left is +X when it faces +Z.
    const lx = Math.cos(this.heading) * WALK.hipWidth * s
    const lz = -Math.sin(this.heading) * WALK.hipWidth * s
    f.toX = this.x + lx + aheadX
    f.toZ = this.z + lz + aheadZ
    const h = surface.heightAt(f.toX, f.toZ)
    f.toY = Number.isNaN(h) ? this.y : h
  }

  /** True when the eagle can stand at (x, z) coming from height `from`, moving along (dirX, dirZ), unit; by default along its heading. */
  canStand(surface: Surface, x: number, z: number, from: number, up: number = WALK.stepUp, dirX = Math.sin(this.heading), dirZ = Math.cos(this.heading)): boolean {
    const h = surface.heightAt(x, z)
    if (Number.isNaN(h) || surface.blocked(x, z)) return false
    if (h - from > up || from - h > WALK.stepDown) return false
    const ahead = surface.heightAt(x + dirX * 0.15, z + dirZ * 0.15)
    return !Number.isNaN(ahead) && Math.abs(ahead - h) / 0.15 <= WALK.slope
  }

  /** Moves `p` onto the surface's line, if it has one. */
  private keepToLine(surface: Surface, p: { x: number; z: number }): void {
    const line = surface.line
    if (!line) return
    const t = (p.x - line.x) * line.dirX + (p.z - line.z) * line.dirZ
    p.x = line.x + line.dirX * t
    p.z = line.z + line.dirZ * t
  }

  /** Walks or hops for `dt` seconds as `input` asks, on `surface`. */
  step(input: WalkInput, surface: Surface, dt: number): void {
    if (this.hop >= 0) {
      this.stepHop(surface, dt)
      return
    }
    let ask = Math.min(1, Math.hypot(input.x, input.z))
    if (input.hop) {
      this.startHop(surface, ask > 0.15 ? Math.atan2(input.x, input.z) : this.heading)
      if (this.hop >= 0) return
    }
    if (ask > 0.15) {
      let want = Math.atan2(input.x, input.z)
      const line = surface.line
      if (line) {
        // Along the line whichever way is nearer the stick; asked across it, the eagle turns that way but stays.
        const along = Math.atan2(line.dirX, line.dirZ)
        const ahead = Math.abs(wrap(want - along)) <= Math.PI / 2 ? along : wrap(along + Math.PI)
        if (Math.abs(wrap(want - ahead)) <= WALK.lineTurn) want = ahead
        else ask = 0
      }
      const off = wrap(want - this.heading)
      this.heading = wrap(this.heading + clamp(off, -WALK.turnRate * dt, WALK.turnRate * dt))
      // Running needs a straight path: on a ridge line, or turning hard, the eagle walks.
      this.running = input.run === true && !line && Math.abs(off) < 0.8
      // Turning hard, the eagle shuffles round before it walks on.
      const target = ask * (this.running ? RUN.speed : WALK.speed) * smoothstep(1.6, 0.5, Math.abs(off))
      this.speed += (target - this.speed) * (1 - Math.exp(-dt / 0.25))
    } else {
      this.speed += (0 - this.speed) * (1 - Math.exp(-dt / 0.15))
      if (this.speed < WALK.speed) this.running = false
    }
    this.blocked = false
    if (this.speed > 0.01) {
      const next = this.next
      next.x = this.x + Math.sin(this.heading) * this.speed * dt
      next.z = this.z + Math.cos(this.heading) * this.speed * dt
      this.keepToLine(surface, next)
      const mx = next.x - this.x
      const mz = next.z - this.z
      const moved = Math.hypot(mx, mz)
      const dirX = moved > 1e-9 ? mx / moved : Math.sin(this.heading)
      const dirZ = moved > 1e-9 ? mz / moved : Math.cos(this.heading)
      // Look a little ahead, farther the faster it goes, so the eagle stops before its toes reach an edge.
      const px = next.x + dirX * (0.12 + this.speed * 0.1)
      const pz = next.z + dirZ * (0.12 + this.speed * 0.1)
      if (this.canStand(surface, next.x, next.z, this.y, WALK.stepUp, dirX, dirZ) && this.canStand(surface, px, pz, this.y, WALK.stepUp, dirX, dirZ)) {
        this.x = next.x
        this.z = next.z
        this.y = surface.heightAt(next.x, next.z)
      } else {
        this.speed = 0
        this.running = false
        this.blocked = true
      }
    }
    this.walking = this.speed > 0.05 ? this.walking + dt : 0
    this.stepFeet(surface, dt)
    this.settleBody(surface, dt)
  }

  /** Turns in place toward `heading` with no walking asked, shuffling the feet round. */
  face(heading: number, surface: Surface, dt: number): void {
    if (this.hop >= 0) return
    const off = wrap(heading - this.heading)
    this.heading = wrap(this.heading + clamp(off, -WALK.turnRate * 0.5 * dt, WALK.turnRate * 0.5 * dt))
    this.speed += (0 - this.speed) * (1 - Math.exp(-dt / 0.15))
    this.stepFeet(surface, dt)
    this.settleBody(surface, dt)
  }

  /** Moves the eagle to (x, z) at `speed` m/s without the walking limits, as in a take-off run; the feet step to keep up. */
  carry(x: number, z: number, speed: number, surface: Surface, dt: number): void {
    this.x = x
    this.z = z
    const h = surface.heightAt(x, z)
    if (!Number.isNaN(h)) this.y = h
    this.speed = speed
    this.running = false
    this.stepFeet(surface, dt)
    this.settleBody(surface, dt)
  }

  /** Running, 0 to 1 through the current leap from one foot's touchdown to the other's; -1 otherwise. */
  get leap(): number {
    return this.gait === 'run' ? frac(2 * this.phase) : -1
  }

  /** Strides a second at `speed` m/s. */
  private cadence(speed: number): number {
    const share = clamp(speed / WALK.speed, 0, 1)
    return Math.max(WALK.cadenceSlow + (WALK.cadence - WALK.cadenceSlow) * share, speed / WALK.maxStride)
  }

  private stepFeet(surface: Surface, dt: number): void {
    if (this.gait !== 'still') this.stepGait(surface, dt)
    if (this.gait === 'still') this.stepStill(surface, dt)
  }

  /** Lifts `f` from where it stands. */
  private lift(f: Foot): void {
    f.fromX = f.x
    f.fromY = f.y
    f.fromZ = f.z
    f.swing = 1e-3
  }

  /**
   * Moves the landing spot of swinging foot `side` toward the place `ahead`
   * metres in front of its hip. The spot follows over a few hundredths of a
   * second, so a change of speed or a stop never makes the foot jump.
   */
  private aim(side: number, surface: Surface, ahead: number, dt: number, start: boolean): void {
    const f = this.feet[side]!
    const aimed = this.probe
    this.rest(side, surface, aimed, Math.sin(this.heading) * ahead, Math.cos(this.heading) * ahead)
    // Past an edge, onto water or up a step too high, the foot comes down beside the other instead.
    if (ahead > 0 && (Number.isNaN(surface.heightAt(aimed.toX, aimed.toZ)) || surface.blocked(aimed.toX, aimed.toZ) || Math.abs(aimed.toY - this.y) > WALK.stepUp)) this.rest(side, surface, aimed)
    const k = start ? 1 : 1 - Math.exp(-dt / 0.05)
    f.toX += (aimed.toX - f.toX) * k
    f.toZ += (aimed.toZ - f.toZ) * k
    const h = surface.heightAt(f.toX, f.toZ)
    f.toY = Number.isNaN(h) ? aimed.toY : h
  }

  /**
   * Places swinging foot `f` at `u` (0 to 1) through its swing, `lift`
   * metres high at the top. `ease` 1 starts and stops the foot over the
   * ground, as in a walk; less keeps it nearer the body's own motion, as in
   * a run, where the body flies farther than the feet reach.
   */
  private swingTo(f: Foot, u: number, lift: number, ease = 1): void {
    const t = u + (smootherstep(u) - u) * ease
    f.swing = Math.max(1e-3, u)
    f.x = f.fromX + (f.toX - f.fromX) * t
    f.z = f.fromZ + (f.toZ - f.fromZ) * t
    f.y = f.fromY + (f.toY - f.fromY) * t + lift * footArc(u)
  }

  private plant(f: Foot): void {
    f.swing = 0
    f.x = f.toX
    f.y = f.toY
    f.z = f.toZ
  }

  /**
   * One foot after the other, walking or running, driven by the stride's
   * phase so the steps keep the same length at any frame rate. Each foot
   * lands ahead of its hip by half the ground the body covers while it
   * stands, and lifts as far behind, so it never slides. The gait changes
   * as a foot lands, with the phase running on, so a foot already swinging
   * finishes its swing and a planted one due to swing lifts at once.
   */
  private stepGait(surface: Surface, dt: number): void {
    if (this.speed < GAIT_FROM) {
      // Stopping: a swinging foot finishes its step at the pace it had.
      this.gait = 'still'
      return
    }
    const running = this.gait === 'run'
    const rate = running ? RUN.rate : this.cadence(this.speed)
    const stride = this.speed / rate
    const duty = running ? RUN.contact : WALK.duty
    const lift = running ? RUN.lift : WALK.lift * (0.45 + 0.55 * clamp(this.speed / WALK.speed, 0, 1))
    let landed = false
    for (let side = 0; side < 2; side++) {
      const f = this.feet[side]!
      const p0 = frac(this.phase + (side === 0 ? 0 : 0.5))
      const p1 = p0 + rate * dt
      const start = f.swing <= 0 && p1 >= duty && p1 < 1
      if (start) {
        this.lift(f)
        this.liftAt[side] = Math.max(duty, p0)
      }
      if (f.swing <= 0) continue
      const from = this.liftAt[side]!
      this.swingTime[side] = (1 - from) / rate
      const p = Math.min(1, p1)
      this.aim(side, surface, stride * (1 - p + duty / 2) + (running ? 0 : WALK.reach), dt, start)
      if (p1 >= 1) {
        this.plant(f)
        landed = true
      } else this.swingTo(f, (p - from) / (1 - from), lift, running ? RUN.ease : 1)
    }
    this.phase = frac(this.phase + rate * dt)
    if (landed) this.gait = this.running && this.speed > WALK.speed ? 'run' : 'walk'
  }

  /** Standing or turning in place: swings in progress land, then a foot out of place takes a settling step. */
  private stepStill(surface: Surface, dt: number): void {
    let swinging = false
    for (let side = 0; side < 2; side++) {
      const f = this.feet[side]!
      if (f.swing <= 0) continue
      this.aim(side, surface, 0, dt, false)
      const u = Math.min(1, f.swing + dt / this.swingTime[side]!)
      if (u >= 1) this.plant(f)
      else {
        this.swingTo(f, u, WALK.lift * 0.45)
        swinging = true
      }
    }
    if (swinging) return
    if (this.speed >= GAIT_FROM) {
      // The foot farther behind leads.
      const [l, r] = this.feet
      const back = (f: Foot) => (f.x - this.x) * Math.sin(this.heading) + (f.z - this.z) * Math.cos(this.heading)
      this.gait = 'walk'
      this.phase = frac((back(l) <= back(r) ? WALK.duty : WALK.duty - 0.5) - 1e-6)
      this.still = 0
      return
    }
    // A foot out of place takes a settling step, after a moment's wait.
    let pick = -1
    let worst = 0
    const probe = this.probe
    for (let side = 0; side < 2; side++) {
      const f = this.feet[side]!
      this.rest(side, surface, probe)
      const off = Math.hypot(f.x - probe.toX, f.z - probe.toZ) + Math.abs(f.y - probe.toY) * 0.5 - WALK.settle
      if (off > worst) {
        worst = off
        pick = side
      }
    }
    if (pick < 0 || this.still < 0.25) {
      this.still += dt
      return
    }
    this.still = 0
    const f = this.feet[pick]!
    this.lift(f)
    this.rest(pick, surface, f)
    this.swingTime[pick] = WALK.settleSwing
  }

  private settleBody(surface: Surface, dt: number): void {
    const [l, r] = this.feet
    const share = clamp(this.speed / WALK.speed, 0, 1)
    // The ground under the feet, a swinging foot counted where it is heading, not how high it lifts.
    const groundOf = (f: Foot) => (f.swing > 0 ? f.fromY + (f.toY - f.fromY) * smootherstep(f.swing) : f.y)
    const under = (groundOf(l) + groundOf(r)) / 2 - this.y
    let bob = 0
    if (this.gait === 'walk') {
      // Highest over each supporting foot, and rolled over it: left at mid-stance when the phase is half the duty.
      const at = this.phase - WALK.duty / 2
      bob = WALK.bob * share * Math.cos(4 * Math.PI * at)
      this.rock = Math.cos(2 * Math.PI * at)
      this.support = l.swing > 0 ? 1 : r.swing > 0 ? 0 : this.rock > 0 ? 0 : 1
    } else if (this.gait === 'run') {
      // Each leap: the body sinks onto the landing leg and flies an arc to the next, with the same vertical speed on either side of each change.
      const c = 2 * RUN.contact
      const h = this.leap
      bob = h < c ? -RUN.bounce * (c / (1 - c)) * Math.sin((Math.PI * h) / c) : RUN.bounce * Math.sin((Math.PI * (h - c)) / (1 - c))
      this.support = l.swing > 0 && r.swing > 0 ? -1 : l.swing > 0 ? 1 : 0
    } else if (this.speed <= 0.05 && this.still > 0.6) this.support = -1
    // The rock fades in and out with the walk, so starting, running and stopping never tip the body over at once.
    // Hurrying past a walk toward a run, the body steadies.
    const rocking = this.gait === 'walk' ? clamp(share + 0.3, 0, 1) * clamp(2 - this.speed / WALK.speed, 0, 1) : 0
    this.rocking += (rocking - this.rocking) * (1 - Math.exp(-dt / 0.2))
    this.roll = WALK.sway * this.rocking * this.rock
    // A critically damped spring carries the body to its height, so a change of gait bends its path rather than snapping it.
    const target = STAND_HEIGHT - WALK.crouch * share + bob + under * 0.5
    const e = Math.exp(-BODY_SPRING * dt)
    const off = this.bodyY - target
    const pull = (this.bodyRise + BODY_SPRING * off) * dt
    this.bodyY = target + (off + pull) * e
    this.bodyRise = (this.bodyRise - BODY_SPRING * pull) * e
    const front = surface.heightAt(this.x + Math.sin(this.heading) * 0.2, this.z + Math.cos(this.heading) * 0.2)
    const back = surface.heightAt(this.x - Math.sin(this.heading) * 0.2, this.z - Math.cos(this.heading) * 0.2)
    const slope = Number.isNaN(front) || Number.isNaN(back) ? 0 : Math.atan2(front - back, 0.4)
    this.slope += (slope - this.slope) * (1 - Math.exp(-dt / 0.2))
  }

  private startHop(surface: Surface, heading: number): void {
    this.heading = heading
    const target = this.next
    target.x = this.x + Math.sin(heading) * WALK.hopAhead
    target.z = this.z + Math.cos(heading) * WALK.hopAhead
    this.keepToLine(surface, target)
    const tx = target.x
    const tz = target.z
    // Asked across a ridge, there is nowhere to hop to.
    const reach = Math.hypot(tx - this.x, tz - this.z)
    if (reach < WALK.hopAhead * 0.5) return
    if (!this.canStand(surface, tx, tz, this.y, WALK.hopUp, (tx - this.x) / reach, (tz - this.z) / reach)) return
    const ty = surface.heightAt(tx, tz)
    this.hopFrom = { x: this.x, y: this.y, z: this.z }
    this.hopTo = { x: tx, y: ty, z: tz }
    this.hopPeak = Math.max(this.y, ty) + 0.18
    this.hop = 0
    this.speed = 0
    this.running = false
    this.gait = 'still'
  }

  private stepHop(surface: Surface, dt: number): void {
    const up = Math.max(0, this.hopTo.y - this.hopFrom.y)
    this.hop = Math.min(1, this.hop + dt / (WALK.hopTime + up * 0.25))
    const t = this.hop
    const a = this.hopFrom
    const b = this.hopTo
    const s = smoothstep(0, 1, t)
    this.x = a.x + (b.x - a.x) * s
    this.z = a.z + (b.z - a.z) * s
    // A parabola through the start, the peak and the landing.
    const base = a.y + (b.y - a.y) * t
    const peak = this.hopPeak - (a.y + b.y) / 2
    this.y = base + 4 * peak * t * (1 - t)
    // The feet push off, tuck under the body, then reach for the landing.
    for (let side = 0; side < 2; side++) {
      const f = this.feet[side]!
      const s2 = side === 0 ? 1 : -1
      const lx = Math.cos(this.heading) * WALK.hipWidth * s2
      const lz = -Math.sin(this.heading) * WALK.hipWidth * s2
      f.x = this.x + lx
      f.z = this.z + lz
      f.y = this.y + 0.12 * Math.sin(Math.PI * t)
      f.swing = 0
    }
    this.bodyY = STAND_HEIGHT - 0.05 * Math.sin(Math.PI * Math.min(1, t * 3)) * (t < 0.34 ? 1 : 0)
    this.bodyRise = 0
    if (this.hop >= 1) {
      this.hop = -1
      this.y = surface.heightAt(this.x, this.z)
      for (let side = 0; side < 2; side++) {
        const f = this.feet[side]!
        this.rest(side, surface, f)
        f.x = f.toX
        f.y = f.toY
        f.z = f.toZ
      }
    }
  }
}
