/**
 * The eagle's procedural animation: each frame the flight state becomes one
 * `BirdPose`, built from the named poses (`pose.ts`) and a wingbeat cycle,
 * so the bird glides, soars, flaps, banks and stoops with no clip and no
 * jump between states. Pure, no three.js, tested in Node.
 *
 * Every input is a smooth function of time (the flight eases its bank,
 * fold, brake and beat amplitude; this module eases the rest), so the pose
 * never pops.
 *
 * Angles in degrees as in `pose.ts`, unless a name says radians.
 */
import type { EagleState } from './flight'
import { FeatherFlutter } from './flutter'
import { POSES, clonePose, type BirdPose, type LegPose, type WingPose } from './pose'

const TO_DEG = 180 / Math.PI

/** One full wingbeat as wing keys, phase 0 the top of the stroke; the downstroke takes the first half. */
const STROKE_PHASES = [0, 0.24, 0.5, 0.7, 0.86]
const STROKE: readonly WingPose[] = [
  // Top: arm raised high, the hand open above it, fingers spread.
  { ...POSES.flapping.wingL, sweep: -8, lift: 46, twist: 14, elbow: 12, wrist: 8, handLift: 12, handTwist: -2, spread: 0.95, tipLift: 10, alula: 0.12 },
  // Mid downstroke: the whole wing open and swept forward, leading edge down, the tips bent up by the load.
  { ...POSES.glide.wingL, sweep: 9, lift: 10, twist: -8, elbow: 0, wrist: -5, handLift: 3, handTwist: -10, spread: 1, tipLift: 16, alula: 0.1 },
  // Bottom: wings forward and low, tips below the body, the wrist starting to fold for the upstroke.
  { ...POSES.flapDown.wingL, elbow: 16, wrist: 22 },
  // Mid upstroke: elbow and wrist folded, the hand trailing low and back with the primaries closed and turned to let the air through.
  { ...POSES.glide.wingL, sweep: -28, lift: 10, twist: 12, elbow: 62, wrist: 100, handLift: -8, handTwist: 18, spread: 0.45, tipLift: -4, alula: 0.1 },
  // Late upstroke: the arm high, the hand flicking open again.
  { ...POSES.glide.wingL, sweep: -16, lift: 34, twist: 16, elbow: 30, wrist: 40, handLift: -4, handTwist: 10, spread: 0.75, tipLift: 2, alula: 0.1 },
]

/** Fast glide: wings flexed at the wrist and swept back, span cut, as raptors glide faster (Tucker 1987). */
const FAST_GLIDE: WingPose = { ...POSES.glide.wingL, sweep: -8, lift: 3, twist: 1, elbow: 14, wrist: 32, handLift: -2, handTwist: 2, spread: 0.3, tipLift: 4, alula: 0 }
/** The start of a stoop: arms still out, hands swept back along the body, a diamond outline. */
const STOOP_OPEN: WingPose = { ...POSES.glide.wingL, sweep: -36, lift: 14, twist: 18, elbow: 62, wrist: 96, handLift: -4, handTwist: 6, spread: 0.05, tipLift: 0, alula: 0 }

const LOWERED_LEG: LegPose = { ...POSES.lookDown.legL }

/** What else the animation listens to. */
export interface AnimationInput {
  /** Gustiness of the air, 0 calm to 1 storm: feather flutter and corrections. */
  turbulence: number
  /** A point the eagle looks at, as degrees left (+) of its heading and up (+) from level; null to look where it flies. */
  look: { yaw: number; pitch: number } | null
}

const NO_LOOK: AnimationInput = { turbulence: 0.2, look: null }

