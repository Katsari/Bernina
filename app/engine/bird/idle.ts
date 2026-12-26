/**
 * A standing eagle's idle life: quick sideways head turns that then hold
 * (about one every three seconds, as three hawk species scan:
 * https://pmc.ncbi.nlm.nih.gov/articles/PMC2943910/), the head kept within
 * a few degrees of level, following a point of interest such as a passing
 * train, and now and then a warble (both wings stretched up over the back),
 * a mantle (one wing and the leg on its side stretched back) or a preen, as
 * falconers name them. How often each comes is not published, so
 * the gaps are chosen (Unknown in the sources). Pure, no three.js.
 *
 * Angles in degrees as in `pose.ts`.
 */
import type { BirdPose } from './pose'

export type IdleAction = 'warble' | 'mantle' | 'preen'
export const IDLE_ACTIONS: readonly IdleAction[] = ['warble', 'mantle', 'preen']

export const IDLE = {
  /** Seconds between head turns, least and most: the head snaps round, then holds. */
  turnEvery: [1.4, 4.4] as const,
  /** Farthest the head turns aside, and farthest it tips up or down from level, degrees. */
  turnAside: 80,
  pitchLevel: 4,
  /** Seconds standing still before the first action, and between actions, least and most. */
  firstAction: 6,
  actionEvery: [14, 34] as const,
  /** Seconds each action lasts. */
  length: { warble: 2.1, mantle: 2.4, preen: 4.2 } as Record<IdleAction, number>,
} as const

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

/** A critically damped spring toward a target. */
class Spring {
  value = 0
  private velocity = 0
  constructor(private readonly omega: number) {}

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

export class EagleIdle {
  /** The action under way, its side (1 left, -1 right) and seconds into it; null for none. */
  action: IdleAction | null = null
  side = 1
  time = 0
  private clock = 0
  private still = 0
  private nextTurn = 1
  private nextAction: number = IDLE.firstAction
  private yawTarget = 0
  private pitchTarget = 0
  // About 0.2 s to turn the head: a quick turn, then a hold.
  private readonly yaw = new Spring(20)
  private readonly pitch = new Spring(20)
  private seed = 4242

  private random(): number {
    this.seed = (this.seed * 16807) % 2147483647
    return this.seed / 2147483647
  }

  /** Forgets any action and holds the head forward, as after landing. */
  reset(): void {
    this.action = null
    this.still = 0
    this.nextAction = IDLE.firstAction
    this.yaw.set(0)
    this.pitch.set(0)
    this.yawTarget = 0
    this.pitchTarget = 0
  }

  /** Starts `action` now, for review; `side` picks the wing for a mantle or preen. */
  start(action: IdleAction, side = 1): void {
    this.action = action
    this.side = side
    this.time = 0
  }

  /**
   * Advances `dt` seconds. `moving` stops actions and holds the head
   * forward; `look` is a point of interest as degrees left (+) of the heading
   * and up (+), or null.
   */
  update(dt: number, moving: boolean, look: { yaw: number; pitch: number } | null): void {
    this.clock += dt
    this.still = moving ? 0 : this.still + dt
    if (this.action) {
      this.time += dt
      if (this.time >= IDLE.length[this.action] || moving) {
        this.action = null
        this.nextAction = this.clock + IDLE.actionEvery[0] + this.random() * (IDLE.actionEvery[1] - IDLE.actionEvery[0])
      }
    } else if (!moving && this.still > IDLE.firstAction && this.clock >= this.nextAction) {
      this.start(IDLE_ACTIONS[Math.floor(this.random() * IDLE_ACTIONS.length)]!, this.random() < 0.5 ? 1 : -1)
    }
    if (this.clock >= this.nextTurn) {
      this.nextTurn = this.clock + IDLE.turnEvery[0] + this.random() * (IDLE.turnEvery[1] - IDLE.turnEvery[0])
      // Mostly a look aside at the valley, sometimes straight ahead; never down at the ground or up at the sky.
      const r = this.random()
      this.yawTarget = r < 0.2 ? 0 : (this.random() * 2 - 1) * IDLE.turnAside
      this.pitchTarget = (this.random() * 2 - 1) * IDLE.pitchLevel
    }
    let yaw = moving ? 0 : this.yawTarget
    let pitch = moving ? 0 : this.pitchTarget
    if (look) {
      yaw = clamp(look.yaw, -120, 120)
      pitch = clamp(look.pitch, -IDLE.pitchLevel, IDLE.pitchLevel)
    }
    this.yaw.to(yaw, dt)
    this.pitch.to(pitch, dt)
  }

  /** Adds the head turn, the action under way and the wind's stir to `pose`. `wind` is 0 calm to 1 a storm. */
  apply(pose: BirdPose, wind: number): void {
    const yaw = this.yaw.value
    pose.neckYaw += yaw * 0.3
    pose.headYaw += yaw * 0.7
    pose.headPitch += this.pitch.value
    const t = this.clock
    // Feathers stir in the wind: the tail twists and fans a little, the folded wingtips lift.
    const gust = clamp(wind, 0, 1)
    const stir = Math.sin(t * 2.3) * 0.5 + Math.sin(t * 5.7 + 1.3) * 0.3 + Math.sin(t * 11.1 + 0.4) * 0.2
    pose.tail.twist += stir * 5 * gust
    pose.tail.fan = clamp(pose.tail.fan + Math.abs(stir) * 0.08 * gust, 0, 1)
    pose.wingL.tipLift += stir * 3 * gust
    pose.wingR.tipLift -= stir * 3 * gust
    pose.roll += stir * 1.2 * gust
    if (!this.action) return
    const length = IDLE.length[this.action]
    const into = this.time
    const env = smoothstep(0, 0.35, into) * (1 - smoothstep(length - 0.4, length, into))
    const s = this.side
    switch (this.action) {
      case 'warble': {
        for (const wing of [pose.wingL, pose.wingR]) {
          wing.fold -= 0.6 * env
          wing.lift += 78 * env
          wing.sweep += 54 * env
          wing.twist += 112 * env
          wing.elbow += 10 * env
          wing.spread += 0.5 * env
        }
        pose.pitch -= 6 * env
        pose.neckPitch -= 10 * env
        pose.tail.fan = clamp(pose.tail.fan + 0.35 * env, 0, 1)
        break
      }
      case 'mantle': {
        const wing = s === 1 ? pose.wingL : pose.wingR
        const leg = s === 1 ? pose.legL : pose.legR
        wing.fold -= 0.72 * env
        wing.sweep += 44 * env
        wing.lift += 2 * env
        wing.twist += 106 * env
        wing.spread += 0.7 * env
        // The leg on the same side stretches back along the opened wing.
        leg.hip -= 38 * env
        leg.knee -= 25 * env
        leg.ankle -= 35 * env
        leg.grip += 0.6 * env
        pose.tail.yaw += 12 * s * env
        pose.tail.fan = clamp(pose.tail.fan + 0.45 * env, 0, 1)
        pose.roll -= 4 * s * env
        break
      }
      case 'preen': {
        // The head turns back into the shoulder and nibbles at the plumage.
        pose.neckYaw += (50 * s - yaw * 0.3) * env
        pose.headYaw += (105 * s - yaw * 0.7) * env
        pose.headPitch += (-34 - this.pitch.value + Math.sin(into * 14) * 4) * env
        pose.neckPitch -= 14 * env
        pose.neckS += 0.3 * env
        const wing = s === 1 ? pose.wingL : pose.wingR
        wing.lift += 6 * env
        wing.fold -= 0.06 * env
        break
      }
    }
  }
}
