/**
 * The eagle as the player flies it: reads the drone's controls, flies,
 * lands, stands, walks and takes off, animates the bird and moves the
 * camera, in the drone's place (`FlightPilot`). The bird system draws what
 * this writes in `frame`.
 *
 * Four modes. Flying, the flight model moves the eagle and the best
 * landing spot ahead is offered (outlined); E or the pad's south button
 * commits to it. Approaching, the eagle flies its own planned approach,
 * flare and landing; a second press cancels it, and a collision hands it
 * back to the flight model. Standing, it walks where the player points
 * relative to the camera, hops on a tap of Space and takes off on a held
 * Space. Taking off, it flies its planned take-off, then flies again.
 * Landing spots on trains are flown, stood on and left in the car's frame.
 */
import { Vector3, type PerspectiveCamera } from 'three/webgpu'
import { EagleAnimator } from '../../bird/animator'
import { APPROACH, newApproachSample, planApproach, sampleApproach, type ApproachPlan } from '../../bird/approach'
import { EAGLE_CAMERA, EagleCameraRig, standingFloor, type CameraFocus, type EagleView, type FloorAt } from '../../bird/camera-rig'
import { bodyPitch, createEagleState, driftOf, stepEagle, teleportEagle, type EagleInput, type FlightWorld } from '../../bird/flight'
import { EAGLE_RACE, newRaceState, standRefill, startTailwind, type ObstacleQuery } from '../../bird/race'
import { applyTumble, tumbleRoll } from '../../bird/tumble'
import { BALL_OVER_GROUND, FLAT_TOE_LIFT, GroundAnimator, type GroundExtras } from '../../bird/ground-animator'
import { EagleCall } from '../../bird/call'
import type { IdleAction } from '../../bird/idle'
import { placeFoot, SOLE } from '../../bird/leg-ik'
import { findGroundSpot, scoreSpot, type PerchSpot } from '../../bird/perch'
import { POSES, STAND_HEIGHT, blendPoses, clonePose, type BirdPose, type LegPose } from '../../bird/pose'
import type { FlutterView } from '../../bird/flutter'
import { newTakeoffSample, planTakeoff, sampleTakeoff, type TakeoffPlan } from '../../bird/takeoff'
import { WALK, Walker, type Surface, type WalkInput } from '../../bird/walk'
import type { FlightControls } from '../../flight/flyer'
import type { FlightPilot } from '../../flight/pilot'
import type { LegAir } from '../../bird/legs'
import { steer, type LinePoint } from '../../bird/autopilot'
import type { CarrierPose, PerchWorld } from './perch-world'

/** Metres in front of the camera the eagle appears when the player switches to it. */
const SWITCH_AHEAD = 7
/** Radians of heading offset a pixel of locked mouse asks for, and of climb. */
const MOUSE_TURN = 0.0028
const MOUSE_PITCH = 0.0035
/** A held mouse climb or descent fades back to level with this time constant, seconds. */
const MOUSE_PITCH_TAU = 2.5
/** Wind strength 1 (a storm) as m/s. */
const STORM_WIND = 15
/** Past this many metres between the flyer and the eagle, something else moved the player (a preset, the map, a ride), and the eagle goes there. */
const MOVED = 40
/** Seconds between searches for a landing spot, and how many of the best are tried for an approach. */
const SEARCH_EVERY = 0.2
const SEARCH_TRIES = 3
/** Seconds Space must be held on the ground to take off; a shorter press hops. */
const HOLD_TO_FLY = 0.35
/** Seconds the pose takes to settle from the landing into the stance, and the feet from reaching to standing. */
const SETTLE = 0.9
const FEET_SETTLE = 0.12
/** Orbit radians a pixel of locked mouse turns, and a second at full stick. */
const ORBIT_MOUSE = 0.004
const ORBIT_STICK = 2.2
/** Metres the approach may sink under the floor before it counts as a collision. */
const COLLISION_GAP = 0.3
/** Seconds between notices that the flow meter is full. */
const FLOW_NOTICE_GAP = 25
/** Metres within which a race's start perch always wins the landing offer, so E flies there from well off. */
export const START_PERCH_REACH = 150
/** Metres ahead along the motion an outlanding tries to come down, in this order; a spot more than `OUTLAND_RISE` metres over the eagle is not tried. */
const OUTLAND_AHEAD = [12, 16, 10, 20, 26]
const OUTLAND_RISE = 4

export type EagleMode = 'flight' | 'approach' | 'ground' | 'takeoff'

/** The eagle's frame, for the bird system and for the dive effects. */
export interface EagleFrame {
  /** World metres of the body's middle, wingbeat bob included. */
  x: number
  y: number
  z: number
  /** Radians: heading (0 faces +Z), nose above level, bank right wing down (+). */
  yaw: number
  pitch: number
  roll: number
  pose: BirdPose
  /** 0 wings open to 1 folded in a full stoop, airspeed in m/s and the load in g: what dive streaks and wingtip trails read. */
  dive: number
  airspeed: number
  load: number
  mode: EagleMode
  /** The fingers' and tail feathers' own movement, or null when the eagle stands. */
  flutter: FlutterView | null
  /** Wingbeat amplitude 0 to 1, and how far into the landing flare. */
  flap: number
  flare: number
}

/** The structures a racing eagle can touch; `near` refreshes the moving ones round (x, z) before a step. */
export interface RaceObstacles {
  query: ObstacleQuery
  near(x: number, z: number): void
}

/** What the eagle reads of the world each frame. */
export interface EagleWorldInputs {
  heightAt(x: number, z: number): number
  /** What the cameras and landings keep above at (x, z): ground, roofs with the camera's margin, and water. */
  floorAt(x: number, z: number): number
  /** Ground and roofs without water at (x, z); with `y`, the eagle's height, a deck it is under is left out. */
  solidAt(x: number, z: number, y?: number): number
  /** A lake's surface at (x, z), or -Infinity. */
  waterAt(x: number, z: number): number
  /** The forest's crowns at (x, z), or -Infinity. */
  canopyAt(x: number, z: number): number
  /** Made on first use, since only race mode reads them. */
  obstacles(): RaceObstacles | null
  /** Highest surface as drawn at (x, z): ground, roof slopes, chimneys, decks and water; what a landing comes down onto. */
  surfaceAt(x: number, z: number): number
  sun(): { x: number; y: number; z: number }
  /** Wind direction (x, z), unit, and strength 0 to 1. */
  wind(): { x: number; z: number; strength: number }
  elevationOffset: number
  half: number
}

/** A scripted walk for review: the stick in the walking frame, and Space held. */
export interface ScriptedWalk {
  x: number
  z: number
  space: boolean
  /** True bounds at a run, as Shift does. */
  run?: boolean
}

const IDENTITY: CarrierPose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vz: 0 }
/** The approach onto a perch with something solid under it: the swoop ends coming down gently onto it. */
const FROM_ABOVE = { dipScale: -0.4, touchClimb: -0.08 }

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

