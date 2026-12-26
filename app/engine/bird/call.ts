/**
 * The eagle's call: on demand or, rarely, by itself, a few short whistled
 * notes (`sound.ts`), with the head lifting and the neck stretching for it
 * and the beak opening on each note. The pose and the sound read the same
 * notes, so the beak moves with what is heard. Pure, tested in Node.
 *
 * Angles in degrees as in `pose.ts`; seconds.
 */
import type { BirdPose } from './pose'
import { CALL_FIRST, callShape, nextCallGap, type CallShape } from './sound'

/** Head lift, neck stretch and the widest beak opening for a call; seconds to lift the head before the first note and to lower it after the last. */
export const CALL_POSE = { headLift: 18, neckLift: 10, neckStretch: -0.12, beak: 30, lead: 0.15, trail: 0.35 } as const

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export class EagleCall {
  /** Counts up at each call; the sound plays one call per step, from `seed`. */
  count = 0
  seed = 0
  /** Seconds since the call started, or -1 when there is none. */
  time = -1
  private shape: CallShape = callShape(0)
  private clock = 0
  private nextAuto: number = CALL_FIRST
  private random = 777

  private next(): number {
    this.random = (this.random * 16807) % 2147483647
    return this.random / 2147483647
  }

  /** Seconds the call takes from the head's lift to its lowering. */
  get length(): number {
    const s = this.shape
    return CALL_POSE.lead + s.notes * (s.length + s.gap) + CALL_POSE.trail
  }

  /** Calls now, unless a call is under way. */
  call(): void {
    if (this.time >= 0) return
    this.seed = this.next()
    this.shape = callShape(this.seed)
    this.count++
    this.time = 0
    this.nextAuto = this.clock + nextCallGap(this.next())
  }

  /** Advances `dt` seconds; `quiet` holds back the calls the eagle makes by itself, as in a stoop. */
  update(dt: number, quiet: boolean): void {
    this.clock += dt
    if (this.time >= 0) {
      this.time += dt
      if (this.time > this.length) this.time = -1
    } else if (!quiet && this.clock >= this.nextAuto) this.call()
  }

  /** Lifts the head and opens the beak on `pose` for the call under way. */
  apply(pose: BirdPose): void {
    if (this.time < 0) return
    const p = CALL_POSE
    const s = this.shape
    const t = this.time
    const lift = smoothstep(0, p.lead, t) * (1 - smoothstep(this.length - p.trail, this.length, t))
    pose.headPitch += p.headLift * lift
    pose.neckPitch += p.neckLift * lift
    pose.neckS += p.neckStretch * lift
    // The beak opens on each note and nearly closes between them.
    const into = t - p.lead
    const step = s.length + s.gap
    const note = Math.floor(into / step)
    if (into < 0 || note >= s.notes) return
    const at = into - note * step
    const open = at < s.length ? Math.sin((Math.PI * at) / s.length) ** 0.6 : 0
    pose.beak += p.beak * Math.max(open, 0.15 * lift) * (1 - note * 0.08)
  }
}
