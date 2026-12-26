/**
 * The eagle's take-off, in three kinds: from a high place it leans out,
 * drops and opens its wings; from flat ground it takes a few quickening
 * steps, a two-footed bound and hard deep beats; from a moving carrier (a
 * train roof) it springs up with hard beats in the carrier's frame, so it
 * keeps the carrier's speed. Small birds get 80 to 95 % of their take-off
 * speed from the legs (Earls 2000; Provini et al. 2012); the eagle's own
 * steps, beat count and time to flying speed are not published (Unknown), so
 * they are chosen. Pure, no three.js, tested in Node (`npm run test:bird`).
 *
 * Positions are of the body's middle, in the frame of the surface the eagle
 * stands on. Units: metres, seconds, m/s, radians. Headings as in `flight.ts`.
 */
import type { FrameFloor } from './approach'
import { STAND_HEIGHT } from './pose'
import type { Vec3 } from './vec'

export type TakeoffKind = 'drop' | 'run' | 'carrier'

export const TAKEOFF = {
  /** A drop needs the floor to fall this far, metres, within `dropAhead` metres of the feet. */
  dropNeed: 4,
  dropAhead: 9,
  /** Seconds of crouch and lean before the push, and of turning to the way out. */
  crouch: 0.3,
  /** Drop: push off speed forward and up, m/s; then seconds to flying speed, the way it falls, metres, and its speed and path there. */
  dropPush: [2.6, 1.3] as const,
  dropTime: 1.9,
  dropAhead2: 19,
  dropFall: 6,
  dropSpeed: 12,
  dropPath: -0.24,
  dropBeats: 2,
  /** Run: steps, seconds each, the speed reached, m/s, and the bound's upward speed. */
  steps: 3,
  stepTime: 0.24,
  runSpeed: 2.4,
  boundUp: 2.6,
  /** Run and carrier: seconds from the bound to flying speed, how far and how high it gets there, metres, the speed and climb there. */
  climbTime: 2.4,
  climbAhead: 20,
  climbUp: 4.5,
  climbSpeed: 10.5,
  climbPath: 0.18,
  /** Wingbeats a second taking off: the hard end of the eagle's range (Gupta et al. 2024: 2.2 to 2.8 Hz). */
  beatRate: 2.8,
  /** Metres the path keeps above the floor once airborne, after the first half second. */
  clearance: 1,
  /** Seconds the legs take to push the body from the crouch to the take-off speed. */
  pushTime: 0.15,
  /** How deep the crouch goes, metres. */
  crouchDepth: 0.07,
} as const

export interface TakeoffPlan {
  kind: TakeoffKind
  heading: number
  /** Heading the eagle stood at; it turns to `heading` while it crouches. */
  from: number
  /** Seconds to the moment the feet leave the surface, and in all. */
  push: number
  duration: number
  /** Where the eagle stood (the surface under its middle). */
  start: Vec3
  /** The airborne path: Hermite ends and velocities over `duration - push` seconds. */
  p0: Vec3
  v0: Vec3
  p1: Vec3
  v1: Vec3
  /** Seconds of wingbeats, from `beatFrom` to `beatTo`. */
  beatFrom: number
  beatTo: number
}

export interface TakeoffSample {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  heading: number
  climb: number
  speed: number
  /** 0 to 1: the crouch before the push, and the share of the flight pose (wings and body) over the standing one. */
  crouch: number
  air: number
  /** Legs pushing off, 0 to 1, peaking as the feet leave. */
  push: number
  /** Run steps: which foot swings (0 left) and how far, 0 to 1, or -1 when not stepping. */
  stepFoot: number
  stepSwing: number
  /** Wingbeat amplitude and phase, 0 the top of the stroke. */
  flap: number
  flapPhase: number
  /** True once the plan is flown through. */
  done: boolean
}

export function newTakeoffSample(): TakeoffSample {
  return { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, heading: 0, climb: 0, speed: 0, crouch: 0, air: 0, push: 0, stepFoot: -1, stepSwing: 0, flap: 0, flapPhase: 0, done: false }
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

function wrap(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a))
}

/** The heading among eight whose floor falls most within `TAKEOFF.dropAhead` metres, and how far it falls. */
function openSide(floor: FrameFloor, x: number, y: number, z: number, heading: number): { heading: number; fall: number } {
  let best = heading
  let fall = -Infinity
  for (let k = 0; k < 8; k++) {
    const h = heading + (k * Math.PI) / 4
    let lowest = Infinity
    for (const r of [3, 6, TAKEOFF.dropAhead]) lowest = Math.min(lowest, floor(x + Math.sin(h) * r, z + Math.cos(h) * r))
    // Straight ahead wins a tie, so the eagle turns only when it must.
    const drop = y - lowest - (k === 0 ? 0 : 0.5)
    if (drop > fall) {
      fall = drop
      best = h
    }
  }
  return { heading: wrap(best), fall }
}

