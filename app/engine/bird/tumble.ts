/**
 * A graze's tumble drawn on the flying eagle: the body rolls over toward
 * the side it hit, the wings flail out of time and half fold, the tail
 * fans and the head comes up, then all of it eases back into the flight
 * pose. Pure, no three.js, so `npm run test:bird` checks it in Node.
 *
 * Angles in the pose are degrees; the body roll this returns is radians.
 */
import type { BirdPose, WingPose } from './pose'

export const TUMBLE = {
  /** Share of the tumble spent rolling in, and the share at its end spent easing back into flight. */
  attack: 0.12,
  release: 0.45,
  /** Radians the body rolls toward the side it hit, and the wobble on top. */
  roll: 1.1,
  wobble: 0.3,
  /** Wingbeats a second of the flailing, and degrees each wing swings up and down. */
  flailRate: 4.5,
  flail: 32,
  /** Fold of each wing at the tumble's height: half folded. */
  fold: 0.5,
} as const

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

/** How much of the tumble shows at `progress` (0 at the touch, 1 at its end), 0 to 1. */
export function tumbleShare(progress: number): number {
  if (progress <= 0 || progress >= 1) return 0
  return smoothstep(0, TUMBLE.attack, progress) * (1 - smoothstep(1 - TUMBLE.release, 1, progress))
}

/** Body roll the tumble adds, radians, right wing down (+); `side` is 1 when it hit on the right, -1 on the left. */
export function tumbleRoll(progress: number, time: number, side: number): number {
  const share = tumbleShare(progress)
  return share * (side * TUMBLE.roll + TUMBLE.wobble * Math.sin(time * 11))
}

function flailWing(wing: WingPose, share: number, swing: number): void {
  wing.fold += (TUMBLE.fold - wing.fold) * share
  wing.lift += TUMBLE.flail * swing * share
  wing.sweep -= 12 * share
  wing.twist += 14 * swing * share
  wing.handLift += 18 * swing * share
  wing.spread += (0.4 - wing.spread) * share
  wing.alula += (1 - wing.alula) * share
}

/** Writes the tumble into the flight `pose` at `progress` (0 to 1) and `time` seconds. */
export function applyTumble(pose: BirdPose, progress: number, time: number): void {
  const share = tumbleShare(progress)
  if (share <= 0) return
  const beat = time * TUMBLE.flailRate * Math.PI * 2
  // The two wings beat out of time, as a bird does when it has lost its line.
  flailWing(pose.wingL, share, Math.sin(beat))
  flailWing(pose.wingR, share, Math.sin(beat * 1.13 + 1.9))
  pose.tail.fan += (1 - pose.tail.fan) * share
  pose.tail.twist += 18 * Math.sin(beat * 0.6) * share
  pose.pitch += 14 * share
  pose.neckPitch += 12 * share
  pose.headPitch += 10 * share
}