/** Smooth wobble about 0 with peaks near 1, from a few incommensurate sines. */
function wobble(t: number, seed: number): number {
  return (Math.sin(t * 1.13 + seed * 1.7) * 0.5 + Math.sin(t * 2.31 + seed * 3.1) * 0.3 + Math.sin(t * 0.47 + seed * 5.3) * 0.2)
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

function mixWing(out: WingPose, a: WingPose, b: WingPose, t: number): WingPose {
  out.sweep = a.sweep + (b.sweep - a.sweep) * t
  out.lift = a.lift + (b.lift - a.lift) * t
  out.twist = a.twist + (b.twist - a.twist) * t
  out.fold = a.fold + (b.fold - a.fold) * t
  out.elbow = a.elbow + (b.elbow - a.elbow) * t
  out.wrist = a.wrist + (b.wrist - a.wrist) * t
  out.handLift = a.handLift + (b.handLift - a.handLift) * t
  out.handTwist = a.handTwist + (b.handTwist - a.handTwist) * t
  out.spread = a.spread + (b.spread - a.spread) * t
  out.tipLift = a.tipLift + (b.tipLift - a.tipLift) * t
  out.alula = a.alula + (b.alula - a.alula) * t
  return out
}

function mixRecord<T extends object>(out: T, a: T, b: T, t: number): T {
  const o = out as Record<string, number>
  const x = a as Record<string, number>
  const y = b as Record<string, number>
  for (const key in x) o[key] = x[key]! + (y[key]! - x[key]!) * t
  return out
}

const WING_KEYS = ['sweep', 'lift', 'twist', 'fold', 'elbow', 'wrist', 'handLift', 'handTwist', 'spread', 'tipLift', 'alula'] as const

/** The wing at `phase` of the beat: a periodic cubic through the stroke keys, so speed and shape change without corners. */
export function strokeWing(phase: number, out: WingPose): WingPose {
  const n = STROKE.length
  const p = ((phase % 1) + 1) % 1
  let k = n - 1
  for (let i = 0; i < n - 1; i++) {
    if (p < STROKE_PHASES[i + 1]!) {
      k = i
      break
    }
  }
  const at = (i: number): number => STROKE_PHASES[((i % n) + n) % n]! + Math.floor(i / n)
  const p0 = at(k)
  const p1 = at(k + 1)
  const span = p1 - p0
  const t = (p - p0) / span
  const t2 = t * t
  const t3 = t2 * t
  const h00 = 2 * t3 - 3 * t2 + 1
  const h10 = t3 - 2 * t2 + t
  const h01 = -2 * t3 + 3 * t2
  const h11 = t3 - t2
  const key = (i: number): WingPose => STROKE[((i % n) + n) % n]!
  const prevSpan = at(k + 1) - at(k - 1)
  const nextSpan = at(k + 2) - at(k)
  for (const field of WING_KEYS) {
    const v0 = key(k)[field]
    const v1 = key(k + 1)[field]
    const m0 = ((v1 - key(k - 1)[field]) / prevSpan) * span
    const m1 = ((key(k + 2)[field] - v0) / nextSpan) * span
    out[field] = h00 * v0 + h10 * m0 + h01 * v1 + h11 * m1
  }
  return out
}

/** A value eased toward a target as a critically damped spring. */
class Spring {
  value: number
  private velocity = 0
  constructor(value: number, private readonly omega: number) {
    this.value = value
  }

  to(target: number, dt: number): number {
    const w = this.omega
    const x = this.value - target
    const e = Math.exp(-w * dt)
    const next = (x + (this.velocity + w * x) * dt) * e
    this.velocity = (this.velocity - w * (this.velocity + w * x) * dt) * e
    this.value = target + next
    return this.value
  }

  set(value: number): void {
    this.value = value
    this.velocity = 0
  }
}

export class EagleAnimator {
  /** The pose of the latest update; reused, so copy it to keep it. */
  readonly pose: BirdPose = clonePose(POSES.glide)
  /** The body's lift and fall with the wingbeat, metres up in the bird's frame. */
  bob = 0
  /** Each wingtip finger's and outer tail feather's own movement in the air, updated with the pose. */
  readonly flutter = new FeatherFlutter()
  private time = 0
  private readonly base = { ...POSES.glide.wingL }
  private readonly stroke = { ...POSES.glide.wingL }
  private readonly effort = new Spring(0.5, 6)
  private readonly load = new Spring(1, 7)
  /** The body's pitch response takes a fraction of a second, so a step in the lift asked never steps the body. */
  private readonly attack = new Spring(0.1, 9)
  private readonly legs = new Spring(0, 4)
  private readonly turn = new Spring(0, 5)
  private readonly rollRate = new Spring(0, 8)
  private readonly headYaw = new Spring(0, 11)
  private readonly headPitch = new Spring(0, 11)
  private readonly headRoll = new Spring(0, 14)
  private lastBank = 0
  /** Where the eagle is looking while it scans, and when it next looks elsewhere. */
  private scanYaw = 0
  private scanPitch = 0
  private nextScan = 1.5
  private seed = 12345

  /** Clears the eased values, as after a teleport. */
  reset(state: EagleState): void {
    this.effort.set(state.effort)
    this.load.set(state.load)
    this.attack.set(state.attack)
    this.turn.set(state.turnRate)
    this.rollRate.set(0)
    this.headYaw.set(0)
    this.headPitch.set(0)
    this.headRoll.set(0)
    this.lastBank = state.bank
  }

  private random(): number {
    this.seed = (this.seed * 16807) % 2147483647
    return this.seed / 2147483647
  }

  /** Writes the pose for `state` after `dt` seconds into `pose` and `bob`, and returns the pose. */
  update(state: EagleState, dt: number, input: AnimationInput = NO_LOOK): BirdPose {
    this.time += dt
    const t = this.time
    const pose = this.pose
    const V = state.airspeed
    const d = state.dive
    const a = state.flap
    const effort = this.effort.to(state.effort, dt)
    const load = this.load.to(state.load, dt)
    const turnRate = this.turn.to(state.turnRate, dt) * TO_DEG
    const rollRate = dt > 0 ? this.rollRate.to(((state.bank - this.lastBank) / dt) * TO_DEG, dt) : this.rollRate.value
    this.lastBank = state.bank
    const bank = state.bank * TO_DEG
    const slow = smoothstep(14, 10.5, V)
    const fast = smoothstep(15, 30, V) * (1 - d)
    const brake = state.brake
    const gust = 0.35 + 0.65 * clamp(input.turbulence, 0, 1)
    const flutter = clamp(V / 30, 0, 1.5) * gust

    // Wings: the glide shape for this speed and load, folding into the stoop, then the wingbeat on top.
    for (const side of [1, -1] as const) {
      const out = side === 1 ? pose.wingL : pose.wingR
      const base = this.base
      mixWing(base, POSES.glide.wingL, POSES.soar.wingL, slow)
      mixWing(base, base, FAST_GLIDE, fast)
      mixWing(base, base, POSES.preLand.wingL, Math.max(brake * 0.55, smoothstep(0.8, 1, effort) * 0.35))
      if (d > 0) {
        if (d < 0.5) mixWing(base, base, STOOP_OPEN, smoothstep(0, 1, d * 2))
        else mixWing(base, STOOP_OPEN, POSES.dive.wingL, smoothstep(0, 1, (d - 0.5) * 2))
      }
      const open = 1 - d
      base.tipLift += clamp((load - 1) * 7, -4, 14) * open
      base.lift += clamp((load - 1) * 3, -3, 6) * open
      base.alula = Math.max(base.alula, smoothstep(0.75, 1, effort) * open)
      // Small corrections a gliding eagle makes all the time, stronger in rough air.
      base.lift += wobble(t * 0.9, side * 3) * 1.4 * gust * open
      base.twist += wobble(t * 1.3, side * 5) * 1.2 * gust * open
      base.tipLift += wobble(t * 7.5, side * 11) * 2.2 * flutter * open
      base.handTwist += wobble(t * 5.1, side * 13) * 1.1 * flutter * open
      // Rolling in, the rising wing twists its leading edge up and the sinking one down; + roll rate raises the left wing.
      base.twist += clamp(rollRate * 0.05, -7, 7) * side * open
      const beat = a * (1 - smoothstep(0, 0.4, d))
      if (beat > 0) {
        // The outer wing of a turn beats a little deeper.
        const deeper = 1 + clamp(-side * bank * 0.004, -0.12, 0.12)
        strokeWing(state.flapPhase, this.stroke)
        mixWing(out, base, this.stroke, beat * deeper)
      } else {
        mixWing(out, base, base, 0)
      }
    }

    // Tail: fanned when slow, braking or beating, closed in the stoop, twisted and turned into a turn.
    const tail = pose.tail
    const beatSwing = a * Math.sin(2 * Math.PI * (state.flapPhase - 0.15))
    tail.fan = clamp(0.3 + 0.6 * slow + 0.35 * brake + 0.25 * a + wobble(t * 3.7, 17) * 0.03 * flutter, 0, 1) * (1 - d) + 0.02 * d
    tail.pitch = (-8 * slow - 22 * brake + 4 * beatSwing + wobble(t * 1.7, 19) * 1.5 * gust) * (1 - d) + 2 * d
    tail.twist = clamp(-0.35 * bank, -20, 20) * (1 - d) + wobble(t * 2.3, 23) * 2 * gust
    tail.yaw = clamp(turnRate * 0.3, -12, 12) * (1 - d)

    // Legs tucked under the tail, lowered slowly as air brakes.
    const lowered = this.legs.to(brake * 0.8 * (1 - d), dt)
    mixRecord(pose.legL, POSES.glide.legL, LOWERED_LEG, lowered)
    mixRecord(pose.legR, POSES.glide.legR, LOWERED_LEG, lowered)

    // Body: nose above the path by the angle of attack, rocking a little with the beat.
    const attack = this.attack.to(state.attack, dt) * TO_DEG * (1 - d)
    pose.pitch = clamp(attack, -6, 22) + 2.5 * beatSwing + wobble(t * 0.7, 29) * 0.5 * gust
    pose.roll = wobble(t * 0.55, 31) * 0.9 * gust * (1 - d)
    // The body rises through the downstroke and sinks through the upstroke.
    this.bob = 0.03 * a * Math.sin(2 * Math.PI * (state.flapPhase - 0.25))

    this.updateHead(state, dt, input, turnRate, bank)
    this.flutter.update(dt, { airspeed: V, turbulence: input.turbulence, load, dive: d, flap: a })
    return pose
  }

  /**
   * The head holds the horizon steady against the body's roll, bob and
   * pitch, as raptors do (Kane et al. 2015), leads into turns, and between
   * turns scans the ground with quick head turns and pauses (Ochs et al.
   * 2017).
   */
  private updateHead(state: EagleState, dt: number, input: AnimationInput, turnRate: number, bank: number): void {
    const pose = this.pose
    const d = state.dive
    if (this.time >= this.nextScan) {
      const straight = Math.abs(turnRate) < 6
      this.scanYaw = straight ? (this.random() * 2 - 1) * 38 : 0
      this.scanPitch = -this.random() * 26
      this.nextScan = this.time + 0.8 + Math.exp(this.random() * 1.6)
    }
    let yaw = clamp(turnRate * 1.1, -45, 45) + this.scanYaw * smoothstep(12, 2, Math.abs(turnRate))
    let lookDown = -6 + this.scanPitch
    if (input.look) {
      yaw = clamp(input.look.yaw, -100, 100)
      lookDown = clamp(input.look.pitch, -70, 30)
    }
    yaw *= 1 - d
    // Where the head should point, as world pitch in degrees, and what the body's pitch leaves for the neck and head.
    const path = state.climbAngle * TO_DEG
    const wanted = (clamp(path, -50, 20) * 0.6 + lookDown) * (1 - d) + path * 0.9 * d
    const body = path + pose.pitch
    const turned = this.headYaw.to(yaw, dt)
    const pitch = this.headPitch.to(clamp(wanted - body, -60, 45), dt)
    // Level eyes against the bank, all in the head joint so its axes stay simple. Turned aside, the head meets the bank partly as a roll and partly as a pitch.
    const level = this.headRoll.to((bank + pose.roll) * 0.92 * (1 - 0.7 * d), dt)
    const aside = (turned * 0.75) / TO_DEG
    // The neck bends against the body's bob so the head stays still; about 450 degrees a metre for a 0.11 m neck.
    pose.neckPitch = pitch * 0.3 - this.bob * 450
    pose.headPitch = clamp(pitch * 0.7 - level * Math.sin(aside), -70, 60) + this.bob * 450
    pose.neckYaw = turned * 0.25
    pose.headYaw = turned * 0.75
    pose.headRoll = clamp(-level * Math.cos(aside), -70, 70)
    pose.neckS = 0.05 + 0.1 * smoothstep(12, 9, state.airspeed) * (1 - d)
  }
}
