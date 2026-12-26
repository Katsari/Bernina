/**
 * The eagle's skeleton as plain data: every joint's parent and its place in
 * the bind pose, in the bird's frame (`anatomy.ts`). In the bind pose every
 * joint's frame is the bird's own frame, so a pose's local rotations turn
 * about the bird's axes as they stood at rest.
 *
 * Bind pose: wings straight out and level with the primaries fanned, the
 * tail closed, the neck stretched forward, the legs standing.
 *
 * Each primary, secondary and tail feather has its own joint, so B2 can
 * spread, fold and twist them one by one.
 */
import { EAGLE } from './anatomy'
import { DEG, type Vec3 } from './vec'

/** Left is +X, right -X. */
export type Side = 1 | -1
export const SIDES: readonly Side[] = [1, -1]

export type JointGroup =
  | 'root' | 'chest' | 'neck' | 'head' | 'tail' | 'rectrix'
  | 'shoulder' | 'humerus' | 'ulna' | 'hand' | 'digit' | 'alula' | 'primary' | 'secondary' | 'tertial'
  | 'femur' | 'tibia' | 'tarsus' | 'toe' | 'jaw'

export interface Joint {
  name: string
  /** Index of the parent joint, -1 for the root. Parents always come first. */
  parent: number
  /** Where the joint turns in the bind pose, bird frame, metres. */
  head: Vec3
  group: JointGroup
  /** 0 on the midline. */
  side: Side | 0
  /** Feather number from the inside out (p1 to p10, s1 at the wrist, tail 1 at the middle), toe number (1 hallux to 4 outer), segment number, or neck vertebra. */
  index: number
  /** Toes: phalanx from the base, 0 first. */
  segment: number
}

/**
 * A flight feather's direction in the bind pose, as the angle from the
 * wing's outward axis toward the tail, degrees. 0 points straight out, 90
 * straight back.
 */
export const PRIMARY_BIND_ANGLE = [82, 77, 72, 66, 58, 49, 39, 29, 18, 7]
/** Secondaries from s1 at the wrist to the innermost, which leans in toward the body. */
export function secondaryBindAngle(index: number): number {
  return 84 + (index - 1) * (14 / (EAGLE.secondaryCount - 1))
}
/** Tail feathers in the closed tail, degrees out from straight back. */
export function rectrixBindAngle(index: number): number {
  return (index - 1) * 1.6
}

/** Bind-pose places of the wing's turning points along the outward axis, metres from the midline. */
export const WING = {
  shoulderX: 0.06,
  humerusX: 0.078,
  y: 0.07,
  z: 0.095,
  get elbowX() { return this.humerusX + EAGLE.humerus },
  get wristX() { return this.elbowX + EAGLE.ulna },
  get digitX() { return this.wristX + EAGLE.hand },
  get tipX() { return this.digitX + EAGLE.digit },
}

/** Tertials: the broad innermost feathers of the arm, over the gap between the folded wing and the back. */
export const TERTIALS = 5
/** A tertial's root: spread in from the elbow, each inner one a little lower and set well back under the coverts, whose leading edge tucks in near the body, so no root shows in front of them. */
export function tertialRoot(side: Side, index: number): Vec3 {
  return [side * (WING.elbowX - 0.012 - (index - 1) * 0.036), WING.y + 0.006 - (index - 1) * 0.005, WING.z - 0.045]
}
/** A tertial's angle from straight out, degrees: straight back beside the body in the open wing, so none lies over the back; the folded wing has its own frames. */
export function tertialBindAngle(index: number): number {
  return 90 + (index - 1) * 1.5
}

/** Where along the hand (0 the wrist, 1 the digit tip) each primary's quill is set. */
export function primaryRootShare(index: number): number {
  return 0.05 + ((index - 1) / 9) * 0.92
}

/** Bind-pose leg points: hip, knee, ankle (the joint between the drumstick and the visible leg) and the ball of the foot. */
export const LEG = {
  hip: [0.058, -0.025, -0.01] as Vec3,
  knee: [0.07, -0.075, 0.105] as Vec3,
  ankle: [0.074, -0.235, 0.05] as Vec3,
  ball: [0.07, -0.335, 0.072] as Vec3,
}

/** Toes from the ball of the foot: direction in the ground plane (degrees from forward, toward the outside), phalanx lengths in metres. */
export const TOES = [
  { index: 1, heading: 170, segments: [0.026, 0.02] },
  { index: 2, heading: -24, segments: [0.022, 0.018, 0.014] },
  { index: 3, heading: 2, segments: [0.026, 0.02, 0.016] },
  { index: 4, heading: 30, segments: [0.02, 0.015, 0.012] },
] as const

/** The talon on each toe's last phalanx, metres along its curve. */
export const TALON = [EAGLE.hallucalTalon, 0.044, 0.036, 0.03] as const

