/**
 * The train models built in code: car bodies (`cars.ts`), running and roof
 * gear (`running-gear.ts`), and the cut-down and full interiors.
 */
import type { BufferGeometry } from 'three'
import { buildCarGeometries } from './cars'
import { AXLE, bogie, gangway, pantograph, WHEEL_RADIUS, wheelset } from './running-gear'
import { buildCar, type BuiltCar } from './interiors/build'
import { buildOutsideCar } from './interiors/outside'
import { carPlan, VARIANTS, type SeatKind, type Variant } from './interiors/plans'
import { buildSeat } from './interiors/seats'
import { CAR_MODELS, type CarModel } from './layout'
import type { InteriorModelFactory, InteriorModelSet, TrainModelFactory, TrainModelSet } from './models'

function byModel(list: readonly BufferGeometry[]): Record<CarModel, BufferGeometry> {
  return Object.fromEntries(CAR_MODELS.map((model, m) => [model, list[m]!])) as Record<CarModel, BufferGeometry>
}

export const standInTrainModels: TrainModelFactory = (): TrainModelSet => {
  const cars = buildCarGeometries()
  const outside = Object.fromEntries(VARIANTS.map((variant) => [variant, buildOutsideCar(variant)])) as Record<Variant, BufferGeometry>
  const set = {
    bogieDetail: bogie(true).build(),
    bogie: bogie(false).build(),
    wheelsetDetail: wheelset(true).build(),
    wheelset: wheelset(false).build(),
    pantograph: pantograph(true).build(),
    gangway: gangway(true).build(),
  }
  const all = [...cars.near, ...cars.far, ...Object.values(set), ...Object.values(outside)]
  return {
    near: byModel(cars.near),
    far: byModel(cars.far),
    ...set,
    axles: [-AXLE, AXLE],
    wheelRadius: WHEEL_RADIUS,
    outside,
    dispose() {
      for (const geometry of all) geometry.dispose()
    },
  }
}

export const standInInteriorModels: InteriorModelFactory = (): InteriorModelSet => {
  const cars = new Map<Variant, BuiltCar>()
  const seats = new Map<string, BufferGeometry>()
  return {
    car(variant) {
      let car = cars.get(variant)
      if (!car) {
        car = buildCar(carPlan(variant))
        cars.set(variant, car)
      }
      return car
    },
    seat(kind: SeatKind, handle: -1 | 0 | 1) {
      const key = `${kind}:${handle}`
      let seat = seats.get(key)
      if (!seat) {
        seat = buildSeat(kind, handle)
        seats.set(key, seat)
      }
      return seat
    },
    dispose() {
      for (const car of cars.values()) for (const g of [car.solid, car.glass, car.doorSolid, car.doorGlass]) g.dispose()
      for (const seat of seats.values()) seat.dispose()
      cars.clear()
      seats.clear()
    },
  }
}
