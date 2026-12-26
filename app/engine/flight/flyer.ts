// Units: metres, seconds, radians. Heading 0 looks north (-Z) and grows turning left,
// the three.js yaw convention, so the camera takes it as is.
import { Vector3 } from 'three'
import { FloorContact, type FloorAt } from './contact'
import { stepThrottle, THROTTLE_MAX } from './throttle'

export type { FloorAt } from './contact'

const DEG = Math.PI / 180

export const FEEL = {
  /** Cruise speed at or under `lowHeight` metres above the floor, in m/s. */
  lowSpeed: 15,
  /** Cruise speed at or over `highHeight`, in m/s. */
  highSpeed: 120,
  lowHeight: 50,
  highHeight: 1000,
  /** Multiple of cruise speed; 0 hovers in place. */
  minThrottle: 0,
  maxThrottle: THROTTLE_MAX,
  /** W or S held for one second doubles or halves the throttle, down to a quarter of cruise; under that it runs straight to 0 (`throttle.ts`). */
  throttleOctavesPerSecond: 1,
  /** Time constant of the speed ease, so the target is reached in about 2 s. */
  speedTau: 0.65,
  maxTurnRate: 45 * DEG,
  /** Time constant of the turn-rate ease: 95 % of a new rate in about 0.4 s. */
  turnTau: 0.13,
  mouseRadiansPerPixel: 0.0022,
  /** How quickly a mouse heading offset is turned off, per second, before the rate cap. */
  mouseCatchUp: 3,
  maxPitch: 30 * DEG,
  pitchRate: 28 * DEG,
  pitchTau: 0.18,
  /** With no pitch input from keys or touch, the nose returns to level with this time constant. */
  levelTau: 2.2,
  levelDelay: 0.6,
  maxBank: 15 * DEG,
  /** Time constant of the bank ease: level again about 1 s after a turn stops. */
  bankTau: 0.3,
  /** Under this forward speed, in m/s, the hover drift fades in and the bank into turns fades out. */
  hoverSpeed: 4,
  /** Hovering, the view bobs up and down this far, in metres, and rolls this much, so it never looks frozen. */
  hoverBob: 0.35,
  hoverRoll: 1.2 * DEG,
  hoverBank: 0.3,
  strafeFraction: 0.6,
  minStrafe: 8,
  climbFraction: 0.5,
  minClimb: 6,
  sideTau: 0.3,
  /** The eye keeps this many metres from the floor. The camera's near plane follows it in (`nearLimit`), so nothing is cut open. */
  floorClearance: 0.5,
  /** Time constants of the motion following the controls, speeding up and slowing down: the drone's inertia and drag. */
  accelTau: 0.3,
  brakeTau: 0.45,
  /** Deceleration, in m/s², the look-ahead may ask to stop a fall or an approach short of the floor. */
  safetyBrake: 15,
  /** Fastest climb, in m/s, that riding up a slope may give; the look-ahead slows a faster approach first. */
  slideClimb: 8,
  /** How far along the motion the floor is read ahead, in seconds. */
  lookAhead: [0.25, 0.5, 0.8, 1.2, 1.7, 2.3, 3] as readonly number[],
  /** The view dips into acceleration and lifts into braking by this much per m/s², up to `maxTilt`. */
  tiltPerAccel: 0.5 * DEG,
  maxTilt: 4 * DEG,
  tiltTau: 0.25,
  /** Roll into a sideways slide at full strafe. */
  strafeRoll: 4 * DEG,
  /** Hovering, the view also sways this far sideways, in metres. */
  hoverSway: 0.08,
  /** St. Moritz and Tirano stand 5.3 km from the edges, so the turn starts 2.3 km past each end station. */
  edgeTurnStart: 3000,
  /** Closer in, the coarse far ring and the end of the mapped forests show too near the camera. */
  edgeLimit: 2000,
  /** Heading rate of the edge turn at full strength. Gentler than `maxTurnRate`; `holdEdge` is what enforces the limit. */
  edgeTurnRate: 25 * DEG,
  /** Seconds `turningBack` stays true after the edge turn stops, so the HUD hint does not flicker. */
  edgeHintHold: 1.2,
} as const

