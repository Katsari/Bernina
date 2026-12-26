/**
 * The eagle's poses as a few blendable numbers (`BirdPose`), the named poses
 * of the reference frame sheet, and the solve from a pose to a local
 * rotation per joint of `SKELETON`. Angles in degrees, shares 0 to 1.
 *
 * Every field blends linearly, so the animation in B2 mixes poses by
 * blending their numbers (`blendPoses`) and solves once a frame.
 */
import { EAGLE } from './anatomy'
import { PRIMARY_BIND_ANGLE, SKELETON, SIDES, TERTIALS, TOES, rectrixBindAngle, restOffset, secondaryBindAngle, tertialBindAngle, type Side } from './skeleton'
import { placeFoot, standPose, tuckFeet } from './leg-ik'
import type { FlutterView } from './flutter'
import { DEG, cross, normalize, quatAxisAngle, quatConjugate, quatFromFrames, quatIdentity, quatMul, quatRotate, quatSlerp, smoothstep, type Quat, type Vec3 } from './vec'

export interface WingPose {
  /** Humerus forward (+) or back (-) from straight out. */
  sweep: number
  /** Humerus up (+) or down (-): the dihedral, and the flap. */
  lift: number
  /** The wing's leading edge up (+) about the humerus. */
  twist: number
  /** 0 wing open, 1 folded on the back: bends elbow and wrist and lays the feathers back. */
  fold: number
  /** Extra elbow bend on top of the fold. */
  elbow: number
  /** Extra wrist bend on top of the fold; + takes the hand back. */
  wrist: number
  /** The hand up (+) or down at the wrist. */
  handLift: number
  /** The hand's leading edge up (+). */
  handTwist: number
  /** Primaries fanned open (1) or laid together (0). Folding closes them too. */
  spread: number
  /** The outer primaries bent up at their roots, as the load bends them in flight. */
  tipLift: number
  /** The alula (the thumb feathers at the wrist) raised, as in slow flight. */
  alula: number
  /** Folded only: the primaries' tips lowered (+) or raised about the body's side axis, degrees, the secondaries half as much. A resting bird lets them hang beside the tail; an alert one holds them up over it. */
  tipDroop: number
}

export interface LegPose {
  /** Thigh forward (+) or back from the bind stance. */
  hip: number
  /** Drumstick forward (+) or back at the knee. */
  knee: number
  /** The bare leg forward (+) or back at the ankle. */
  ankle: number
  /** Leg out from the body (+). */
  splay: number
  /** Toes curled shut: 0 flat, 1 a closed fist. */
  grip: number
  /** Toes fanned apart (+) or drawn together (-). */
  toeSpread: number
  /** The last phalanx of each toe turned up, degrees, so the talons rest on flat ground beside the pads instead of reaching under it. */
  toeLift: number
  /** Whole foot pitched up at the toes (+). */
  foot: number
}

export interface TailPose {
  /** Up (+) or down. */
  pitch: number
  /** 0 closed, 1 fanned wide. */
  fan: number
  /** Twist about its length, + the left edge up. */
  twist: number
  /** Turned left (+) or right. */
  yaw: number
}

export interface BirdPose {
  /** Body nose up (+). */
  pitch: number
  /** Body banked right (+, left wing up). */
  roll: number
  /** The whole neck up (+) from stretched forward. */
  neckPitch: number
  /** The whole neck to the left (+). */
  neckYaw: number
  /** Neck drawn into an S (+), head back over the shoulders. */
  neckS: number
  /** Head up (+), left (+), tilted with the left eye up (+). */
  headPitch: number
  headYaw: number
  headRoll: number
  /** The beak open, degrees the lower mandible drops. */
  beak: number
  wingL: WingPose
  wingR: WingPose
  tail: TailPose
  legL: LegPose
  legR: LegPose
}

export const POSE_NAMES = [
  'perched', 'takeOff', 'flapping', 'glide', 'lookDown', 'soar', 'dive', 'preLand', 'landing', 'standing', 'walking', 'flapDown', 'alert',
] as const
export type PoseName = (typeof POSE_NAMES)[number]

