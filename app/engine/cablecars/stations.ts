/**
 * Where a line's stations stand and where its ropes run, worked out from
 * the plan alone, so any station model or rope drawing follows the same
 * boxes: each hall on its OSM footprint, grown where both cabins need the
 * room; the ropes level through the halls to their anchors. Also clears the
 * generic house parts the drawn stations replace.
 */
import { FLAG_HEIGHT_TAGGED, FLAG_WING, KIND } from '../buildings/styles'
import { CABLE_LINES, ROPE_TO_CABIN_FLOOR, ropeY, type CableLineData, type LinePlan } from './layout'

/** `a` along the line from `ox, oz`, `b` to its right, `y` world height. */
export function lineFrame(plan: LinePlan, ox: number, oz: number) {
  return (a: number, y: number, b: number): number[] => [
    ox + plan.dirX * a + plan.rightX * b,
    y,
    oz + plan.dirZ * a + plan.rightZ * b,
  ]
}

export interface StationBox {
  x: number
  z: number
  /** Extent along the line and across it from the rope's end node, metres. */
  a0: number
  a1: number
  b0: number
  b1: number
  /** World heights: the plinth's foot, the platform floor and the roof. */
  base: number
  floor: number
  top: number
  /** +1 when the portal faces `dir` (valley station), -1 for the top station. */
  portal: 1 | -1
}

const HALL_MARGIN = 1.6
const PLINTH_SINK = 0.4
export const ROOF_OVER_ROPE = 2.6

/** Grown past the OSM footprint where needed so both cabins fit inside. */
export function stationBox(plan: LinePlan, end: 0 | 1, ground: (x: number, z: number) => number): StationBox {
  const s = plan.supports[end === 0 ? 0 : plan.supports.length - 1]!
  const footprint = plan.data.footprints[end]!
  let a0 = Infinity
  let a1 = -Infinity
  let b0 = Infinity
  let b1 = -Infinity
  for (let k = 0; k < footprint.length; k += 2) {
    const dx = footprint[k]! - s.x
    const dz = footprint[k + 1]! - s.z
    const a = dx * plan.dirX + dz * plan.dirZ
    const b = dx * plan.rightX + dz * plan.rightZ
    a0 = Math.min(a0, a)
    a1 = Math.max(a1, a)
    b0 = Math.min(b0, b)
    b1 = Math.max(b1, b)
  }
  const spec = plan.spec
  const halfCabin = spec.cabin.length / 2 + HALL_MARGIN
  const halfWide = spec.trackGap / 2 + spec.cabin.width / 2 + HALL_MARGIN
  a0 = Math.min(a0, -halfCabin - 2)
  a1 = Math.max(a1, halfCabin + 2)
  b0 = Math.min(b0, -halfWide)
  b1 = Math.max(b1, halfWide)
  const frame = lineFrame(plan, s.x, s.z)
  let low = Infinity
  const na = Math.ceil((a1 - a0) / 2)
  const nb = Math.ceil((b1 - b0) / 2)
  for (let i = 0; i <= na; i++) {
    for (let j = 0; j <= nb; j++) {
      const p = frame(a0 + ((a1 - a0) * i) / na, 0, b0 + ((b1 - b0) * j) / nb)
      low = Math.min(low, ground(p[0]!, p[2]!))
    }
  }
  const floor = s.rope - ROPE_TO_CABIN_FLOOR
  return {
    x: s.x, z: s.z, a0, a1, b0, b1,
    base: Math.min(low, floor) - PLINTH_SINK,
    floor,
    top: s.rope + ROOF_OVER_ROPE,
    portal: end === 0 ? 1 : -1,
  }
}

/** Both station boxes of every plan, valley then top, in plan order. */
export function stationBoxes(plans: readonly LinePlan[], ground: (x: number, z: number) => number): StationBox[] {
  return plans.flatMap((plan) => [stationBox(plan, 0, ground), stationBox(plan, 1, ground)])
}

const ROPE_STEP = 8
/** The haul rope runs this far under each track rope, metres. */
const HAUL_BELOW = 0.9

/** Every straight piece of a line's track and haul ropes, world metres. Inside the halls the ropes run level to the anchors. */
export function ropeSegments(plan: LinePlan, stations: readonly [StationBox, StationBox], segment: (a: number[], b: number[]) => void): void {
  const p0 = plan.supports[0]!
  const [bottom, top] = stations
  const backBottom = bottom.a0 + 1.1
  const backTop = plan.length + top.a1 - 1.1
  for (const side of [-1, 1]) {
    const b = (side * plan.spec.trackGap) / 2
    const point = (u: number, drop: number) => {
      const y = ropeY(plan, Math.min(Math.max(u, 0), plan.length)) - drop
      return [p0.x + plan.dirX * u + plan.rightX * b, y, p0.z + plan.dirZ * u + plan.rightZ * b]
    }
    for (const drop of [0, HAUL_BELOW]) {
      segment(point(backBottom, drop), point(0, drop))
      segment(point(plan.length, drop), point(backTop, drop))
      const count = Math.ceil(plan.length / ROPE_STEP)
      // Supports land on a sample, so the rope bends exactly over each saddle.
      const stops = new Set<number>()
      for (let k = 0; k <= count; k++) stops.add(Math.min(plan.length, k * ROPE_STEP))
      for (const s of plan.supports) stops.add(s.u)
      const us = [...stops].sort((x, y) => x - y)
      for (let k = 1; k < us.length; k++) segment(point(us[k - 1]!, drop), point(us[k]!, drop))
    }
  }
}

function inside(ring: readonly number[], x: number, z: number): boolean {
  let hit = false
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i]!
    const zi = ring[i + 1]!
    const xj = ring[j]!
    const zj = ring[j + 1]!
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit
  }
  return hit
}

const SPECK = 0.05

/**
 * Shrinks the building parts on a station's OSM footprint to specks, so the
 * drawn station replaces them, changing the arrays in place. Call before the
 * buildings are laid out. Returns how many parts were cleared.
 */
export function clearStationParts(
  centres: Float32Array,
  size: Float32Array,
  height: Float32Array,
  flags: Uint8Array,
  lines: readonly CableLineData[] = CABLE_LINES,
): number {
  let cleared = 0
  for (let i = 0; i < centres.length / 2; i++) {
    const x = centres[i * 2]!
    const z = centres[i * 2 + 1]!
    if (!lines.some((line) => line.footprints.some((ring) => inside(ring, x, z)))) continue
    size[i * 2] = SPECK
    size[i * 2 + 1] = SPECK
    height[i] = SPECK
    // A shed has no chimney, and a wing no balcony.
    flags[i] = KIND.shed | FLAG_HEIGHT_TAGGED | FLAG_WING
    cleared++
  }
  return cleared
}