function mixLeg(out: LegPose, to: LegPose, t: number): void {
  out.hip += (to.hip - out.hip) * t
  out.knee += (to.knee - out.knee) * t
  out.ankle += (to.ankle - out.ankle) * t
  out.splay += (to.splay - out.splay) * t
  out.grip += (to.grip - out.grip) * t
  out.toeSpread += (to.toeSpread - out.toeSpread) * t
  out.toeLift += (to.toeLift - out.toeLift) * t
  out.foot += (to.foot - out.foot) * t
}

export class EaglePlay implements FlightPilot {
  readonly state = createEagleState(0, 0, 0, 0)
  readonly animator = new EagleAnimator()
  readonly rig = new EagleCameraRig()
  readonly walker = new Walker()
  readonly ground = new GroundAnimator()
  /** The eagle's calls, on demand and now and then by itself. */
  readonly voice = new EagleCall()
  readonly frame: EagleFrame
  mode: EagleMode = 'flight'
  /** The spot outlined now, or null. */
  offered: PerchSpot | null = null
  /** The spot flown to or stood on, or null. */
  spot: PerchSpot | null = null
  /** True when `update` ran since the bird system last drew, so a parked flight hides the eagle. */
  flown = false
  /** Input that replaces the player's controls while set, for scripted review flights. */
  scripted: EagleInput | null = null
  /** Walking input that replaces the player's on the ground while set, for review. */
  scriptedWalk: ScriptedWalk | null = null
  /** The landing world, set by the bird system once it can make it. */
  perches: PerchWorld | null = null
  /** Says a short line to the player, such as why a landing was refused. */
  onNotice: ((text: string) => void) | null = null
  /** Race start perches; within `START_PERCH_REACH` metres one wins the landing offer over every other spot. */
  startPerches: readonly PerchSpot[] = []
  /** False during a race: train roofs are not offered, so the eagle cannot ride to the finish. */
  trainPerches = true
  private pinned: LegAir | null = null
  private pinnedAt = 0
  /** A drawn line the bot flies in the player's place while set, for review runs. */
  private autoLine: readonly LinePoint[] | null = null
  private readonly autoProgress = { segment: 0 }
  /** Counts of touchdowns and of pushes off a surface, and how far into the landing flare, for the sound. */
  touchdowns = 0
  pushes = 0
  flare = 0
  private readonly world: FlightWorld
  private obstacles: RaceObstacles | null = null
  /** Milliseconds a race-mode flight step takes with its floor and collider queries, eased over frames. */
  stepMs = 0
  private flowNoticeAt = -Infinity
  /** True from an outlanding until the eagle stands: the approach cannot be cancelled and keeps above the slope. */
  private outlanding = false
  /** 1 when the last graze hit on the right, -1 on the left, so the tumble rolls that way. */
  private tumbleSide = 1
  private grazesSeen = 0
  private wasFull = false
  private readonly input: EagleInput = { turn: 0, pitch: 0, flap: 0, brake: 0, dive: false }
  private aimTurn = 0
  private aimPitch = 0
  private lastHeading = 0
  private time = 0
  private placed = false
  private readonly scratch = new Vector3()
  private readonly groundVelocity = { x: 0, y: 0, z: 0 }
  private readonly spots: PerchSpot[] = []
  private readonly tried: (PerchSpot | null)[] = Array.from({ length: SEARCH_TRIES }, () => null)
  private searchClock = 0
  /** The frame the spot lives in: a train car's, or the world's. */
  private readonly carrier: CarrierPose = { ...IDENTITY }
  /** The spot in its frame. */
  private readonly spotLocal = { x: 0, y: 0, z: 0 }
  private plan: ApproachPlan | null = null
  private planTime = 0
  private readonly sample = newApproachSample()
  private surface: Surface | null = null
  private settle = 1
  private readonly landingPose = clonePose(POSES.landing)
  private readonly landingBody = { x: 0, y: 0, z: 0 }
  private readonly pose = clonePose(POSES.glide)
  private readonly legScratch = { ...POSES.standing.legL }
  private takeoff: TakeoffPlan | null = null
  private takeoffTime = 0
  private readonly takeSample = newTakeoffSample()
  private spaceHeld = 0
  private spaceWas = false
  private readonly walkInput: WalkInput = { x: 0, z: 0, hop: false, run: false }
  private readonly focus: CameraFocus = { mode: 'flight', spot: null, orbitYaw: 0, orbitPitch: 0, walkHeading: null }
  /** The camera never shakes when the player's system asks for reduced motion. */
  private readonly cameraWeather = { turbulence: 0, steady: (globalThis as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false }
  private readonly spotWorld = { x: 0, y: 0, z: 0 }
  private readonly look = { x: 0, y: 0, z: 0 }
  private readonly extras: GroundExtras = { look: null, wind: 0.2, high: false, crouch: 0, wingsOpen: 0, branch: false }
  private readonly lookAngles = { yaw: 0, pitch: 0 }
  private walkTarget = NaN
  /** Where the eagle was at the end of the last update, as the flyer then holds it. */
  private readonly leftAt = { x: 0, y: 0, z: 0 }
  private readonly markerCarrier: CarrierPose = { ...IDENTITY }
  private cameraHeading = 0
  /** How far the camera's floor has moved from flight's floor (0) to the standing floor over the drawn roof (1), linearly; the floor itself follows its smoothstep. */
  private standRamp = 0
  private standShare = 0
  private readonly standingFloor: FloorAt
  private readonly cameraFloor: FloorAt = (x, z) => {
    const flight = this.inputs.floorAt(x, z)
    return this.standShare > 0 ? flight + (this.standingFloor(x, z) - flight) * this.standShare : flight
  }

  constructor(private readonly inputs: EagleWorldInputs) {
    this.standingFloor = standingFloor(inputs.surfaceAt)
    const sun = { x: 0, y: 1, z: 0 }
    const wind = { x: 1, z: 0 }
    this.world = {
      heightAt: inputs.heightAt,
      floorAt: inputs.solidAt,
      waterAt: inputs.waterAt,
      canopyAt: inputs.canopyAt,
      sun,
      windDirection: wind,
      windSpeed: 0,
      time: 0,
      elevationOffset: inputs.elevationOffset,
      half: inputs.half,
    }
    this.frame = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, pose: this.pose, dive: 0, airspeed: 0, load: 1, mode: 'flight', flutter: null, flap: 0, flare: 0 }
  }

  get position(): { x: number; y: number; z: number } {
    return this.state
  }

  get velocity(): { x: number; y: number; z: number } {
    const v = this.groundVelocity
    v.x = this.state.vx
    v.y = this.state.vy
    v.z = this.state.vz
    return v
  }

  /** Height of the floor under the eagle, metres. */
  floorBelow(): number {
    return this.inputs.floorAt(this.state.x, this.state.z)
  }

