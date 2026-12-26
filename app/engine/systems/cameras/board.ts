// Worked out in the ridden car's body frame, so the end rides with the coach. The height
// is a cubic whose middle control points share one height, chosen to keep
// `ROOF_CLEARANCE` over any roof, so a start across the train climbs over the cars.
import { Matrix4, Vector3 } from 'three'
import { ROOF_TOP as SKIN_TOP } from '../../train/cars'
import { MAX_CARS } from '../../train/layout'
import type { TrainPose } from '../../train/pose'

export const ROOF_TOP = SKIN_TOP + 0.3
export const ROOF_CLEARANCE = 3
/** The 2.65 m body and a margin: between samples the car can be tilted on a grade. */
const ROOF_HALF_WIDTH = 2.2
const ROOF_END_MARGIN = 1.5
const SAMPLES = 64
/** There the middle control points barely pull, and a start over a roof would ask for a huge arc. */
const END_SKIP = 0.04

export class Boarding {
  private readonly start = new Vector3()
  private readonly ride = new Matrix4()
  private readonly rideInverse = new Matrix4()
  private readonly toCar = Array.from({ length: MAX_CARS }, () => new Matrix4())
  private readonly localStart = new Vector3()
  private readonly localEnd = new Vector3()
  private readonly probe = new Vector3()

  constructor(private readonly pose: TrainPose) {}

  begin(start: Vector3): void {
    this.start.copy(start)
  }

  /** `end` moves with the car. Call after `Trains.update`, every frame, so the path follows the train. */
  point(train: number, car: number, end: Vector3, t: number, out: Vector3): Vector3 {
    const height = this.arcHeight(train, car, end)
    return this.at(t, height, out).applyMatrix4(this.ride)
  }

  /** Sets `ride`, `localStart` and `localEnd`. */
  private arcHeight(train: number, car: number, end: Vector3): number {
    this.pose.carMatrix(train, car, this.ride)
    this.rideInverse.copy(this.ride).invert()
    this.localStart.copy(this.start).applyMatrix4(this.rideInverse)
    this.localEnd.copy(end).applyMatrix4(this.rideInverse)
    const cars = this.pose.trains.cars[train]!
    for (let k = 0; k < cars.length; k++) {
      const m = this.toCar[k]!
      this.pose.carMatrix(train, k, m)
      m.invert().multiply(this.ride)
    }
    let height = (this.localStart.y + this.localEnd.y) / 2
    const floor = ROOF_TOP + ROOF_CLEARANCE
    for (let i = 1; i < SAMPLES; i++) {
      const t = i / SAMPLES
      if (t < END_SKIP || t > 1 - END_SKIP) continue
      const pull = 3 * t * (1 - t)
      for (let k = 0; k < cars.length; k++) {
        const m = this.toCar[k]!
        const q = this.at(t, height, this.probe).applyMatrix4(m)
        if (Math.abs(q.x) > ROOF_HALF_WIDTH || Math.abs(q.z) > cars[k]!.length / 2 + ROOF_END_MARGIN) continue
        // Raising the control height by one metre lifts this sample by
        // `pull` along the ridden car's up, which is `e[5]` of that up in car k.
        const lift = pull * m.elements[5]!
        if (q.y < floor && lift > 1e-3) height += (floor - q.y) / lift
      }
    }
    return height
  }

  private at(t: number, height: number, out: Vector3): Vector3 {
    const s = this.localStart
    const e = this.localEnd
    const across = t * t * (3 - 2 * t)
    const a = (1 - t) * (1 - t) * (1 - t)
    const b = 3 * t * (1 - t)
    const c = t * t * t
    return out.set(s.x + (e.x - s.x) * across, a * s.y + b * height + c * e.y, s.z + (e.z - s.z) * across)
  }
}
