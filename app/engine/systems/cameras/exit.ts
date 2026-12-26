// Where the eye lands on getting off a ride: a few metres out from the side of
// the car or cabin and a little over its windows, then lifted clear of the
// floor the flyer itself keeps off (terrain and roofs).
import { Matrix4, Vector3 } from 'three'
import { BODY_ABOVE_WHEEL, HALF_WIDTH, RAIL_TOP, ROOF_TOP } from '../../train/cars'
import type { GroundAt, TunnelWatch } from './cinematic'
import type { TrainPose } from '../../train/pose'

/** A window seat's eye in the car's frame, for an exit asked for without one: x across, y up, z along, metres. */
export const DEFAULT_EYE: readonly [number, number, number] = [0.94, 1.77, 0]

/** Out from the body side, and up from the seated eye, in metres. */
export const EXIT_OUT = 7
export const EXIT_UP = 2.5
/** Least height over the floor, a little over the flyer's own 3 m cushion so its first frame does not lift. */
export const EXIT_CLEAR = 3.5
/** Over the roof when both sides are walled in, clear of the pantographs and the contact wire. */
const EXIT_ROOF = 4.5
/** The flyer reads its floor this far round itself, metres. */
const FLOOR_RADIUS = 4
/** A side that needs less lift than this is taken before a later one. */
const GOOD_ENOUGH = 1.5
/** The ease out starts this far outside the window, metres; far enough that the world camera's 2 m near plane does not slice the coach. */
export const WINDOW_OUT = 5
/** Samples along the ease out, and how near a train it may pass, metres. */
const PATH_SAMPLES = 12
const PATH_MARGIN = 0.5
/** Past a tunnel mouth, along the track, metres. */
const PORTAL_OUT = 15

const UP = new Vector3(0, 1, 0)

function finite(v: Vector3): boolean {
  return Number.isFinite(v.x + v.y + v.z)
}

/** The highest floor within the flyer's reading radius of (x, z). */
export function floorNear(floor: GroundAt, x: number, z: number): number {
  let h = floor(x, z)
  h = Math.max(h, floor(x + FLOOR_RADIUS, z), floor(x - FLOOR_RADIUS, z), floor(x, z + FLOOR_RADIUS), floor(x, z - FLOOR_RADIUS))
  return h
}

/** Raises `p` to `EXIT_CLEAR` over the floor; returns the metres it rose. */
export function liftClear(floor: GroundAt, p: Vector3): number {
  const least = floorNear(floor, p.x, p.z) + EXIT_CLEAR
  if (p.y >= least) return 0
  const rise = least - p.y
  p.y = least
  return rise
}

/**
 * The first of `candidates` (body frame points under `matrix`) that needs at
 * most `GOOD_ENOUGH` lift, else the one that needs least. Returns its index.
 */
export function pickExit(matrix: Matrix4, candidates: readonly Vector3[], floor: GroundAt, probe = new Vector3()): number {
  let best = 0
  let bestRise = Infinity
  for (let i = 0; i < candidates.length; i++) {
    const rise = liftClear(floor, probe.copy(candidates[i]!).applyMatrix4(matrix))
    if (rise <= GOOD_ENOUGH) return i
    if (rise < bestRise) {
      bestRise = rise
      best = i
    }
  }
  return best
}

/** True when `p` is within `margin` metres of the body of any car of any running train. */
export function insideTrain(pose: TrainPose, p: Vector3, margin: number, matrix = new Matrix4(), local = new Vector3()): boolean {
  const trains = pose.trains
  for (let t = 0; t < trains.positions.length; t++) {
    if (!trains.positions[t]!.active) continue
    const cars = trains.cars[t]!
    for (let c = 0; c < cars.length; c++) {
      local.copy(p).applyMatrix4(pose.carMatrix(t, c, matrix).invert())
      if (Math.abs(local.x) < HALF_WIDTH + margin && local.y > -1 - margin && local.y < ROOF_TOP + margin && Math.abs(local.z) < cars[c]!.length / 2 + margin) return true
    }
  }
  return false
}

/**
 * Getting off a train. Out in the open the exit rides with the car; with the
 * car in a tunnel it is a fixed place just outside the nearer mouth.
 */
export class TrainExit {
  /** True when the car is in a tunnel and the exit is outside its mouth. */
  portal = false
  private train = 0
  private car = 0
  private pick = 0
  private readonly candidates = [new Vector3(), new Vector3(), new Vector3()]
  private readonly matrix = new Matrix4()
  private readonly fixed = new Vector3()
  private readonly aim = new Vector3()
  private readonly a = new Vector3()
  private readonly b = new Vector3()
  private readonly x = new Vector3()
  private readonly y = new Vector3()
  private readonly z = new Vector3()
  private readonly sill = new Vector3()
  private readonly end = new Vector3()
  private readonly probe = new Vector3()
  private readonly box = new Matrix4()
  /** The rider's eye in the car's frame when the exit began. */
  private readonly eye = new Vector3(...DEFAULT_EYE)