  get view(): EagleView {
    return this.rig.view
  }

  /** The field of view the eagle's camera wants, degrees. */
  get fov(): number {
    return this.rig.pose.fov
  }

  /** True in race-mode flight. */
  get race(): boolean {
    return this.state.race
  }

  /** Race-mode flight on or off; either way stamina, flow and the tailwind start afresh. */
  setRace(on: boolean): void {
    this.useObstacles()
    Object.assign(this.state, newRaceState())
    this.state.race = on
  }

  /** The colliders the flight grazes, made the first time the eagle flies. */
  private useObstacles(): void {
    if (this.obstacles) return
    this.obstacles = this.inputs.obstacles()
    this.world.obstacles = this.obstacles?.query
  }

  /** Starts the tailwind if the flow meter is full; says so when it is not. */
  tailwind(): void {
    const s = this.state
    if (!s.race || this.mode !== 'flight') return
    if (!startTailwind(s, s.airspeed) && s.tumble <= 0) this.onNotice?.('The tailwind needs a full flow meter. Fly close to the ground, rock, masts and the train.')
  }

  setView(view: EagleView): void {
    this.rig.setView(view)
  }

  /** Turns the camera round the standing eagle: bearing `yaw` toward it and `pitch` above the level, radians. */
  orbit(yaw: number, pitch: number): void {
    this.rig.setOrbit(yaw, pitch)
  }

  /** Seconds into the current approach or take-off and its whole length, for review; 0 otherwise. */
  get progress(): { time: number; duration: number } {
    if (this.mode === 'approach' && this.plan) return { time: this.planTime, duration: this.plan.duration }
    if (this.mode === 'takeoff' && this.takeoff) return { time: this.takeoffTime, duration: this.takeoff.duration }
    return { time: 0, duration: 0 }
  }

  /** The kind of take-off under way, or ''. */
  get takeoffKind(): string {
    return this.mode === 'takeoff' && this.takeoff ? this.takeoff.kind : ''
  }

  /**
   * Puts the eagle `SWITCH_AHEAD` metres in front of `camera`, flying the
   * way it looks, so the switch from the drone keeps the view.
   */
  placeBefore(camera: PerspectiveCamera): void {
    const dir = camera.getWorldDirection(this.scratch)
    const heading = Math.atan2(dir.x, dir.z)
    const x = camera.position.x + Math.sin(heading) * SWITCH_AHEAD
    const z = camera.position.z + Math.cos(heading) * SWITCH_AHEAD
    const y = Math.max(camera.position.y, this.inputs.floorAt(x, z) + 8)
    this.place(x, y, z, heading)
    // The flyer is at the camera until the first frame, a few metres off, so a placement made before it stays.
    this.leftAt.x = x
    this.leftAt.y = y
    this.leftAt.z = z
  }

  /** Puts the eagle at world (x, y, z) facing `heading` (0 faces +Z), flying, for review flights. */
  place(x: number, y: number, z: number, heading: number): void {
    teleportEagle(this.state, x, y, z, heading)
    this.animator.reset(this.state)
    this.rig.reset()
    this.aimTurn = 0
    this.aimPitch = 0
    this.lastHeading = heading
    this.placed = true
    this.toFlight()
    this.offered = null
  }

  /** Called by the flight when the flyer was moved elsewhere (a preset, the map, the end of a ride): the eagle follows. */
  followFlyer(x: number, y: number, z: number, yaw: number): void {
    // The flyer holds where the eagle was at the end of the last frame; only a flyer moved away from there was moved by something else.
    const left = this.leftAt
    if (this.placed && Math.hypot(x - left.x, y - left.y, z - left.z) < MOVED) return
    // A three.js yaw looks along -Z; the eagle's heading 0 faces +Z.
    this.place(x, Math.max(y, this.inputs.floorAt(x, z) + 8), z, yaw + Math.PI)
  }

  /** Lands on `spot` now if an approach can be flown to it; returns whether it committed. */
  commit(spot: PerchSpot): boolean {
    if (!this.perches) return false
    if (!this.frameOf(spot)) return false
    const plan = this.planTo(spot)
    if (!plan) return false
    this.begin(spot, plan)
    return true
  }

  /** Starts flying `plan` onto `spot`, whose frame `frameOf` has set. */
  private begin(spot: PerchSpot, plan: ApproachPlan): void {
    this.spot = spot
    this.plan = plan
    this.planTime = 0
    this.surface = this.perches!.surfaceFor(spot)
    this.mode = 'approach'
  }

  /** Takes off now from standing; does nothing in other modes. `heading` (radians) asks for a drop that way where the drop is clear. */
  takeOff(heading?: number): void {
    if (this.mode === 'ground') this.startTakeoff(heading)
  }

  /** Stands the eagle on fixed `spot` at once, facing `heading` radians, with no approach: for a race's start and retry. */
  standOn(spot: PerchSpot, heading: number): boolean {
    if (!this.perches || spot.carrier >= 0 || !this.frameOf(spot)) return false
    const s = this.state
    teleportEagle(s, spot.x, spot.y + BALL_OVER_GROUND, spot.z, heading)
    this.animator.reset(s)
    this.rig.reset()
    this.aimTurn = 0
    this.aimPitch = 0
    this.autoLine = null
    this.offered = null
    this.spot = spot
    this.plan = null
    this.takeoff = null
    this.surface = this.perches.surfaceFor(spot)
    this.walker.place(this.surface, this.spotLocal.x, this.spotLocal.z, heading, this.spotLocal.y)
    this.ground.reset()
    Object.assign(this.landingPose, clonePose(POSES.standing))
    this.settle = 1
    this.spaceHeld = 0
    this.spaceWas = true
    this.walkTarget = heading
    this.mode = 'ground'
    this.outlanding = false
    this.placed = true
    return true
  }

  /** Flies `line` as the par bot does, in the player's place, until null. */
  autopilot(line: readonly LinePoint[] | null): void {
    this.autoLine = line
    this.autoProgress.segment = 0
  }

  /** Pins the air the flight reads (wind, sun and thermal clock from now) to `air`, or gives it back to the weather with null. */
  pinAir(air: LegAir | null): void {
    this.pinned = air
    this.pinnedAt = this.time
  }

  /** Calls now: a few whistled notes, the head lifted and the beak opening on each. */
  call(): void {
    this.voice.call()
  }

  /** Starts an idle action now, for review. */
  idle(action: IdleAction, side = 1): void {
    this.ground.idle.start(action, side)
  }

  update(dt: number, controls: FlightControls, camera: PerspectiveCamera): void {
    this.flown = true
    this.time += dt
    this.flare = 0
    this.readWorld()
    const presses = controls.actionPresses
    controls.actionPresses = 0
    if (this.mode === 'flight') this.fly(dt, controls, presses)
    else if (this.mode === 'approach') this.approach(dt, controls, presses)
    else if (this.mode === 'ground') this.stand(dt, controls)
    else this.takingOff(dt, controls)
    // A press made standing or taking off is not kept for later.
    controls.tailwindPresses = 0
    this.voice.update(dt, this.state.dive > 0.2)
    this.voice.apply(this.pose)
    this.moveCamera(dt, camera)
    this.leftAt.x = this.state.x
    this.leftAt.y = this.state.y
    this.leftAt.z = this.state.z
  }

