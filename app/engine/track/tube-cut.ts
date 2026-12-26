/**
 * The terrain is a heightfield, so over a tunnel mouth it ramps from the cut
 * up to the cover through the first metres of the tube, and so it does where
 * an avalanche gallery runs on into rock. The terrain material discards what
 * lies inside the arch along runs of the tube nearest the camera: one in from
 * each mouth and one across each gallery's end inside the tunnel. This
 * module lays the runs out and makes the same test on the CPU.
 */
import { Vector3, type Vector4 } from 'three'
import type { TrackLine } from './line'
import { CROWN, TUBE, type TunnelPlan } from './tunnel-plan'

/** Centreline points per run, and the runs. */
export const TUBE_CUT_POINTS = 16
export const TUBE_CUT_RUNS = 4
/** Metres outside each mouth the cut starts, and between its points inward. */
const CUT_OUTSIDE = 2
const CUT_STEP = 4
/** Metres back into a gallery a run across its end into rock starts: the ramp up to the hill's cover spans a 20 m terrain quad. */
const GALLERY_BACK = 20
/** Metres. A little past the walls, which hide it, and above the tube's floor, so the ground under it stays. */
export const TUBE_CUT_HALF = TUBE.halfWidth + 0.15
export const TUBE_CUT_FLOOR = TUBE.floor + 0.05

/**
 * Writes the runs of `plan` into `points` (`TUBE_CUT_POINTS` per run, world
 * metres) and a sphere round each run into `spheres` (xyz centre, w radius).
 * A null plan clears every sphere to radius 0, which the material skips.
 */
export function layTubeCut(line: TrackLine, plan: TunnelPlan | null, points: readonly Vector3[], spheres: readonly Vector4[]): void {
  for (const sphere of spheres) sphere.set(0, 0, 0, 0)
  if (!plan) return
  const from = plan.start - CUT_OUTSIDE
  const to = plan.end + CUT_OUTSIDE
  const starts: { mouth: number; inward: 1 | -1 }[] = []
  for (const g of plan.galleries) {
    if (g.start > plan.start + 1) starts.push({ mouth: g.start + GALLERY_BACK, inward: -1 })
    if (g.end < plan.end - 1) starts.push({ mouth: g.end - GALLERY_BACK, inward: 1 })
  }
  starts.push({ mouth: from, inward: 1 }, { mouth: to, inward: -1 })
  const middle = new Vector3()
  for (let run = 0; run < Math.min(TUBE_CUT_RUNS, starts.length); run++) {
    const { mouth, inward } = starts[run]!
    for (let i = 0; i < TUBE_CUT_POINTS; i++) {
      const s = Math.min(Math.max(mouth + inward * i * CUT_STEP, from), to)
      line.pointAtChainage(s, points[run * TUBE_CUT_POINTS + i]!)
    }
    middle.addVectors(points[run * TUBE_CUT_POINTS]!, points[run * TUBE_CUT_POINTS + TUBE_CUT_POINTS - 1]!).multiplyScalar(0.5)
    spheres[run]!.set(middle.x, middle.y, middle.z, (TUBE_CUT_POINTS * CUT_STEP) / 2 + CROWN + 1)
  }
}

/** Whether the terrain material discards world point `p`, given the runs `layTubeCut` wrote. */
export function insideTubeCut(p: Vector3, points: readonly Vector3[], spheres: readonly Vector4[]): boolean {
  for (let run = 0; run < TUBE_CUT_RUNS; run++) {
    const sphere = spheres[run]!
    if (sphere.w <= 0 || (p.x - sphere.x) ** 2 + (p.y - sphere.y) ** 2 + (p.z - sphere.z) ** 2 > sphere.w ** 2) continue
    for (let i = 0; i < TUBE_CUT_POINTS - 1; i++) {
      const a = points[run * TUBE_CUT_POINTS + i]!
      const b = points[run * TUBE_CUT_POINTS + i + 1]!
      const abx = b.x - a.x
      const abz = b.z - a.z
      const t = Math.min(Math.max(((p.x - a.x) * abx + (p.z - a.z) * abz) / Math.max(abx * abx + abz * abz, 1e-4), 0), 1)
      const u = Math.hypot(p.x - a.x - abx * t, p.z - a.z - abz * t)
      const v = p.y - (a.y + (b.y - a.y) * t)
      const over = Math.max(v - TUBE.springline, 0)
      if (v > TUBE_CUT_FLOOR && u * u + over * over < TUBE_CUT_HALF * TUBE_CUT_HALF) return true
    }
  }
  return false
}