/** The reference sheet's own words for each pose. */
export const POSE_LABELS: Record<PoseName, string> = {
  perched: 'Sitting (perched)',
  takeOff: 'Taking off',
  flapping: 'Flapping (ascent)',
  glide: 'Flying (steady state)',
  lookDown: 'Looking down (hunting)',
  soar: 'Looking to sides (soaring)',
  dive: 'Diving (descent)',
  preLand: 'Preparing to land',
  landing: 'Landing',
  standing: 'Standing',
  walking: 'Walking',
  flapDown: 'Flapping, end of downstroke',
  alert: 'Standing alert, leaning forward',
}

const OPEN_WING: WingPose = { sweep: 0, lift: 0, twist: 0, fold: 0, elbow: 0, wrist: 0, handLift: 0, handTwist: 0, spread: 1, tipLift: 0, alula: 0, tipDroop: 0 }
// Folded wrist sits just behind and below the neck base along the flank.
export const FOLDED_WING: WingPose = { sweep: -61, lift: -43, twist: -75, fold: 1, elbow: -4, wrist: 33, handLift: 0, handTwist: 0, spread: 0, tipLift: 0, alula: 0, tipDroop: 0 }
/** Degrees the last toe joints turn up on flat ground, so pads and talon points rest on it together. */
export const FLAT_TOE_LIFT = 32
const TUCKED_LEG: LegPose = { hip: -55, knee: 25, ankle: -95, splay: -2, grip: 1, toeSpread: -0.6, toeLift: 0, foot: -40 }
const STANDING_LEG: LegPose = { hip: 0, knee: 0, ankle: 0, splay: 0, grip: 0.12, toeSpread: 0, toeLift: 0, foot: 0 }

function wings(left: Partial<WingPose>, base: WingPose = OPEN_WING, right: Partial<WingPose> = left): Pick<BirdPose, 'wingL' | 'wingR'> {
  return { wingL: { ...base, ...left }, wingR: { ...base, ...right } }
}

function legs(both: Partial<LegPose>, base: LegPose, right: Partial<LegPose> = both): Pick<BirdPose, 'legL' | 'legR'> {
  return { legL: { ...base, ...both }, legR: { ...base, ...right } }
}

const HEAD_LEVEL = { neckPitch: 0, neckYaw: 0, neckS: 0, headPitch: 0, headYaw: 0, headRoll: 0, beak: 0 }