  private fly(dt: number, controls: FlightControls, presses: number): void {
    this.readControls(controls, dt)
    const s = this.state
    // Free flight grazes the pillars, masts and coaches too.
    this.useObstacles()
    this.obstacles?.near(s.x, s.z)
    if (s.race) {
      if (controls.tailwindPresses > 0 && dt > 0) this.tailwind()
      this.sayFlowFull()
    }
    if (this.autoLine) steer(s, this.autoLine, this.world, this.autoProgress, this.input)
    const began = performance.now()
    stepEagle(s, this.scripted ?? this.input, this.world, dt)
    if (dt > 0) this.stepMs += (performance.now() - began - this.stepMs) * 0.05
    if (s.outland) {
      this.outland()
      if (this.mode === 'approach') this.approach(0, controls, 0)
      else this.stand(0, controls)
      return
    }
    if (s.grazes !== this.grazesSeen) {
      this.grazesSeen = s.grazes
      this.tumbleSide = s.bank >= 0 ? 1 : -1
    }
    const pose = this.animator.update(s, dt, { turbulence: Math.max(this.world.windSpeed / STORM_WIND, s.bumps), look: null })
    blendPoses(pose, pose, 0, this.pose)
    const tumbled = s.tumble > 0 ? 1 - s.tumble / EAGLE_RACE.tumble : 1
    applyTumble(this.pose, tumbled, this.time)
    const roll = tumbleRoll(tumbled, this.time, this.tumbleSide)
    this.writeFrame(s.x, s.y + this.animator.bob * Math.cos(s.bank), s.z, s.heading, s.climbAngle, s.bank + roll)
    this.searchClock -= dt
    if (this.searchClock <= 0) {
      this.searchClock = SEARCH_EVERY
      this.search()
    }
    if (presses > 0 && dt > 0) {
      if (this.offered && this.commit(this.offered)) this.offered = null
      else this.onNotice?.('No landing spot ahead. Fly lower and slower toward rock, open ground or a train.')
    }
  }

  /**
   * An outlanding: the eagle comes down on the ground just ahead with the
   * usual approach and landing, slope or not. Where no approach fits, it
   * settles onto its feet where it is.
   */
  private outland(): void {
    const s = this.state
    s.outland = false
    const perches = this.perches
    if (!perches) return
    const ground = Math.hypot(s.vx, s.vz)
    const heading = ground > 0.5 ? Math.atan2(s.vx, s.vz) : s.heading
    const spots = this.spots
    spots.length = 0
    for (const ahead of OUTLAND_AHEAD) {
      const x = s.x + Math.sin(heading) * ahead
      const z = s.z + Math.cos(heading) * ahead
      const y = this.inputs.surfaceAt(x, z)
      if (y > s.y + OUTLAND_RISE || this.inputs.waterAt(x, z) >= y) continue
      spots.push({ kind: 'ground', x, y, z, vx: 0, vz: 0, approach: heading, carrier: -1, room: 2 })
    }
    this.outlanding = true
    // Clear of the slope if it can be; else the nearest, kept above the slope as it is flown.
    for (const clear of [true, false]) {
      for (const spot of spots) {
        this.frameOf(spot)
        const plan = this.planTo(spot, clear)
        if (plan) {
          this.begin(spot, plan)
          return
        }
      }
    }
    const here: PerchSpot = { kind: 'ground', x: s.x, y: this.inputs.surfaceAt(s.x, s.z), z: s.z, vx: 0, vz: 0, approach: heading, carrier: -1, room: 2 }
    this.spot = here
    this.frameOf(here)
    this.surface = perches.surfaceFor(here)
    this.sample.y = Math.max(s.y - here.y, APPROACH.touchUp)
    this.touchdown(here.x, here.z, s.heading)
  }

  /** Says once a fill that the flow meter is full and Q (or the right shoulder) gives a tailwind. */
  private sayFlowFull(): void {
    const full = this.state.flow >= 1
    if (full && !this.wasFull && this.time - this.flowNoticeAt > FLOW_NOTICE_GAP) {
      this.flowNoticeAt = this.time
      this.onNotice?.('Flow full: Q, the right shoulder button or Tailwind for a tailwind.')
    }
    this.wasFull = full
  }

  /** Finds the best spot ahead that an approach can be flown to, and offers it. */
  private search(): void {
    const perches = this.perches
    if (!perches) return
    const s = this.state
    const was = this.offered
    this.offered = null
    for (const start of this.startPerches) {
      if (Math.hypot(start.x - s.x, start.z - s.z) > START_PERCH_REACH) continue
      if (this.frameOf(start) && this.planTo(start)) {
        this.offered = start
        return
      }
    }
    perches.spotsNear(s.x, s.z, this.spots)
    if (!this.trainPerches) {
      let kept = 0
      for (const spot of this.spots) if (spot.kind !== 'train') this.spots[kept++] = spot
      this.spots.length = kept
    }
    const open = findGroundSpot(s, perches)
    if (open) this.spots.push(open)
    // The best few in order; a spot already offered keeps a small lead, so the outline does not flick between two.
    const tried = this.tried
    tried.fill(null)
    for (let k = 0; k < SEARCH_TRIES; k++) {
      let best: PerchSpot | null = null
      let bestScore = -Infinity
      for (const spot of this.spots) {
        if (tried.includes(spot)) continue
        const score = scoreSpot(s, spot) + (was && Math.hypot(spot.x - was.x, spot.z - was.z) < 3 ? 0.15 : 0)
        if (score > bestScore) {
          bestScore = score
          best = spot
        }
      }
      if (!best) return
      tried[k] = best
      if (perches.stillGood(best) && this.frameOf(best) && this.planTo(best)) {
        this.offered = best
        return
      }
    }
  }

  /** Sets the carrier frame and the spot's place in it; false when the carrier is gone. */
  private frameOf(spot: PerchSpot): boolean {
    if (spot.carrier >= 0) {
      if (!this.perches?.carrier(spot.carrier, this.carrier)) return false
    } else Object.assign(this.carrier, IDENTITY)
    const c = this.carrier
    const dx = spot.x - c.x
    const dz = spot.z - c.z
    const cos = Math.cos(c.yaw)
    const sin = Math.sin(c.yaw)
    this.spotLocal.x = cos * dx - sin * dz
    this.spotLocal.y = spot.y - c.y
    this.spotLocal.z = sin * dx + cos * dz
    return true
  }

