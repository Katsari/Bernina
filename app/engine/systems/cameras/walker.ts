// Where the eye sits or stands inside a train car, in the car's body frame.
// The interiors themselves are built in `../interiors`.
import { Matrix4, Vector3 } from 'three'
import { CAR_GAP, CAR_MODELS } from '../../train/layout'
import { carPlan, GANGWAY_HALF, gangwayOpen, insideWalk, rearEnd, SEATED_EYE, seatBox, STANDING_EYE, variantOf, type CarPlan, type Seat, type Variant } from '../../train/interiors/plans'
import type { TrainPose } from '../../train/pose'

/** From the backrest's foot forward to a seated passenger's eyes, metres. */
const HEAD_FORWARD = 0.32

/** A seated passenger's eye: over the seat, `SEATED_EYE` over the floor. */
export function seatEye(plan: CarPlan, seat: Seat, out: Vector3): Vector3 {
  if (seat.kind === 'folding') {
    const box = seatBox(seat)
    const x = seat.side > 0 ? box.x1 - HEAD_FORWARD : box.x0 + HEAD_FORWARD
    return out.set(x, plan.floor(seat.z) + SEATED_EYE, seat.z)
  }
  return out.set(seat.x, plan.floor(seat.z) + SEATED_EYE, seat.z + seat.facing * HEAD_FORWARD)
}

/**
 * The seat a rider boards into: a window seat on `side`, facing the way the
 * train runs (`travel`, +1 toward body +z) when there is one, nearest the
 * middle of the car.
 */
export function pickSeat(plan: CarPlan, side: number, travel: number, nearZ = 0): Seat {
  let best: Seat | null = null
  let bestScore = Infinity
  for (const seat of plan.seats) {
    if (seat.kind === 'folding') continue
    const score = Math.abs(seat.z - nearZ) + (seat.window ? 0 : 20) + (seat.side === side ? 0 : 50) + (seat.facing === travel ? 0 : 10)
    if (score < bestScore) {
      bestScore = score
      best = seat
    }
  }
  return best ?? plan.seats[0]!
}

/** The seat whose sitting eye is nearest (x, z), all seats being free. */
export function nearestSeat(plan: CarPlan, x: number, z: number, probe = new Vector3()): Seat {
  let best = plan.seats[0]!
  let bestD = Infinity
  for (const seat of plan.seats) {
    seatEye(plan, seat, probe)
    const d = Math.hypot(probe.x - x, probe.z - z)
    if (d < bestD) {
      bestD = d
      best = seat
    }
  }
  return best
}

/** The walkable point nearest (x, z), searched on a 5 cm grid out to 2 m. */
export function nearestWalkable(plan: CarPlan, x: number, z: number): { x: number; z: number } {
  let best = { x, z }
  let bestD = Infinity
  const step = 0.05
  for (let i = -40; i <= 40; i++) {
    for (let j = -40; j <= 40; j++) {
      const d = Math.hypot(i, j) * step
      if (d >= bestD) continue
      if (insideWalk(plan, x + i * step, z + j * step)) {
        bestD = d
        best = { x: x + i * step, z: z + j * step }
      }
    }
  }
  return best
}

/** True when a point in the car's frame is inside its body, gangway halves included. */
export function insideCar(plan: CarPlan, local: Vector3, margin = 0.06): boolean {
  return (
    Math.abs(local.x) < plan.wall + margin &&
    local.y > plan.floor(local.z) - 0.1 &&
    local.y < Math.max(plan.ceiling, 3.2) + 0.1 &&
    Math.abs(local.z) < plan.half + CAR_GAP / 2 + margin
  )
}

export const WALK_SPEED = 1.3
/** Metres the eye keeps from an end wall whose gangway is shut. */
const SHUT_END_CLEAR = 0.3
/** Step bob: metres up and down, metres across, and metres walked per step. */
const BOB_UP = 0.022
const BOB_ACROSS = 0.012
const STRIDE = 0.72
/** Seconds for the eye to follow a step in the floor. */
const STEP_TAU = 0.12
/** How far sideways, metres, and in how many steps, the walker looks for the way on. */
const GUIDE_STEP = 0.02
const GUIDE_STEPS = 30

/**
 * A standing passenger walking inside one car, clamped to the car's walkable
 * area. An end whose gangway is shut stops the walk at its end wall.
 */
export class Walk {
  x = 0
  z = 0
  /** Eye height over the body frame, easing after the floor. */
  y = 0
  /** Metres walked, for the step bob. */
  walked = 0

  place(plan: CarPlan, x: number, z: number): void {
    this.x = x
    this.z = z
    this.y = plan.floor(z) + STANDING_EYE
  }

  /** True when the point may be stood on. `open` is whether the -z and the +z gangway can be walked. */
  allowed(plan: CarPlan, x: number, z: number, open: readonly [boolean, boolean]): boolean {
    if (!insideWalk(plan, x, z)) return false
    const [rear, front] = plan.ends
    // Closer, the near plane of the drawn interior cuts the shut end wall open; a step away from it is always allowed.
    if (z < rear.wall + SHUT_END_CLEAR && z < this.z && !open[0]) return false
    if (z > front.wall - SHUT_END_CLEAR && z > this.z && !open[1]) return false
    return true
  }

