/**
 * Leg placement for standing, perching and walking: from where a foot
 * should be, the hip, knee and ankle angles of a `LegPose`, with the toes
 * laid flat on the ground under them. The leg is solved in its own side
 * plane; the knee always bends forward, as a bird's does.
 *
 * Targets are in the bird's level frame: the bird's frame turned back by
 * the body's pitch, so +Y is straight up and the origin is the body's
 * middle. Metres and degrees.
 */
import type { BirdPose, LegPose } from './pose'
import { LEG, type Side } from './skeleton'
import { DEG, type Vec3 } from './vec'

/** Height of the sole under the ball of the foot, metres: the toe's radius. */
export const SOLE = 0.008

export interface FootTarget {
  /** Where the ball of the foot goes, level frame, metres. */
  ball: Vec3
  /**
   * The visible leg's lean from straight up, degrees: + puts the ankle behind the foot. A bird's ankle bends backward, so a
   * natural leg keeps this at 0 or more; below about -15 the leg reads as bending the wrong way.
   */
  tarsusLean: number
  /** Slope of the ground under the toes, nose up (+), degrees. */
  groundPitch: number
  /**
   * Least bend at the intertarsal joint (the visible backward knee) between the tibiotarsus and the tarsus, degrees; when given,
   * the tarsus leans further forward where it would otherwise straighten or bend the joint the wrong way, as a foot reaching far ahead needs.
   */
  minBend?: number
  /** Degrees the tarsus then turns forward about the ankle, folding the foot up toward the shin; the hip and knee stay as for the unfolded leg. */
  fold?: number
}

/** Angle of a direction in the side plane, forward (+) from straight down, radians. */
function sideAngle(y: number, z: number): number {
  return Math.atan2(z, -y)
}

const FEMUR0 = sideAngle(LEG.knee[1] - LEG.hip[1], LEG.knee[2] - LEG.hip[2])
const TIBIA0 = sideAngle(LEG.ankle[1] - LEG.knee[1], LEG.ankle[2] - LEG.knee[2])
const TARSUS0 = sideAngle(LEG.ball[1] - LEG.ankle[1], LEG.ball[2] - LEG.ankle[2])
const FEMUR = Math.hypot(LEG.knee[1] - LEG.hip[1], LEG.knee[2] - LEG.hip[2])
const TIBIA = Math.hypot(LEG.ankle[1] - LEG.knee[1], LEG.ankle[2] - LEG.knee[2])
const TARSUS = Math.hypot(LEG.ball[1] - LEG.ankle[1], LEG.ball[2] - LEG.ankle[2])

/** The hip in the level frame for a body pitched up by `pitchDeg`. */
export function hipInLevelFrame(pitchDeg: number, side: Side): Vec3 {
  const a = pitchDeg * DEG
  const y = LEG.hip[1]
  const z = LEG.hip[2]
  return [side * LEG.hip[0], y * Math.cos(a) + z * Math.sin(a), -y * Math.sin(a) + z * Math.cos(a)]
}

/**
 * Sets `leg`'s hip, knee, ankle and foot so the ball of the foot lands on
 * `target` with the toes flat on the ground, for a body pitched up by
 * `pitchDeg`. Returns how far the foot falls short, metres; 0 when it
 * reaches. A target out of reach straightens the leg toward it.
 */
export function placeFoot(leg: LegPose, pitchDeg: number, side: Side, target: FootTarget): number {
  let short = solveLeg(leg, pitchDeg, side, target, target.tarsusLean * DEG)
  if (target.minBend !== undefined) {
    // The joint's bend depends on the lean through the knee's place, so a few passes settle it.
    for (let pass = 0; pass < 4 && lastBend < target.minBend * DEG - 1e-3; pass++) {
      short = solveLeg(leg, pitchDeg, side, target, Math.min(MAX_LEAN, lastLean + target.minBend * DEG - lastBend))
    }
  }
  if (target.fold) {
    // The fold eases off as the joint nears its tightest bend, so the tarsus never closes onto the shin.
    const bend = lastBend / DEG
    const knee = MAX_BEND - 20
    const total = bend + target.fold <= knee ? bend + target.fold : MAX_BEND - 20 * Math.exp(-(bend + target.fold - knee) / 20)
    const fold = Math.max(0, total - bend)
    leg.ankle += fold
    leg.foot -= fold
  }
  return short
}

