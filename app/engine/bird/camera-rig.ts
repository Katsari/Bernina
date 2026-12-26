/**
 * The eagle's two cameras, as pure math: the follow camera behind and a
 * little above the eagle, and the back view mounted over its shoulders
 * looking forward over its head. Both are springs on the eagle's own frame,
 * so they never fall behind a stooping eagle, never steer it, and never
 * pass through the ground. Around a landing the follow camera pulls back
 * and rises so the spot stays in view, orbits as the player turns it while
 * the eagle stands, and eases back behind after the take-off; every change
 * of mode blends from where the camera was, so it never jumps.
 *
 * Units: metres, seconds, radians; `fov` in degrees. World axes: Y up;
 * headings as in `flight.ts`.
 */
import { curveAt, type Knots } from './curve'
import type { EagleState } from './flight'

export type EagleView = 'follow' | 'back'
export const EAGLE_VIEWS: readonly EagleView[] = ['follow', 'back']

/** The weather's share of the camera's feel: 0 calm to 1 a storm; `steady` when the player asks for reduced motion, which stops all shaking. */
export interface CameraWeather {
  turbulence: number
  steady?: boolean
}

const CALM: CameraWeather = { turbulence: 0 }

/** What the camera frames: the eagle flying, flying in to land at `spot`, or standing. */
export type CameraMode = 'flight' | 'approach' | 'ground'

export interface CameraFocus {
  mode: CameraMode
  /** The landing spot, world metres, while approaching. */
  spot: { x: number; y: number; z: number } | null
  /** The player's turn of the orbit while standing, radians this frame: round to the left (+) and up (+). */
  orbitYaw: number
  orbitPitch: number
  /** While the eagle walks or runs on the ground, its heading in world radians, which the orbit swings round behind; null when it stands. */
  walkHeading: number | null
  /** On the ground, metres the body rides over its standing height as it steps and bounds; the orbit follows only its slow part. */
  gaitBob?: number
}

const FLYING: CameraFocus = { mode: 'flight', spot: null, orbitYaw: 0, orbitPitch: 0, walkHeading: null }

export interface CameraPose {
  x: number
  y: number
  z: number
  /** The point the camera looks at. */
  lookX: number
  lookY: number
  lookZ: number
  /** Roll about the view axis, right side down (+). */
  roll: number
  /** Vertical field of view, degrees. */
  fov: number
}

