/**
 * A ride in a cable car cabin, worked out in the cabin's hanging body frame
 * (`CableFleet.cabinMatrix`), so the view swings with the body over each
 * pylon saddle and as it speeds up and slows down: boarding through the
 * window, standing at the end window, walking about the cabin, sitting on
 * the bench or a tip-up seat, and getting off beside the door.
 */
import { Euler, Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { cabinLayout, insideCabinWalk, type CabinLayout } from '../../cablecars/cabin-layout'
import type { CableFleet } from '../../cablecars/fleet'
import { ROPE_TO_CABIN_FLOOR, type CabinState } from '../../cablecars/layout'
import type { Glide } from './chase'
import type { GroundAt } from './cinematic'
import { EXIT_OUT, EXIT_UP, liftClear, pickExit } from './exit'

export type RideChoice = 'train' | 'cable' | null

/** The nearer of the two within `range`, the train on a tie, or null when neither is. */
export function pickRide(trainDistance: number, cabinDistance: number, range: number): RideChoice {
  if (Math.min(trainDistance, cabinDistance) > range) return null
  return cabinDistance < trainDistance ? 'cable' : 'train'
}

/** Standing eye over the cabin floor, metres. */
export const CABIN_EYE = 1.65
/** From the end window back to the eye, and across from the middle, away from the door, metres. */
const EYE_BACK = 0.95
const EYE_ACROSS = 0.5
const TILT = -8 * (Math.PI / 180)
/** Seconds of the ease to the window before the cut in, and of the ease out after the cut out. */
export const CABIN_IN = 2.2
export const CABIN_OUT = 2.4
/** Far enough out that the world camera's 2 m near plane does not slice the cabin. */
const APPROACH = 5
const IN_CLEAR = 2
/** Seconds a passenger takes to walk to the other end when the cabin turns back in a station. */
const WALK_TAU = 1.2
/** Step bob: metres up and down, and metres walked per step. */
const BOB_UP = 0.02
const STRIDE = 0.7

export type CabinPhase = 'in' | 'seated' | 'out'
/** At the end window as boarded, walking about the cabin, or sitting down. */
export type CabinStance = 'window' | 'walk' | 'seat'

/** Metres a second a passenger walks, and the stick or key deflection that gets one up. */
const CABIN_WALK_SPEED = 1.1
export const CABIN_STAND_UP = 0.25
/** A seated passenger's eye over the seat's top, and back from its middle toward the wall. */
const SEATED_OVER = 0.72
const SEATED_BACK = 0.08
/** How far sideways, metres, and in how many steps, the walker looks for the way on. */
const GUIDE_STEP = 0.02
const GUIDE_STEPS = 20

function smooth(t: number): number {
  const u = t < 0 ? 0 : t > 1 ? 1 : t
  return u * u * (3 - 2 * u)
}

export class CabinRide {
  index = -1
  phase: CabinPhase = 'seated'
  /** 1 facing the top station, -1 facing the valley, eased between at the ends of the line. */
  facing = 1
  stance: CabinStance = 'window'
  /** Where the walker stands, in the body frame: x along the line, z across it. */
  readonly spot = { x: 0, z: 0 }
  /** The seat taken, an index into the layout's seats. */
  seat = -1
  /** Metres walked, for the step bob, and 0 standing still to 1 walking. */
  walked = 0
  moving = 0
  /** The view's base heading while walking or seated, radians about the body's up. */
  private heading = 0
  distance = Infinity
  readonly matrix = new Matrix4()
  private time = 0
  private readonly motion: CabinState = { arc: 0, speed: 0, accel: 0 }
  private readonly nearest = { index: -1, distance: Infinity }
  private readonly start = new Vector3()
  private readonly startQuaternion = new Quaternion()
  private readonly eye = new Vector3()
  private readonly point = new Vector3()
  private readonly end = new Vector3()
  private readonly look = new Matrix4()
  private readonly lookQuaternion = new Quaternion()
  private readonly bodyQuaternion = new Quaternion()
  private readonly seatQuaternion = new Quaternion()
  private readonly euler = new Euler(0, 0, 0, 'YXZ')
  private readonly up = new Vector3(0, 1, 0)
  private readonly inverse = new Matrix4()
  private readonly local = new Vector3()
  private readonly exits = [new Vector3(), new Vector3()]
  private exitPick = 0

  /** `floor` is what the flyer keeps off: the terrain and the roofs. */
  constructor(
    readonly cars: CableFleet,
    private readonly glide: Glide,
    private readonly floor: GroundAt,
  ) {}

  /** The nearest cabin to `p`; its distance to the body middle is in `distance`. */
  nearestTo(p: Vector3): number {
    this.cars.nearestCabin(p, this.nearest)
    this.distance = this.nearest.distance
    return this.nearest.index
  }

  begin(index: number, from: Vector3, fromQuaternion: Quaternion, snap: boolean): void {
    this.index = index
    this.phase = snap ? 'seated' : 'in'
    this.time = 0
    this.start.copy(from)
    this.startQuaternion.copy(fromQuaternion)
    this.facing = this.wantFacing()
    this.stance = 'window'
    this.seat = -1
    this.moving = 0
  }

  get layout(): CabinLayout {
    return cabinLayout(this.size, this.side)
  }

  /** True while on one's feet inside, free to walk. */
  get standing(): boolean {
    return this.phase === 'seated' && this.stance !== 'seat'
  }

  /**
   * Walks by `forward` and `right` (each -1 to 1) toward the look `yaw`, as
   * on a train; a seated passenger gets up first. Returns the metres moved.
   */
  walk(forward: number, right: number, yaw: number, dt: number): number {
    if (this.phase !== 'seated') return 0
    const length = Math.hypot(forward, right)
    if (this.stance !== 'walk') {
      if (length < CABIN_STAND_UP) {
        this.moving += (0 - this.moving) * (1 - Math.exp(-dt / 0.18))
        return 0
      }
      this.standUp()
    }
    const layout = this.layout
    const scale = length > 1 ? 1 / length : 1
    const f = forward * scale * CABIN_WALK_SPEED * dt
    const r = right * scale * CABIN_WALK_SPEED * dt
    const turn = this.heading + yaw
    const s = Math.sin(turn)
    const c = Math.cos(turn)
    const dx = -s * f + c * r
    const dz = -c * f - s * r
    const x0 = this.spot.x
    const z0 = this.spot.z
    const ok = (x: number, z: number) => insideCabinWalk(layout, x, z)
    if (ok(x0 + dx, z0 + dz)) {
      this.spot.x += dx
      this.spot.z += dz
    } else {
      if (ok(this.spot.x + dx, this.spot.z)) this.spot.x += dx
      if (ok(this.spot.x, this.spot.z + dz)) this.spot.z += dz
      else if (Math.abs(dz) > Math.abs(dx) && this.spot.x === x0) {
        // Into a pole or a seat's corner, the walker slips sideways round it.
        for (let k = 1; k <= GUIDE_STEPS; k++) {
          const off = k * GUIDE_STEP
          const side = ok(this.spot.x + off, this.spot.z + dz) ? 1 : ok(this.spot.x - off, this.spot.z + dz) ? -1 : 0
          if (side === 0) continue
          if (ok(this.spot.x + side * Math.min(off, Math.abs(dz)), this.spot.z)) this.spot.x += side * Math.min(off, Math.abs(dz))
          break
        }
      }
    }
    const moved = Math.hypot(this.spot.x - x0, this.spot.z - z0)
    this.walked += moved
    this.moving += ((moved > 1e-5 ? 1 : 0) - this.moving) * (1 - Math.exp(-dt / 0.18))
    return moved
  }

  /** Sits in the seat nearest where the passenger stands, looking across the cabin. */
  sit(): void {
    if (!this.standing) return
    const seats = this.layout.seats
    this.eyeLocal(this.local)
    let best = 0
    let bestD = Infinity
    seats.forEach((seat, k) => {
      const d = Math.hypot(seat.x - this.local.x, seat.z - this.local.z)
      if (d < bestD) {
        bestD = d
        best = k
      }
    })
    this.seat = best
    this.stance = 'seat'
    this.heading = seats[best]!.facing > 0 ? Math.PI : 0
    this.moving = 0
  }

  /** Gets up from a seat onto the floor beside it. */
  stand(): void {
    if (this.phase === 'seated' && this.stance === 'seat') this.standUp()
  }

  /** From the window or a seat onto the nearest free floor, keeping the view's heading. */
  private standUp(): void {
    const layout = this.layout
    this.heading = this.baseHeading()
    this.eyeLocal(this.local)
    let x = this.local.x
    let z = this.local.z
    if (this.stance === 'seat') {
      const seat = layout.seats[this.seat]!
      z = seat.z + seat.facing * 0.45
    }
    if (!insideCabinWalk(layout, x, z)) {
      let bestD = Infinity
      for (let i = -40; i <= 40; i++) {
        for (let j = -40; j <= 40; j++) {
          const d = Math.hypot(i, j)
          if (d >= bestD || !insideCabinWalk(layout, x + i * 0.05, z + j * 0.05)) continue
          bestD = d
          this.spot.x = x + i * 0.05
          this.spot.z = z + j * 0.05
        }
      }
      x = this.spot.x
      z = this.spot.z
    }
    this.spot.x = x
    this.spot.z = z
    this.stance = 'walk'
    this.seat = -1
  }

  /** The view's heading before the player's own look: at the window, toward the glass; walking, as left; seated, across. */
  private baseHeading(): number {
    if (this.stance !== 'window') return this.heading
    // A camera yaw of -pi/2 looks along body +x. Turning at a station, the
    // passenger faces the door on the way to the other end.
    return -Math.PI / 2 - this.side * Math.PI * ((1 - this.facing) / 2)
  }

  /** Gets off beside the door, or on the other side when the door side is walled in. */
  leave(): void {
    if (this.phase === 'out') return
    this.phase = 'out'
    this.time = 0
    const { width } = this.size
    const x = this.eyeLocal(this.local).x
    const y = -ROPE_TO_CABIN_FLOOR + CABIN_EYE + EXIT_UP
    this.exits[0]!.set(x, y, this.side * (width / 2 + EXIT_OUT))
    this.exits[1]!.set(x, y, -this.side * (width / 2 + EXIT_OUT))
    this.exitPick = pickExit(this.cars.cabinMatrix(this.index, this.matrix), this.exits, this.floor)
  }

  get speed(): number {
    return this.cars.cabinMotion(this.index, this.motion).speed
  }

  get side(): -1 | 1 {
    return this.cars.cabinSide(this.index)
  }

  get size(): { length: number; width: number; height: number } {
    return this.cars.cabinPlan(this.index).spec.cabin
  }

  /** The way the cabin runs, or at a station the way it will leave. */
  private wantFacing(): number {
    const m = this.cars.cabinMotion(this.index, this.motion)
    if (Math.abs(m.speed) > 1e-3) return Math.sign(m.speed)
    return m.arc <= 1 ? 1 : -1
  }

  /**
   * Places the camera for this frame. `yaw` and `pitch` are the player's look, radians.
   * Returns false once the ease out has ended.
   */
  update(dt: number, yaw: number, pitch: number, position: Vector3, quaternion: Quaternion): boolean {
    this.time += dt
    this.cars.cabinMatrix(this.index, this.matrix)
    // A passenger who has walked or sat down stays put when the cabin turns back.
    const want = this.stance === 'window' ? this.wantFacing() : this.facing
    this.facing += (want - this.facing) * (1 - Math.exp(-dt / WALK_TAU))
    if (Math.abs(want - this.facing) < 1e-4) this.facing = want
    this.view(yaw, pitch, this.eye, this.seatQuaternion)
    if (this.phase === 'seated') {
      position.copy(this.eye)
      quaternion.copy(this.seatQuaternion)
      return true
    }
    if (this.phase === 'in') {
      const u = this.time / CABIN_IN
      if (u >= 1) {
        // The cut: the camera was looking in through this window, so the next
        // frame from inside reads as a step through it.
        this.phase = 'seated'
        position.copy(this.eye)
        quaternion.copy(this.seatQuaternion)
        return true
      }
      this.outsideWindow(this.point)
      this.glide.point(this.start, this.point, smooth(u), position)
      this.glide.lift(position, IN_CLEAR)
      this.look.lookAt(position, this.eye, this.up)
      this.lookQuaternion.setFromRotationMatrix(this.look)
      quaternion.slerpQuaternions(this.startQuaternion, this.lookQuaternion, smooth(u * 1.6))
      return true
    }
    const u = this.time / CABIN_OUT
    const exit = this.exits[this.exitPick]!
    this.outsideWindow(this.point, Math.sign(exit.z))
    this.end.copy(exit).applyMatrix4(this.matrix)
    liftClear(this.floor, this.end)
    position.lerpVectors(this.point, this.end, smooth(u))
    this.glide.lift(position, IN_CLEAR)
    this.centre(this.end)
    this.look.lookAt(position, this.end, this.up)
    quaternion.setFromRotationMatrix(this.look)
    return u < 1
  }

  /** Body middle in world space. */
  centre(out: Vector3): Vector3 {
    return out.set(0, -ROPE_TO_CABIN_FLOOR + this.size.height / 2, 0).applyMatrix4(this.matrix)
  }

  /** The eye in the body frame. */
  eyeLocal(out: Vector3): Vector3 {
    if (this.stance === 'walk') {
      const phase = (this.walked / STRIDE) * Math.PI
      const bob = Math.abs(Math.cos(phase)) * BOB_UP * this.moving - BOB_UP * 0.5 * this.moving
      return out.set(this.spot.x, -ROPE_TO_CABIN_FLOOR + CABIN_EYE + bob, this.spot.z)
    }
    if (this.stance === 'seat') {
      const seat = this.layout.seats[this.seat]!
      return out.set(seat.x, -ROPE_TO_CABIN_FLOOR + seat.top + SEATED_OVER, seat.z - seat.facing * SEATED_BACK)
    }
    const { length } = this.size
    return out.set(this.facing * (length / 2 - EYE_BACK), -ROPE_TO_CABIN_FLOOR + CABIN_EYE, -this.side * EYE_ACROSS)
  }

  /** True when `p` is within the cabin's walls, floor and roof. */
  contains(p: Vector3): boolean {
    const { length, width, height } = this.size
    this.local.copy(p).applyMatrix4(this.inverse.copy(this.matrix).invert())
    const floor = -ROPE_TO_CABIN_FLOOR
    return Math.abs(this.local.x) < length / 2 && Math.abs(this.local.z) < width / 2 && this.local.y > floor - 0.1 && this.local.y < floor + height + 0.2
  }

  private view(yaw: number, pitch: number, outPosition: Vector3, outQuaternion: Quaternion): void {
    this.eyeLocal(outPosition).applyMatrix4(this.matrix)
    this.bodyQuaternion.setFromRotationMatrix(this.matrix)
    const base = this.baseHeading()
    this.euler.set(pitch + (this.stance === 'window' ? TILT : 0), base + yaw, 0, 'YXZ')
    outQuaternion.setFromEuler(this.euler).premultiply(this.bodyQuaternion)
  }

  private outsideWindow(out: Vector3, side: number = this.side): Vector3 {
    const { width } = this.size
    return out.set(this.eyeLocal(this.local).x, -ROPE_TO_CABIN_FLOOR + CABIN_EYE + 0.3, side * (width / 2 + APPROACH)).applyMatrix4(this.matrix)
  }
}