function buildSkeleton(): Joint[] {
  const joints: Joint[] = []
  const add = (name: string, parent: number, head: Vec3, group: JointGroup, side: Side | 0 = 0, index = 0, segment = 0): number => {
    joints.push({ name, parent, head, group, side, index, segment })
    return joints.length - 1
  }
  const root = add('root', -1, [0, 0, 0], 'root')
  const chest = add('chest', root, [0, 0.02, 0.07], 'chest')
  let neck = chest
  // Six neck joints from deep in the shoulders, as a bird's long neck runs, so a drawn-in neck can rise and curl smoothly when the bird sits upright.
  const neckPoints: Vec3[] = [[0, 0.035, 0.045], [0, 0.045, 0.085], [0, 0.054, 0.125], [0, 0.066, 0.165], [0, 0.078, 0.2], [0, 0.087, 0.234]]
  neckPoints.forEach((p, i) => { neck = add(`neck${i}`, neck, p, 'neck', 0, i) })
  const head = add('head', neck, [0, 0.09, 0.258], 'head')
  const tail = add('tail', root, [0, 0.012, -0.155], 'tail')
  for (const side of SIDES) {
    for (let i = 1; i <= EAGLE.rectrixCount / 2; i++) {
      add(`rectrix${sideName(side)}${i}`, tail, [side * (0.004 + (i - 1) * 0.0032), 0.012 - (i - 1) * 0.0022 - (i - 1) ** 2 * 0.0006, -0.165 + (i - 1) * 0.004], 'rectrix', side, i)
    }
  }
  for (const side of SIDES) {
    const s = sideName(side)
    const shoulder = add(`shoulder${s}`, chest, [side * WING.shoulderX, WING.y + 0.01, WING.z], 'shoulder', side)
    const humerus = add(`humerus${s}`, shoulder, [side * WING.humerusX, WING.y, WING.z], 'humerus', side)
    const ulna = add(`ulna${s}`, humerus, [side * WING.elbowX, WING.y, WING.z], 'ulna', side)
    const hand = add(`hand${s}`, ulna, [side * WING.wristX, WING.y, WING.z], 'hand', side)
    const digit = add(`digit${s}`, hand, [side * WING.digitX, WING.y, WING.z], 'digit', side)
    add(`alula${s}`, hand, [side * (WING.wristX + 0.012), WING.y + 0.006, WING.z + 0.012], 'alula', side)
    for (let i = 1; i <= 10; i++) {
      const x = WING.wristX + primaryRootShare(i) * (WING.tipX - WING.wristX)
      add(`primary${s}${i}`, x > WING.digitX ? digit : hand, [side * x, WING.y - 0.002 - i * 0.0008, WING.z - 0.012], 'primary', side, i)
    }
    for (let i = 1; i <= EAGLE.secondaryCount; i++) {
      const t = (i - 0.5) / EAGLE.secondaryCount
      const x = WING.wristX - 0.01 - t * (EAGLE.ulna - 0.03)
      add(`secondary${s}${i}`, ulna, [side * x, WING.y - 0.003, WING.z - 0.014], 'secondary', side, i)
    }
    for (let i = 1; i <= TERTIALS; i++) {
      add(`tertial${s}${i}`, humerus, tertialRoot(side, i), 'tertial', side, i)
    }
  }
  for (const side of SIDES) {
    const s = sideName(side)
    const mirror = (p: Vec3): Vec3 => [side * p[0], p[1], p[2]]
    const femur = add(`femur${s}`, root, mirror(LEG.hip), 'femur', side)
    const tibia = add(`tibia${s}`, femur, mirror(LEG.knee), 'tibia', side)
    const tarsus = add(`tarsus${s}`, tibia, mirror(LEG.ankle), 'tarsus', side)
    for (const toe of TOES) {
      let parent = tarsus
      let at = mirror(LEG.ball)
      const heading = toe.heading * DEG
      const dir: Vec3 = [side * Math.sin(heading), 0, Math.cos(heading)]
      toe.segments.forEach((length, segment) => {
        parent = add(`toe${s}${toe.index}_${segment}`, parent, at, 'toe', side, toe.index, segment)
        at = [at[0] + dir[0] * length, at[1], at[2] + dir[2] * length]
      })
    }
  }
  // The lower mandible hinges at the gape's corner; last, so no other joint's index moves.
  add('jaw', head, [0, 0.0644, 0.3428], 'jaw')
  return joints
}

export function sideName(side: Side): 'L' | 'R' {
  return side === 1 ? 'L' : 'R'
}

export const SKELETON: readonly Joint[] = buildSkeleton()

const byName = new Map(SKELETON.map((joint, i) => [joint.name, i]))

/** Index of the joint called `name`; throws for an unknown name. */
export function jointIndex(name: string): number {
  const index = byName.get(name)
  if (index === undefined) throw new Error(`No eagle joint called ${name}`)
  return index
}

/** The joint's bind position relative to its parent's, metres. */
export function restOffset(joint: number): Vec3 {
  const j = SKELETON[joint]!
  if (j.parent < 0) return [...j.head]
  const p = SKELETON[j.parent]!.head
  return [j.head[0] - p[0], j.head[1] - p[1], j.head[2] - p[2]]
}

/** The direction, in the bird's frame at bind, that a flight feather on `side` at `angle` degrees (toward the tail from straight out) points. */
export function featherBindDirection(side: Side, angleDeg: number): Vec3 {
  const a = angleDeg * DEG
  return [side * Math.cos(a), 0, -Math.sin(a)]
}