export const EAGLE_CAMERA = {
  /** Follow: metres behind at trim speed, and more per m/s faster, up to `farthest`. At 4 m and 60 degrees the gliding eagle spans about a quarter of a 16:9 frame. */
  distance: 4,
  distancePerSpeed: 0.03,
  farthest: 6,
  /** Metres behind in a full stoop. */
  stoopDistance: 3,
  /** Metres above the eagle's line of flight. */
  height: 0.95,
  /** Metres ahead of the eagle the follow camera looks, and above it, so the eagle sits low in the frame with the way ahead clear. */
  lookAhead: 6,
  lookUp: 0.55,
  /** How fast the follow camera swings round after the eagle's heading and path, per second. */
  swing: 2.4,
  /** How fast its offset settles, per second. */
  settle: 6,
  /** Share of the bank the follow camera rolls with, rising to `rollShareFast` over `rollFast` m/s. */
  rollShare: 0.3,
  rollShareFast: 0.5,
  rollFast: [20, 30] as readonly [number, number],
  /** Field of view at trim speed, degrees; `fovBySpeed` scales it by airspeed (m/s). */
  fov: 60,
  fovBySpeed: [[9, 55], [10.5, 56], [13.5, 60], [19, 66], [26, 71], [36, 76], [50, 79], [80, 82]] as Knots,
  /** Degrees the view widens for a moment on a tailwind, a thread or the start of a stoop, less on a burst, and the seconds it takes to fade. */
  kick: 4,
  kickBurst: 3,
  kickFade: 0.25,
  /** Metres the follow camera falls back per m/s² of speeding up, at most `accelMost`, coming back in at `accelSpring` a second. */
  accelDistance: 0.6,
  accelMost: 2,
  accelSpring: 3,
  /** Within `lowAbove` metres of the ground the camera drops to `lowHeight` metres over the line of flight and looks `lowDip` degrees lower. */
  lowAbove: 25,
  lowHeight: 0.4,
  lowDip: 4,
  /** Low over the ground, metres the line of sight to the eagle keeps from the floor, and how much less the early pull-in asks than `floorGap`. */
  lowGap: 0.3,
  lowGapCut: 1.2,
  /** Buffeting from `buffetSpeed` m/s: shakes at `buffetHz` (two rates), `buffetScale` metres times (speed / 20)², times `buffetCalm` plus `buffetStorm` times the weather's turbulence, at most `buffetMost` metres. */
  buffetSpeed: 15,
  buffetHz: [6.3, 11.7] as readonly [number, number],
  buffetScale: 0.004,
  buffetMost: 0.05,
  buffetCalm: 0.6,
  buffetStorm: 0.8,
  /** Close over the ground, fast: metres of shake at `groundNear` metres or lower, gone by `groundFar`, growing over `groundSpeed` m/s; within `buffetMost` with the rest. */
  groundShake: 0.02,
  groundNear: 3,
  groundFar: 12,
  groundSpeed: [18, 32] as readonly [number, number],
  /** Back view: the eye over the shoulders, behind and above the head, in the eagle's frame (+Z forward, +Y up, +X left). */
  mount: { x: 0, y: 0.34, z: -0.42 },
  /** Degrees the back view looks down from the flight path, to show the head and back. */
  mountDip: 7,
  /** Share of the bank the back view rolls with. */
  mountRoll: 0.8,
  mountFov: 80,
  /** Metres the follow camera keeps from the floor, and the back view. */
  floorGap: 1.8,
  mountFloorGap: 0.35,
  /** The follow camera moves in when ground comes within this many metres more of its line of sight, at `pull` a second, and eases back out at `release`. */
  margin: 3,
  pull: 9,
  release: 1.5,
  /** Approach: metres behind and above, and the share of the way to the spot the camera looks at, at most `approachLook` metres from the eagle. */
  approachDistance: 8.5,
  approachHeight: 3.2,
  approachShare: 0.5,
  approachLook: 25,
  /** Standing orbit: kept close and near eye level so the eagle reads as a character. */
  orbitDistance: 1.6,
  orbitLookUp: 0.15,
  orbitStart: 0.06,
  orbitLowest: -0.1,
  orbitHighest: 1.1,
  orbitFov: 50,
  /** Walking: seconds the orbit lags behind the eagle's heading (a time constant, so it is most of the way round in about 2 s), seconds after the last mouse or stick turn before it follows again, and seconds it takes to ease back into following. */
  walkLag: 0.7,
  walkResume: 2,
  walkEaseIn: 0.6,
  /** Seconds the orbit's height lags the body's rise and fall in a walk or a bound, so the view does not bounce with each step. */
  orbitBobLag: 0.35,
  /** Metres the orbit keeps from the floor. */
  orbitFloorGap: 0.35,
  /** Standing on a roof: rings round a point, metres, whose surface lifts the camera's floor there, less `liftFall` metres per metre out, so a camera beside a chimney or a tower stays clear of its walls. */
  liftRings: [0.3, 0.7, 1.2],
  liftFall: 0.6,
  /** Seconds the camera's floor takes to move between the drawn surface (standing) and flight's floor, starting and ending at rest. */
  floorEase: 1,
  /** Seconds a change of mode blends over: into the approach, onto the ground, and back to flight. */
  blendApproach: 1.2,
  blendGround: 0.9,
  blendFlight: 1.6,
} as const

/** Height of the floor under (x, z), metres. */
export type FloorAt = (x: number, z: number) => number

const LIFT_DIRECTIONS = 8

/**
 * The floor a camera keeps above while the eagle stands, from the drawn
 * surface: at (x, z) the highest of the surface there and on rings round
 * it (`EAGLE_CAMERA.liftRings`), each lowered by `liftFall` metres per metre
 * out. On open roof slopes it stays close to the surface; beside a chimney
 * or a tower it rises gently toward the top, so the camera never enters it.
 */