/** Under a lake's surface the flyer swims: slower, drifting, and close over the bed. */
export const SWIM = {
  /** Cruise speed in m/s, a strong swimmer's pace with fins. */
  speed: 3.5,
  /** Metres under the surface where swimming is complete. */
  depth: 1.2,
  /** Time constant of the change to swimming and back, in seconds. */
  tau: 0.25,
  /** Water brakes a dive: the speed eases to the swim pace this fast. */
  speedTau: 0.35,
  minClimb: 2.5,
  turnShare: 0.7,
  /** Gentle current, in m/s, and its periods in seconds. */
  drift: 0.22,
  driftUp: 0.1,
  /**
   * The eye keeps this many metres off the surface on the side it is on, and
   * crosses only while climbing or sinking, so the view is never cut through
   * the waterline and a hover at the surface does not bob in and out.
   */
  surfaceBand: 0.22,
} as const

/** World Y of the water surface at (x, z), -Infinity where there is none. */
export type WaterAt = (x: number, z: number) => number

/** Rates are -1 to 1. Each input device has its own fields; the flyer adds them. */
export class FlightControls {
  /** Plus is a right turn. */
  turn = 0
  /** Plus raises the nose. */
  pitch = 0
  lift = 0
  strafe = 0
  throttle = 0
  /** The right half of a touch screen: look and steer. */
  touchTurn = 0
  touchPitch = 0
  /** The left half of a touch screen: climb and slide, or walk on a ride. */
  touchLift = 0
  touchStrafe = 0
  dragTurn = 0
  dragPitch = 0
  padTurn = 0
  padPitch = 0
  padLift = 0
  padStrafe = 0
  padThrottle = 0
  mouseX = 0
  mouseY = 0
  /** Space held, apart from the other lift keys: the eagle hops and takes off on it. */
  keySpace = false
  /** Shift held, apart from Q: the eagle dives on Shift only, since Q is its tailwind. */
  keyShift = false
  /** Presses of Q or the pad's right shoulder since the last read; the racing eagle's tailwind, and the reader resets them. */
  tailwindPresses = 0
  /** The pad's south button (A on Xbox, Cross on PlayStation) held. */
  padSouth = false
  /** Presses of E or the pad's south button since the last read; the eagle lands on them, and the reader resets them. */
  actionPresses = 0
  /** The eagle's touch buttons held: flap, brake, dive, and standing, hop (held, take off) and run. */
  touchFlap = false
  touchBrake = false
  touchDive = false
  touchHop = false
  touchRun = false
  /** Mouse wheel steps since the last update. The flyer takes them as throttle, the train cameras as zoom; the reader resets them. */
  throttleSteps = 0

  active(): boolean {
    return (
      this.turn !== 0 || this.pitch !== 0 || this.lift !== 0 || this.strafe !== 0 || this.throttle !== 0 ||
      this.touchTurn !== 0 || this.touchPitch !== 0 || this.touchLift !== 0 || this.touchStrafe !== 0 ||
      this.dragTurn !== 0 || this.dragPitch !== 0 ||
      this.padTurn !== 0 || this.padPitch !== 0 || this.padLift !== 0 || this.padStrafe !== 0 || this.padThrottle !== 0 ||
      this.mouseX !== 0 || this.mouseY !== 0 || this.throttleSteps !== 0
    )
  }

  release(): void {
    this.turn = this.pitch = this.lift = this.strafe = this.throttle = 0
    this.touchTurn = this.touchPitch = this.touchLift = this.touchStrafe = 0
    this.dragTurn = this.dragPitch = 0
    this.padTurn = this.padPitch = this.padLift = this.padStrafe = this.padThrottle = 0
    this.mouseX = this.mouseY = 0
    this.throttleSteps = 0
    this.keySpace = this.keyShift = this.padSouth = false
    this.touchFlap = this.touchBrake = this.touchDive = this.touchHop = this.touchRun = false
    this.actionPresses = this.tailwindPresses = 0
  }
}

