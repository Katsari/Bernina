/**
 * The walk cycle people and animals share, as plain data: the attributes a
 * rigged mesh carries, its chains, gaits and idle poses, and the numbers
 * the vertex rig in `materials/nodes/lib/rig.ts` moves them by. Angles in
 * radians, lengths in metres.
 *
 * Per vertex: `aRig` x the chain (`HUMAN` or `QUADRUPED`), y and z how much
 * the upper and lower joint move it, w how much the torso does; `aJointA`
 * the upper joint; `aJointB` xyz the lower joint, w a leg's reach. Per
 * instance: `aPose` phase, walk amount 0 to 1, head pitch and yaw; `aPose2`
 * gait, tail swish, idle pose and time offset in seconds.
 */

export const RIG_CHAIN = 'aRig'
export const RIG_JOINT_A = 'aJointA'
export const RIG_JOINT_B = 'aJointB'
export const RIG_POSE = 'aPose'
export const RIG_POSE2 = 'aPose2'

export const HUMAN = { body: 0, legLeft: 1, legRight: 2, armLeft: 3, armRight: 4, head: 5 } as const
export const QUADRUPED = { body: 0, frontLeft: 1, frontRight: 2, hindLeft: 3, hindRight: 4, head: 5, tail: 6 } as const

/** Gaits, in `aPose2.x`: a four-beat walk, a trot on diagonal pairs, a bound with front and hind pairs. */
export const GAIT = { walk: 0, trot: 1, bound: 2 } as const
/** Standing poses of a person, in `aPose2.z`: arms hanging, hands clasped in front, hands on the pack straps. */
export const IDLE = { relaxed: 0, clasped: 1, straps: 2 } as const

/** Height of a person's hip joint over the soles, in metres, at 1.75 m tall. */
export const HUMAN_HIP = 0.92
/** How far a person's foot reaches forward of the hip at full stride, in metres. */
export const HUMAN_REACH = 0.36
/** Height of the pelvis pivot the upper body leans and turns about, in metres. */
export const HUMAN_PELVIS = 1.0

/** Knee bend while planted and at the height of the swing, radians, and how far the peak trails mid swing. */
export const KNEE_STANCE = 0.07
export const KNEE_SWING = 1.0
export const KNEE_LEAD = 0.35
/** Arm swing each way, elbow bend at rest and extra bend on the forward swing, and arms held off the hips, radians. */
export const ARM_SWING = 0.42
export const ELBOW_REST = 0.14
export const ELBOW_SWING = 0.4
export const ARM_OUT = 0.07
/** Shoulders turning against the hips, forward lean and sideways sway over the planted foot, radians and metres. */
export const TWIST = 0.1
export const LEAN = 0.06
export const SWAY = 0.022
/** Four-legged: the body's rise and fall as a share of the reach, and the knee bends. */
export const QUAD_BOB = 0.12
export const QUAD_KNEE_STANCE = 0.05
export const QUAD_KNEE_SWING = 0.85

/** Leg swing as a share of its reach, -1 to 1. Must match `legForward` in `materials/nodes/lib/rig.ts`. */
export function legForward(phase: number): number {
  const half = Math.PI / 2
  let p = (phase + half) % (Math.PI * 2)
  if (p < 0) p += Math.PI * 2
  p -= half
  return p < half ? Math.sin(p) : 1 - (2 * (p - half)) / Math.PI
}

/** Advance the phase by 2 pi times the distance walked over this, and planted feet do not slide. */
export function strideLength(reach: number, walk: number): number {
  return 4 * reach * Math.max(walk, 1e-3)
}