export function standingFloor(surfaceAt: FloorAt): FloorAt {
  const c = EAGLE_CAMERA
  return (x, z) => {
    let top = surfaceAt(x, z)
    for (const r of c.liftRings) {
      for (let k = 0; k < LIFT_DIRECTIONS; k++) {
        const a = ((k + (r === c.liftRings[1] ? 0.5 : 0)) / LIFT_DIRECTIONS) * Math.PI * 2
        top = Math.max(top, surfaceAt(x + Math.cos(a) * r, z + Math.sin(a) * r) - r * c.liftFall)
      }
    }
    return top
  }
}

const shakeOffset = { x: 0, y: 0 }

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a))
}

function approach(value: number, target: number, rate: number, dt: number): number {
  return value + (target - value) * (1 - Math.exp(-rate * dt))
}

export class EagleCameraRig {
  view: EagleView = 'follow'
  readonly pose: CameraPose = { x: 0, y: 0, z: 0, lookX: 0, lookY: 0, lookZ: 1, roll: 0, fov: EAGLE_CAMERA.fov }
  private heading = 0
  private path = 0
  private roll = 0
  private mountPitch = 0
  private fov: number = EAGLE_CAMERA.fov
  /** The follow camera's offset from the eagle, world metres. */
  private ox = 0
  private oy = 0
  private oz = 0
  /** Share of the full distance the ground leaves the follow camera, 0 to 1. */
  private reach = 1
  private fresh = true
  private mode: CameraMode = 'flight'
  /** Where the camera was when the mode changed, and how far the blend from it has come, 0 to 1. */
  private readonly from: CameraPose = { x: 0, y: 0, z: 0, lookX: 0, lookY: 0, lookZ: 1, roll: 0, fov: EAGLE_CAMERA.fov }
  private blend = 1
  private blendTime = 1
  /** Share of the approach framing, eased. */
  private approachShare = 0
  private orbitYaw = 0
  private orbitPitch = 0.25
  private orbitReach = 1
  private orbitBob = 0
  /** Seconds since the player last turned the orbit. */
  private sinceTurned = Infinity
  /** Degrees of kick left, the counts that set it off, and whether the wings were folding last frame. */
  private kickNow = 0
  private threads = 0
  private bursts = 0
  private tailwind = 0
  private stooping = false
  /** Airspeed last frame, the eased acceleration, m/s², and the metres it pushes the camera back. */
  private lastSpeed = NaN
  private accel = 0
  private pushBack = 0
  /** Share of the low framing near the ground, eased; seconds for the buffeting's waves. */
  private low = 0
  /** Share of the shake close over the ground, eased. */
  private ground = 0
  private shake = 0
  private weather: CameraWeather = CALM

  /** Puts the camera straight in place on the next update, as after a teleport or a view change. */
  reset(): void {
    this.fresh = true
  }

  /** Turns the standing eagle's camera to look at it along bearing `yaw` from `pitch` above the level, radians, as the player's drag does. */
  setOrbit(yaw: number, pitch: number): void {
    this.orbitYaw = wrapAngle(yaw)
    this.orbitPitch = clamp(pitch, EAGLE_CAMERA.orbitLowest, EAGLE_CAMERA.orbitHighest)
  }

  /** Switches between the follow camera and the back view. */
  setView(view: EagleView): void {
    if (view === this.view) return
    this.view = view
    this.fresh = true
  }