/** Named poses fitted against the reference silhouette and landmark angles. */
export const POSES: Record<PoseName, BirdPose> = {
  perched: {
    // Wingtips sit slightly higher than the raw landmark angle so they rest on the tail.
    pitch: 43.4, roll: 0, ...HEAD_LEVEL, neckPitch: 16.4, neckS: 0, headPitch: -50,
    ...wings({ tipDroop: 4 }, FOLDED_WING),
    tail: { pitch: -0.4, fan: 0.16, twist: 0, yaw: 0 },
    ...legs({ grip: 0, toeLift: FLAT_TOE_LIFT }, STANDING_LEG),
  },

  takeOff: {
    // Frame 2: leaning forward off the rock, wings raised high and back for the first beat, legs pushing off down and behind, tail fanned.
    pitch: 6, roll: 0, ...HEAD_LEVEL, neckPitch: 10, neckS: 0.1, headPitch: -14,
    ...wings({ sweep: -16, lift: 46, twist: 6, elbow: 8, wrist: 4, handLift: 14, spread: 1, tipLift: 16, alula: 0.8 }),
    tail: { pitch: -18, fan: 0.75, twist: 0, yaw: 0 },
    ...legs({ grip: 0.3, toeSpread: 0.2 }, STANDING_LEG),
  },
  flapping: {
    // Frame 3: climbing, body raised, wings forward at the top of the stroke, legs hanging down under the body, tail spread.
    pitch: 22, roll: 0, ...HEAD_LEVEL, neckPitch: -6, headPitch: -16,
    ...wings({ sweep: -4, lift: 52, twist: 4, elbow: 6, wrist: 2, handLift: 12, handTwist: -2, spread: 1, tipLift: 12, alula: 0.5 }),
    tail: { pitch: -14, fan: 0.7, twist: 0, yaw: 0 },
    ...legs({ grip: 0.6, toeSpread: -0.2 }, STANDING_LEG),
  },
  glide: {
    // Frame 4: wings straight out with a slight dihedral, fingers spread, feet tucked under the tail.
    pitch: 2, roll: 0, ...HEAD_LEVEL, headPitch: -4,
    ...wings({ sweep: 4, lift: 5, twist: 4, elbow: 2, wrist: 0, handLift: -2, spread: 0.85, tipLift: 10 }),
    tail: { pitch: 0, fan: 0.35, twist: 0, yaw: 0 },
    ...legs({}, TUCKED_LEG),
  },
  lookDown: {
    // Frame 5: wings in a shallow V, head turned down, legs half lowered.
    pitch: -4, roll: 0, ...HEAD_LEVEL, neckPitch: -14, headPitch: -36, headRoll: 6,
    ...wings({ sweep: -2, lift: 22, twist: 4, elbow: 6, wrist: 3, handLift: 2, spread: 0.95, tipLift: 16 }),
    tail: { pitch: -6, fan: 0.45, twist: 0, yaw: 0 },
    ...legs({ grip: 0.7 }, TUCKED_LEG),
  },
  soar: {
    // Frame 6: long wings near level, a slight dihedral, the head turned to look aside.
    pitch: 3, roll: 0, ...HEAD_LEVEL, neckYaw: 14, headYaw: 30, headPitch: -6, headRoll: -6,
    ...wings({ sweep: 6, lift: 4, twist: 5, elbow: -2, wrist: -6, handLift: 2, spread: 1, tipLift: 10 }),
    tail: { pitch: 0, fan: 0.5, twist: 0, yaw: 0 },
    ...legs({}, TUCKED_LEG),
  },
  dive: {
    // Frame 7: head down, wings drawn in round the body with the wrists bulging out at the shoulders, a smooth teardrop.
    pitch: -80, roll: 0, ...HEAD_LEVEL, neckPitch: 4, headPitch: 6,
    ...wings({ sweep: -80, lift: 0, twist: -76 }, FOLDED_WING),
    tail: { pitch: 2, fan: 0, twist: 0, yaw: 0 },
    ...legs({}, TUCKED_LEG),
  },
  preLand: {
    // Frame 8: wings spread wide in a shallow V, head down toward the perch, legs reaching forward and down, talons open, tail fanned down.
    pitch: 18, roll: 0, ...HEAD_LEVEL, neckPitch: -10, neckS: 0.1, headPitch: -26,
    ...wings({ sweep: 8, lift: 22, twist: 10, elbow: 4, wrist: -2, handLift: 8, spread: 1, tipLift: 18, alula: 1 }),
    tail: { pitch: -24, fan: 0.9, twist: 0, yaw: 0 },
    ...legs({ grip: 0, toeSpread: 0.7 }, STANDING_LEG),
  },
  landing: {
    // Frame 9: braking, body upright, wings opened wide like a cape and cupped forward, legs reaching down to the rock, tail fanned down.
    pitch: 40, roll: 0, ...HEAD_LEVEL, neckPitch: -12, neckS: 0.25, headPitch: -26,
    ...wings({ sweep: 16, lift: 18, twist: 20, elbow: 4, wrist: -6, handLift: 10, spread: 1, tipLift: 20, alula: 1 }),
    tail: { pitch: -36, fan: 1, twist: 0, yaw: 0 },
    ...legs({ grip: 0.1, toeSpread: 0.8 }, STANDING_LEG),
  },
  standing: {
    // Standing on the ground, between the perching photo's lean and the perched photos' upright stance; the tail clears flat ground.
    pitch: 30, roll: 0, ...HEAD_LEVEL, neckPitch: -2, neckS: 0.18, headPitch: -32,
    ...wings({}, FOLDED_WING),
    tail: { pitch: 8, fan: 0.02, twist: 0, yaw: 0 },
    ...legs({ grip: 0.15 }, STANDING_LEG),
  },
  walking: {
    // Mid stride: the body, neck and head held as when standing, upright and looking straight ahead, the body rolled over the planted foot, the wings folded but held loose off the body for balance, the back foot swinging forward with its toes curled.
    pitch: 30, roll: -5, ...HEAD_LEVEL, neckPitch: -2, neckS: 0.18, headPitch: -32,
    ...wings({ fold: 0.92, lift: -30 }, FOLDED_WING),
    tail: { pitch: 8, fan: 0.12, twist: 0, yaw: 0 },
    ...legs({ grip: 0.2 }, STANDING_LEG, { grip: 0.75, toeSpread: -0.4 }),
  },
  alert: {
    // Forward-leaning perched stance with wingtips held level above the tail.
    pitch: 15.1, roll: 0, ...HEAD_LEVEL, neckPitch: 68.6, neckS: -0.5, headPitch: -80.6,
    ...wings({ tipDroop: -8.3 }, FOLDED_WING),
    tail: { pitch: 11.4, fan: 0.1, twist: 0, yaw: 0 },
    ...legs({ grip: 0, toeLift: FLAT_TOE_LIFT }, STANDING_LEG),
  },
  flapDown: {
    pitch: 8, roll: 0, ...HEAD_LEVEL, headPitch: -4,
    ...wings({ sweep: 16, lift: -28, twist: -4, elbow: 6, wrist: 0, handLift: -14, handTwist: 4, spread: 0.9, tipLift: 6 }),
    tail: { pitch: -4, fan: 0.5, twist: 0, yaw: 0 },
    ...legs({}, TUCKED_LEG),
  },
}