  /** The approach from where the eagle is now to `spot`, in the spot's frame, or null; `clear` false skips the check that it clears the ground. */
  private planTo(spot: PerchSpot, clear = true): ApproachPlan | null {
    const c = this.carrier
    const s = this.state
    const cos = Math.cos(c.yaw)
    const sin = Math.sin(c.yaw)
    const dx = s.x - c.x
    const dz = s.z - c.z
    const start: [number, number, number] = [cos * dx - sin * dz - this.spotLocal.x, s.y - c.y - this.spotLocal.y, sin * dx + cos * dz - this.spotLocal.z]
    const rvx = s.vx - c.vx
    const rvz = s.vz - c.vz
    const velocity: [number, number, number] = [cos * rvx - sin * rvz, s.vy, sin * rvx + cos * rvz]
    const spotY = c.y + this.spotLocal.y
    // The drawn surface with water, so the dip never runs under a lake's surface and comes down onto a roof as drawn.
    const floor = (px: number, pz: number): number => {
      const lx = px + this.spotLocal.x
      const lz = pz + this.spotLocal.z
      return this.inputs.surfaceAt(c.x + cos * lx + sin * lz, c.z - sin * lx + cos * lz) - spotY
    }
    if (!clear) return planApproach(start, velocity, spot.approach, null)
    if (spot.kind === 'train') {
      // Onto a train: in from the side, never dipping under the roof's edge or rising into the contact wire.
      return planApproach(start, velocity, start[0] > 0 ? -Math.PI / 2 : Math.PI / 2, floor, FROM_ABOVE)
    }
    // A pylon's arm and a tree's crown fill the space under the spot, so the swoop comes down onto them.
    if (spot.kind === 'pylon' || spot.kind === 'tree') return planApproach(start, velocity, spot.approach, floor, FROM_ABOVE)
    return planApproach(start, velocity, spot.approach, floor)
  }

  private approach(dt: number, controls: FlightControls, presses: number): void {
    const spot = this.spot!
    const plan = this.plan!
    if (spot.carrier >= 0 && !this.perches?.carrier(spot.carrier, this.carrier)) {
      this.onNotice?.('The train is gone.')
      this.cancel()
      this.fly(dt, controls, 0)
      return
    }
    // An outlanding cannot be called off: the eagle has nothing left to fly on.
    if (presses > 0 && !this.outlanding) {
      this.cancel()
      this.fly(dt, controls, 0)
      return
    }
    this.readControls(controls, dt)
    this.planTime += dt
    const a = sampleApproach(plan, this.planTime, this.sample)
    const c = this.carrier
    const cos = Math.cos(c.yaw)
    const sin = Math.sin(c.yaw)
    const lx = this.spotLocal.x + a.x
    const lz = this.spotLocal.z + a.z
    const s = this.state
    const x = c.x + cos * lx + sin * lz
    let y = c.y + this.spotLocal.y + a.y
    const z = c.z - sin * lx + cos * lz
    if (this.outlanding) y = Math.max(y, this.inputs.surfaceAt(x, z) + APPROACH.touchUp)
    else if (a.left > 0.35 && this.inputs.surfaceAt(x, z) > y + COLLISION_GAP) {
      this.onNotice?.('Glanced off. Still flying.')
      this.cancel()
      this.fly(dt, controls, 0)
      return
    }
    s.x = x
    s.y = y
    s.z = z
    s.vx = c.vx + cos * a.vx + sin * a.vz
    s.vy = a.vy
    s.vz = c.vz - sin * a.vx + cos * a.vz
    s.heading = wrap(a.heading + c.yaw)
    // The climb through the air, not along the path in a moving carrier's frame, sets the body's pitch.
    s.climbAngle = Math.atan2(s.vy, Math.hypot(s.vx - this.world.windDirection.x * driftOf(s, this.world), s.vz - this.world.windDirection.z * driftOf(s, this.world)))
    s.bank = a.bank
    s.airspeed = a.speed
    s.flap = a.flap
    s.flapPhase = a.flapPhase
    s.brake = a.flare
    this.flare = a.flare
    s.dive = 0
    s.load = 1 + Math.hypot(a.ax, a.ay, a.az) / 9.81
    s.effort = 0.5 + 0.5 * a.flare
    s.attack = 0.1 + 0.5 * a.flare
    const flight = this.animator.update(s, dt, { turbulence: this.world.windSpeed / STORM_WIND, look: null })
    const pose = this.pose
    blendPoses(flight, POSES.landing, a.flare * 0.85, pose)
    // The last moments: the body rears up toward the 58 to 61 degrees small birds touch down at (Provini et al. 2014), the wings reach forward into the stall and work against it.
    const last = smoothstep(0.45, 0, a.left)
    pose.pitch += 16 * last
    const pump = Math.sin(this.time * Math.PI * 2 * 3.2) * last * (1 - a.plant * 0.5)
    for (const wing of [pose.wingL, pose.wingR]) {
      wing.sweep += 10 * last
      wing.lift += 6 * last + 5 * pump
      wing.twist += 6 * last
      wing.tipLift += 4 * pump
    }
    pose.tail.fan = Math.min(1, pose.tail.fan + 0.1 * last)
    // The legs reach forward for the perch, then the feet go to it.
    mixLeg(pose.legL, POSES.preLand.legL, a.reach * (1 - a.plant))
    mixLeg(pose.legR, POSES.preLand.legR, a.reach * (1 - a.plant))
    if (a.plant > 0) this.plantFeet(pose, lx, this.spotLocal.y + a.y, lz, a.heading, a.plant)
    this.writeFrame(x, y, z, s.heading, s.climbAngle * (1 - a.flare * 0.6), a.bank)
    if (this.planTime >= plan.duration) this.touchdown(lx, lz, a.heading)
  }

  /** Writes leg angles that put the feet on the surface under the spot, mixed in by `share`. */
  private plantFeet(pose: BirdPose, bodyX: number, bodyY: number, bodyZ: number, heading: number, share: number): void {
    const surface = this.surface
    if (!surface) return
    const sin = Math.sin(heading)
    const cos = Math.cos(heading)
    const roll = (pose.roll * Math.PI) / 180
    for (let side = 0; side < 2; side++) {
      const s = side === 0 ? 1 : -1
      const fx = this.spotLocal.x + cos * WALK.hipWidth * s
      const fz = this.spotLocal.z - sin * WALK.hipWidth * s
      const h = surface.heightAt(fx, fz)
      const fy = Number.isNaN(h) ? this.spotLocal.y : h
      const dx = fx - bodyX
      const dz = fz - bodyZ
      const flatLeft = dx * cos - dz * sin
      const forward = dx * sin + dz * cos
      const flatUp = fy - bodyY + SOLE + BALL_OVER_GROUND
      const leg = this.legScratch
      Object.assign(leg, side === 0 ? pose.legL : pose.legR)
      placeFoot(leg, pose.pitch, s, {
        ball: [flatLeft * Math.cos(roll) + flatUp * Math.sin(roll), -flatLeft * Math.sin(roll) + flatUp * Math.cos(roll), forward],
        tarsusLean: 30,
        groundPitch: 0,
      })
      leg.grip = 0.2
      leg.toeSpread = 0.5
      leg.toeLift = FLAT_TOE_LIFT
      mixLeg(side === 0 ? pose.legL : pose.legR, leg, share)
    }
  }

