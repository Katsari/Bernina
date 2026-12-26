/**
 * Cable car mesh interface so geometry sets can swap without touching the
 * cable car system or ride camera.
 *
 * Every geometry carries `position`, `normal` and `color` (linear). The
 * outside ones carry `aGlass` and `aCableFinish`, and a cabin `aCablePart`
 * (`cablecars/surfaces.ts`); the interiors carry `aSurface`
 * (`train/interiors/surfaces.ts`).
 *
 * A cabin's frame: origin on its track rope, +x toward the top station, +y
 * up, +z right of the line looking toward the top, metres. Its floor is
 * `ROPE_TO_CABIN_FLOOR` under the origin.
 */
import type { BufferGeometry } from 'three'
import type { CableSpec, LinePlan } from './layout'
import type { StationBox } from './stations'

export type CabinDetail = 'ride' | 'outside'

export interface CableModelSet {
  /** Every station hall and pylon of `plans` in world metres, the halls in `stations` (`stationBoxes`). */
  statics(plans: readonly LinePlan[], stations: readonly StationBox[], ground: (x: number, z: number) => number): BufferGeometry
  /** A cabin with its hanger and carriage, its door on `side` (-1 left, 1 right). Built once per line and side, then kept. */
  cabin(spec: CableSpec, side: -1 | 1): BufferGeometry
  /** The cabin's interior in the cabin's frame: `ride` in full for the ride camera, `outside` lighter, seen through the glass. Kept. */
  interior(spec: CableSpec, side: -1 | 1, detail: CabinDetail): { solid: BufferGeometry; glass: BufferGeometry }
  dispose(): void
}

/** Builds the set once, when the cable cars start. */
export type CableModelFactory = () => CableModelSet
