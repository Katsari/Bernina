/**
 * The walk cycle both sides agree on: the numbers the rig in
 * `materials/nodes/lib/rig.ts` bends bodies by, and the CPU mirror the
 * systems use to keep planted feet from sliding. A leg swings forward on a
 * sine and moves back in a straight line while planted, so a stride is four
 * times the reach.
 */

/** Chains of a person's rig, as written per vertex. */
export const HUMAN = { body: 0, legLeft: 1, legRight: 2, armLeft: 3, armRight: 4, head: 5 } as const
/** Chains of a four-legged rig, as written per vertex. */
export const QUADRUPED = { body: 0, frontLeft: 1, frontRight: 2, hindLeft: 3, hindRight: 4, head: 5, tail: 6 } as const

/** Gaits: a four-beat walk, a trot on diagonal pairs, a bound with front and hind pairs. */
export const GAIT = { walk: 0, trot: 1, bound: 2 } as const
/** Standing poses of a person: arms hanging, hands clasped in front, hands on the pack straps. */
export const IDLE = { relaxed: 0, clasped: 1, straps: 2 } as const

/** Height of a person's hip joint over the soles, metres, at 1.75 m tall. */
export const HUMAN_HIP = 0.92
/** How far a person's foot reaches forward of the hip at full stride, metres. */
export const HUMAN_REACH = 0.36
/** Height of the pelvis pivot the upper body leans and turns about, metres. */
export const HUMAN_PELVIS = 1.0

/** Radians, and the others as named: the shape of a person's step. */
export const HUMAN_STEP = {
  /** Knee bend while planted and at the height of the swing, and how far the peak trails mid swing. */
  kneeStance: 0.07,
  kneeSwing: 1.0,
  kneeLead: 0.35,
  /** Arm swing each way, elbow bend at rest, extra bend on the forward swing, and arms held off the hips. */
  armSwing: 0.42,
  elbowRest: 0.14,
  elbowSwing: 0.4,
  armOut: 0.07,
  /** Shoulders turning against the hips and forward lean, radians; sideways sway over the planted foot, metres. */
  twist: 0.1,
  lean: 0.06,
  sway: 0.022,
} as const

/** A four-legged step: the body's rise and fall as a share of the reach, and the knee bends in radians. */
export const QUADRUPED_STEP = {
  bob: 0.12,
  kneeStance: 0.05,
  kneeSwing: 0.85,
} as const

/** Leg swing as a share of its reach, -1 to 1. The rig computes the same. */
export function legForward(phase: number): number {
  const half = Math.PI / 2
  let p = (phase + half) % (Math.PI * 2)
  if (p < 0) p += Math.PI * 2
  p -= half
  return p < half ? Math.sin(p) : 1 - (2 * (p - half)) / Math.PI
}

/** Metres walked per gait cycle: advance the phase by 2 pi times the distance over this, and planted feet do not slide. */
export function strideLength(reach: number, walk: number): number {
  return 4 * reach * Math.max(walk, 1e-3)
}
