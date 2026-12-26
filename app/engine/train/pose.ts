// Read from the public fields `Trains` writes in `update()`, so call these after it.
import { Matrix4, Sphere, Vector3 } from 'three'
import { BODY_ABOVE_WHEEL, RAIL_TOP } from './cars'
import { MAX_CARS, type CarLayout, type TrackFrame } from './layout'
import type { Timetable, TrainPosition } from './timetable'

/** Its own shape so the Node tests can drive this file without the DOM `Trains` needs. */
export interface TrainsView {
  /** One per unit; a unit with `active` false is in the sidings and not drawn. */
  readonly positions: readonly TrainPosition[]
  readonly carCentres: Float32Array
  readonly cars: readonly (readonly CarLayout[])[]
  readonly frame: TrackFrame
  readonly table: Timetable
}

const UP = new Vector3(0, 1, 0)

/**
 * Half the diagonal of one car body, in metres, with room to spare: 17.5 m
 * long, 2.65 m wide and 3.3 m tall for the longest car, the standard coach.
 */
const CAR_RADIUS = 9.2
/** Car centres in `carCentres` are at the curve; the body's middle is this far up. */
const BODY_MIDDLE = 2.1

function lifted(centres: Float32Array, k: number, out: Vector3): Vector3 {
  return out.set(centres[k * 3]!, centres[k * 3 + 1]! + BODY_MIDDLE, centres[k * 3 + 2]!)
}

export class TrainPose {
  private readonly front = new Vector3()
  private readonly rear = new Vector3()
  private readonly axisX = new Vector3()
  private readonly axisY = new Vector3()
  private readonly axisZ = new Vector3()
  private readonly probe = new Vector3()
  private readonly centres = new Float32Array(MAX_CARS * 3)
  distance = Infinity

  constructor(readonly trains: TrainsView) {}

  /** The same construction `Trains.placeTrain` draws the body with, so anything in this frame moves with the car. */
  carMatrix(train: number, car: number, out: Matrix4): Matrix4 {
    const trains = this.trains
    const pos = trains.positions[train]!
    const d = pos.direction
    const f = pos.facing
    const layout = trains.cars[train]![car]!
    trains.frame.point(pos.middle + f * layout.front, d, this.front)
    trains.frame.point(pos.middle + f * layout.rear, d, this.rear)
    const z = this.axisZ.subVectors(this.front, this.rear).normalize()
    if (layout.reversed) z.negate()
    const x = this.axisX.crossVectors(UP, z).normalize()
    const y = this.axisY.crossVectors(z, x)
    out.makeBasis(x, y, z)
    const h = RAIL_TOP + BODY_ABOVE_WHEEL
    out.setPosition(
      (this.front.x + this.rear.x) / 2 + y.x * h,
      (this.front.y + this.rear.y) / 2 + y.y * h,
      (this.front.z + this.rear.z) / 2 + y.z * h,
    )
    return out
  }

  /** Radians per metre, positive toward the body's +x. Read from the track, so it holds while the clock is held. */
  curvature(train: number, car: number): number {
    const trains = this.trains
    const pos = trains.positions[train]!
    const d = pos.direction
    const f = pos.facing
    const layout = trains.cars[train]![car]!
    // `tangent` points the way the train runs; the body's +z points `f`.
    trains.frame.tangent(pos.middle + f * layout.front, d, this.front)
    trains.frame.tangent(pos.middle + f * layout.rear, d, this.rear)
    let turn = Math.atan2(this.front.x, this.front.z) - Math.atan2(this.rear.x, this.rear.z)
    if (turn > Math.PI) turn -= 2 * Math.PI
    else if (turn < -Math.PI) turn += 2 * Math.PI
    // Running backward both tangents flip, which leaves the turn between
    // them the same when measured toward +z. A turned car's body frame has
    // +x and +z both flipped, so seen from it the same bend turns the other way.
    const k = turn / Math.abs(layout.front - layout.rear)
    return layout.reversed ? -k : k
  }

  carCentre(train: number, car: number, out: Vector3): Vector3 {
    return lifted(this.trains.carCentres, train * MAX_CARS + car, out)
  }

  sphere(train: number, out: Sphere): Sphere {
    return this.sphereOf(this.trains.carCentres, train * MAX_CARS, this.trains.cars[train]!.length, out)
  }

  /** Rounded to float32 as `Trains` stores them, so at the train's real middle the two spheres match. */
  sphereAt(train: number, middle: number, out: Sphere): Sphere {
    const trains = this.trains
    const d = trains.positions[train]!.direction
    const f = trains.positions[train]!.facing
    const c = this.centres
    const cars = trains.cars[train]!
    for (let k = 0; k < cars.length; k++) {
      trains.frame.point(middle + f * cars[k]!.front, d, this.front)
      trains.frame.point(middle + f * cars[k]!.rear, d, this.rear)
      c[k * 3] = (this.front.x + this.rear.x) / 2
      c[k * 3 + 1] = (this.front.y + this.rear.y) / 2
      c[k * 3 + 2] = (this.front.z + this.rear.z) / 2
    }
    return this.sphereOf(c, 0, cars.length, out)
  }

  private sphereOf(centres: Float32Array, first: number, count: number, out: Sphere): Sphere {
    const last = first + count - 1
    out.center.addVectors(lifted(centres, first, this.front), lifted(centres, last, this.rear)).multiplyScalar(0.5)
    let radius = 0
    for (let k = first; k <= last; k++) {
      const d = lifted(centres, k, this.probe).distanceTo(out.center)
      if (d > radius) radius = d
    }
    out.radius = radius + CAR_RADIUS
    return out
  }

  nearest(point: Vector3): number {
    let best = 0
    let bestD = Infinity
    for (let t = 0; t < this.trains.positions.length; t++) {
      if (!this.trains.positions[t]!.active) continue
      for (let c = 0; c < this.trains.cars[t]!.length; c++) {
        const d = this.carCentre(t, c, this.probe).distanceTo(point)
        if (d < bestD) {
          bestD = d
          best = t
        }
      }
    }
    this.distance = bestD
    return best
  }

  /** The car of train `train` whose middle is nearest `point`: any car can be ridden. */
  nearestCar(train: number, point: Vector3): number {
    let best = 0
    let bestD = Infinity
    for (let c = 0; c < this.trains.cars[train]!.length; c++) {
      const d = this.carCentre(train, c, this.probe).distanceTo(point)
      if (d < bestD) {
        bestD = d
        best = c
      }
    }
    return best
  }

  middleCar(train: number): number {
    return this.trains.cars[train]!.length >> 1
  }

  carCount(train: number): number {
    return this.trains.cars[train]!.length
  }

  heading(train: number, out: Vector3): Vector3 {
    const pos = this.trains.positions[train]!
    return this.trains.frame.tangent(pos.middle, pos.direction, out)
  }

  behind(train: number, metres: number, out: Vector3): Vector3 {
    const trains = this.trains
    const pos = trains.positions[train]!
    const tail = pos.middle - pos.direction * (trains.table.units[train]!.length / 2 + metres)
    return trains.frame.point(tail, pos.direction, out)
  }
}
