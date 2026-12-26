/**
 * Train mesh interface so geometry sets can swap without touching the train
 * system.
 *
 * Frames, in metres: a car body has +z toward its cab end, +y up, x to the
 * right, and its origin on the centre line at the underframe, `BODY_ABOVE_WHEEL`
 * over the rail heads. A bogie's origin is on the track's centre line at the
 * rail heads, +z along the track. A wheelset's origin is on its axle.
 *
 * Every geometry carries `position`, `normal`, `color` (linear), and for the
 * train material `aKind` and `aFinish` (`train/builder.ts`) and `aDecal`, the
 * lettering's place in the atlas. The interiors carry `aSurface`
 * (`train/interiors/surfaces.ts`).
 */
import type { BufferGeometry } from 'three'
import type { BuiltCar } from './interiors/build'
import type { CarModel } from './layout'
import type { SeatKind, Variant } from './interiors/plans'

export interface TrainModelSet {
  /** A car seen within `NEAR_DISTANCE`: every part, the panes marked by their `aKind`. */
  near: Readonly<Record<CarModel, BufferGeometry>>
  /** A car further out: the body alone, its glass reflective only. */
  far: Readonly<Record<CarModel, BufferGeometry>>
  /** A bogie's frame, springs, dampers, axle boxes and brakes, without its wheelsets, within `TrainLevel.detailDistance`. */
  bogieDetail: BufferGeometry
  /** The same bogie in fewer triangles, further out. */
  bogie: BufferGeometry
  /** One axle with its two wheels and brake disc, turned about x as it rolls, within `TrainLevel.detailDistance`. */
  wheelsetDetail: BufferGeometry
  wheelset: BufferGeometry
  /** Where each wheelset sits in the bogie's frame: its axle's z, metres. */
  axles: readonly number[]
  /** Height of the axles over the rail heads: the wheel radius, metres. */
  wheelRadius: number
  pantograph: BufferGeometry
  /** The bellows between two cars along z, scaled along z by the gap in metres. */
  gangway: BufferGeometry
  /** A car's interior as seen through its windows from outside, cut down. */
  outside: Readonly<Record<Variant, BufferGeometry>>
  dispose(): void
}

/** Builds the set once, when the trains start. */
export type TrainModelFactory = () => TrainModelSet

/**
 * The ridden car's full interior, in the car body's frame: walls, floor,
 * racks and glass, the seats as instances, and the sliding doors.
 */
export interface InteriorModelSet {
  /** Built the first time a variant is asked for, then kept. */
  car(variant: Variant): BuiltCar
  /** One seat; `handle` puts its grab handle on the aisle side (-1 or 1) or leaves it off (0). */
  seat(kind: SeatKind, handle: -1 | 0 | 1): BufferGeometry
  dispose(): void
}

export type InteriorModelFactory = () => InteriorModelSet