export interface FlightBounds {
  half: number
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function ease(dt: number, tau: number): number {
  return 1 - Math.exp(-dt / tau)
}

function wrapAngle(a: number): number {
  a = (a + Math.PI) % (2 * Math.PI)
  if (a < 0) a += 2 * Math.PI
  return a - Math.PI
}

/** Geometric between the two ends, so a doubling of height feels the same low and high. */
export function cruiseSpeed(height: number): number {
  const f = FEEL
  if (height <= f.lowHeight) return f.lowSpeed
  if (height >= f.highHeight) return f.highSpeed
  const u = Math.log(height / f.lowHeight) / Math.log(f.highHeight / f.lowHeight)
  const s = u * u * (3 - 2 * u)
  return f.lowSpeed * Math.pow(f.highSpeed / f.lowSpeed, s)
}

/** Longest integration step, in seconds. A slow frame is split into steps this long. */
const MAX_STEP = 1 / 50

export class Flyer {
  /** The eye: where the body is, plus the hover's bob and sway. */
  readonly position = new Vector3()
  /** How the eye moved over the last update, in m/s, wind and current included. */
  readonly velocity = new Vector3()
  heading = 0
  pitch = 0
  bank = 0
  /** Extra nose angle the view takes from acceleration, radians; it does not steer. */
  tilt = 0
  throttle = 1
  speed = 0
  height = 0
  /** Times the flyer ended an update under the floor and had to be lifted. Stays 0 while the swept contact works. */
  clampCount = 0
  /** 0 in the air, 1 swimming. */
  swim = 0
  /** True when the flyer met the floor during the last update: resting on it, riding up it, or sliding along a face. */
  touching = false
  /** Farthest the camera's near plane may be, in metres, a power of two; Infinity when nothing is close. */
  nearLimit = Infinity
  private aboveWater = true

  private turnRate = 0
  private pitchTarget = 0
  private sinceTouchPitch = Infinity
  /** True after the mouse set the pitch: then the nose holds where the mouse left it. */
  private mouseHoldsPitch = false
  private mouseDebt = 0
  private strafeSpeed = 0
  private climbSpeed = 0
  private clock = 0
  private edgeStrength = 0
  private edgeHint = 0
  private edgeTurning = false
  /** The body's own motion in m/s, without wind or current: what inertia carries. */
  private readonly motion = new Vector3()
  /** The hover's bob and sway, added to the body to give the eye. */
  private readonly sway = new Vector3()
  private hover = 0
  private readonly wind = new Vector3()
  private readonly floorAt: FloorAt
  private readonly contact: FloorContact
  private readonly bounds: FlightBounds
  private waterAt: WaterAt | null = null
  /** The last place the flyer was sound, where it returns if a NaN ever reaches it. */
  private readonly lastGood = new Vector3()
  private lastHeading = 0
  private readonly before = new Vector3()

  get turningBack(): boolean {
    return this.edgeHint > 0
  }

  constructor(floorAt: FloorAt, bounds: FlightBounds) {
    this.floorAt = floorAt
    this.contact = new FloorContact(floorAt, FEEL.floorClearance)
    this.bounds = bounds
  }

