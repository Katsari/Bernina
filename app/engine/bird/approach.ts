/**
 * The eagle's own landing approach, as raptors fly it (KleinHeerenbrink et
 * al. 2022): a dive to below the spot, then a gliding swoop up that bleeds
 * the speed off so the stall comes at the spot, with the flare (wings
 * forward, tail fanned, legs reaching) over the last second and the feet
 * placed in the last quarter second. The path is two cubic curves with a
 * speed along them, planned in the spot's frame (origin at the surface the
 * feet go on, Y up), so a moving spot only moves the frame. Pure, no
 * three.js, tested in Node (`npm run test:bird`).
 *
 * Units: metres, seconds, m/s, radians. Headings as in `flight.ts`.
 */
import type { Vec3 } from './vec'

export const APPROACH = {
  /** Share of the horizontal distance the swoop up covers: the dive ends at 61 % (KleinHeerenbrink et al. 2022). */
  swoopShare: 0.39,
  swoopShortest: 7,
  swoopLongest: 30,
  /** Dip below the spot as a share of the distance (3.2 % in Harris' hawks), with a floor and cap for a 2 m eagle, metres. */
  dipShare: 0.035,
  dipLeast: 1,
  dipMost: 3.5,
  /** Climb angle at touchdown, radians: the swoop still rising into the spot. */
  touchClimb: 0.38,
  /** Speed at touchdown relative to the spot, m/s (2.3 to 2.5 in Harris' hawks). */
  touchSpeed: 2.2,
  /** Speed limits at the bottom of the dip, m/s. */
  dipSlowest: 9,
  dipFastest: 17,
  /** Share of the dive's height that turns into speed; the rest goes to drag. */
  diveGain: 0.55,
  /** The body's middle at touchdown, from the feet: behind them as the legs reach forward, and above them, metres. */
  touchBack: 0.1,
  touchUp: 0.34,
  /** Seconds before touchdown the flare starts and is full, the legs start and finish reaching forward, and the feet go to the surface. */
  flareStart: 1.1,
  flareFull: 0.35,
  reachStart: 0.55,
  reachFull: 0.2,
  plantStart: 0.25,
  /** Above this dip speed the eagle brakes with a few deep beats before the flare, m/s; their rate and window before touchdown, seconds. */
  beatSpeed: 12,
  beatRate: 2.4,
  beatFrom: 1.75,
  beatTo: 0.6,
  /** Metres the body keeps above the floor, easing to `skim` over the last `skimWindow` seconds as it comes in low, and free in the last `touchWindow`. */
  clearance: 0.7,
  skim: 0.2,
  skimWindow: 2,
  touchWindow: 0.35,
  /** Largest turn from the straight line in to a spot's own approach heading, radians. */
  bendLimit: 1.05,
} as const

const G = 9.81
const SAMPLES = 96

/** Height of the floor at (x, z) in the spot's frame, for the clearance check. */
export type FrameFloor = (x: number, z: number) => number

/** Changes to the usual approach for a spot that needs it. */
export interface ApproachShape {
  /** Times the usual dip; below 0 the swoop ends coming down onto the spot, as onto a train roof under its wires. */
  dipScale: number
  /** Climb angle at touchdown, radians. */
  touchClimb: number
}

const USUAL: ApproachShape = { dipScale: 1, touchClimb: APPROACH.touchClimb }

export interface ApproachPlan {
  /** Seconds from the start to touchdown. */
  duration: number
  /** Heading at touchdown. */
  heading: number
  /** Speed at the bottom of the dip, m/s, and whether the eagle brakes with beats. */
  dipSpeed: number
  beats: boolean
  /** Cubic control points, dive then swoop, four points each. */
  readonly points: Vec3[]
  /** Per curve: arc length, speed and time at each of `SAMPLES + 1` curve parameters. */
  readonly arc: Float64Array[]
  readonly speed: Float64Array[]
  readonly time: Float64Array[]
}