  private touchdown(lx: number, lz: number, heading: number): void {
    const surface = this.surface!
    this.touchdowns++
    this.landingBody.x = lx
    this.landingBody.y = this.spotLocal.y + this.sample.y
    this.landingBody.z = lz
    Object.assign(this.landingPose, clonePose(this.pose))
    this.walker.place(surface, this.spotLocal.x, this.spotLocal.z, heading, this.spotLocal.y)
    this.ground.reset()
    this.settle = 0
    this.spaceHeld = 0
    this.spaceWas = true
    const spot = this.spot!
    // A crag is faced out over its drop, a train the way it runs; elsewhere the eagle keeps its heading.
    const c = this.carrier
    const runs = Math.atan2(Math.cos(c.yaw) * c.vx - Math.sin(c.yaw) * c.vz, Math.sin(c.yaw) * c.vx + Math.cos(c.yaw) * c.vz)
    this.walkTarget = spot.kind === 'crag' || spot.kind === 'ridge' ? wrap(spot.approach + Math.PI) : spot.kind === 'train' && Math.hypot(c.vx, c.vz) > 0.5 ? runs : NaN
    this.mode = 'ground'
    this.outlanding = false
  }

  /** Back to flight from wherever the eagle is, keeping its motion. */
  private cancel(): void {
    const s = this.state
    s.dive = 0
    s.brake = 0
    // The flight model takes over the motion as it is and pulls up from there, so nothing jumps.
    const airX = s.vx - this.world.windDirection.x * driftOf(s, this.world)
    const airZ = s.vz - this.world.windDirection.z * driftOf(s, this.world)
    s.airspeed = Math.max(Math.hypot(airX, airZ, s.vy), 4)
    s.heading = Math.atan2(airX, airZ)
    s.climbAngle = Math.atan2(s.vy, Math.hypot(airX, airZ))
    s.holdY = s.y + 6
    s.burstBeats = 0
    s.burstRest = 0
    this.lastHeading = s.heading
    this.toFlight()
  }

  private toFlight(): void {
    this.mode = 'flight'
    this.outlanding = false
    this.spot = null
    this.plan = null
    this.takeoff = null
    this.surface = null
    this.searchClock = 0
  }

  private stand(dt: number, controls: FlightControls): void {
    const spot = this.spot!
    const perches = this.perches
    if (spot.carrier >= 0) {
      if (!perches?.carrier(spot.carrier, this.carrier)) {
        this.startTakeoff()
        return
      }
      if (perches.blockedAhead(this.carrier)) {
        this.onNotice?.('Tunnel ahead.')
        this.startTakeoff()
        return
      }
    }
    // In race flight a standing eagle gets its wingbeats back, so it can fly on after an outlanding.
    if (this.state.race) standRefill(this.state, dt)
    const surface = this.surface!
    const walk = this.readWalk(controls, dt)
    if (walk === 'fly') {
      this.startTakeoff()
      return
    }
    const w = this.walker
    if (Math.hypot(this.walkInput.x, this.walkInput.z) > 0.15 || this.walkInput.hop) {
      this.walkTarget = NaN
      w.step(this.walkInput, surface, dt)
    } else if (!Number.isNaN(this.walkTarget) && this.settle >= 1) {
      w.face(this.walkTarget, surface, dt)
    } else w.step(this.walkInput, surface, dt)
    const extras = this.extras
    extras.wind = this.world.windSpeed / STORM_WIND
    extras.high = spot.kind === 'crag' || spot.kind === 'ridge' || spot.kind === 'pylon' || spot.kind === 'tree'
    // Thin perches the toes close round; on roofs, ground and rock tops they lie flat.
    extras.branch = spot.kind === 'tree' || spot.kind === 'pylon'
    extras.crouch = 0
    extras.wingsOpen = 0
    this.writeStanding(dt, extras)
  }

  /** Reads the ground controls into `walkInput`; returns 'fly' when Space or the south button has been held long enough to take off. */
  private readWalk(c: FlightControls, dt: number): 'walk' | 'fly' {
    const scripted = this.scriptedWalk
    let forward: number
    let right: number
    let space: boolean
    let run: boolean
    if (scripted) {
      forward = scripted.z
      right = -scripted.x
      space = scripted.space
      run = scripted.run === true
    } else {
      run = c.keyShift || c.touchRun
      forward = clamp(c.throttle + c.pitch + c.padPitch + c.touchLift, -1, 1)
      right = clamp(c.strafe + c.turn + c.padTurn + c.touchStrafe, -1, 1)
      space = c.keySpace || c.padSouth || c.touchHop
      // The mouse, a drag and the right stick turn the camera round the standing eagle.
      this.focus.orbitYaw = c.mouseX * ORBIT_MOUSE + (c.dragTurn + c.padStrafe) * ORBIT_STICK * dt
      this.focus.orbitPitch = c.mouseY * ORBIT_MOUSE - (c.dragPitch + c.padLift) * ORBIT_STICK * dt
      c.mouseX = c.mouseY = 0
      c.throttleSteps = 0
    }
    // Relative to the camera: forward is where it looks, in the frame the eagle stands in.
    const h = scripted ? this.walker.heading + this.carrier.yaw : this.cameraHeading
    const wx = Math.sin(h) * forward - Math.cos(h) * right
    const wz = Math.cos(h) * forward + Math.sin(h) * right
    const yaw = this.carrier.yaw
    this.walkInput.x = Math.cos(yaw) * wx - Math.sin(yaw) * wz
    this.walkInput.z = Math.sin(yaw) * wx + Math.cos(yaw) * wz
    this.walkInput.hop = false
    this.walkInput.run = run
    if (space) {
      this.spaceHeld += dt
      if (!this.spaceWas && this.spaceHeld >= HOLD_TO_FLY) return 'fly'
    } else {
      if (!this.spaceWas && this.spaceHeld > 0 && this.spaceHeld < HOLD_TO_FLY) this.walkInput.hop = true
      this.spaceHeld = 0
      this.spaceWas = false
    }
    return 'walk'
  }