  /** Raised onto the floor and moved in to the edge limit when the start is under or past either. */
  teleport(x: number, y: number, z: number, heading: number, pitch = 0): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) ({ x, y, z } = this.lastGood)
    if (!Number.isFinite(heading)) heading = this.lastHeading
    if (!Number.isFinite(pitch)) pitch = 0
    const limit = this.bounds.half - FEEL.edgeLimit
    x = clamp(x, -limit, limit)
    z = clamp(z, -limit, limit)
    this.position.set(x, Math.max(y, this.contact.lowest(x, z, y)), z)
    this.sway.set(0, 0, 0)
    this.heading = heading
    this.pitch = this.pitchTarget = clamp(pitch, -FEEL.maxPitch, FEEL.maxPitch)
    this.bank = this.tilt = this.turnRate = this.mouseDebt = this.edgeHint = 0
    this.edgeTurning = false
    this.strafeSpeed = this.climbSpeed = 0
    this.height = this.position.y - this.floorAt(x, z, this.position.y)
    this.speed = cruiseSpeed(this.height) * this.throttle
    const along = this.speed * Math.cos(this.pitch)
    this.motion.set(-Math.sin(heading) * along, Math.sin(this.pitch) * this.speed, -Math.cos(heading) * along)
    this.velocity.copy(this.motion)
    this.hover = 0
    this.nearLimit = nearPlaneLimit(this.contact.nearestFloor(this.position))
    this.keepSound()
  }

  /** Where lakes are, so the flyer swims under their surface. */
  setWater(waterAt: WaterAt | null): void {
    this.waterAt = waterAt
  }

  /** m/s, added to the motion until changed. The floor and the world edge still hold against it. */
  applyWind(vector: { x: number; y: number; z: number }): void {
    this.wind.set(vector.x, vector.y, vector.z)
  }

  update(dt: number, controls: FlightControls): void {
    if (!(dt > 0)) return
    this.readOneShots(controls)
    const p = this.position
    p.sub(this.sway)
    this.before.copy(p)
    let left = Math.min(dt, 0.25)
    const span = left
    this.touching = false
    while (left > 1e-6) {
      const step = left > MAX_STEP ? MAX_STEP : left
      this.step(step, controls)
      if (this.contact.touching) this.touching = true
      left -= step
    }
    // Last resort: the swept contact keeps this from ever firing, and `clampCount` shows it if it does.
    const hard = this.floorAt(p.x, p.z, p.y) + FEEL.floorClearance - 1e-6
    if (p.y < hard) {
      p.y = hard
      this.clampCount++
    }
    this.velocity.subVectors(p, this.before).divideScalar(span)
    this.placeSway()
    p.add(this.sway)
    this.nearLimit = nearPlaneLimit(this.contact.nearestFloor(p))
    this.keepSound()
  }

  /** Puts the flyer back at its last sound state, at rest, when anything about it is not a number. */
  private keepSound(): void {
    const p = this.position
    const v = this.velocity
    const m = this.motion
    const sound =
      Number.isFinite(p.x + p.y + p.z) && Number.isFinite(v.x + v.y + v.z) && Number.isFinite(m.x + m.y + m.z) && Number.isFinite(this.speed) &&
      Number.isFinite(this.heading + this.pitch + this.bank + this.tilt) && Number.isFinite(this.height)
    if (sound) {
      this.lastGood.copy(p)
      this.lastHeading = this.heading
      return
    }
    p.copy(this.lastGood)
    v.set(0, 0, 0)
    m.set(0, 0, 0)
    this.sway.set(0, 0, 0)
    this.heading = this.lastHeading
    this.pitch = this.pitchTarget = this.bank = this.tilt = this.turnRate = this.mouseDebt = 0
    this.speed = this.strafeSpeed = this.climbSpeed = this.hover = 0
    this.height = p.y - this.floorAt(p.x, p.z, p.y)
    if (!Number.isFinite(this.throttle)) this.throttle = 1
  }

  /** Mouse movement and throttle multipliers arrive as totals per frame, so they are read once, not per sub-step. */
  private readOneShots(c: FlightControls): void {
    const f = FEEL
    if (c.mouseX !== 0 || c.mouseY !== 0) {
      this.mouseDebt = clamp(this.mouseDebt - c.mouseX * f.mouseRadiansPerPixel, -Math.PI, Math.PI)
      this.pitchTarget = clamp(this.pitchTarget - c.mouseY * f.mouseRadiansPerPixel, -f.maxPitch, f.maxPitch)
      if (c.mouseY !== 0) this.mouseHoldsPitch = true
      c.mouseX = c.mouseY = 0
    }
    if (c.throttleSteps !== 0) {
      this.throttle = stepThrottle(this.throttle, c.throttleSteps)
      c.throttleSteps = 0
    }
  }

  /** The hover's bob only lifts the eye and its sway is small, so the eye never comes nearer the floor than the body. */
  private placeSway(): void {
    const f = FEEL
    const t = this.clock
    const h = this.hover
    this.sway.set(
      h * f.hoverSway * Math.sin(t * 0.43 + 0.7 * Math.sin(t * 0.13)),
      h * f.hoverBob * 0.5 * (1 - Math.cos(t * 0.9)),
      h * f.hoverSway * Math.sin(t * 0.31 + 1.9),
    )
  }

  private step(dt: number, c: FlightControls): void {
    const f = FEEL
    const p = this.position

    // Heading: keys, joystick and drag ask for a rate, a captured mouse for an angle.
    const turn = clamp(c.turn + c.touchTurn + c.dragTurn + c.padTurn, -1, 1)
    const surface = this.waterAt ? this.waterAt(p.x, p.z) : -Infinity
    const immersed = clamp((surface - p.y) / SWIM.depth, 0, 1)
    this.swim += (immersed - this.swim) * ease(dt, SWIM.tau)
    const swim = this.swim
    const maxTurn = f.maxTurnRate * (1 - (1 - SWIM.turnShare) * swim)
    let rateCmd = -turn * maxTurn + this.mouseDebt * f.mouseCatchUp
    rateCmd = clamp(rateCmd, -maxTurn, maxTurn)
    // The edge wins over every input, the mouse included: its turn replaces
    // the pilot's in proportion to how deep into the edge zone the flyer is,
    // and a mouse offset pointing outward is dropped.
    const edgeTurn = this.edgeSteer()
    if (this.edgeStrength > 0) {
      const s = this.edgeStrength
      rateCmd = rateCmd * (1 - s) - edgeTurn * f.edgeTurnRate * s
      if (Math.sign(this.mouseDebt) !== Math.sign(-edgeTurn)) this.mouseDebt *= 1 - s
      this.edgeHint = f.edgeHintHold
    } else if (this.edgeHint > 0) {
      this.edgeHint -= dt
    }
    this.turnRate += (rateCmd - this.turnRate) * ease(dt, f.turnTau)
    const turned = this.turnRate * dt
    this.heading = wrapAngle(this.heading + turned)
    // Only turning toward the mouse pays off its debt; a key turn the other
    // way does not add to it.
    if (this.mouseDebt > 0) this.mouseDebt = Math.max(0, this.mouseDebt - Math.max(turned, 0))
    else if (this.mouseDebt < 0) this.mouseDebt = Math.min(0, this.mouseDebt - Math.min(turned, 0))

    // Pitch: keys and joystick move the target; with no input the nose levels,
    // unless the mouse put it where it is.
    const pitchIn = clamp(c.pitch + c.touchPitch + c.dragPitch + c.padPitch, -1, 1)
    if (pitchIn !== 0) {
      this.pitchTarget = clamp(this.pitchTarget + pitchIn * f.pitchRate * dt, -f.maxPitch, f.maxPitch)
      this.sinceTouchPitch = 0
      this.mouseHoldsPitch = false
    } else {
      this.sinceTouchPitch += dt
      if (!this.mouseHoldsPitch && this.sinceTouchPitch > f.levelDelay) {
        this.pitchTarget -= this.pitchTarget * ease(dt, f.levelTau)
      }
    }
    this.pitch += (this.pitchTarget - this.pitch) * ease(dt, f.pitchTau)

    const u = clamp(1 - this.speed / f.hoverSpeed, 0, 1)
    const hover = u * u * (3 - 2 * u)
    this.hover = hover
    this.clock += dt

    // The keys win over the triggers rather than adding to them, so W with a resting L2 still speeds up.
    const throttleIn = c.throttle !== 0 ? c.throttle : c.padThrottle
    if (throttleIn !== 0) this.throttle = stepThrottle(this.throttle, throttleIn * f.throttleOctavesPerSecond * dt)
    this.height = p.y - this.contact.lowest(p.x, p.z, p.y) + f.floorClearance
    const cruise = cruiseSpeed(this.height) * (1 - swim) + SWIM.speed * swim
    this.speed += (cruise * this.throttle - this.speed) * ease(dt, f.speedTau + (SWIM.speedTau - f.speedTau) * swim)

    const strafeTop = Math.max(f.minStrafe, f.strafeFraction * this.speed)
    const side = clamp(c.strafe + c.touchStrafe + c.padStrafe, -1, 1) * strafeTop
    this.strafeSpeed += (side - this.strafeSpeed) * ease(dt, f.sideTau)
    const climb = clamp(c.lift + c.touchLift + c.padLift, -1, 1) * Math.max(f.minClimb + (SWIM.minClimb - f.minClimb) * swim, f.climbFraction * this.speed)
    this.climbSpeed += (climb - this.climbSpeed) * ease(dt, f.sideTau)

    // Bank follows the turn rate, so it levels by itself when the turn stops,
    // and leans into a sideways slide. A hover turns almost flat, with a slow
    // roll so the view stays alive.
    const bankTarget =
      (this.turnRate / f.maxTurnRate) * f.maxBank * (1 - hover * (1 - f.hoverBank)) -
      (this.strafeSpeed / strafeTop) * f.strafeRoll +
      hover * f.hoverRoll * Math.sin(this.clock * 0.61)
    this.bank += (bankTarget - this.bank) * ease(dt, f.bankTau)

    // What the controls ask for. The body follows it with inertia, faster
    // when speeding up than when slowing down; nothing else moves it up or
    // down while the floor is clear.
    const sh = Math.sin(this.heading)
    const ch = Math.cos(this.heading)
    const along = this.speed * Math.cos(this.pitch)
    const wantX = -sh * along + ch * this.strafeSpeed
    const wantY = Math.sin(this.pitch) * this.speed + this.climbSpeed
    const wantZ = -ch * along - sh * this.strafeSpeed
    const m = this.motion
    const was = m.lengthSq()
    const faster = wantX * wantX + wantY * wantY + wantZ * wantZ > was
    const k = ease(dt, faster ? f.accelTau : f.brakeTau)
    const ax = (wantX - m.x) * k
    const ay = (wantY - m.y) * k
    const az = (wantZ - m.z) * k
    m.x += ax
    m.y += ay
    m.z += az
    // The view dips into forward acceleration and lifts into braking.
    const forwardAccel = (-sh * ax - ch * az) / dt
    const tiltTarget = clamp(-forwardAccel * f.tiltPerAccel, -f.maxTilt, f.maxTilt)
    this.tilt += (tiltTarget - this.tilt) * ease(dt, f.tiltTau)

    // Wind, and under water a slow, uneven current, so a swimmer at rest still drifts.
    let flowX = this.wind.x
    let flowY = this.wind.y
    let flowZ = this.wind.z
    if (swim > 0) {
      const t = this.clock
      flowX += swim * SWIM.drift * Math.sin(t * 0.37 + Math.sin(t * 0.11))
      flowZ += swim * SWIM.drift * Math.cos(t * 0.29 + 1.3)
      flowY += swim * SWIM.driftUp * Math.sin(t * 0.53)
    }

    this.holdEdge(flowX, flowZ)
    this.lookAhead(flowX, flowY, flowZ)
    this.contact.move(p, (m.x + flowX) * dt, (m.y + flowY) * dt, (m.z + flowZ) * dt, m)

    if (this.waterAt) this.keepOffSurface(this.waterAt(p.x, p.z), m.y + flowY)
  }

  private keepOffSurface(surface: number, rise: number): void {
    const p = this.position
    if (!Number.isFinite(surface)) {
      this.aboveWater = true
      return
    }
    const h = p.y - surface
    const band = SWIM.surfaceBand
    if (Math.abs(h) >= band) {
      this.aboveWater = h > 0
      return
    }
    if (this.aboveWater && rise < -0.05) this.aboveWater = false
    else if (!this.aboveWater && rise > 0.05) this.aboveWater = true
    p.y = Math.max(surface + (this.aboveWater ? band : -band), this.contact.lowest(p.x, p.z, p.y))
  }

  /** Turn input toward the middle; `edgeStrength` is how much of the pilot's turn it replaces. */
  private edgeSteer(): number {
    const f = FEEL
    const p = this.position
    const half = this.bounds.half
    const span = f.edgeTurnStart - f.edgeLimit
    const px = clamp((f.edgeTurnStart - (half - Math.abs(p.x))) / span, 0, 1)
    const pz = clamp((f.edgeTurnStart - (half - Math.abs(p.z))) / span, 0, 1)
    this.edgeStrength = 0
    if (px === 0 && pz === 0) {
      this.edgeTurning = false
      return 0
    }
    const ix = -Math.sign(p.x) * px
    const iz = -Math.sign(p.z) * pz
    const fx = -Math.sin(this.heading)
    const fz = -Math.cos(this.heading)
    const len = Math.sqrt(ix * ix + iz * iz)
    const inwardness = (fx * ix + fz * iz) / len
    // A turn starts only for a heading that points outward, so flying along
    // the edge is left alone, and once started it runs until the heading is
    // well inward, so it ends as one clear turn home rather than a nudge.
    if (!this.edgeTurning && inwardness < -0.02) this.edgeTurning = true
    else if (this.edgeTurning && inwardness > 0.5) this.edgeTurning = false
    if (!this.edgeTurning) return 0
    const inward = Math.atan2(-ix, -iz)
    const diff = wrapAngle(inward - this.heading)
    // Turn input is plus for right, which lowers the heading.
    const strength = Math.max(px, pz)
    this.edgeStrength = strength
    return -clamp(diff * 2, -1, 1)
  }

  /** Outward speed near the edge shrinks with the distance left, so the flyer slows into the limit instead of hitting it. */
  private holdEdge(flowX: number, flowZ: number): void {
    const f = FEEL
    const p = this.position
    const m = this.motion
    const half = this.bounds.half
    const tau = 1.5
    const roomX = half - f.edgeLimit - Math.abs(p.x)
    const roomZ = half - f.edgeLimit - Math.abs(p.z)
    const maxX = Math.max(roomX, 0) / tau
    const maxZ = Math.max(roomZ, 0) / tau
    const vx = m.x + flowX
    const vz = m.z + flowZ
    if (p.x > 0 ? vx > maxX : vx < -maxX) m.x = Math.sign(p.x) * maxX - flowX
    if (p.z > 0 ? vz > maxZ : vz < -maxZ) m.z = Math.sign(p.z) * maxZ - flowZ
  }

  /**
   * A safety, not a steer: reads the floor ahead along the motion and slows
   * the flyer just enough that it meets the floor gently. A fall is braked
   * to stop at the floor. The part of the motion heading up a rise is slowed
   * to what rides up it at `slideClimb` or less, and the part along the rise
   * is kept, so the flyer turns along a face instead of stopping. It never
   * adds a climb.
   */
  private lookAhead(flowX: number, flowY: number, flowZ: number): void {
    const f = FEEL
    const p = this.position
    const m = this.motion
    const ux = m.x + flowX
    const uy = m.y + flowY
    const uz = m.z + flowZ
    const hv = Math.sqrt(ux * ux + uz * uz)
    if (hv < 0.5 && uy >= 0) return
    const a = f.safetyBrake
    const r = f.floorClearance
    const at = this.floorAt
    let gap = p.y - this.contact.lowest(p.x, p.z, p.y)
    let lastRun = 0
    const times = f.lookAhead
    for (let k = 0; k < times.length; k++) {
      const t = times[k]!
      const x = p.x + ux * t
      const z = p.z + uz * t
      const eye = p.y + uy * t
      const floor = at(x, z, eye) + r
      if (floor > p.y + Math.max(uy, 0) * t) {
        const gx = (at(x + 1, z, eye) - at(x - 1, z, eye)) / 2
        const gz = (at(x, z + 1, eye) - at(x, z - 1, eye)) / 2
        const slope = Math.sqrt(gx * gx + gz * gz)
        if (slope < 1e-6) break
        const upX = gx / slope
        const upZ = gz / slope
        const approach = ux * upX + uz * upZ
        if (approach <= 0) break
        const meet = f.slideClimb / slope
        const allowed = Math.sqrt(meet * meet + 2 * a * lastRun * (approach / hv))
        if (approach > allowed) {
          m.x -= (approach - allowed) * upX
          m.z -= (approach - allowed) * upZ
        }
        break
      }
      if (p.y - floor < gap) gap = p.y - floor
      lastRun = hv * t
    }
    const fall = -Math.sqrt(2 * a * Math.max(gap, 0))
    if (uy < fall) m.y = fall - flowY
  }
}

/** The near plane for an eye `distance` metres from the floor: under it by the frustum corner's reach at a 60 degree view, rounded down to a power of two. */
function nearPlaneLimit(distance: number): number {
  if (!Number.isFinite(distance)) return Infinity
  const reach = distance / 1.6
  if (reach >= 2) return Infinity
  return Math.max(0.125, Math.pow(2, Math.floor(Math.log2(Math.max(reach, 1e-3)))))
}