/** Height of the body's middle over level ground when standing, metres. */
export const STAND_HEIGHT = 0.33
/** The same in the upright perched pose. */
export const PERCHED_HEIGHT = 0.303

// Feet on the ground are placed by the leg solver, so the toes lie flat whatever the body's pitch.
standPose(POSES.standing, STAND_HEIGHT, -0.05, 0.034)
// Perched and alert: the neck base over the feet where the photos put it, the knee bent about 30 degrees, the bare leg at the photo's lean.
standPose(POSES.perched, PERCHED_HEIGHT, -0.006, 0.04, 32.8)
standPose(POSES.alert, 0.256, -0.01, 0.04, 24.9)
// Walking: a bird's visible "knee" is its ankle and bends backward, so the leg below it always runs forward and down to the foot. The left foot is planted under the hip; the right, mid swing, is folded up under the body with its toes curled.
placeFoot(POSES.walking.legL, POSES.walking.pitch, 1, { ball: [0.06, -STAND_HEIGHT + 0.012, 0.05], tarsusLean: 12, groundPitch: 0 })
placeFoot(POSES.walking.legR, POSES.walking.pitch, -1, { ball: [-0.055, -STAND_HEIGHT + 0.08, -0.04], tarsusLean: 55, groundPitch: -35 })
// Take-off: both legs straight down and behind, toes last on the rock.
placeFoot(POSES.takeOff.legL, POSES.takeOff.pitch, 1, { ball: [0.07, -0.33, -0.16], tarsusLean: 35, groundPitch: -40 })
placeFoot(POSES.takeOff.legR, POSES.takeOff.pitch, -1, { ball: [-0.07, -0.33, -0.16], tarsusLean: 35, groundPitch: -40 })
// Flapping: legs hanging under the body, toes half closed.
placeFoot(POSES.flapping.legL, POSES.flapping.pitch, 1, { ball: [0.06, -0.3, -0.02], tarsusLean: 15, groundPitch: -50 })
placeFoot(POSES.flapping.legR, POSES.flapping.pitch, -1, { ball: [-0.06, -0.3, -0.02], tarsusLean: 15, groundPitch: -50 })
// Looking down: legs half lowered from the tuck.
placeFoot(POSES.lookDown.legL, POSES.lookDown.pitch, 1, { ball: [0.05, -0.24, -0.1], tarsusLean: 50, groundPitch: -60 })
placeFoot(POSES.lookDown.legR, POSES.lookDown.pitch, -1, { ball: [-0.05, -0.24, -0.1], tarsusLean: 50, groundPitch: -60 })
// Preparing to land and landing: legs reaching forward and down, toes spread for the grab.
placeFoot(POSES.preLand.legL, POSES.preLand.pitch, 1, { ball: [0.08, -0.26, 0.17], tarsusLean: 55, groundPitch: 30 })
placeFoot(POSES.preLand.legR, POSES.preLand.pitch, -1, { ball: [-0.08, -0.26, 0.17], tarsusLean: 55, groundPitch: 30 })
placeFoot(POSES.landing.legL, POSES.landing.pitch, 1, { ball: [0.09, -0.3, 0.13], tarsusLean: 40, groundPitch: 15 })
placeFoot(POSES.landing.legR, POSES.landing.pitch, -1, { ball: [-0.09, -0.3, 0.13], tarsusLean: 40, groundPitch: 15 })
for (const name of ['glide', 'soar', 'dive', 'flapDown'] as const) tuckFeet(POSES[name])