  /**
   * Moves the camera after the eagle for `dt` seconds and returns its pose.
   * `bodyPitch` is the eagle's nose above the horizontal, radians; `focus`
   * says whether it flies, flies in to land or stands.
   */
  update(s: EagleState, bodyPitch: number, dt: number, floorAt: FloorAt, focus: CameraFocus = FLYING, weather: CameraWeather = CALM): CameraPose {
    const c = EAGLE_CAMERA
    const snap = this.fresh || dt <= 0
    this.fresh = false
    this.weather = weather
    this.feel(s, dt, snap, floorAt, focus.mode === 'flight')
    if (focus.mode !== this.mode) this.changeMode(focus.mode, s, snap)
    const rate = snap ? Infinity : c.swing
    // The heading and path the camera follows lag the eagle's a little, so a turn shows the eagle banking across the view.
    this.heading = snap ? s.heading : this.heading + wrapAngle(s.heading - this.heading) * (1 - Math.exp(-rate * dt))
    this.path = snap ? s.climbAngle : approach(this.path, s.climbAngle, rate, dt)
    this.approachShare = snap ? (focus.mode === 'approach' ? 1 : 0) : approach(this.approachShare, focus.mode === 'approach' ? 1 : 0, 1.5, dt)
    let out: CameraPose
    if (this.view === 'back') out = this.back(s, bodyPitch, dt, snap, floorAt)
    else if (focus.mode === 'ground') out = this.orbit(s, dt, snap, floorAt, focus)
    else out = this.follow(s, dt, snap, floorAt, focus.spot)
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt / this.blendTime)
      const t = this.blend * this.blend * (3 - 2 * this.blend)
      const f = this.from
      out.x = f.x + (out.x - f.x) * t
      out.y = f.y + (out.y - f.y) * t
      out.z = f.z + (out.z - f.z) * t
      out.lookX = f.lookX + (out.lookX - f.lookX) * t
      out.lookY = f.lookY + (out.lookY - f.lookY) * t
      out.lookZ = f.lookZ + (out.lookZ - f.lookZ) * t
      out.roll = f.roll + (out.roll - f.roll) * t
      out.fov = f.fov + (out.fov - f.fov) * t
      out.y = Math.max(out.y, floorAt(out.x, out.z) + (this.view === 'back' ? c.mountFloorGap : c.orbitFloorGap))
    }
    return out
  }

  /**
   * The feel of speed, read before the framing: the kick on a tailwind, a
   * thread, a burst or the start of a stoop; how fast the eagle speeds up;
   * how low it flies; and the clock of the buffeting.
   */
  private feel(s: EagleState, dt: number, snap: boolean, floorAt: FloorAt, flying: boolean): void {
    const c = EAGLE_CAMERA
    const stooping = s.dive > 0.1
    const kicked = flying && !snap && (s.threaded > this.threads || s.tailwind > this.tailwind + 0.5 || (stooping && !this.stooping))
    this.threads = s.threaded
    this.tailwind = s.tailwind
    this.stooping = stooping
    const burst = flying && !snap && s.bursts > this.bursts
    this.bursts = s.bursts
    if (kicked) {
      this.kickNow = c.kick
      this.pushBack = Math.min(c.accelMost, this.pushBack + 0.45)
    } else if (burst) {
      this.kickNow = Math.max(this.kickNow, c.kickBurst)
      this.pushBack = Math.min(c.accelMost, this.pushBack + 0.3)
    } else this.kickNow = dt > 0 ? this.kickNow * Math.exp((-3 * dt) / c.kickFade) : this.kickNow
    if (snap || Number.isNaN(this.lastSpeed)) {
      this.accel = 0
      this.pushBack = 0
    } else if (dt > 0) {
      this.accel = approach(this.accel, (s.airspeed - this.lastSpeed) / dt, 6, dt)
      const want = flying ? clamp(c.accelDistance * Math.max(this.accel, 0), 0, c.accelMost) : 0
      this.pushBack = approach(this.pushBack, want, want > this.pushBack ? 8 : c.accelSpring, dt)
    }
    this.lastSpeed = s.airspeed
    const above = s.y - floorAt(s.x, s.z)
    const low = flying ? 1 - smoothstep(c.lowAbove * 0.4, c.lowAbove, above) : 0
    this.low = snap ? low : approach(this.low, low, 2, dt)
    const ground = flying ? 1 - smoothstep(c.groundNear, c.groundFar, above) : 0
    this.ground = snap ? ground : approach(this.ground, ground, 4, dt)
    this.shake += dt
  }

  /** Metres of buffeting along the view's right (x) and up (y) now, for `speed` m/s; none when the weather asks for a steady view. */
  private buffet(speed: number, out: { x: number; y: number }): void {
    const c = EAGLE_CAMERA
    const on = this.weather.steady ? 0 : smoothstep(c.buffetSpeed, c.buffetSpeed + 4, speed)
    const air = c.buffetScale * (speed / 20) ** 2 * (c.buffetCalm + c.buffetStorm * this.weather.turbulence)
    const low = c.groundShake * this.ground * smoothstep(c.groundSpeed[0], c.groundSpeed[1], speed)
    const size = Math.min(air + low, c.buffetMost) * on
    const t = this.shake * Math.PI * 2
    const [a, b] = c.buffetHz
    out.x = size * (0.6 * Math.sin(t * a * 1.13 + 1.7) + 0.4 * Math.sin(t * b * 0.91 + 0.4))
    out.y = size * (0.7 * Math.sin(t * a + 0.3) + 0.3 * Math.sin(t * b + 2.1))
  }

  /** Starts a blend from where the camera is to the new mode's framing; standing, the orbit starts from the camera's own bearing. */
  private changeMode(mode: CameraMode, s: EagleState, snap: boolean): void {
    const c = EAGLE_CAMERA
    const was = this.pose
    Object.assign(this.from, was)
    this.blend = snap ? 1 : 0
    this.blendTime = mode === 'approach' ? c.blendApproach : mode === 'ground' ? c.blendGround : c.blendFlight
    if (mode === 'ground') {
      this.orbitYaw = Math.atan2(s.x - was.x, s.z - was.z)
      this.orbitPitch = c.orbitStart
      this.orbitReach = 1
    } else if (this.mode === 'ground') {
      // Back to flight: the follow camera's springs start behind the eagle, the blend carries the view there.
      this.heading = s.heading
      this.path = s.climbAngle
      this.ox = -Math.sin(s.heading) * c.distance
      this.oy = c.height
      this.oz = -Math.cos(s.heading) * c.distance
    }
    this.mode = mode
  }

  /**
   * On the ground: the camera circles the eagle as the player turns it.
   * Standing it never turns by itself; walking it swings round behind the
   * heading, unless the player turned it in the last `walkResume` seconds.
   */
  private orbit(s: EagleState, dt: number, snap: boolean, floorAt: FloorAt, focus: CameraFocus): CameraPose {
    const c = EAGLE_CAMERA
    const out = this.pose
    this.sinceTurned = focus.orbitYaw !== 0 || focus.orbitPitch !== 0 ? 0 : this.sinceTurned + dt
    this.orbitYaw = wrapAngle(this.orbitYaw - focus.orbitYaw)
    if (focus.walkHeading !== null && dt > 0) {
      const ease = smoothstep(c.walkResume, c.walkResume + c.walkEaseIn, this.sinceTurned)
      const behind = wrapAngle(focus.walkHeading - this.orbitYaw)
      this.orbitYaw = wrapAngle(this.orbitYaw + behind * (1 - Math.exp(-dt / c.walkLag)) * ease)
    }
    this.orbitPitch = clamp(this.orbitPitch + focus.orbitPitch, c.orbitLowest, c.orbitHighest)
    const lx = s.x
    const bob = focus.gaitBob ?? 0
    this.orbitBob = snap ? bob : this.orbitBob + (bob - this.orbitBob) * (1 - Math.exp(-dt / c.orbitBobLag))
    const ly = s.y + c.orbitLookUp - bob + this.orbitBob
    const lz = s.z
    const cp = Math.cos(this.orbitPitch)
    const dx = -Math.sin(this.orbitYaw) * cp
    const dy = Math.sin(this.orbitPitch)
    const dz = -Math.cos(this.orbitYaw) * cp
    // Ground between the eagle and the camera brings the camera in; it eases back out.
    let clear = 1
    for (let i = 1; i <= 8; i++) {
      const t = i / 8
      const x = lx + dx * c.orbitDistance * t
      const y = ly + dy * c.orbitDistance * t
      const z = lz + dz * c.orbitDistance * t
      if (y < floorAt(x, z) + c.orbitFloorGap) {
        clear = Math.max((i - 1) / 8, 0.25)
        break
      }
    }
    this.orbitReach = snap ? clear : approach(this.orbitReach, clear, clear < this.orbitReach ? c.pull : c.release, dt)
    const d = c.orbitDistance * this.orbitReach
    out.x = lx + dx * d
    out.y = ly + dy * d
    out.z = lz + dz * d
    out.y = Math.max(out.y, floorAt(out.x, out.z) + c.orbitFloorGap)
    out.lookX = lx
    out.lookY = ly
    out.lookZ = lz
    out.roll = 0
    this.roll = 0
    this.fov = c.orbitFov
    out.fov = c.orbitFov
    return out
  }

  private follow(s: EagleState, dt: number, snap: boolean, floorAt: FloorAt, spot: CameraFocus['spot']): CameraPose {
    const c = EAGLE_CAMERA
    const out = this.pose
    const speed = s.airspeed
    // Folded for a stoop the eagle is a third of its gliding size, so the camera comes in to keep it as large on screen.
    const open = clamp(c.distance + (speed - 13.5) * c.distancePerSpeed, c.distance - 0.5, c.farthest)
    const a = this.approachShare
    const distance = open + (c.stoopDistance - open) * s.dive + (c.approachDistance - open) * a + this.pushBack
    // Behind along the lagged heading and path; the path is held within 40 degrees so a stoop is seen from behind and above.
    const pitch = clamp(this.path, -0.7, 0.5)
    const fx = Math.sin(this.heading) * Math.cos(pitch)
    const fy = Math.sin(pitch)
    const fz = Math.cos(this.heading) * Math.cos(pitch)
    const tx = -fx * distance
    const height = c.height + (c.lowHeight - c.height) * this.low
    const ty = -fy * distance + height + (c.approachHeight - height) * a
    const tz = -fz * distance
    this.ox = snap ? tx : approach(this.ox, tx, c.settle, dt)
    this.oy = snap ? ty : approach(this.oy, ty, c.settle, dt)
    this.oz = snap ? tz : approach(this.oz, tz, c.settle, dt)
    // Ground near the line of sight pulls the camera in quickly, with a margin so it moves before the ground blocks the view; it eases back out.
    // Low over the ground the line of sight runs close above it by design, so the margin shrinks with the low framing.
    const clear = this.clearShare(s, floorAt, c.floorGap + c.margin * (1 - this.low) - c.lowGapCut * this.low)
    this.reach = snap ? clear : approach(this.reach, clear, clear < this.reach ? c.pull : c.release, dt)
    // Only ground right on the line of sight now cuts it short at once.
    this.reach = Math.min(this.reach, this.clearShare(s, floorAt, c.floorGap * 0.5 * (1 - this.low) + c.lowGap * this.low))
    out.x = s.x + this.ox * this.reach
    out.y = s.y + this.oy * this.reach
    out.z = s.z + this.oz * this.reach
    out.y = Math.max(out.y, floorAt(out.x, out.z) + c.floorGap)
    out.lookX = s.x + fx * c.lookAhead
    // Low over the ground the view tips down a little, so the ground rushes under it.
    out.lookY = s.y + fy * c.lookAhead + c.lookUp - Math.tan((c.lowDip * Math.PI) / 180) * Math.hypot(out.lookX - out.x, s.y + fy * c.lookAhead - out.y, s.z + fz * c.lookAhead - out.z) * this.low
    out.lookZ = s.z + fz * c.lookAhead
    if (spot && a > 0) {
      // Flying in, the view turns toward a point between the eagle and the spot, so both stay in it.
      const sx = spot.x - s.x
      const sy = spot.y - s.y
      const sz = spot.z - s.z
      const far = Math.hypot(sx, sy, sz)
      const k = Math.min(c.approachShare, c.approachLook / Math.max(far, 1e-3))
      out.lookX += (s.x + sx * k - out.lookX) * a
      out.lookY += (s.y + sy * k - out.lookY) * a
      out.lookZ += (s.z + sz * k - out.lookZ) * a
    }
    const share = c.rollShare + (c.rollShareFast - c.rollShare) * smoothstep(c.rollFast[0], c.rollFast[1], speed)
    this.roll = snap ? s.bank * share : approach(this.roll, s.bank * share, 4, dt)
    out.roll = this.roll
    const fov = curveAt(c.fovBySpeed, speed)
    this.fov = snap ? fov : approach(this.fov, fov, 2, dt)
    out.fov = this.fov + this.kickNow
    this.shakeView(out, speed)
    return out
  }

  /** The share of the follow offset whose line of sight to the eagle stays `gap` metres over the floor, 0.2 to 1. */
  private clearShare(s: EagleState, floorAt: FloorAt, gap: number): number {
    let share = 1
    for (let i = 1; i <= 8; i++) {
      const t = i / 8
      const x = s.x + this.ox * t
      const y = s.y + this.oy * t
      const z = s.z + this.oz * t
      if (y < floorAt(x, z) + gap) {
        share = (i - 1) / 8
        break
      }
    }
    return Math.max(share, 0.2)
  }

  private back(s: EagleState, bodyPitch: number, dt: number, snap: boolean, floorAt: FloorAt): CameraPose {
    const c = EAGLE_CAMERA
    const out = this.pose
    // The eagle's frame without the wingbeat's bob and with the bank eased, so the view rides smoothly on its back.
    this.roll = snap ? s.bank * c.mountRoll : approach(this.roll, s.bank * c.mountRoll, 9, dt)
    const yaw = s.heading
    this.mountPitch = snap ? bodyPitch : approach(this.mountPitch, bodyPitch, 8, dt)
    const pitch = this.mountPitch
    const cy = Math.cos(yaw)
    const sy = Math.sin(yaw)
    const cp = Math.cos(pitch)
    const sp = Math.sin(pitch)
    const cr = Math.cos(this.roll)
    const sr = Math.sin(this.roll)
    // Axes of the eagle's frame in the world: forward, up and left after yaw, pitch and the eased bank (right wing down is +).
    const fwd = [sy * cp, sp, cy * cp]
    const up0 = [-sy * sp, cp, -cy * sp]
    const left0 = [cy, 0, -sy]
    const up = [up0[0]! * cr - left0[0]! * sr, up0[1]! * cr - left0[1]! * sr, up0[2]! * cr - left0[2]! * sr]
    const left = [left0[0]! * cr + up0[0]! * sr, left0[1]! * cr + up0[1]! * sr, left0[2]! * cr + up0[2]! * sr]
    const m = c.mount
    out.x = s.x + left[0]! * m.x + up[0]! * m.y + fwd[0]! * m.z
    out.y = s.y + left[1]! * m.x + up[1]! * m.y + fwd[1]! * m.z
    out.z = s.z + left[2]! * m.x + up[2]! * m.y + fwd[2]! * m.z
    out.y = Math.max(out.y, floorAt(out.x, out.z) + c.mountFloorGap)
    const dip = (c.mountDip * Math.PI) / 180
    out.lookX = out.x + (fwd[0]! * Math.cos(dip) - up[0]! * Math.sin(dip)) * 10
    out.lookY = out.y + (fwd[1]! * Math.cos(dip) - up[1]! * Math.sin(dip)) * 10
    out.lookZ = out.z + (fwd[2]! * Math.cos(dip) - up[2]! * Math.sin(dip)) * 10
    out.roll = this.roll
    this.fov = snap ? c.mountFov : approach(this.fov, c.mountFov + clamp((s.airspeed - 13.5) * 0.2, 0, 10), 2, dt)
    out.fov = this.fov + this.kickNow
    this.shakeView(out, s.airspeed)
    return out
  }

  /** Moves the eye and the point looked at together by the buffeting, across and up the view. */
  private shakeView(out: CameraPose, speed: number): void {
    this.buffet(speed, shakeOffset)
    if (shakeOffset.x === 0 && shakeOffset.y === 0) return
    const dx = out.lookX - out.x
    const dz = out.lookZ - out.z
    const l = Math.hypot(dx, dz) || 1
    const rx = -dz / l
    const rz = dx / l
    out.x += rx * shakeOffset.x
    out.z += rz * shakeOffset.x
    out.y += shakeOffset.y
    out.lookX += rx * shakeOffset.x
    out.lookZ += rz * shakeOffset.x
    out.lookY += shakeOffset.y
  }
}