/** Tightest bend of the intertarsal joint, degrees from straight. */
const MAX_BEND = 140

/** The most the tarsus leans to bend the joint, radians: past it the ankle swings out behind the body. */
const MAX_LEAN = 80 * DEG

/** The lean and the intertarsal bend of the latest `solveLeg`, radians. */
let lastLean = 0
let lastBend = 0

function solveLeg(leg: LegPose, pitchDeg: number, side: Side, target: FootTarget, lean: number): number {
  const pitch = pitchDeg * DEG
  const hip = hipInLevelFrame(pitchDeg, side)
  const ankle: Vec3 = [target.ball[0], target.ball[1] + TARSUS * Math.cos(lean), target.ball[2] - TARSUS * Math.sin(lean)]
  const dy = ankle[1] - hip[1]
  const dz = ankle[2] - hip[2]
  const reach = Math.hypot(dy, dz)
  const span = Math.min(reach, FEMUR + TIBIA - 1e-4)
  const toAnkle = sideAngle(dy, dz)
  // Law of cosines for the angle at the hip between the line to the ankle and the thigh; the knee goes forward of the line.
  const atHip = Math.acos(Math.min(1, Math.max(-1, (FEMUR * FEMUR + span * span - TIBIA * TIBIA) / (2 * FEMUR * span))))
  const femur = toAnkle + atHip
  const kneeY = hip[1] - FEMUR * Math.cos(femur)
  const kneeZ = hip[2] + FEMUR * Math.sin(femur)
  const shortY = hip[1] + (dy / reach) * span
  const shortZ = hip[2] + (dz / reach) * span
  const tibia = sideAngle(shortY - kneeY, shortZ - kneeZ)
  const tarsus = lean
  lastLean = lean
  lastBend = tarsus - tibia
  // Angles in the level frame; the body's pitch turns every bone forward by the same amount.
  const hipDeg = (femur - FEMUR0 - pitch) / DEG
  const kneeDeg = (tibia - TIBIA0) / DEG - (femur - FEMUR0) / DEG
  const ankleDeg = (tarsus - TARSUS0) / DEG - (tibia - TIBIA0) / DEG
  leg.hip = hipDeg
  leg.knee = kneeDeg
  leg.ankle = ankleDeg
  // Toes lie along the ground: undo the turn of every bone above them and the body's pitch.
  leg.foot = target.groundPitch - (hipDeg + kneeDeg + ankleDeg) - pitchDeg
  leg.splay = Math.atan2(target.ball[0] - hip[0], hip[1] - target.ball[1]) / DEG * side - Math.atan2(LEG.ball[0] - LEG.hip[0], LEG.hip[1] - LEG.ball[1]) / DEG
  return Math.max(0, reach - (FEMUR + TIBIA))
}

/** Places both feet of `pose` on level ground `depth` metres under the body's middle, `forward` metres ahead of it. */
export function standPose(pose: BirdPose, depth: number, forward: number, width = 0.075, tarsusLean = 4): BirdPose {
  for (const side of [1, -1] as const) {
    const leg = side === 1 ? pose.legL : pose.legR
    placeFoot(leg, pose.pitch, side, { ball: [side * width, -depth + SOLE, forward], tarsusLean, groundPitch: 0 })
  }
  return pose
}


/** A point or direction in the body's frame, seen in the level frame of a body pitched up by `pitchDeg`. */
function toLevel(p: Vec3, pitchDeg: number): Vec3 {
  const a = pitchDeg * DEG
  return [p[0], p[1] * Math.cos(a) + p[2] * Math.sin(a), -p[1] * Math.sin(a) + p[2] * Math.cos(a)]
}

/** Feet drawn up under the tail for flight, toes clenched along the leg, as in the flight photos. */
export function tuckFeet(pose: BirdPose): BirdPose {
  for (const side of [1, -1] as const) {
    const leg = side === 1 ? pose.legL : pose.legR
    const ball = toLevel([side * 0.045, -0.09, -0.2], pose.pitch)
    const along = toLevel([0, -0.3, -1], pose.pitch)
    const lean = sideAngle(along[1], along[2]) / DEG
    placeFoot(leg, pose.pitch, side, { ball, tarsusLean: lean, groundPitch: lean - 90 })
    leg.grip = 1
    leg.toeSpread = -0.6
  }
  return pose
}