/** Copies `pose`, so the named poses are never changed by a caller. */
export function clonePose(pose: BirdPose): BirdPose {
  return {
    ...pose,
    wingL: { ...pose.wingL }, wingR: { ...pose.wingR }, tail: { ...pose.tail }, legL: { ...pose.legL }, legR: { ...pose.legR },
  }
}

function mixInto<T extends object>(out: T, a: T, b: T, t: number): void {
  const o = out as Record<string, number>
  const x = a as Record<string, number>
  const y = b as Record<string, number>
  for (const key of Object.keys(x)) o[key] = x[key]! + (y[key]! - x[key]!) * t
}

/** Writes the mix of `a` and `b` at `t` (0 is `a`) into `out` and returns it. */
export function blendPoses(a: BirdPose, b: BirdPose, t: number, out: BirdPose = clonePose(a)): BirdPose {
  for (const key of ['pitch', 'roll', 'neckPitch', 'neckYaw', 'neckS', 'headPitch', 'headYaw', 'headRoll', 'beak'] as const) {
    out[key] = a[key] + (b[key] - a[key]) * t
  }
  mixInto(out.wingL, a.wingL, b.wingL, t)
  mixInto(out.wingR, a.wingR, b.wingR, t)
  mixInto(out.tail, a.tail, b.tail, t)
  mixInto(out.legL, a.legL, b.legL, t)
  mixInto(out.legR, a.legR, b.legR, t)
  return out
}

const X: Vec3 = [1, 0, 0]
const Y: Vec3 = [0, 1, 0]
const Z: Vec3 = [0, 0, 1]
const rx = (deg: number): Quat => quatAxisAngle(X, deg * DEG)
const ry = (deg: number): Quat => quatAxisAngle(Y, deg * DEG)
const rz = (deg: number): Quat => quatAxisAngle(Z, deg * DEG)
const chain = (...qs: Quat[]): Quat => qs.reduce((a, b) => quatMul(a, b), quatIdentity())

/** Elbow and wrist bend at a full fold, degrees. */
const FOLD_ELBOW = 150
const FOLD_WRIST = 160
/** Primaries laid together: their angle from the hand's axis toward the tail, p1 to p10. */
const CLOSED_PRIMARY = [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]
const FOLDING = new Set(['primary', 'secondary', 'tertial'])
/**
 * How the flight feathers lie on a folded wing, as the drop of each
 * feather's direction below straight back (y over -z): primaries from p10
 * (outermost) to p1, secondaries from s1 (at the wrist) to the innermost,
 * and their spread out from the body.
 */
export interface FoldShape {
  /** How far the folded primaries angle in over the tail (x over -z), and how much more each outer one does. */
  primaryIn: number
  primaryInStep: number
  primaryDrop: number
  primaryDropStep: number
  secondaryDrop: number
  secondaryDropStep: number
  secondaryOut: number
  /** How far the folded primaries turn from face up toward facing out (0 face up). */
  primaryFace: number
  /** How far the folded tertials point down (y over -z) as they lie across the back. */
  tertialDrop: number
}

export const FOLD_SHAPE: FoldShape = { primaryIn: -0.04, primaryInStep: 0, primaryDrop: 0.06, primaryDropStep: 0, secondaryDrop: 0.056, secondaryDropStep: 0.01, secondaryOut: 0, primaryFace: 1.1, tertialDrop: 0.05 }

