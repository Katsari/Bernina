/**
 * The roads' solid parts as upright boxes a flyer grazes: each road bridge
 * segment's two parapets with the girder's face under them, the piers, a
 * road gallery's roof and valley pillars, and the moving vehicles. Built
 * from the same numbers the road meshes are drawn with. Pure, no three.js,
 * tested in Node.
 */
import { FixedBoxes, SOLID_VEHICLE, SOLID_WALL, type SolidLayer } from '../solid-boxes'
import { galleryRuns, type Placement } from './furniture'
import { ROAD_FLAG, type RoadPiece } from './network'
import { VEHICLES } from './traffic'

/** The drawn sizes of a road bridge and a road gallery, metres. */
export interface RoadShape {
  /** Curb beyond the asphalt's half-width, the parapet's width and its height over the deck. */
  curb: number
  parapetWidth: number
  parapet: number
  /** Depth of the girder under the deck's surface. */
  girder: number
  galleryHeight: number
  galleryRoof: number
  pillarSpacing: number
  pillar: number
}

/** A pier: where it stands and the ground at its foot. */
export interface Pier extends Placement {
  ground: number
}

/**
 * Boxes for the road bridges' parapets and piers and the road galleries'
 * roofs and valley pillars of `pieces`, drawn as `systems/roads/meshes.ts`
 * draws them.
 */
export function roadStructureSolids(
  pieces: readonly RoadPiece[],
  shape: RoadShape,
  piers: readonly Pier[],
  rails: readonly Placement[] = [],
  lamps: readonly { x: number; y: number; z: number }[] = [],
): FixedBoxes {
  const boxes = new FixedBoxes()
  for (const p of pieces) {
    for (let i = 0; i + 1 < p.n; i++) {
      if (!(p.flags[i]! & ROAD_FLAG.bridge) || !(p.flags[i + 1]! & ROAD_FLAG.bridge)) continue
      const j = i + 1
      const low = Math.min(p.y[i]!, p.y[j]!) - shape.girder
      const top = Math.max(p.y[i]!, p.y[j]!) + shape.parapet
      for (const side of [1, -1]) {
        const oi = side * (p.half[i]! + shape.curb + shape.parapetWidth / 2)
        const oj = side * (p.half[j]! + shape.curb + shape.parapetWidth / 2)
        slab(boxes, p, i, oi, j, oj, low, top - low, shape.parapetWidth / 2)
      }
    }
    for (const g of galleryRuns(p)) {
      const hs = g.hillLeft ? 1 : -1
      for (let i = 0; i + 1 < p.n; i++) {
        const s = p.along[i]!
        if (s < g.from - 1e-3 || s >= g.to) continue
        const j = i + 1
        const e0 = p.half[i]! + p.shoulder[i]!
        const e1 = p.half[j]! + p.shoulder[j]!
        // The roof slab from 0.9 m past the hill side's edge to 0.6 m past the valley side's.
        const mid0 = (hs * (e0 + 0.9) - hs * (e0 + 0.6)) / 2
        const mid1 = (hs * (e1 + 0.9) - hs * (e1 + 0.6)) / 2
        const half = (Math.max(e0, e1) * 2 + 1.5) / 2
        const roofLow = Math.min(p.y[i]!, p.y[j]!) + shape.galleryHeight
        const roofTop = Math.max(p.y[i]!, p.y[j]!) + shape.galleryHeight + shape.galleryRoof
        slab(boxes, p, i, mid0, j, mid1, roofLow, roofTop - roofLow, half)
        const first = Math.ceil((s - g.from) / shape.pillarSpacing) * shape.pillarSpacing + g.from
        for (let q = first; q < p.along[j]!; q += shape.pillarSpacing) {
          const t = (q - s) / (p.along[j]! - s || 1)
          const x0 = p.x[i]! + p.tz[i]! * -hs * (e0 + 0.3)
          const z0 = p.z[i]! - p.tx[i]! * -hs * (e0 + 0.3)
          const x1 = p.x[j]! + p.tz[j]! * -hs * (e1 + 0.3)
          const z1 = p.z[j]! - p.tx[j]! * -hs * (e1 + 0.3)
          const y = p.y[i]! + (p.y[j]! - p.y[i]!) * t
          boxes.add(SOLID_WALL, x0 + (x1 - x0) * t, y - 0.2, z0 + (z1 - z0) * t, p.tx[i]!, p.tz[i]!, shape.pillar / 2, shape.pillar / 2, shape.galleryHeight + 0.2)
        }
      }
    }
  }
  for (const pl of piers) {
    const top = pl.y - shape.girder
    const bottom = pl.ground - 1
    if (top - bottom < 0.5) continue
    boxes.add(SOLID_WALL, pl.x, bottom, pl.z, Math.cos(pl.yaw), Math.sin(pl.yaw), 0.6, Math.min(nearestHalf(pieces, pl) * 1.2, 4.5) / 2, top - bottom)
  }
  // Roadside guardrails (4 m panels along steep alpine edges) and street lamps.
  for (const rl of rails) {
    boxes.add(SOLID_WALL, rl.x, rl.y - 0.1, rl.z, Math.sin(rl.yaw), Math.cos(rl.yaw), 2.0, 0.14, 0.95)
  }
  for (const lp of lamps) {
    boxes.add(SOLID_WALL, lp.x, lp.y - 0.1, lp.z, 0, 1, 0.18, 0.18, 6.0)
  }
  return boxes
}