  /** The standing pose from the walker, settling from the landing pose, written into the frame. */
  private writeStanding(dt: number, extras: GroundExtras): void {
    const w = this.walker
    const c = this.carrier
    const s = this.state
    const lookAngles = this.lookAngles
    extras.look = null
    const bodyY = w.y + w.bodyY - 0.04 * this.ground.uprightShare
    const cos = Math.cos(c.yaw)
    const sin = Math.sin(c.yaw)
    let bx = c.x + cos * w.x + sin * w.z
    let by = c.y + bodyY
    let bz = c.z - sin * w.x + cos * w.z
    const heading = wrap(w.heading + c.yaw)
    if (this.perches?.pointOfInterest(bx, by, bz, this.look)) {
      const dx = this.look.x - bx
      const dz = this.look.z - bz
      lookAngles.yaw = (wrap(Math.atan2(dx, dz) - heading) * 180) / Math.PI
      lookAngles.pitch = (Math.atan2(this.look.y - by, Math.hypot(dx, dz)) * 180) / Math.PI
      extras.look = Math.abs(lookAngles.yaw) < 130 ? lookAngles : null
    }
    const standing = this.ground.update(w, dt, extras)
    const pose = this.pose
    if (this.settle < 1) {
      this.settle = Math.min(1, this.settle + dt / SETTLE)
      const t = smoothstep(0, 1, this.settle)
      blendPoses(this.landingPose, standing, t, pose)
      // The feet stand from the first frame; only the reach of the legs eases out quickly.
      const feet = smoothstep(0, FEET_SETTLE / SETTLE, this.settle)
      Object.assign(pose.legL, this.landingPose.legL)
      Object.assign(pose.legR, this.landingPose.legR)
      mixLeg(pose.legL, standing.legL, feet)
      mixLeg(pose.legR, standing.legR, feet)
      // The body sinks from where it touched down onto its legs, giving a little at the knees.
      const give = Math.sin(Math.PI * Math.min(1, this.settle * 1.6)) * 0.035
      const lb = this.landingBody
      const fromX = c.x + cos * lb.x + sin * lb.z
      const fromZ = c.z - sin * lb.x + cos * lb.z
      bx = fromX + (bx - fromX) * t
      by = c.y + lb.y + (bodyY - lb.y) * t - give
      bz = fromZ + (bz - fromZ) * t
    } else blendPoses(standing, standing, 0, pose)
    // The body's own motion, so hops and the settling count too.
    if (dt > 0) {
      s.vx = (bx - s.x) / dt
      s.vy = (by - s.y) / dt
      s.vz = (bz - s.z) / dt
    }
    s.x = bx
    s.y = by
    s.z = bz
    s.heading = heading
    s.climbAngle = 0
    s.bank = 0
    s.airspeed = Math.hypot(c.vx, c.vz)
    s.flap = 0
    s.dive = 0
    this.writeFrame(bx, by, bz, heading, 0, 0)
  }

  private startTakeoff(toward?: number): void {
    const spot = this.spot!
    const w = this.walker
    const surface = this.surface!
    const c = this.carrier
    const cos = Math.cos(c.yaw)
    const sin = Math.sin(c.yaw)
    // Flight's own floor, so the climb out is clear of it by the time flight takes over.
    const floor = (x: number, z: number): number => {
      const h = surface.heightAt(x, z)
      const world = this.inputs.floorAt(c.x + cos * x + sin * z, c.z - sin * x + cos * z) - c.y
      return Number.isNaN(h) ? world : Math.max(h, world)
    }
    const onCarrier = spot.carrier >= 0
    this.takeoff = planTakeoff([w.x, w.y, w.z], w.heading, floor, onCarrier, Math.hypot(c.vx, c.vz), toward)
    this.takeoffTime = 0
    this.settle = 1
    this.mode = 'takeoff'
  }

  private takingOff(dt: number, controls: FlightControls): void {
    const plan = this.takeoff!
    const spot = this.spot
    if (spot && spot.carrier >= 0) this.perches?.carrier(spot.carrier, this.carrier)
    this.readControls(controls, dt)
    if (this.takeoffTime < plan.push && this.takeoffTime + dt >= plan.push) this.pushes++
    this.takeoffTime += dt
    const t = sampleTakeoff(plan, this.takeoffTime, this.takeSample)
    const c = this.carrier
    const cos = Math.cos(c.yaw)
    const sin = Math.sin(c.yaw)
    const s = this.state
    const x = c.x + cos * t.x + sin * t.z
    const y = c.y + t.y
    const z = c.z - sin * t.x + cos * t.z
    const heading = wrap(t.heading + c.yaw)
    s.x = x
    s.y = y
    s.z = z
    s.vx = c.vx + cos * t.vx + sin * t.vz
    s.vy = t.vy
    s.vz = c.vz - sin * t.vx + cos * t.vz
    const airX = s.vx - this.world.windDirection.x * driftOf(s, this.world)
    const airZ = s.vz - this.world.windDirection.z * driftOf(s, this.world)
    s.heading = heading
    s.climbAngle = Math.atan2(s.vy, Math.hypot(airX, airZ))
    s.bank = 0
    s.airspeed = Math.max(Math.hypot(airX, airZ, s.vy), 4)
    s.flap = t.flap
    s.flapPhase = t.flapPhase
    s.brake = 0.4 * (1 - t.air)
    s.dive = 0
    s.effort = 0.8
    s.attack = 0.2
    s.load = 1
    // On its feet the walker carries the steps; once airborne the flight pose takes over.
    const surface = this.surface
    if (surface && t.air < 1) {
      if (plan.kind === 'run' && this.takeoffTime < plan.push) this.walker.carry(t.x, t.z, t.speed, surface, dt)
      else if (this.takeoffTime < plan.push) this.walker.face(t.heading, surface, dt)
    }
    const extras = this.extras
    extras.crouch = t.crouch
    extras.wingsOpen = smoothstep(0, plan.push, this.takeoffTime) * 0.8
    extras.look = null
    const standing = this.ground.update(this.walker, dt, extras)
    const flight = this.animator.update(s, dt, { turbulence: this.world.windSpeed / STORM_WIND, look: null })
    const pose = this.pose
    blendPoses(standing, flight, t.air, pose)
    // Pushing off, the legs stretch down and back as in frame 2.
    mixLeg(pose.legL, POSES.takeOff.legL, t.push * 0.8)
    mixLeg(pose.legR, POSES.takeOff.legR, t.push * 0.8)
    // Airborne, the body rides the wingbeat as in flight, so the hand-over keeps its bob.
    this.writeFrame(x, y + this.animator.bob * t.air, z, heading, s.climbAngle * t.air * 0.7, 0)
    if (t.done) {
      s.holdY = s.y
      s.heading = Math.atan2(airX, airZ)
      s.climbAngle = Math.atan2(s.vy, Math.hypot(airX, airZ))
      s.burstBeats = 0
      s.burstRest = 0
      s.brake = 0
      this.lastHeading = s.heading
      this.toFlight()
    }
  }

  private writeFrame(x: number, y: number, z: number, yaw: number, pitch: number, roll: number): void {
    const f = this.frame
    const s = this.state
    f.x = x
    f.y = y
    f.z = z
    f.yaw = yaw
    f.pitch = pitch
    f.roll = roll
    f.pose = this.pose
    f.dive = s.dive
    f.airspeed = s.airspeed
    f.load = s.load
    f.mode = this.mode
    f.flutter = this.mode === 'ground' ? null : this.animator.flutter.out
    f.flap = s.flap
    f.flare = this.flare
  }