/** Each flight feather's orientation in the body's frame when the wing is folded, for `shape`; null for other joints. */
export function buildFoldFrames(shape: FoldShape = FOLD_SHAPE): (Quat | null)[] {
  return SKELETON.map((joint) => {
    const side = joint.side
    if (side === 0 || !FOLDING.has(joint.group)) return null
    const i = joint.group === 'tertial' ? EAGLE.secondaryCount + joint.index : joint.index
    const primary = joint.group === 'primary'
    const bindAngle = primary ? PRIMARY_BIND_ANGLE[i - 1]! : joint.group === 'tertial' ? tertialBindAngle(joint.index) : secondaryBindAngle(i)
    const a = bindAngle * DEG
    const bindAxis: Vec3 = [side * Math.cos(a), 0, -Math.sin(a)]
    // Primaries lie along the top of the tail, angled in so their tips cross over it a few centimetres short of its tip; secondaries over the flank under them; tertials lie nearly flat across the back between the folded wings, so from behind the wings close over it.
    const tertial = joint.group === 'tertial'
    const inward = tertial ? (joint.index - 1) / (TERTIALS - 1) : 0
    const axis = primary
      ? normalize([side * (shape.primaryIn + shape.primaryInStep * i), shape.primaryDrop + shape.primaryDropStep * (10 - i), -1])
      : tertial
        ? normalize([side * (-0.28 - 0.1 * inward), shape.tertialDrop, -1])
        : normalize([side * (shape.secondaryOut + 0.002 * i), shape.secondaryDrop + shape.secondaryDropStep * i, -1])
    // Folded primaries lie flat on the tail, face up; secondaries on the flank, face out.
    const up = tertial ? normalize([side * (0.5 - 0.35 * inward), 1, 0]) : primary ? normalize([side * shape.primaryFace, 1, 0]) : normalize([side, 0.25, 0])
    return quatFromFrames(bindAxis, [0, 1, 0], axis, up)
  })
}

const FOLD_FRAMES = buildFoldFrames()

/** Neck share of the S curve, base to top: the base turns up, the top down. */
const NECK_S = [1, 0.8, 0.45, -0.45, -0.8, -1]
const NECK_S_DEG = 34
/** Tail fan: the outermost feather's angle from straight back, degrees, at a full fan. */
const TAIL_FAN = 52
/** Share of the tip lift each primary takes, p1 to p10. */
const TIP_SHARE = [0, 0, 0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 1, 1]

function wingQuats(group: string, index: number, side: Side, w: WingPose): Quat {
  const s = side
  switch (group) {
    case 'shoulder':
      return rz(s * w.lift * 0.12)
    case 'humerus':
      return chain(ry(-s * w.sweep), rz(s * w.lift * 0.88), rx(-w.twist))
    case 'ulna':
      return ry(-s * (FOLD_ELBOW * w.fold + w.elbow))
    case 'hand':
      return chain(ry(s * (FOLD_WRIST * w.fold + w.wrist)), rz(s * w.handLift), rx(-w.handTwist))
    case 'digit':
      return rz(s * w.tipLift * 0.3)
    case 'alula':
      // Folded, the alula lies flat along the hand instead of standing up from the wrist.
      return chain(ry(-s * (24 * w.alula - 70 * w.fold)), rz(s * 14 * w.alula))
    case 'primary': {
      const bind = PRIMARY_BIND_ANGLE[index - 1]!
      const target = CLOSED_PRIMARY[index - 1]! + (bind - CLOSED_PRIMARY[index - 1]!) * w.spread
      return chain(ry(s * (target - bind)), rz(s * w.tipLift * TIP_SHARE[index - 1]!))
    }
    case 'secondary':
      return ry(-s * (1 - w.spread) * 4)
    default:
      return quatIdentity()
  }
}

function legQuat(group: string, index: number, segment: number, side: Side, leg: LegPose): Quat {
  switch (group) {
    case 'femur':
      return chain(rz(side * leg.splay), rx(-leg.hip))
    case 'tibia':
      return rx(-leg.knee)
    case 'tarsus':
      return rx(-leg.ankle)
    case 'toe': {
      const toe = TOES[index - 1]!
      const heading = toe.heading * DEG
      const dir: Vec3 = [side * Math.sin(heading), 0, Math.cos(heading)]
      const curlAxis = cross(Y, dir)
      const last = segment === TOES[index - 1]!.segments.length - 1
      const curl = leg.grip * (segment === 0 ? 34 : 42) + (index === 1 && segment === 0 ? leg.grip * 10 : 0) - (last ? leg.toeLift : 0)
      const curlQ = quatAxisAngle(curlAxis, curl * DEG)
      if (segment > 0) return curlQ
      const fan = index === 3 ? 0 : (index === 1 ? 0 : (index === 2 ? -1 : 1)) * side * leg.toeSpread * 12
      return chain(rx(-leg.foot), ry(fan), curlQ)
    }
    default:
      return quatIdentity()
  }
}

