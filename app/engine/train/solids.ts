/**
 * Running train cars as upright solid boxes (`SOLID_WALL`) so vehicles collide
 * with trains as immovable steel masses without making the train recoil.
 * Zero per-frame allocations; pure math over `TrainFleet`, tested in Node.
 */
import { Vector3 } from 'three'
import { SOLID_WALL, type SolidLayer } from '../solid-boxes'
import { BODY_ABOVE_WHEEL, HALF_WIDTH, RAIL_TOP, ROOF_TOP } from './cars'
import type { TrainFleet } from './fleet'
import { MAX_CARS, UNIT_COUNT } from './layout'

/** Stable solid box ID base for train cars (distinct from buildings, roads, and foliage). */
export const TRAIN_SOLID_ID_BASE = 500000
/** Car height from rail head to roof top, metres. */
export const TRAIN_CAR_HEIGHT = BODY_ABOVE_WHEEL + ROOF_TOP

/**
 * Emits one `SOLID_WALL` box per car of every active train near (x, z).
 * Uses `SOLID_WALL` rather than `SOLID_VEHICLE` so colliding cars rebound off
 * the train without triggering traffic recoil on the train.
 */
export function trainSolids(fleet: TrainFleet): SolidLayer {
  const trainCentre = new Vector3()
  const front = new Vector3()
  const rear = new Vector3()

  return (x, z, reach, out) => {
    for (let t = 0; t < UNIT_COUNT; t++) {
      const pos = fleet.positions[t]!
      if (!pos.active) continue
      const trainReach = reach + fleet.table.units[t]!.length / 2 + HALF_WIDTH
      fleet.frame.point(pos.middle, pos.direction, trainCentre)
      if (Math.abs(trainCentre.x - x) > trainReach || Math.abs(trainCentre.z - z) > trainReach) continue

      const cars = fleet.cars[t]!
      for (let c = 0; c < cars.length; c++) {
        const car = cars[c]!
        const k = t * MAX_CARS + c
        const cx = fleet.carCentres[k * 3]!
        const cz = fleet.carCentres[k * 3 + 2]!
        const halfLength = car.length / 2
        const carReach = reach + halfLength + HALF_WIDTH
        if (Math.abs(cx - x) > carReach || Math.abs(cz - z) > carReach) continue

        fleet.frame.point(fleet.bogieArcs[k * 2]!, pos.direction, front)
        fleet.frame.point(fleet.bogieArcs[k * 2 + 1]!, pos.direction, rear)
        const fx = front.x - rear.x
        const fz = front.z - rear.z
        const len = Math.hypot(fx, fz)
        const dx = len > 1e-6 ? fx / len : 0
        const dz = len > 1e-6 ? fz / len : 1

        // Span both bogies vertically so a car on a 7 % grade cannot slip under the uphill end.
        const bottomY = Math.min(front.y, rear.y) + RAIL_TOP
        const height = Math.max(front.y, rear.y) - Math.min(front.y, rear.y) + TRAIN_CAR_HEIGHT

        out.box(SOLID_WALL, TRAIN_SOLID_ID_BASE + k, cx, bottomY, cz, dx, dz, halfLength, HALF_WIDTH, height)
      }
    }
  }
}
