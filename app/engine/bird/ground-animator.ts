/**
 * Ground pose animation (standing, perching, walking, hopping, and idle
 * motion) driven by leg IK and ground slope. Pure, no three.js.
 *
 * Angles in degrees as in `pose.ts`.
 */
import { footLowest } from './foot-contact'
import { EagleIdle } from './idle'
import { placeFoot, SOLE, type FootTarget } from './leg-ik'
import { FLAT_TOE_LIFT, POSES, blendPoses, clonePose, forwardKinematics, solvePose, type BirdPose, type JointWorld } from './pose'
import { SKELETON } from './skeleton'
import { RUN, WALK, footArc, type Walker } from './walk'

const TO_DEG = 180 / Math.PI
/** Least bend at the intertarsal joint, degrees, so a leg reaching far never locks straight. */
const MIN_BEND = 28
/** Degrees a swinging foot folds about the ankle at the top of its swing, up toward the shin. */
const SWING_BEND = 70
/** Highest a swinging foot's ball is drawn, metres from the body's middle: about the full tibiotarsus under the hip. */
const SWING_TOP = -0.235

/** What else the standing pose listens to. */
export interface GroundExtras {
  /** A point of interest as degrees left (+) of the heading and up (+), or null. */
  look: { yaw: number; pitch: number } | null
  /** Wind, 0 calm to 1 a storm. */
  wind: number
  /** True on a high perch (a crag, a pylon, a tree top), where the eagle settles into the upright sitting pose. */
  high: boolean
  /** 0 to 1: the crouch before a take-off, and the wings opening for it. */
  crouch: number
  wingsOpen: number
  /** True on a perch the toes wrap round, a tree's leader; elsewhere the toes lie flat with the talons resting beside them. */
  branch: boolean
}

export const NO_EXTRAS: GroundExtras = { look: null, wind: 0.2, high: false, crouch: 0, wingsOpen: 0, branch: false }

export { FLAT_TOE_LIFT }
/** Metres the ball of a standing foot sits over flat ground, toes flat: what the contact pass settles to. */
export const BALL_OVER_GROUND = 0.017

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