function build(kind: TakeoffKind, start: Vec3, from: number, heading: number, carrierSpeed: number): TakeoffPlan {
  const t = TAKEOFF
  const fx = Math.sin(heading)
  const fz = Math.cos(heading)
  const body: Vec3 = [start[0], start[1] + STAND_HEIGHT, start[2]]
  if (kind === 'drop') {
    const push = t.crouch
    const speed = t.dropSpeed
    return {
      kind, heading, from, push, duration: push + t.dropTime, start,
      p0: [body[0] + fx * t.dropPush[0] * t.pushTime * 0.5, body[1], body[2] + fz * t.dropPush[0] * t.pushTime * 0.5],
      v0: [fx * t.dropPush[0], t.dropPush[1], fz * t.dropPush[0]],
      p1: [body[0] + fx * t.dropAhead2, body[1] - t.dropFall, body[2] + fz * t.dropAhead2],
      v1: [fx * speed * Math.cos(t.dropPath), speed * Math.sin(t.dropPath), fz * speed * Math.cos(t.dropPath)],
      beatFrom: push - 0.05, beatTo: push - 0.05 + t.dropBeats / t.beatRate,
    }
  }
  const run = kind === 'run'
  const stepping = run ? t.steps * t.stepTime : 0
  const push = (run ? 0.15 : t.crouch) + stepping
  const ran = run ? 0.5 * t.runSpeed * stepping : 0
  // The legs lift the body half the bound's speed times the push before the feet leave.
  const p0: Vec3 = [body[0] + fx * ran, body[1] + t.boundUp * t.pushTime * 0.5, body[2] + fz * ran]
  // On a carrier the eagle already has the carrier's airspeed; it adds only what it lacks.
  const forward = run ? t.climbSpeed : Math.max(1, t.climbSpeed - carrierSpeed)
  const ahead = run ? t.climbAhead : Math.max(2, t.climbAhead * (forward / t.climbSpeed))
  return {
    kind, heading, from, push, duration: push + t.climbTime, start,
    p0,
    v0: [fx * (run ? t.runSpeed : 0.4), t.boundUp, fz * (run ? t.runSpeed : 0.4)],
    p1: [p0[0] + fx * ahead, p0[1] + t.climbUp, p0[2] + fz * ahead],
    v1: [fx * forward * Math.cos(t.climbPath), Math.max(forward, 6) * Math.sin(t.climbPath), fz * forward * Math.cos(t.climbPath)],
    beatFrom: push - (run ? 0.3 : 0.2), beatTo: push + t.climbTime - 0.35,
  }
}

function airClear(plan: TakeoffPlan, floor: FrameFloor): boolean {
  const s = newTakeoffSample()
  for (let time = plan.push + 0.5; time <= plan.duration; time += 0.1) {
    sampleTakeoff(plan, time, s)
    if (s.y < floor(s.x, s.z) + TAKEOFF.clearance) return false
  }
  return true
}

/**
 * Plans the take-off of an eagle standing at `start` facing `heading`. On
 * a carrier moving at `carrierSpeed` m/s it springs up with beats; else from
 * a high place it drops toward the side where the floor falls away, or
 * toward `toward` (radians) when given and that drop is clear; else it
 * runs out, turned toward the most open side when the way ahead is blocked.
 */
export function planTakeoff(start: Vec3, heading: number, floor: FrameFloor, carrier: boolean, carrierSpeed = 0, toward?: number): TakeoffPlan {
  if (carrier) return build('carrier', start, heading, heading, carrierSpeed)
  if (toward !== undefined) {
    const drop = build('drop', start, heading, toward, 0)
    if (airClear(drop, floor)) return drop
  }
  const open = openSide(floor, start[0], start[1], start[2], heading)
  if (open.fall >= TAKEOFF.dropNeed) {
    const drop = build('drop', start, heading, open.heading, 0)
    if (airClear(drop, floor)) return drop
  }
  const ahead = build('run', start, heading, heading, 0)
  if (airClear(ahead, floor)) return ahead
  for (let k = 1; k < 8; k++) {
    const turned = build('run', start, heading, wrap(heading + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 4)), 0)
    if (airClear(turned, floor)) return turned
  }
  return ahead
}