export interface ApproachSample {
  /** Body middle in the spot's frame, metres, and its velocity and acceleration there. */
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  ax: number
  ay: number
  az: number
  speed: number
  heading: number
  climb: number
  /** Bank from the turn, right wing down (+). */
  bank: number
  /** 0 to 1: the flare, the legs reaching forward, the feet going to the surface. */
  flare: number
  reach: number
  plant: number
  /** Braking beat amplitude 0 to 1 and the beat's phase, 0 the top of the stroke. */
  flap: number
  flapPhase: number
  /** Seconds left to touchdown, 0 once there. */
  left: number
}

export function newApproachSample(): ApproachSample {
  return { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ax: 0, ay: 0, az: 0, speed: 0, heading: 0, climb: 0, bank: 0, flare: 0, reach: 0, plant: 0, flap: 0, flapPhase: 0, left: 0 }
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

function bezier(p: Vec3[], k: number, t: number, out: Vec3): Vec3 {
  const a = p[k]!
  const b = p[k + 1]!
  const c = p[k + 2]!
  const d = p[k + 3]!
  const u = 1 - t
  const w0 = u * u * u
  const w1 = 3 * u * u * t
  const w2 = 3 * u * t * t
  const w3 = t * t * t
  out[0] = a[0] * w0 + b[0] * w1 + c[0] * w2 + d[0] * w3
  out[1] = a[1] * w0 + b[1] * w1 + c[1] * w2 + d[1] * w3
  out[2] = a[2] * w0 + b[2] * w1 + c[2] * w2 + d[2] * w3
  return out
}

function tangent(p: Vec3[], k: number, t: number, out: Vec3): Vec3 {
  const a = p[k]!
  const b = p[k + 1]!
  const c = p[k + 2]!
  const d = p[k + 3]!
  const u = 1 - t
  for (let i = 0; i < 3; i++) out[i] = 3 * u * u * (b[i]! - a[i]!) + 6 * u * t * (c[i]! - b[i]!) + 3 * t * t * (d[i]! - c[i]!)
  return out
}

/**
 * Plans the approach from `start` moving at `velocity` (both in the spot's
 * frame) to touchdown heading along `approach`, or straight in when it is
 * NaN or too far round. `floor` checks the path stays clear of the ground;
 * when it does not, the plan tries other headings and a shallower dip, and
 * returns null when none is clear.
 */
export function planApproach(start: Vec3, velocity: Vec3, approach: number, floor: FrameFloor | null = null, shape: ApproachShape = USUAL): ApproachPlan | null {
  const direct = Math.atan2(-start[0], -start[2])
  let wanted = direct
  if (!Number.isNaN(approach)) wanted = direct + clamp(wrap(approach - direct), -APPROACH.bendLimit, APPROACH.bendLimit)
  // Where no dip fits, as onto flat open ground, the eagle glides in from just above and flares.
  for (const dip of [1, 0.5, 0.15, -0.35]) {
    for (const turn of [0, 0.5, -0.5, 1, -1]) {
      const scale = shape.dipScale * dip
      const plan = buildPlan(start, velocity, wrap(wanted + turn * 0.6), scale, scale < 0 ? Math.min(shape.touchClimb, -0.06) : shape.touchClimb)
      if (plan && (!floor || pathClear(plan, floor))) return plan
    }
  }
  return null
}

function buildPlan(start: Vec3, velocity: Vec3, heading: number, dipScale: number, touchClimb: number): ApproachPlan | null {
  const a = APPROACH
  const ux = Math.sin(heading)
  const uz = Math.cos(heading)
  const distance = Math.hypot(start[0], start[2])
  const swoop = clamp(distance * a.swoopShare, a.swoopShortest, Math.min(a.swoopLongest, distance * 0.75))
  const dip = clamp(distance * a.dipShare, a.dipLeast, a.dipMost) * dipScale
  const touch: Vec3 = [-ux * a.touchBack, a.touchUp, -uz * a.touchBack]
  const bottom: Vec3 = [touch[0] - ux * swoop, touch[1] - dip, touch[2] - uz * swoop]
  // The dip must lie ahead of the eagle along the way in, or the dive would double back.
  if ((bottom[0] - start[0]) * ux + (bottom[2] - start[2]) * uz < 2) return null
  const v0 = Math.hypot(velocity[0], velocity[1], velocity[2])
  if (v0 < 1) return null
  const diveLength = Math.hypot(bottom[0] - start[0], bottom[1] - start[1], bottom[2] - start[2])
  const swoopLength = Math.hypot(swoop, dip)
  const dipSpeed = clamp(Math.sqrt(v0 * v0 + 2 * G * a.diveGain * Math.max(0, start[1] - bottom[1])), a.dipSlowest, a.dipFastest)
  const cosTouch = Math.cos(touchClimb)
  const sinTouch = Math.sin(touchClimb)
  // The last handle never reaches past the bottom's height, so the swoop only rises (or only falls) after it.
  const rise = touch[1] - bottom[1]
  const handle = Math.abs(sinTouch) > 1e-3 && rise * sinTouch > 0 ? Math.min(swoopLength / 3, (rise / sinTouch) * 0.8) : swoopLength / 3
  const points: Vec3[] = [
    [start[0], start[1], start[2]],
    [start[0] + (velocity[0] / v0) * diveLength / 3, start[1] + (velocity[1] / v0) * diveLength / 3, start[2] + (velocity[2] / v0) * diveLength / 3],
    // Level along the way in at the bottom of the dip, so the dive flows into the swoop.
    [bottom[0] - ux * diveLength / 3, bottom[1], bottom[2] - uz * diveLength / 3],
    bottom,
    bottom,
    [bottom[0] + ux * swoopLength / 3, bottom[1], bottom[2] + uz * swoopLength / 3],
    [touch[0] - ux * cosTouch * handle, touch[1] - sinTouch * handle, touch[2] - uz * cosTouch * handle],
    touch,
  ]
  const arc: Float64Array[] = []
  const speed: Float64Array[] = []
  const time: Float64Array[] = []
  const p: Vec3 = [0, 0, 0]
  const q: Vec3 = [0, 0, 0]
  let clock = 0
  for (let k = 0; k < 2; k++) {
    const s = new Float64Array(SAMPLES + 1)
    for (let i = 1; i <= SAMPLES; i++) {
      bezier(points, k * 4, (i - 1) / SAMPLES, p)
      bezier(points, k * 4, i / SAMPLES, q)
      s[i] = s[i - 1]! + Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])
    }
    const length = s[SAMPLES]!
    const v = new Float64Array(SAMPLES + 1)
    const t = new Float64Array(SAMPLES + 1)
    for (let i = 0; i <= SAMPLES; i++) {
      const u = s[i]! / length
      // The dive gathers speed smoothly; the swoop sheds it slowly at first and fastest at the end, as the stall comes on.
      v[i] = k === 0 ? v0 + (dipSpeed - v0) * smoothstep(0, 1, u) : dipSpeed + (a.touchSpeed - dipSpeed) * u * u * (2 - u)
      if (i > 0) clock += (s[i]! - s[i - 1]!) / ((v[i]! + v[i - 1]!) / 2)
      t[i] = clock
    }
    arc.push(s)
    speed.push(v)
    time.push(t)
  }
  return { duration: clock, heading, dipSpeed, beats: dipSpeed > a.beatSpeed, points, arc, speed, time }
}