/** `x`, eased so it approaches `top` without passing it over the last `soft` metres. */
function softBelow(x: number, top: number, soft: number): number {
  const knee = top - soft
  return x <= knee ? x : top - soft * Math.exp(-(x - knee) / soft)
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

export class GroundAnimator {
  /** The pose of the latest update; reused, so copy it to keep it. */
  readonly pose: BirdPose = clonePose(POSES.standing)
  readonly idle = new EagleIdle()
  /** Metres the feet fell short of their spots in the latest update. */
  shortfall = 0
  /** Metres the lowest point of each planted foot (toes and talons) sits above (+) or below its surface, left then right; 0 for a foot in the air. */
  readonly contact: [number, number] = [0, 0]
  /** Metres each foot's ball sits over its surface so the toes rest on it, learned while planted and kept through the swing, so a landing foot needs no correction. */
  private readonly raise: [number, number] = [BALL_OVER_GROUND, BALL_OVER_GROUND]
  private readonly local = new Float32Array(SKELETON.length * 4)
  private joints: JointWorld | null = null
  private readonly targets: [FootTarget, FootTarget] = [
    { ball: [0, 0, 0], tarsusLean: 0, groundPitch: 0 },
    { ball: [0, 0, 0], tarsusLean: 0, groundPitch: 0 },
  ]
  /** Share of the upright sitting pose, eased. */
  private upright = 0
  private walkShare = 0
  private runShare = 0
  private stillFor = 0

  /** How far into the upright sitting pose, 0 to 1; it sits 4 cm lower. */
  get uprightShare(): number {
    return smoothstep(0, 1, this.upright)
  }

  /** Clears the eased values, as after landing. */
  reset(): void {
    this.raise[0] = this.raise[1] = BALL_OVER_GROUND
    this.upright = 0
    this.walkShare = 0
    this.runShare = 0
    this.stillFor = 0
    this.idle.reset()
  }

  /** Writes the pose for `walker` after `dt` seconds and returns it; the body's middle sits `walker.bodyY` over its point. */
  update(walker: Walker, dt: number, extras: GroundExtras = NO_EXTRAS): BirdPose {
    const pose = this.pose
    const moving = walker.speed > 0.05 || walker.hop >= 0 || walker.feet[0].swing > 0 || walker.feet[1].swing > 0
    this.stillFor = moving ? 0 : this.stillFor + dt
    const walking = clamp(walker.speed / WALK.speed, 0, 1)
    this.walkShare += (walking - this.walkShare) * (1 - Math.exp(-dt / 0.2))
    const wantUpright = extras.high && this.stillFor > 2.5 && extras.crouch <= 0 ? 1 : 0
    this.upright += (wantUpright - this.upright) * (1 - Math.exp(-dt / 1.1))

    blendPoses(POSES.standing, POSES.perched, smoothstep(0, 1, this.upright), pose)
    blendPoses(pose, POSES.walking, this.walkShare * 0.8, pose)
    // The walking pose's own lean and roll are the walker's job.
    pose.roll = walker.roll * TO_DEG
    pose.pitch += walker.slope * TO_DEG * 0.5 - 14 * extras.crouch
    pose.neckPitch -= 12 * extras.crouch
    pose.tail.pitch += 8 * extras.crouch

    // A hop opens the wings halfway and gives one beat; a take-off opens them toward frame 2.
    const hop = walker.hop >= 0 ? Math.sin(Math.PI * walker.hop) : 0
    const running = walker.running ? smoothstep(WALK.speed, RUN.speed * 0.8, walker.speed) : 0
    this.runShare += (running - this.runShare) * (1 - Math.exp(-dt / 0.15))
    // Running, the wings open wide (Birds of the World: further than walking, sometimes above the body).
    const open = Math.max(hop * 0.65, extras.wingsOpen, this.runShare * 0.7)
    if (open > 0) {
      blendPoses(pose, { ...pose, wingL: POSES.takeOff.wingL, wingR: POSES.takeOff.wingR, tail: POSES.takeOff.tail }, open, pose)
      const beat = hop * Math.sin(Math.PI * 2 * walker.hop)
      // One beat a leap: the wings rise as a foot pushes off and press down for the landing on the other.
      const leap = walker.leap
      const stroke = leap >= 0 ? this.runShare * Math.sin(Math.PI * 2 * (leap - 2 * RUN.contact)) : 0
      pose.wingL.lift -= 30 * beat + 24 * stroke
      pose.wingR.lift -= 30 * beat + 24 * stroke
    }

    // Walking fast, the wing on the side of the swinging leg, away from the supporting one, lifts a little for balance.
    const fast = smoothstep(0.5, 1, walking)
    for (let side = 0; side < 2; side++) {
      const swing = walker.feet[side]!.swing
      if (swing <= 0) continue
      const wing = side === 0 ? pose.wingL : pose.wingR
      wing.lift += 9 * fast * Math.sin(Math.PI * swing)
    }

    this.placeLegs(walker, extras)
    this.idle.update(dt, moving || extras.crouch > 0, extras.look)
    this.idle.apply(pose, extras.wind)
    // The head stays level while the body sways: golden eagles turn and raise the head but rarely tilt it.
    pose.headRoll = clamp(pose.headRoll - pose.roll, -6, 6)
    return pose
  }

  private placeLegs(walker: Walker, extras: GroundExtras): void {
    const pose = this.pose
    const h = walker.heading
    const sin = Math.sin(h)
    const cos = Math.cos(h)
    const bodyY = walker.y + walker.bodyY - 0.04 * this.uprightShare
    // The root rolls the legs with the body, so the targets are turned back by the roll.
    const roll = pose.roll / TO_DEG
    const cr = Math.cos(roll)
    const sr = Math.sin(roll)
    this.shortfall = 0
    const planted = [false, false]
    for (let side = 0; side < 2; side++) {
      const foot = walker.feet[side]!
      const leg = side === 0 ? pose.legL : pose.legR
      const dx = foot.x - walker.x
      const dz = foot.z - walker.z
      // The bird's left is +X when it faces +Z; its forward follows the heading.
      const flatLeft = dx * cos - dz * sin
      const forward = dx * sin + dz * cos
      const fold = foot.swing > 0 ? footArc(foot.swing) : 0
      let flatUp = foot.y - bodyY + SOLE + this.raise[side]! * (1 - Math.max(foot.swing > 0 ? Math.sin(Math.PI * foot.swing) : 0, walker.hop >= 0 ? Math.sin(Math.PI * walker.hop) : 0))
      // Up a bump a swinging foot would come close under the hip, where the leg's angles change fast; it eases off below that height instead.
      if (foot.swing > 0) flatUp = softBelow(flatUp, SWING_TOP, 0.04)
      const tuck = walker.hop >= 0 ? Math.sin(Math.PI * walker.hop) : 0
      planted[side] = foot.swing === 0 && walker.hop < 0
      // A planted leg stands near upright; a swinging foot folds under the body with its toes curled.
      const target = this.targets[side]!
      target.ball[0] = flatLeft * cr + flatUp * sr
      target.ball[1] = -flatLeft * sr + flatUp * cr
      target.ball[2] = forward
      // Planted, the tarsus leans with the ball ahead of the heel while the foot is ahead, and back past upright as the foot passes behind, so the leg opens out for the push; swinging, the intertarsal joint folds deep early in the swing and opens to reach for the landing.
      target.tarsusLean = 4 + 6 * this.walkShare + 110 * forward * this.walkShare + 50 * tuck + 10 * extras.crouch
      target.minBend = MIN_BEND
      target.fold = SWING_BEND * fold
      target.groundPitch = walker.slope * TO_DEG - 50 * fold - 40 * tuck
      this.shortfall = Math.max(this.shortfall, placeFoot(leg, pose.pitch, side === 0 ? 1 : -1, target))
      const curled = Math.max(fold, tuck)
      leg.grip = (extras.branch ? 0.6 : this.upright > 0.5 ? 0.2 : 0.1) + 0.6 * curled
      leg.toeSpread = -0.4 * curled
      leg.toeLift = extras.branch ? 0 : FLAT_TOE_LIFT * (1 - curled)
    }
    this.settleContact(walker, planted, bodyY, cr, sr, extras.branch)
  }

  /**
   * Moves each planted foot up or down so its lowest point, toes and talons
   * included, rests on its surface: the ball of the foot sits higher than the
   * sole's lowest point by the thickness of the toes. On a branch the toes
   * wrap round it, so the foot is left where the solver put it.
   */
  private settleContact(walker: Walker, planted: boolean[], bodyY: number, cr: number, sr: number, branch: boolean): void {
    const pose = this.pose
    this.contact[0] = this.contact[1] = 0
    if (!planted[0] && !planted[1]) return
    this.joints = forwardKinematics(solvePose(pose, this.local), this.joints ?? undefined)
    for (let side = 0; side < 2; side++) {
      if (!planted[side]) continue
      const s = side === 0 ? 1 : -1
      const surface = walker.feet[side]!.y - bodyY
      const gap = footLowest(this.joints, s) - surface
      if (branch || Math.abs(gap) < 5e-4) {
        this.contact[side] = gap
        continue
      }
      // Up in the world is up and a little sideways in the rolled frame the solver works in.
      const target = this.targets[side]!
      target.ball[0] -= gap * sr
      target.ball[1] -= gap * cr
      this.raise[side] = Math.max(0, this.raise[side]! - gap)
      const leg = side === 0 ? pose.legL : pose.legR
      const grip = leg.grip
      const lift = leg.toeLift
      const spread = leg.toeSpread
      this.shortfall = Math.max(this.shortfall, placeFoot(leg, pose.pitch, s, target))
      leg.grip = grip
      leg.toeLift = lift
      leg.toeSpread = spread
      this.contact[side] = 0
    }
  }
}