/** Writes where the eagle is `time` seconds into `plan` into `out`. */
export function sampleTakeoff(plan: TakeoffPlan, time: number, out: TakeoffSample): TakeoffSample {
  const t = TAKEOFF
  out.done = time >= plan.duration
  out.heading = plan.from + wrap(plan.heading - plan.from) * smoothstep(0, Math.max(plan.push * 0.6, 0.2), time)
  const pushFrom = plan.push - t.pushTime
  out.crouch = plan.kind === 'run'
    ? smoothstep(0, 0.15, time) * (1 - smoothstep(0.15, 0.3, time)) * 0.5
    : smoothstep(0, pushFrom * 0.8, time) * (1 - smoothstep(pushFrom, plan.push, time))
  out.push = smoothstep(pushFrom, plan.push, time) * (1 - smoothstep(plan.push, plan.push + 0.35, time))
  out.air = smoothstep(plan.push - 0.2, plan.push + 0.45, time)
  out.stepFoot = -1
  out.stepSwing = 0
  if (time < pushFrom) {
    groundAt(plan, time, out)
    if (plan.kind === 'run' && time > 0.15) {
      const step = (time - 0.15) / t.stepTime
      out.stepFoot = Math.floor(step) % 2
      out.stepSwing = step - Math.floor(step)
    }
  } else if (time < plan.push) {
    // The legs push the body from where it stands to the airborne path's start, matching its speed there.
    groundAt(plan, pushFrom, out)
    const a: Vec3 = [out.x, out.y, out.z]
    const va: Vec3 = [out.vx, out.vy, out.vz]
    hermite(a, va, plan.p0, plan.v0, t.pushTime, (time - pushFrom) / t.pushTime, out)
  } else if (time <= plan.duration) hermite(plan.p0, plan.v0, plan.p1, plan.v1, plan.duration - plan.push, (time - plan.push) / (plan.duration - plan.push), out)
  else {
    // Past the end the path runs straight on, so the frame that hands over to flight moves its full step.
    const over = time - plan.duration
    out.x = plan.p1[0] + plan.v1[0] * over
    out.y = plan.p1[1] + plan.v1[1] * over
    out.z = plan.p1[2] + plan.v1[2] * over
    out.vx = plan.v1[0]
    out.vy = plan.v1[1]
    out.vz = plan.v1[2]
  }
  const ground = Math.hypot(out.vx, out.vz)
  out.speed = Math.hypot(ground, out.vy)
  out.climb = Math.atan2(out.vy, Math.max(ground, 1e-3))
  out.flap = smoothstep(plan.beatFrom - 0.1, plan.beatFrom + 0.1, time) * (1 - smoothstep(plan.beatTo - 0.2, plan.beatTo + 0.15, time))
  // Each burst starts at the top of a stroke, so the first downstroke meets the push.
  out.flapPhase = (((time - plan.beatFrom) * t.beatRate) % 1 + 1) % 1
  return out
}

/** Standing, crouching or running, before the push. */
function groundAt(plan: TakeoffPlan, time: number, out: TakeoffSample): void {
  const t = TAKEOFF
  const fx = Math.sin(plan.heading)
  const fz = Math.cos(plan.heading)
  let ran = 0
  let speed = 0
  let crouch = 0
  if (plan.kind === 'run') {
    const into = Math.max(0, time - 0.15)
    const accel = t.runSpeed / (t.steps * t.stepTime)
    ran = 0.5 * accel * into * into
    speed = accel * into
  } else crouch = smoothstep(0, (plan.push - t.pushTime) * 0.8, time)
  out.x = plan.start[0] + fx * ran
  out.y = plan.start[1] + STAND_HEIGHT - t.crouchDepth * crouch
  out.z = plan.start[2] + fz * ran
  out.vx = fx * speed
  out.vy = 0
  out.vz = fz * speed
}

/** A cubic from `a` moving at `va` to `b` moving at `vb` over `span` seconds, at share `u`; writes position and velocity. */
function hermite(a: Vec3, va: Vec3, b: Vec3, vb: Vec3, span: number, u: number, out: TakeoffSample): void {
  const c = clamp(u, 0, 1)
  const c2 = c * c
  const c3 = c2 * c
  const h00 = 2 * c3 - 3 * c2 + 1
  const h10 = c3 - 2 * c2 + c
  const h01 = -2 * c3 + 3 * c2
  const h11 = c3 - c2
  const d00 = (6 * c2 - 6 * c) / span
  const d10 = 3 * c2 - 4 * c + 1
  const d01 = (-6 * c2 + 6 * c) / span
  const d11 = 3 * c2 - 2 * c
  out.x = h00 * a[0] + h10 * va[0] * span + h01 * b[0] + h11 * vb[0] * span
  out.y = h00 * a[1] + h10 * va[1] * span + h01 * b[1] + h11 * vb[1] * span
  out.z = h00 * a[2] + h10 * va[2] * span + h01 * b[2] + h11 * vb[2] * span
  out.vx = d00 * a[0] + d10 * va[0] + d01 * b[0] + d11 * vb[0]
  out.vy = d00 * a[1] + d10 * va[1] + d01 * b[1] + d11 * vb[1]
  out.vz = d00 * a[2] + d10 * va[2] + d01 * b[2] + d11 * vb[2]
}