function pathClear(plan: ApproachPlan, floor: FrameFloor): boolean {
  const s = newApproachSample()
  for (let t = 0; t < plan.duration; t += 0.08) {
    sampleApproach(plan, t, s)
    const a = APPROACH
    const gap = s.left > a.touchWindow ? a.skim + (a.clearance - a.skim) * smoothstep(a.touchWindow, a.skimWindow, s.left) : -0.05
    if (s.y < floor(s.x, s.z) + gap) return false
  }
  return true
}

const pos: Vec3 = [0, 0, 0]
const dir: Vec3 = [0, 0, 0]

/** Where along the plan the body is at `t` seconds: curve, parameter and speed. */
function locate(plan: ApproachPlan, t: number): { k: number; u: number; v: number } {
  const clamped = clamp(t, 0, plan.duration)
  const k = clamped <= plan.time[0]![SAMPLES]! ? 0 : 1
  const times = plan.time[k]!
  let lo = 0
  let hi = SAMPLES
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (times[mid]! <= clamped) lo = mid
    else hi = mid
  }
  const span = times[hi]! - times[lo]!
  const f = span > 0 ? (clamped - times[lo]!) / span : 0
  const speeds = plan.speed[k]!
  return { k, u: (lo + f) / SAMPLES, v: speeds[lo]! + (speeds[hi]! - speeds[lo]!) * f }
}