/** The local rotation of every joint for `pose`, four numbers a joint in `SKELETON` order, written into `out`; `foldFrames` (from `buildFoldFrames`) says how folded feathers lie; `flutter` adds each primary's and tail feather's own movement in the air. */
export function solvePose(pose: BirdPose, out = new Float32Array(SKELETON.length * 4), foldFrames: readonly (Quat | null)[] = FOLD_FRAMES, flutter: FlutterView | null = null): Float32Array {
  const world: Quat[] = []
  SKELETON.forEach((joint, j) => {
    let q: Quat
    const side = joint.side as Side
    switch (joint.group) {
      case 'root':
        q = chain(rz(pose.roll), rx(-pose.pitch))
        break
      case 'neck':
        q = chain(ry(pose.neckYaw / NECK_S.length), rx(-(pose.neckPitch / NECK_S.length + pose.neckS * NECK_S[joint.index]! * NECK_S_DEG)))
        break
      case 'head':
        q = chain(ry(pose.headYaw), rx(-pose.headPitch), rz(pose.headRoll))
        break
      case 'jaw':
        q = rx(pose.beak)
        break
      case 'tail':
        q = chain(ry(pose.tail.yaw), rz(pose.tail.twist), rx(pose.tail.pitch))
        break
      case 'rectrix': {
        const bind = rectrixBindAngle(joint.index)
        const fanned = ((joint.index - 0.5) / (EAGLE.rectrixCount / 2)) * TAIL_FAN
        const angle = bind + (fanned - bind) * pose.tail.fan
        // Fanned, the outer feathers dip so the tail cups downward a little.
        q = chain(ry(-side * (angle - bind)), rz(-side * pose.tail.fan * joint.index * 0.7))
        if (flutter) {
          const k = (side === 1 ? 0 : 6) + joint.index - 1
          q = chain(q, ry(-side * flutter.rectrixTurn[k]!), rz(-side * flutter.rectrixLift[k]!))
        }
        break
      }
      case 'shoulder': case 'humerus': case 'ulna': case 'hand': case 'digit': case 'alula': case 'primary': case 'secondary': case 'tertial': {
        const wing = side === 1 ? pose.wingL : pose.wingR
        q = wingQuats(joint.group, joint.index, side, wing)
        if (flutter && joint.group === 'primary') {
          // Only an open wing's fingers move in the air; folded they lie still.
          const k = (side === 1 ? 0 : 10) + joint.index - 1
          const open = 1 - wing.fold
          q = chain(q, rz(side * flutter.primaryLift[k]! * open), rx(-flutter.primaryTwist[k]! * open))
        }
        if (flutter?.secondaryLift && joint.group === 'secondary') {
          const k = (side === 1 ? 0 : 14) + joint.index - 1
          q = chain(q, rz(side * flutter.secondaryLift[k]! * (1 - wing.fold)))
        }
        if (FOLDING.has(joint.group) && wing.fold > 0) {
          // A folded feather lies along the body's side wherever the arm bones put its root.
          const droop = joint.group === 'primary' ? wing.tipDroop : joint.group === 'secondary' ? wing.tipDroop / 2 : 0
          const folded = quatMul(quatConjugate(world[joint.parent]!), quatMul(world[0]!, quatMul(rx(-droop), foldFrames[j]!)))
          q = quatSlerp(q, folded, smoothstep(0, 1, wing.fold))
        }
        break
      }
      case 'femur': case 'tibia': case 'tarsus': case 'toe':
        q = legQuat(joint.group, joint.index, joint.segment, side, side === 1 ? pose.legL : pose.legR)
        break
      default:
        q = quatIdentity()
    }
    out.set(q, j * 4)
    world.push(joint.parent < 0 ? q : quatMul(world[joint.parent]!, q))
  })
  spreadHeadYaw(pose.headYaw, world, out)
  return out
}