  constructor(
    private readonly pose: TrainPose,
    private readonly tunnels: TunnelWatch,
    private readonly floor: GroundAt,
  ) {}

  /** `side` is the window side, +1 or -1 along the car's x; that side is tried first. `eye` is where the rider is, in the car's frame. */
  begin(train: number, car: number, side: number, eye?: Vector3): void {
    this.train = train
    this.car = car
    if (eye) this.eye.copy(eye)
    else this.eye.set(...DEFAULT_EYE)
    const EYE = { x: Math.abs(this.eye.x), y: this.eye.y, z: this.eye.z }
    const [near, far, roof] = this.candidates as [Vector3, Vector3, Vector3]
    near.set(side * (HALF_WIDTH + EXIT_OUT), EYE.y + EXIT_UP, EYE.z)
    far.set(-side * (HALF_WIDTH + EXIT_OUT), EYE.y + EXIT_UP, EYE.z)
    roof.set(side * HALF_WIDTH, ROOF_TOP + EXIT_ROOF, EYE.z)
    const trains = this.pose.trains
    const pos = trains.positions[train]!
    const layout = trains.cars[train]![car]!
    const arc = pos.middle + (pos.facing * (layout.front + layout.rear)) / 2
    const mouth = this.tunnels.outside(arc, PORTAL_OUT)
    this.portal = Number.isFinite(mouth)
    if (this.portal) {
      this.trackMatrix(mouth, pos.direction, this.matrix)
      this.pick = pickExit(this.matrix, this.candidates, this.floor)
      this.fixed.copy(this.candidates[this.pick]!).applyMatrix4(this.matrix)
      liftClear(this.floor, this.fixed)
      this.aim.set(0, EYE.y, mouth > arc ? -PORTAL_OUT : PORTAL_OUT).applyMatrix4(this.matrix)
      this.portal = finite(this.fixed) && finite(this.aim)
    }
    if (!this.portal) {
      this.pick = this.clearOfTrains(this.pose.carMatrix(train, car, this.matrix))
    }
  }

  /** As `pickExit`, but skips a side whose ease out would pass through a train on the next track. The roof is the last resort. */
  private clearOfTrains(matrix: Matrix4): number {
    let best = this.candidates.length - 1
    let bestRise = Infinity
    for (let i = 0; i < this.candidates.length; i++) {
      const end = this.end.copy(this.candidates[i]!).applyMatrix4(matrix)
      const rise = liftClear(this.floor, end)
      this.windowPoint(Math.sign(this.candidates[i]!.x), matrix, this.sill)
      let blocked = false
      for (let k = 0; k <= PATH_SAMPLES && !blocked; k++) {
        blocked = insideTrain(this.pose, this.probe.lerpVectors(this.sill, end, k / PATH_SAMPLES), PATH_MARGIN, this.box, this.a)
      }
      if (blocked) continue
      if (rise <= GOOD_ENOUGH) return i
      if (rise < bestRise) {
        bestRise = rise
        best = i
      }
    }
    return best
  }

  /** Just outside the ridden window on `side`, where the ease out starts. */
  windowPoint(side: number, matrix: Matrix4, out: Vector3): Vector3 {
    return out.set((Math.abs(this.eye.x) + WINDOW_OUT) * side, this.eye.y + 0.3, this.eye.z).applyMatrix4(matrix)
  }

  /** Where the ease out starts this frame, world space. */
  start(out: Vector3): Vector3 {
    return this.windowPoint(this.side, this.pose.carMatrix(this.train, this.car, this.matrix), out)
  }

  /** The side of the car, +1 or -1 along its x, the eye gets off on. */
  get side(): number {
    return Math.sign(this.candidates[this.pick]!.x)
  }

  /** Where the eye ends up this frame, world space. */
  point(out: Vector3): Vector3 {
    if (this.portal) return out.copy(this.fixed)
    out.copy(this.candidates[this.pick]!).applyMatrix4(this.pose.carMatrix(this.train, this.car, this.matrix))
    liftClear(this.floor, out)
    return out
  }

  /** What the eye looks at from there: the car, or the tunnel mouth it went into. */
  target(out: Vector3): Vector3 {
    if (this.portal) return out.copy(this.aim)
    return this.pose.carCentre(this.train, this.car, out)
  }

  /** A car-like body frame standing on the track at `arc`, +z toward growing arc. */
  private trackMatrix(arc: number, direction: number, out: Matrix4): Matrix4 {
    const frame = this.pose.trains.frame
    frame.point(arc + 1, direction, this.a)
    frame.point(arc - 1, direction, this.b)
    const z = this.z.subVectors(this.a, this.b)
    if (z.x * z.x + z.z * z.z < 1e-6) frame.line.tangentAt(arc, z)
    z.y = 0
    z.normalize()
    const x = this.x.crossVectors(UP, z).normalize()
    const y = this.y.crossVectors(z, x)
    frame.point(arc, direction, this.a)
    out.makeBasis(x, y, z)
    return out.setPosition(this.a.addScaledVector(y, RAIL_TOP + BODY_ABOVE_WHEEL))
  }
}
