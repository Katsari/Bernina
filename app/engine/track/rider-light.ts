/**
 * The light where the camera is, for everything that looks from inside a
 * tunnel: the coach interiors, the exposure and the sound. No three.js.
 */
import { daylightAt, tubeAt, type TubeHit, type TunnelPlan } from './tunnel-plan'

/** Seconds for the light level to follow the eye past a mouth. */
const LEVEL_EASE = 0.35
/** Seconds for the eye to adapt going into the dark, and back into daylight, which is quicker. */
const ADAPT_DARK = 2.2
const ADAPT_BRIGHT = 0.7
/** Most the exposure rises once the eye has adapted to the tunnel. */
export const MAX_EXPOSURE_GAIN = 0.4

export class RiderLight {
  /** Daylight share where the eye is, after `LEVEL_EASE`. */
  level = 1
  /** The level the eye has adapted to. */
  adapted = 1
  /** Multiplies every lit colour: above 1 while the eye is used to the dark. */
  exposure = 1
  /** The tube the eye is in, or null. */
  inside: TubeHit | null = null
  private readonly hit: TubeHit = { plan: null as unknown as TunnelPlan, chainage: 0, u: 0, v: 0 }

  /** Raw daylight share at a world point: 1 in the open. */
  sample(plans: readonly TunnelPlan[], x: number, y: number, z: number): number {
    if (!Number.isFinite(x + y + z)) {
      this.inside = null
      return 1
    }
    this.inside = tubeAt(plans, x, y, z, this.hit)
    return this.inside ? daylightAt(this.inside.plan, this.inside.chainage) : 1
  }

  /** `snap` jumps straight to the target, for a pinned shot or a teleport. */
  update(dt: number, target: number, snap = false): void {
    if (!Number.isFinite(target)) target = 1
    if (snap || !(dt >= 0) || !Number.isFinite(this.level + this.adapted)) {
      this.level = this.adapted = target
    } else {
      this.level += (target - this.level) * (1 - Math.exp(-dt / LEVEL_EASE))
      const ease = this.level > this.adapted ? ADAPT_BRIGHT : ADAPT_DARK
      this.adapted += (this.level - this.adapted) * (1 - Math.exp(-dt / ease))
    }
    this.exposure = 1 + MAX_EXPOSURE_GAIN * (1 - this.adapted)
  }
}