function velocityAt(plan: ApproachPlan, t: number, out: Vec3): Vec3 {
  const at = locate(plan, t)
  tangent(plan.points, at.k * 4, at.u, out)
  const n = Math.hypot(out[0], out[1], out[2]) || 1
  out[0] *= at.v / n
  out[1] *= at.v / n
  out[2] *= at.v / n
  return out
}

const before: Vec3 = [0, 0, 0]
const after: Vec3 = [0, 0, 0]

/** Writes where the eagle is `t` seconds into `plan`, how it moves and how far into the flare, into `out`. */
export function sampleApproach(plan: ApproachPlan, t: number, out: ApproachSample): ApproachSample {
  const a = APPROACH
  const at = locate(plan, t)
  bezier(plan.points, at.k * 4, at.u, pos)
  velocityAt(plan, t, dir)
  out.x = pos[0]
  out.y = pos[1]
  out.z = pos[2]
  out.vx = dir[0]
  out.vy = dir[1]
  out.vz = dir[2]
  const h = 0.02
  velocityAt(plan, t - h, before)
  velocityAt(plan, t + h, after)
  out.ax = (after[0] - before[0]) / (2 * h)
  out.ay = (after[1] - before[1]) / (2 * h)
  out.az = (after[2] - before[2]) / (2 * h)
  out.speed = at.v
  const ground = Math.hypot(dir[0], dir[2])
  out.left = Math.max(0, plan.duration - t)
  // Slow at the end, the heading is the way in, not the last wobble of the velocity.
  const moving = Math.atan2(dir[0], dir[2])
  out.heading = moving + wrap(plan.heading - moving) * smoothstep(0.6, 0.1, out.left)
  out.climb = Math.atan2(dir[1], ground)
  // Bank from the sideways pull: + where the path bends right, toward smaller headings.
  const side = ground > 1e-3 ? (out.ax * dir[2] - out.az * dir[0]) / ground : 0
  out.bank = clamp(Math.atan2(-side, G), -0.9, 0.9) * smoothstep(0.2, 1.2, out.left)
  out.flare = smoothstep(a.flareStart, a.flareFull, out.left)
  out.reach = smoothstep(a.reachStart, a.reachFull, out.left)
  out.plant = smoothstep(a.plantStart, 0, out.left)
  if (plan.beats) {
    const window = smoothstep(a.beatFrom, a.beatFrom - 0.25, out.left) * smoothstep(a.beatTo - 0.25, a.beatTo, out.left)
    out.flap = window
    // The beats end at the bottom of a downstroke as the flare takes over.
    out.flapPhase = (((0.5 + a.beatRate * (t - (plan.duration - a.beatTo))) % 1) + 1) % 1
  } else {
    out.flap = 0
    out.flapPhase = 0
  }
  return out
}
