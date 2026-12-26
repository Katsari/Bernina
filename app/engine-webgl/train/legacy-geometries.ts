/**
 * The WebGPU engine's train models in the shape the reference engine reads:
 * one bogie with its wheels marked by `markWheel`, and the far bodies as the
 * outline hulls.
 */
import type { BufferGeometry } from 'three'
import { buildCarGeometries } from '../../engine/train/cars'
import { AXLE, bogie, gangway, pantograph, WHEEL_RADIUS, wheelset } from '../../engine/train/running-gear'

export interface LegacyCarGeometries {
  near: BufferGeometry[]
  far: BufferGeometry[]
  hulls: BufferGeometry[]
  bogie: BufferGeometry
  pantograph: BufferGeometry
  gangway: BufferGeometry
}

export function buildLegacyCarGeometries(): LegacyCarGeometries {
  const cars = buildCarGeometries()
  const frame = bogie(false)
  for (const az of [-AXLE, AXLE]) {
    const first = frame.count
    frame.append(wheelset(false), 0, WHEEL_RADIUS, az)
    frame.markWheel(first, WHEEL_RADIUS, az)
  }
  return { ...cars, hulls: cars.far.map((g) => g.clone()), bogie: frame.build(), pantograph: pantograph(false).build(), gangway: gangway(false).build() }
}