  private moveCamera(dt: number, camera: PerspectiveCamera): void {
    const s = this.state
    const focus = this.focus
    focus.mode = this.mode === 'approach' ? 'approach' : this.mode === 'ground' ? 'ground' : 'flight'
    focus.spot = null
    if (this.mode === 'approach' && this.spot) {
      const c = this.carrier
      const cos = Math.cos(c.yaw)
      const sin = Math.sin(c.yaw)
      this.spotWorld.x = c.x + cos * this.spotLocal.x + sin * this.spotLocal.z
      this.spotWorld.y = c.y + this.spotLocal.y
      this.spotWorld.z = c.z - sin * this.spotLocal.x + cos * this.spotLocal.z
      focus.spot = this.spotWorld
    }
    if (this.mode !== 'ground') focus.orbitYaw = focus.orbitPitch = 0
    const w = this.walker
    focus.walkHeading = this.mode === 'ground' && w.speed > 0.05 && w.hop < 0 ? wrap(w.heading + this.carrier.yaw) : null
    focus.gaitBob = this.mode === 'ground' ? w.bodyY - STAND_HEIGHT : 0
    const pitch = this.mode === 'flight' ? bodyPitch(s) : this.frame.pitch
    // Standing, the camera keeps above the roof as drawn; flight's floor is a flat box over the whole house. The floor eases between the two, so landing and take-off never jump.
    const standing = this.mode === 'ground' ? 1 : 0
    const step = dt / EAGLE_CAMERA.floorEase
    this.standRamp = dt > 0 ? clamp(this.standRamp + clamp(standing - this.standRamp, -step, step), 0, 1) : standing
    this.standShare = smoothstep(0, 1, this.standRamp)
    // Rough air low over forest, roofs and in the lee shakes the view as a storm does.
    this.cameraWeather.turbulence = Math.min(1, Math.max(this.world.windSpeed / STORM_WIND, this.mode === 'flight' ? s.bumps : 0))
    const view = this.rig.update(s, pitch, dt, this.cameraFloor, focus, this.cameraWeather)
    focus.orbitYaw = focus.orbitPitch = 0
    camera.up.set(0, 1, 0)
    camera.position.set(view.x, view.y, view.z)
    camera.lookAt(view.lookX, view.lookY, view.lookZ)
    // Right side down: the camera turns about its own view axis, which points back at the eye.
    camera.rotateZ(-view.roll)
    camera.updateMatrixWorld()
    this.cameraHeading = Math.atan2(view.lookX - view.x, view.lookZ - view.z)
  }

  /** Writes where the spot flown to or offered is now (world metres) into `out`; returns 2 when committed, 1 when offered, 0 when none. */
  spotNow(out: { x: number; y: number; z: number }): number {
    const spot = this.mode === 'approach' ? this.spot : this.mode === 'flight' ? this.offered : null
    if (!spot) return 0
    if (this.mode === 'approach') {
      out.x = this.spotWorld.x
      out.y = this.spotWorld.y
      out.z = this.spotWorld.z
      return 2
    }
    if (spot.carrier >= 0) {
      if (!this.perches?.carrier(spot.carrier, this.markerCarrier)) return 0
      // A train spot found at the last search has moved on since.
      const since = SEARCH_EVERY - this.searchClock
      out.x = spot.x + this.markerCarrier.vx * since
      out.y = spot.y
      out.z = spot.z + this.markerCarrier.vz * since
    } else {
      out.x = spot.x
      out.y = spot.y
      out.z = spot.z
    }
    return 1
  }

  private readWorld(): void {
    const w = this.world
    const pinned = this.pinned
    if (pinned) {
      w.sun.x = pinned.sun[0]
      w.sun.y = pinned.sun[1]
      w.sun.z = pinned.sun[2]
      w.windDirection.x = pinned.windToward[0]
      w.windDirection.z = pinned.windToward[1]
      w.windSpeed = pinned.windSpeed
      w.time = pinned.thermalTime + this.time - this.pinnedAt
      return
    }
    const sun = this.inputs.sun()
    w.sun.x = sun.x
    w.sun.y = sun.y
    w.sun.z = sun.z
    const wind = this.inputs.wind()
    w.windDirection.x = wind.x
    w.windDirection.z = wind.z
    w.windSpeed = wind.strength * STORM_WIND
    w.time = this.time
  }

  /**
   * The drone's controls as the eagle's: left and right (A, D, arrows, the
   * left stick, a drag or the locked mouse) bank; up and down (arrows, the
   * stick, the mouse) climb and descend; W and Space flap, Space also
   * climbing; S brakes; Shift holds the dive.
   */
  private readControls(c: FlightControls, dt: number): void {
    const s = this.state
    // A locked mouse asks for a heading offset that the turn then uses up, and for a climb that fades back to level.
    this.aimTurn = Math.max(-1.2, Math.min(1.2, this.aimTurn - c.mouseX * MOUSE_TURN))
    this.aimPitch = Math.max(-1, Math.min(1, this.aimPitch - c.mouseY * MOUSE_PITCH))
    c.mouseX = c.mouseY = 0
    c.throttleSteps = 0
    let turned = s.heading - this.lastHeading
    turned = Math.atan2(Math.sin(turned), Math.cos(turned))
    this.lastHeading = s.heading
    if (Math.sign(turned) === Math.sign(this.aimTurn)) {
      this.aimTurn = Math.abs(turned) >= Math.abs(this.aimTurn) ? 0 : this.aimTurn - turned
    }
    this.aimPitch *= Math.exp(-dt / MOUSE_PITCH_TAU)
    // A larger heading is a left turn, and a positive turn input banks right.
    const mouseTurn = Math.max(-1, Math.min(1, -this.aimTurn * 2.5))
    // E is a lift key for the drone but lands the eagle, so only Space climbs here.
    const climb = Math.max(c.keySpace ? 1 : 0, c.touchLift, c.padLift, 0)
    // Q is the tailwind here, so of the drone's descend keys only Shift dives.
    const sink = Math.max(c.keyShift || c.touchDive ? 1 : 0, -c.touchLift, -c.padLift, 0)
    const forward = Math.max(c.throttle, c.padThrottle, c.touchFlap ? 1 : 0, 0)
    const back = Math.max(-c.throttle, -c.padThrottle, c.touchBrake ? 1 : 0, 0)
    const i = this.input
    i.turn = clamp(c.turn + c.strafe + c.touchTurn + c.touchStrafe + c.dragTurn + c.padTurn + c.padStrafe + mouseTurn, -1, 1)
    i.pitch = clamp(c.pitch + c.touchPitch + c.dragPitch + c.padPitch + this.aimPitch + climb * 0.5, -1, 1)
    i.flap = Math.max(forward, climb)
    i.brake = back
    i.dive = sink > 0.5
  }
}