  /** Moves by (dx, dz), sliding along whatever blocks one of the two. Returns the metres moved. */
  move(plan: CarPlan, dx: number, dz: number, open: readonly [boolean, boolean], dt: number): number {
    const x0 = this.x
    const z0 = this.z
    if (this.allowed(plan, this.x + dx, this.z + dz, open)) {
      this.x += dx
      this.z += dz
    } else {
      if (this.allowed(plan, this.x + dx, this.z, open)) this.x += dx
      if (this.allowed(plan, this.x, this.z + dz, open)) this.z += dz
      else if (Math.abs(dz) > Math.abs(dx)) {
        // Walking along the car into a seat back or a door frame, the walker
        // slips sideways toward the gap, as a person lines up with an aisle.
        for (let k = 1; k <= GUIDE_STEPS; k++) {
          const off = k * GUIDE_STEP
          const side = this.allowed(plan, this.x + off, this.z + dz, open) ? 1 : this.allowed(plan, this.x - off, this.z + dz, open) ? -1 : 0
          if (side === 0) continue
          const slide = Math.min(off, Math.abs(dz)) * side
          if (this.allowed(plan, this.x + slide, this.z, open)) this.x += slide
          break
        }
      }
    }
    const moved = Math.hypot(this.x - x0, this.z - z0)
    this.walked += moved
    const want = plan.floor(this.z) + STANDING_EYE
    this.y += (want - this.y) * (1 - Math.exp(-dt / STEP_TAU))
    return moved
  }

  /** The eye in the car's frame, with the step bob. */
  eye(out: Vector3, moving: number): Vector3 {
    const phase = (this.walked / STRIDE) * Math.PI
    return out.set(this.x + Math.sin(phase) * BOB_ACROSS * moving, this.y + Math.abs(Math.cos(phase)) * BOB_UP * moving - BOB_UP * 0.5 * moving, this.z)
  }
}

/** Metres into the next car a crossing lands, so a step back does not cross again at once. */
const CROSS_IN = 0.05

/**
 * A passenger walking through a train: one car at a time, crossing into the
 * next car where the gangway between them is open. Works in the ridden car's
 * body frame; `pose` supplies the cars' frames each frame.
 */
export class TrainWalker {
  car = 0
  train = 0
  readonly walk = new Walk()
  plan: CarPlan = carPlan('allegra-end')
  private readonly a = new Matrix4()
  private readonly b = new Matrix4()
  private readonly p = new Vector3()
  private readonly d = new Vector3()
  private readonly open: [boolean, boolean] = [false, false]

  constructor(private readonly pose: TrainPose) {}

  variantOf(train: number, car: number): Variant {
    return variantOf(this.pose.trains.cars[train]!, car, CAR_MODELS)
  }

  begin(train: number, car: number, x: number, z: number): void {
    this.train = train
    this.car = car
    this.plan = carPlan(this.variantOf(train, car))
    this.walk.place(this.plan, x, z)
  }

  /** The car past body end `sign` (-1 or +1 along z) of car `car`, or -1 when there is none. */
  neighbour(train: number, car: number, sign: number): number {
    const cars = this.pose.trains.cars[train]!
    const other = sign === rearEnd(cars[car]!) ? car + 1 : car - 1
    return other >= 0 && other < cars.length ? other : -1
  }

  /** Whether the gangway past body end `sign` of car `car` can be walked. */
  gangway(train: number, car: number, sign: number): boolean {
    const other = this.neighbour(train, car, sign)
    if (other < 0) return false
    return gangwayOpen(this.pose.trains.cars[train]!, Math.min(car, other), CAR_MODELS)
  }

  /**
   * Walks by `forward` and `right` (each -1 to 1) at walking speed toward
   * `yaw` in the car's frame (0 looks along -z). Returns the metres moved.
   * `turn` receives the heading carried into a new car when it crosses one.
   */
  step(forward: number, right: number, yaw: number, dt: number, turn?: { yaw: number }): number {
    const length = Math.hypot(forward, right)
    const scale = length > 1 ? 1 / length : 1
    const f = forward * scale * WALK_SPEED * dt
    const r = right * scale * WALK_SPEED * dt
    const s = Math.sin(yaw)
    const c = Math.cos(yaw)
    const dx = -s * f + c * r
    const dz = -c * f - s * r
    this.open[0] = this.gangway(this.train, this.car, -1)
    this.open[1] = this.gangway(this.train, this.car, 1)
    const moved = this.walk.move(this.plan, dx, dz, this.open, dt)
    const limit = this.plan.half + CAR_GAP / 2 - 1e-3
    if (Math.abs(this.walk.z) >= limit) this.cross(Math.sign(this.walk.z), yaw, turn)
    return moved
  }

  private cross(sign: number, yaw: number, turn?: { yaw: number }): void {
    const next = this.neighbour(this.train, this.car, sign)
    if (next < 0 || !this.gangway(this.train, this.car, sign)) return
    this.pose.carMatrix(this.train, this.car, this.a)
    this.pose.carMatrix(this.train, next, this.b)
    const toNext = this.b.invert().multiply(this.a)
    const w = this.walk
    this.p.set(w.x, 0, w.z).applyMatrix4(toNext)
    this.d.set(-Math.sin(yaw), 0, -Math.cos(yaw)).transformDirection(toNext)
    const plan = carPlan(this.variantOf(this.train, next))
    // Land a little inside the next car's gangway, in the middle of its passage.
    // On a curve the two ends do not quite meet; land inside the next car's passage all the same.
    const limit = plan.half + CAR_GAP / 2 - CROSS_IN
    let z = Math.sign(this.p.z) * Math.min(Math.abs(this.p.z) - CROSS_IN, limit)
    let x = Math.max(-GANGWAY_HALF + 0.14, Math.min(GANGWAY_HALF - 0.14, this.p.x))
    if (!insideWalk(plan, x, z)) ({ x, z } = nearestWalkable(plan, x, z))
    w.y = w.y - this.plan.floor(w.z) + plan.floor(z)
    this.car = next
    this.plan = plan
    w.x = x
    w.z = z
    if (turn) turn.yaw = Math.atan2(-this.d.x, -this.d.z)
  }
}
