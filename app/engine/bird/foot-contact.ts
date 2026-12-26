/**
 * Where a foot really touches: the lowest point of its toes and talons for
 * the joint places of a solved pose. The toes are thick fleshy tubes (up to
 * 18 mm round at the fused sole) and each talon curls about 135 degrees
 * down past its toe's tip, as `limbs.ts` builds them, so the ball of the
 * foot alone does not say where the foot meets the ground. Pure, tested in
 * Node.
 *
 * Positions in the frame `forwardKinematics` returns (the body's middle at
 * the origin, +Y up), metres.
 */
import { pointOnJoint, type JointWorld } from './pose'
import { DEG, type Vec3 } from './vec'
import { SKELETON, TALON, TOES, jointIndex, type Side } from './skeleton'

/** Radius of each toe phalanx where it starts, metres: the sole's pad on the first, thinner further out, as drawn. */
const PHALANX_RADIUS = [0.017, 0.011, 0.0085]
/** Radius at the toe's tip, under the talon's root. */
const TIP_RADIUS = 0.0058
/** How far the talon curls, radians. */
const TALON_SWEEP = 135 * DEG

interface ToePoint {
  joint: number
  /** The point in the bind pose, and the flesh's radius round it. */
  bind: Vec3
  radius: number
}

function toePoints(side: Side): ToePoint[] {
  const s = side === 1 ? 'L' : 'R'
  const points: ToePoint[] = []
  for (const toe of TOES) {
    const heading = toe.heading * DEG
    const dir: Vec3 = [side * Math.sin(heading), 0, Math.cos(heading)]
    toe.segments.forEach((length, i) => {
      const joint = jointIndex(`toe${s}${toe.index}_${i}`)
      const head = SKELETON[joint]!.head
      points.push({ joint, bind: head, radius: PHALANX_RADIUS[i]! })
      // The middle of the phalanx, where the pad bulges.
      points.push({ joint, bind: [head[0] + dir[0] * length * 0.5, head[1], head[2] + dir[2] * length * 0.5], radius: PHALANX_RADIUS[i]! * 0.85 })
      if (i === toe.segments.length - 1) {
        const tip: Vec3 = [head[0] + dir[0] * length, head[1], head[2] + dir[2] * length]
        points.push({ joint, bind: tip, radius: TIP_RADIUS })
        // The talon's point: forward along the toe and down round its curl.
        const bend = TALON[toe.index - 1]! / TALON_SWEEP
        const forward = Math.sin(TALON_SWEEP) * bend - 0.004
        const down = (1 - Math.cos(TALON_SWEEP)) * bend - 0.0012
        points.push({ joint, bind: [tip[0] + dir[0] * forward, tip[1] - down, tip[2] + dir[2] * forward], radius: 0.0004 })
      }
    })
  }
  return points
}

const POINTS: Record<Side, ToePoint[]> = { 1: toePoints(1), [-1]: toePoints(-1) } as Record<Side, ToePoint[]>

/** The lowest point of the foot on `side` (1 left), toes and talons, for the joint places `world`, metres. */
export function footLowest(world: JointWorld, side: Side): number {
  let lowest = Infinity
  for (const p of POINTS[side]) lowest = Math.min(lowest, pointOnJoint(world, p.joint, p.bind)[1] - p.radius)
  return lowest
}
