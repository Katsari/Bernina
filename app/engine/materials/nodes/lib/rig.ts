/**
 * Walk cycles, idle poses, head turns and tail swish in the vertex shader,
 * for people and four-legged animals. Each vertex carries its chain and two
 * joints (`LIFE_ATTRIBUTES` in `materials/nodes/life.ts`); each instance
 * carries its pose. A limb bends at its upper joint A and its lower joint B:
 * p' = upper (lower (p - B) + B - A) + A. The numbers and the CPU mirror
 * are in `animals/gait.ts`.
 */
import { asin, clamp, cos, float, max, mod, pow, select, sin, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { HUMAN, HUMAN_HIP, HUMAN_PELVIS, HUMAN_REACH, HUMAN_STEP, QUADRUPED, QUADRUPED_STEP } from '../../../animals/gait'

type Float = Node<'float'>
type Vec3 = Node<'vec3'>
type Vec4 = Node<'vec4'>

const HALF_PI = Math.PI / 2
const TAU = Math.PI * 2

/** The per-vertex and per-instance inputs of one rigged body. */
export interface RigInputs {
  /** x chain, y weight of the upper joint, z weight of the lower joint, w weight of the torso. */
  chain: Vec4
  /** The upper joint, model metres. */
  jointA: Vec3
  /** xyz the lower joint, model metres; w the forward reach of a foot, for four-legged bodies. */
  jointB: Vec4
  /** x gait phase, y walk amount 0 to 1, z head pitch (down positive), w head yaw (left positive). */
  pose: Vec4
  /** x gait, y tail swish, z idle pose, w a clock offset in seconds. */
  pose2: Vec4
  /** Seconds. */
  clock: Float
}

export interface Rigged {
  position: Vec3
  normal: Vec3
}

/** Turns about +x, then +z, then +y, by the angles in `a` (radians). */
function turnXZY(v: Vec3, a: Vec3): Vec3 {
  const cx = cos(a.x)
  const sx = sin(a.x)
  const x1 = vec3(v.x, v.y.mul(cx).sub(v.z.mul(sx)), v.y.mul(sx).add(v.z.mul(cx)))
  const cz = cos(a.z)
  const sz = sin(a.z)
  const z1 = vec3(x1.x.mul(cz).sub(x1.y.mul(sz)), x1.x.mul(sz).add(x1.y.mul(cz)), x1.z)
  const cy = cos(a.y)
  const sy = sin(a.y)
  return vec3(z1.x.mul(cy).add(z1.z.mul(sy)), z1.y, z1.z.mul(cy).sub(z1.x.mul(sy)))
}

/** Leg swing as a share of its reach, -1 to 1; `legForward` in `animals/gait.ts` on the GPU. */
function legForward(phase: Float): Float {
  const p = mod(phase.add(HALF_PI), TAU).sub(HALF_PI)
  return select(p.lessThan(HALF_PI), sin(p), float(1).sub(p.sub(HALF_PI).mul(2 / Math.PI)))
}

function knee(p: Float, walk: Float, stance: number, swing: number, lead: number): Float {
  return walk.mul(pow(max(cos(p.sub(lead)), 0), 1.5).mul(swing).add(stance))
}

function chainIs(chain: Float, id: number) {
  return chain.greaterThan(id - 0.5).and(chain.lessThan(id + 0.5))
}

/** Moves one vertex of a limb chain: the lower joint turns first, then the upper, then the translation. */
function bend(position: Vec3, normal: Vec3, upper: Vec3, lower: Vec3, inputs: RigInputs): Rigged {
  const A = inputs.jointA
  const B = inputs.jointB.xyz
  const low = turnXZY(position.sub(B), lower).add(B).sub(A)
  return {
    position: turnXZY(low, upper).add(A),
    normal: turnXZY(turnXZY(normal, lower), upper),
  }
}

/** A person: legs, arms with elbows, head, and the torso leaning and twisting over the pelvis. */
export function humanRig(position: Vec3, normal: Vec3, inputs: RigInputs): Rigged {
  const { chain: c, pose, pose2 } = inputs
  const chain = c.x
  const phase = pose.x
  const walk = pose.y
  const idle = float(1).sub(walk)
  const clock = inputs.clock.add(pose2.w)
  const reach = walk.mul(HUMAN_REACH / HUMAN_HIP)

  const legLeft = chainIs(chain, HUMAN.legLeft)
  const legP = select(legLeft, phase, phase.add(Math.PI))
  const legThigh = asin(clamp(reach.mul(legForward(legP)), -0.9, 0.9))
  const legKnee = knee(legP, walk, HUMAN_STEP.kneeStance, HUMAN_STEP.kneeSwing, HUMAN_STEP.kneeLead)
    .add(idle.mul(0.1).mul(max(sin(clock.mul(0.31)).mul(select(legLeft, float(1), float(-1))), 0)))

  const armLeft = chainIs(chain, HUMAN.armLeft)
  const side = select(armLeft, float(1), float(-1))
  const armP = select(armLeft, phase, phase.add(Math.PI))
  const baseSwing = walk.mul(sin(armP)).mul(-HUMAN_STEP.armSwing)
  const style = pose2.z
  const clasped = style.greaterThan(0.5).and(style.lessThan(1.5))
  const straps = style.greaterThan(1.5)
  const byStyle = (whenClasped: Float, whenStraps: Float, relaxed: Float): Float => select(clasped, whenClasped, select(straps, whenStraps, relaxed))
  const swing = baseSwing.add(byStyle(idle.mul(0.22), idle.mul(0.1), idle.mul(0.03).mul(sin(clock.mul(0.47).add(side)))))
  const elbow = max(baseSwing.div(HUMAN_STEP.armSwing), 0).mul(HUMAN_STEP.elbowSwing).add(HUMAN_STEP.elbowRest)
    .add(byStyle(idle.mul(1.05), idle.mul(1.85), float(0)))
  const inward = byStyle(idle.mul(1.05), idle.mul(0.4), float(0))
  const spread = byStyle(idle.mul(0.12), idle.mul(0.06), float(0)).add(HUMAN_STEP.armOut)

  const headPitch = pose.z.add(walk.mul(0.035).mul(sin(phase.mul(2))))

  const isLeg = legLeft.or(chainIs(chain, HUMAN.legRight))
  const isArm = armLeft.or(chainIs(chain, HUMAN.armRight))
  const isHead = chainIs(chain, HUMAN.head)
  const none = vec3(0, 0, 0)
  const upper = select(isLeg, vec3(legThigh.negate().mul(c.y), 0, 0),
    select(isArm, vec3(swing.negate().mul(c.y), 0, side.mul(spread).mul(c.y)),
      select(isHead, vec3(headPitch.mul(c.y), pose.w.mul(c.y), 0), none)))
  const lower = select(isLeg, vec3(legKnee.mul(c.z), 0, 0),
    select(isArm, vec3(elbow.negate().mul(c.z), side.negate().mul(inward).mul(c.z), 0), none))
  const limb = bend(position, normal, upper, lower, inputs)

  const w = c.w
  const torso = vec3(walk.mul(HUMAN_STEP.lean).mul(w), walk.mul(HUMAN_STEP.twist).mul(sin(phase)).mul(w), 0)
  const pelvis = vec3(0, HUMAN_PELVIS, 0)
  // The planted leg sets the hip's height: it drops as the leg leans away from upright.
  const q = mod(phase.add(HALF_PI), TAU).sub(HALF_PI)
  const planted = select(q.greaterThanEqual(HALF_PI), phase, phase.add(Math.PI))
  const thigh = asin(clamp(reach.mul(legForward(planted)), -0.9, 0.9))
  const shift = vec3(
    walk.mul(cos(phase)).mul(-HUMAN_STEP.sway).add(idle.mul(0.012).mul(sin(clock.mul(0.31)))),
    cos(thigh).sub(1).mul(HUMAN_HIP),
    0,
  )
  return {
    position: turnXZY(limb.position.sub(pelvis), torso).add(pelvis).add(shift),
    normal: turnXZY(limb.normal, torso),
  }
}

/** Front left, front right, hind left, hind right: phase offsets per gait. */
const WALK_OFFSETS = [HALF_PI, 3 * HALF_PI, 0, Math.PI] as const
const TROT_OFFSETS = [0, Math.PI, Math.PI, 0] as const
const BOUND_OFFSETS = [0, 0.25, Math.PI, Math.PI + 0.25] as const

/** A four-legged body: legs by gait, head, tail, and the rise and fall of the body. */
export function quadrupedRig(position: Vec3, normal: Vec3, inputs: RigInputs): Rigged {
  const { chain: c, pose, pose2, jointA, jointB } = inputs
  const chain = c.x
  const phase = pose.x
  const walk = pose.y
  const gait = pose2.x

  const offsetOf = (k: number): Float => select(gait.lessThan(0.5), float(WALK_OFFSETS[k]!), select(gait.lessThan(1.5), float(TROT_OFFSETS[k]!), float(BOUND_OFFSETS[k]!)))
  const offset = select(chainIs(chain, QUADRUPED.frontLeft), offsetOf(0),
    select(chainIs(chain, QUADRUPED.frontRight), offsetOf(1), select(chainIs(chain, QUADRUPED.hindLeft), offsetOf(2), offsetOf(3))))
  const legP = phase.add(offset)
  const reach = walk.mul(jointB.w).div(max(jointA.y, 0.02))
  const thigh = asin(clamp(reach.mul(legForward(legP)), -0.9, 0.9))
  const legKnee = knee(legP, walk, QUADRUPED_STEP.kneeStance, QUADRUPED_STEP.kneeSwing, HUMAN_STEP.kneeLead)
  const headPitch = pose.z.add(walk.mul(0.05).mul(sin(phase.mul(2))))
  const swish = pose2.y.mul(sin(inputs.clock.mul(2.3).add(pose2.w))).add(walk.mul(0.12).mul(sin(phase)))

  const isLeg = chain.greaterThan(0.5).and(chain.lessThan(4.5))
  const none = vec3(0, 0, 0)
  const upper = select(isLeg, vec3(thigh.negate().mul(c.y), 0, 0),
    select(chainIs(chain, QUADRUPED.head), vec3(headPitch.mul(c.y), pose.w.mul(c.y), 0),
      select(chainIs(chain, QUADRUPED.tail), vec3(0, swish.mul(c.y), swish.mul(0.6).mul(c.y)), none)))
  const lower = select(isLeg, vec3(legKnee.mul(c.z), 0, 0), none)
  const limb = bend(position, normal, upper, lower, inputs)
  const bob = jointB.w.mul(walk).mul(cos(phase.mul(2)).mul(0.5).add(0.5)).mul(QUADRUPED_STEP.bob)
  return { position: limb.position.sub(vec3(0, bob, 0)), normal: limb.normal }
}