/**
 * Share of the head's yaw each upper neck joint takes, by joint name; the
 * head keeps the rest. An eagle turns its head on the whole upper neck; one
 * joint turning alone shears the throat's skin into a gap.
 */
const NECK_YAW_SHARE: readonly [string, number][] = [['neck2', 0.1], ['neck3', 0.15], ['neck4', 0.2], ['neck5', 0.2]]
const NECK_YAW_JOINTS = NECK_YAW_SHARE.map(([name, share]) => [SKELETON.findIndex((j) => j.name === name), share] as const)
const HEAD_JOINT = SKELETON.findIndex((j) => j.group === 'head')

/**
 * Moves part of the head's yaw (degrees) from the head joint onto the upper
 * neck joints in `local`, each turning about the head's own yaw axis, so the
 * head ends in the same orientation. `world` holds every joint's orientation
 * before the move.
 */
function spreadHeadYaw(yaw: number, world: readonly Quat[], local: Float32Array): void {
  if (yaw === 0) return
  const neckTop = SKELETON[HEAD_JOINT]!.parent
  const axis = quatRotate(world[neckTop]!, Y)
  let spread = 0
  for (const [j, share] of NECK_YAW_JOINTS) {
    const q: Quat = [local[j * 4]!, local[j * 4 + 1]!, local[j * 4 + 2]!, local[j * 4 + 3]!]
    local.set(quatMul(q, quatAxisAngle(quatRotate(quatConjugate(world[j]!), axis), share * yaw * DEG)), j * 4)
    spread += share
  }
  const h = HEAD_JOINT * 4
  const head: Quat = [local[h]!, local[h + 1]!, local[h + 2]!, local[h + 3]!]
  local.set(quatMul(ry(-spread * yaw), head), h)
}

export interface JointWorld {
  /** Joint positions in the bird's frame, three numbers a joint. */
  positions: Float32Array
  /** Joint orientations in the bird's frame, four numbers a joint. */
  rotations: Float32Array
}

/** Every joint's place and orientation in the bird's frame for the local rotations `local` (from `solvePose`). */
export function forwardKinematics(local: Float32Array, out?: JointWorld): JointWorld {
  const n = SKELETON.length
  const world = out ?? { positions: new Float32Array(n * 3), rotations: new Float32Array(n * 4) }
  for (let j = 0; j < n; j++) {
    const joint = SKELETON[j]!
    const q: Quat = [local[j * 4]!, local[j * 4 + 1]!, local[j * 4 + 2]!, local[j * 4 + 3]!]
    if (joint.parent < 0) {
      world.positions.set(joint.head, j * 3)
      world.rotations.set(q, j * 4)
      continue
    }
    const p = joint.parent
    const pq: Quat = [world.rotations[p * 4]!, world.rotations[p * 4 + 1]!, world.rotations[p * 4 + 2]!, world.rotations[p * 4 + 3]!]
    const offset = quatRotate(pq, restOffset(j))
    world.positions[j * 3] = world.positions[p * 3]! + offset[0]
    world.positions[j * 3 + 1] = world.positions[p * 3 + 1]! + offset[1]
    world.positions[j * 3 + 2] = world.positions[p * 3 + 2]! + offset[2]
    world.rotations.set(quatMul(pq, q), j * 4)
  }
  return world
}

/** Where a point fixed to joint `j` at bind position `bind` lies for the joint transforms `world`. */
export function pointOnJoint(world: JointWorld, j: number, bind: Vec3): Vec3 {
  const head = SKELETON[j]!.head
  const q: Quat = [world.rotations[j * 4]!, world.rotations[j * 4 + 1]!, world.rotations[j * 4 + 2]!, world.rotations[j * 4 + 3]!]
  const r = quatRotate(q, [bind[0] - head[0], bind[1] - head[1], bind[2] - head[2]])
  return [world.positions[j * 3]! + r[0], world.positions[j * 3 + 1]! + r[1], world.positions[j * 3 + 2]! + r[2]]
}

export { SIDES }