/** A box between section `i` at offset `oi` across and section `j` at `oj`, from `y` up `height`, `halfWidth` either side. */
function slab(boxes: FixedBoxes, p: RoadPiece, i: number, oi: number, j: number, oj: number, y: number, height: number, halfWidth: number): void {
  const ax = p.x[i]! + p.tz[i]! * oi
  const az = p.z[i]! - p.tx[i]! * oi
  const bx = p.x[j]! + p.tz[j]! * oj
  const bz = p.z[j]! - p.tx[j]! * oj
  const length = Math.hypot(bx - ax, bz - az)
  if (length < 1e-3 || height <= 0) return
  boxes.add(SOLID_WALL, (ax + bx) / 2, y, (az + bz) / 2, (bx - ax) / length, (bz - az) / length, length / 2, halfWidth, height)
}

/** The asphalt's half-width at the section of any piece nearest (x, z). */
function nearestHalf(pieces: readonly RoadPiece[], at: { x: number; z: number }): number {
  let best = Infinity
  let half = 3
  for (const p of pieces) {
    const [x0, z0, x1, z1] = p.box
    if (at.x < x0 - 10 || at.x > x1 + 10 || at.z < z0 - 10 || at.z > z1 + 10) continue
    for (let i = 0; i < p.n; i++) {
      const d = (p.x[i]! - at.x) ** 2 + (p.z[i]! - at.z) ** 2
      if (d < best) {
        best = d
        half = p.half[i]!
      }
    }
  }
  return half
}

/** Floats per vehicle in `VehiclePoses.pose`: x, y, z of the middle between the axles on the road, and the unit heading x and z. */
export const VEHICLE_POSE = 5

/** Where each vehicle is this frame, written by whoever moves them. */
export interface VehiclePoses {
  /** `VEHICLE_POSE` floats per vehicle. */
  pose: Float32Array
  /** 1 where the vehicle is on the road and seen this frame; 0 where it is hidden (in a tunnel, or not on the road). */
  shown: Uint8Array
  /** Index into `VEHICLES` per vehicle. */
  type: Uint8Array
}

/** Each shown vehicle near the asker as a box the size of its body, from the road up. */
export function vehicleSolids(vehicles: VehiclePoses): SolidLayer {
  return (x, z, reach, out) => {
    const { pose, shown, type } = vehicles
    for (let i = 0; i < shown.length; i++) {
      if (!shown[i]) continue
      const o = i * VEHICLE_POSE
      const v = VEHICLES[type[i]!]!
      const r = reach + v.length / 2
      if (Math.abs(pose[o]! - x) > r || Math.abs(pose[o + 2]! - z) > r) continue
      out.box(SOLID_VEHICLE, i, pose[o]!, pose[o + 1]!, pose[o + 2]!, pose[o + 3]!, pose[o + 4]!, v.length / 2, v.width / 2, v.height)
    }
  }
}
