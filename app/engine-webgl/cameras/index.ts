// `update()` runs after `Trains.update()`, so the ride seat and the coach it sits in
// come from the same train positions and cannot drift apart.
import {
  type DirectionalLight,
  Euler,
  type HemisphereLight,
  type InstancedMesh,
  Matrix4,
  PerspectiveCamera,
  Quaternion,
  Sphere,
  Vector3,
  type WebGLRenderer,
} from 'three'
import type { Flight } from '../../engine/flight'
import { FEEL } from '../../engine/flight'
import { padToken } from '../../engine/flight/pad-map'
import type { Trains } from '../train'
import { chainageOfArc } from '../../engine/train/layout'
import { CAMERA_NAMES, state, type CameraName } from '../../engine/api/state'
import { Cinematic, type CoverAt, type GroundAt, TunnelWatch } from '../../engine/systems/cameras/cinematic'
import { Boarding } from '../../engine/systems/cameras/board'
import { Chase, Follow, Glide, Ground } from '../../engine/systems/cameras/chase'
import { insideCar, nearestSeat, nearestWalkable, pickSeat, seatEye, TrainWalker } from '../../engine/systems/cameras/walker'
import { TrainPose } from '../../engine/train/pose'
import { TrainInteriors } from '../interiors'
import { carPlan, VARIANTS, type CarPlan, type Seat } from '../../engine/train/interiors/plans'
import { CAR_MODELS } from '../../engine/train/layout'
import { TwoFingerTap } from '../../engine/systems/cameras/tap'
import { INTRO_SECONDS, type IntroPath, type IntroPose } from '../../engine/systems/cameras/intro'
import type { RideLook } from '../options'
import { insideTrain, TrainExit, WINDOW_OUT as RIDE_APPROACH } from '../../engine/systems/cameras/exit'

const DEG = Math.PI / 180

/** Flight view field of view at rest, and how much it widens at top speed, in degrees. */
const FLY_FOV = 60
const FLY_FOV_WIDEN = 10
const FLY_FOV_SLOW = 20
const FLY_FOV_FAST = 180
const FOV_TAU = 0.8

const TRAIN_AIM_TAU = 0.45
/** Seconds without look input before the train camera starts to re-centre, and its time constant. */
const RECENTRE_DELAY = 1.5
const RECENTRE_TAU = 2.5
const FOLLOW_TAU = 1.4

export const RIDE_RANGE = 150
/** Seconds of the ease to the window before the cut in, and of the ease out after the cut out. */
const RIDE_IN = 2.2
const RIDE_OUT = 2.4
/** Less than elsewhere: it ends just outside a window a few metres over the rails. */
const RIDE_IN_CLEAR = 2
const RIDE_YAW_LIMIT = 170 * DEG
const RIDE_PITCH_LIMIT = 60 * DEG
/** Moves the eye toward the aisle and up, so the view back clears the seat's own headrest. */
const LEAN_OUT_FROM = 90 * DEG
const LEAN_OUT_AISLE = 0.3
const LEAN_OUT_UP = 0.2
/** Frames the landscape through the window with the pillar, seat back and table round it. */
const RIDE_LOOK = 32 * DEG
const RIDE_TILT = -5 * DEG
const VALLEY_SAMPLES = [50, 100, 150, 200] as const
/**
 * The coach body leans out of a curve on its springs, which tilts the view.
 * Radians of lean per m/s^2 of sideways acceleration, the most it leans, and
 * its time constant in seconds, which also smooths out any step in the
 * track's curvature so the view never twitches.
 */
const LEAN_PER_ACCEL = 1.2 * DEG
const LEAN_MAX = 2 * DEG
const LEAN_TAU = 1.1
const RIDE_FOV = 70
const INTERIOR_NEAR = 0.05
/** Metres from a car end within which the next car through an open gangway is drawn too. */
const NEIGHBOUR_REACH = 5
/** Stick or key deflection that gets a seated rider up to walk. */
const STAND_UP = 0.25
const INTERIOR_FAR = 40

const LOOK_RATE = 70 * DEG
const MAX_LOOK_PITCH = 80 * DEG
/** The mouse wheel zooms the train and ride views up to this magnification; the ease takes about half a second. */
const MAX_ZOOM = 4
const ZOOM_TAU = 0.15
/** A fully pressed trigger doubles or halves the zoom this many times a second. */
const PAD_ZOOM_RATE = 1.5

const INTRO_WAIT = 40
/** The 5 Hz world update needs a couple of ticks to see that a replay moved the camera. */
const INTRO_WAIT_LEAST = 1
const INTRO_REFLOOR = 1
/** The flyer's throttle when the first flight hands over: a slow drift, so the throttle prompt has something to teach. */
const INTRO_THROTTLE = 0.5
const INTRO_MIN_PITCH = -12 * DEG

type RidePhase = 'in' | 'seated' | 'out'

export interface CameraProbe {
  mode: CameraName
  local?: [number, number, number]
  localForward?: [number, number, number]
  drawnOffset?: number
  coachHidden?: boolean
  /** Riding a train: the car ridden, its interior, whether standing, and the seated eye in the car's frame. */
  car?: number
  variant?: string
  standing?: boolean
  seatEye?: [number, number, number]
  side?: number
  lean?: number
  hidden?: boolean
  margin?: number
  radius?: number
  distance?: number
  spot?: number
  fov?: number
  /** Any mode: metres to the nearest car's middle, whether the eye is in a train, and metres over the terrain. */
  trainDistance?: number
  inTrain?: boolean
  overGround?: number
}

/** The reference engine's `window.__cameras`, typed apart from the WebGPU engine's hook of the same name. */
export interface ReferenceCamerasDebug {
      mode(): CameraName
      set(name: CameraName): void
      cycle(): void
      follow(): void
      ride(): void
      seat(car: number): void
      walk(forward: number, right: number, seconds: number): CameraProbe
      sit(): void
      stand(): void
      select(mode: CameraName): void
      look(direction: RideLook): void
      lookAngles(yaw: number, pitch: number): void
      probe(): CameraProbe
      advance(seconds: number, step: number): CameraProbe[]
      spots(): number
      trainsVisible(on: boolean): void
}

const hooks = globalThis as unknown as { __cameras?: ReferenceCamerasDebug }

function ease(dt: number, tau: number): number {
  return 1 - Math.exp(-dt / tau)
}

function smooth(t: number): number {
  const u = t < 0 ? 0 : t > 1 ? 1 : t
  return u * u * (3 - 2 * u)
}

function wrap(a: number): number {
  a = (a + Math.PI) % (2 * Math.PI)
  if (a < 0) a += 2 * Math.PI
  return a - Math.PI
}

export interface CameraLights {
  sun: DirectionalLight
  sky: HemisphereLight
}

export class Cameras {
  mode: CameraName = 'fly'
  following = false

  private readonly camera: PerspectiveCamera
  private readonly flight: Flight
  private readonly trains: Trains
  private readonly pose: TrainPose
  private readonly boarding: Boarding
  private readonly groundAt: GroundAt
  private readonly ground: Ground
  private readonly glide: Glide
  private readonly follower: Follow
  private readonly chase: Chase
  private readonly lights: CameraLights
  private readonly cinematic: Cinematic
  private readonly tunnels: TunnelWatch
  private readonly trainExit: TrainExit
  private readonly interior = new TrainInteriors()
  private readonly walker: TrainWalker
  private readonly interiorCamera = new PerspectiveCamera(60, 1, INTERIOR_NEAR, INTERIOR_FAR)
  private readonly tap: TwoFingerTap
  /** The near instanced mesh of each car model, where the ridden cars are hidden. */
  private readonly carMeshes: (InstancedMesh | null)[]
  private readonly outsideInteriors: (InstancedMesh | null)[]

  private train = 0
  private flyFov = FLY_FOV
  private readonly trainEye = new Vector3()
  private readonly aim = new Vector3()
  private lookYaw = 0
  private lookPitch = 0
  private sinceLook = Infinity
  private zoom = 1
  private zoomShown = 1
  private snap = true
  private rideCar = 0
  private ridePlan: CarPlan = carPlan('allegra-end')
  private rideSeat: Seat | null = null
  private standing = false
  /** 0 standing still to 1 walking, eased, for the step bob. */
  private moving = 0
  /** The other car drawn, through an open gangway, or -1. */
  private neighbour = -1
  private readonly eyeLocal = new Vector3()
  private walkForward = 0
  private walkRight = 0
  private readonly turned = { yaw: 0 }
  private readonly neighbourMatrix = new Matrix4()
  private readonly bToA = new Matrix4()
  private rideSide = 1
  private rideStop = ''
  private lean = 0
  private leanReady = false
  private leanTime = 0
  private phase: RidePhase = 'seated'
  private phaseTime = 0
  private inside = false
  private readonly startPosition = new Vector3()
  private readonly startQuaternion = new Quaternion()
  private intro: IntroPath | null = null
  private introWaitStart = 0
  private introSinceFloor = 0
  private introHeld = false
  private introSettled: () => boolean = () => true
  private readonly introPose: IntroPose = { position: new Vector3(), target: new Vector3() }

  private readonly carMatrix = new Matrix4()
  private readonly local = new Vector3()
  private readonly target = new Vector3()
  private readonly point = new Vector3()
  private readonly direction = new Vector3()
  private readonly quaternion = new Quaternion()
  private readonly carQuaternion = new Quaternion()
  private readonly euler = new Euler(0, 0, 0, 'YXZ')
  private readonly sphere = new Sphere()
  private readonly head = new Vector3()
  private readonly middle = new Vector3()
  private readonly tail = new Vector3()
  private readonly trainPoints: readonly Vector3[] = [this.head, this.middle, this.tail]
  private readonly inverse = new Matrix4()
  private readonly look = new Matrix4()
  private readonly up = new Vector3(0, 1, 0)
  private readonly zAxis = new Vector3(0, 0, 1)
  private readonly leanQuaternion = new Quaternion()

  /** A `start` camera other than `fly` starts settled, with no easing, for review renders. */
  constructor(
    camera: PerspectiveCamera,
    canvas: HTMLCanvasElement,
    flight: Flight,
    trains: Trains,
    groundAt: GroundAt,
    lights: CameraLights,
    start: CameraName,
    coverAt: CoverAt | null = null,
    look: RideLook | '' = '',
    startCar: { unit: number; car: number } | null = null,
  ) {
    this.camera = camera
    this.flight = flight
    this.trains = trains
    this.groundAt = groundAt
    this.lights = lights
    this.pose = new TrainPose(trains)
    this.boarding = new Boarding(this.pose)
    this.ground = new Ground(groundAt, coverAt)
    this.glide = new Glide(this.ground)
    this.follower = new Follow(this.pose, this.ground, this.glide)
    this.chase = new Chase(this.pose, this.ground, this.glide)
    this.cinematic = new Cinematic(trains.line, groundAt, coverAt)
    this.tunnels = new TunnelWatch(this.pose, trains.line)
    this.trainExit = new TrainExit(this.pose, this.tunnels, flight.floorAt)
    this.walker = new TrainWalker(this.pose)
    this.carMeshes = CAR_MODELS.map((model) => (trains.group.getObjectByName(`train-${model}`) as InstancedMesh | undefined) ?? null)
    this.outsideInteriors = VARIANTS.map((variant) => (trains.group.getObjectByName(`train-interior-${variant}`) as InstancedMesh | undefined) ?? null)
    this.tap = new TwoFingerTap(canvas, () => this.cycle())
    flight.onPresetJump = () => this.toFly(false)
    addEventListener('keydown', this.keyDown)
    hooks.__cameras = this.debugHook()
    if (start === 'ride' && startCar && startCar.unit >= 0 && startCar.unit < trains.positions.length && trains.positions[startCar.unit]!.active) {
      // The ride takes the train nearest the eye, so the eye starts at that car.
      this.pose.carCentre(startCar.unit, 0, this.camera.position)
      this.enter('ride', true, Math.max(0, Math.min(this.pose.carCount(startCar.unit) - 1, Math.round(startCar.car))))
    } else if (start !== 'fly') this.enter(start, true)
    if (this.mode === 'ride' && look !== '') this.lookTo(look)
    state.camera = this.mode
  }

  private readonly keyDown = (event: KeyboardEvent): void => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    if (event.code === 'KeyC') this.cycle()
    else if (event.code === 'KeyF') this.follow()
    else if (event.code === 'KeyR') this.ride()
    else if (event.code === 'Space' && this.walking) this.sit()
    else return
    event.preventDefault()
  }

  cycle(): void {
    if (this.intro) return
    const modes: CameraName[] = CAMERA_NAMES.filter((name) => name !== 'drive')
    const next = modes[(modes.indexOf(this.mode) + 1) % modes.length]!
    if (next === 'fly') this.toFly(true)
    else this.enter(next, false)
  }

  follow(): void {
    if (this.intro) return
    if (this.mode === 'fly' && this.following) {
      this.following = false
      this.flight.flyer.teleport(this.camera.position.x, this.camera.position.y, this.camera.position.z, this.flight.flyer.heading, this.flight.flyer.pitch)
      state.following = false
      return
    }
    if (this.mode !== 'fly') this.toFly(true)
    this.train = this.pose.nearest(this.camera.position)
    this.follower.begin(this.train, this.camera.position, false, this.flight.flyer.position)
    this.following = true
    this.flight.holding = false
    state.following = true
  }

  ride(): void {
    if (this.intro) return
    if (this.mode === 'ride') {
      if (this.phase !== 'out') this.leaveSeat()
      return
    }
    this.pose.nearest(this.camera.position)
    if (this.pose.distance > RIDE_RANGE) {
      const follow = state.input === 'touch' ? 'Menu, Camera, Follow' : state.input === 'gamepad' ? padToken(state.padFamily, 'r1') : 'F'
      state.notice = `Fly within ${RIDE_RANGE} m of a train to ride it. ${follow} flies you beside a train.`
      state.noticeSerial++
      return
    }
    this.enter('ride', false)
  }

  select(mode: CameraName): void {
    if (this.intro || mode === this.mode) return
    // Flight from a ride gets off the way R does, beside the train.
    if (mode === 'ride' || (mode === 'fly' && this.mode === 'ride')) this.ride()
    else if (mode === 'fly') this.toFly(true)
    else this.enter(mode, false)
  }

  command(name: 'cycle' | 'follow' | 'ride' | 'sit' | 'stand'): void {
    if (name === 'cycle') this.cycle()
    else if (name === 'follow') this.follow()
    else if (name === 'sit') this.sit()
    else if (name === 'stand') this.stand()
    else this.ride()
  }

  /** True while standing in a train, free to walk. */
  get walking(): boolean {
    return this.mode === 'ride' && this.standing
  }

  /** True while seated in a train, once the boarding glide has ended. */
  get seated(): boolean {
    return this.mode === 'ride' && this.phase === 'seated' && !this.standing
  }

  /** Sits down in the nearest seat of the car, looking out of its window. */
  sit(): void {
    if (!this.walking) return
    state.rideSeated = true
    const w = this.walker.walk
    this.rideSeat = nearestSeat(this.ridePlan, w.x, w.z, this.point)
    this.rideSide = this.rideSeat.side
    this.standing = false
    this.lookYaw = this.lookPitch = 0
    state.rideWalking = false
  }

  /** Gets up from the seat, as the first step of a walk would. */
  stand(): void {
    if (!this.seated) return
    state.rideSeated = false
    state.rideWalking = true
    this.standUp()
  }

  /** Gets up from the seat into the aisle beside it, facing the way the seat looked. */
  private standUp(): void {
    const seat = this.rideSeat!
    const plan = this.ridePlan
    const spot = nearestWalkable(plan, seat.x * 0.3, seat.z + seat.facing * 0.5)
    this.walker.begin(this.train, this.rideCar, spot.x, spot.z)
    this.lookYaw = wrap((seat.facing > 0 ? Math.PI : 0) + seat.facing * this.rideSide * RIDE_LOOK + this.lookYaw)
    this.standing = true
    this.moving = 0
    state.rideWalking = true
  }

  /** +1 when the train runs toward the ridden car's body +z. */
  private travel(): number {
    this.pose.heading(this.train, this.direction)
    const e = this.carMatrix.elements
    return this.direction.x * e[8]! + this.direction.y * e[9]! + this.direction.z * e[10]! >= 0 ? 1 : -1
  }

  /** Takes a window seat on `side` in the ridden car, near the one held before. */
  private takeSeat(side: number): void {
    this.ridePlan = carPlan(this.walker.variantOf(this.train, this.rideCar))
    this.rideSeat = pickSeat(this.ridePlan, side, this.travel(), this.rideSeat?.z ?? 0)
    this.rideSide = this.rideSeat.side
  }

  private setMode(mode: CameraName): void {
    this.mode = mode
    state.camera = mode
    if (mode !== 'fly' && this.following) {
      this.following = false
      state.following = false
    }
  }

  /** Left and right as seen facing the direction of travel. */
  private lookTo(look: RideLook): void {
    const across = { left: 90, right: -90, back: 180, 'ahead-left': 40, 'ahead-right': -40, forward: 0, up: 0 }[look]
    this.lookAngles(across, look === 'up' ? RIDE_PITCH_LIMIT / DEG : 0)
  }

  private lookAngles(yaw: number, pitch: number): void {
    if (this.standing) {
      // Standing, the look is held in the car's frame; left and right are as seen facing the way the train runs.
      this.lookYaw = wrap(yaw * DEG + (this.travel() > 0 ? Math.PI : 0))
      this.lookPitch = Math.max(-RIDE_PITCH_LIMIT, Math.min(RIDE_PITCH_LIMIT, pitch * DEG))
      return
    }
    const seat = this.rideSeat
    const facing = seat ? seat.facing : 1
    // A seat facing back along the train turns "left" round with it.
    const back = seat && seat.facing !== this.travel() ? Math.PI : 0
    this.lookYaw = Math.max(-RIDE_YAW_LIMIT, Math.min(RIDE_YAW_LIMIT, wrap(yaw * DEG + back - facing * this.rideSide * RIDE_LOOK)))
    this.lookPitch = Math.max(-RIDE_PITCH_LIMIT, Math.min(RIDE_PITCH_LIMIT, pitch * DEG - RIDE_TILT))
  }

  private enter(mode: CameraName, snap: boolean, car?: number): void {
    this.train = this.pose.nearest(this.camera.position)
    this.snap = snap
    this.lookYaw = this.lookPitch = 0
    this.zoom = this.zoomShown = 1
    this.sinceLook = Infinity
    this.showInterior(false)
    if (mode === 'train') {
      this.chase.begin(this.train, this.camera.position, snap, this.trainEye)
      this.pose.sphere(this.train, this.sphere)
      this.aim.copy(this.sphere.center)
    } else if (mode === 'ride') {
      this.rideCar = car ?? this.pose.nearestCar(this.train, this.camera.position)
      this.pose.carMatrix(this.train, this.rideCar, this.carMatrix)
      this.rideSeat = null
      this.standing = false
      state.rideWalking = false
      this.neighbour = -1
      this.takeSeat(this.valleySide())
      this.rideStop = this.trains.positions[this.train]!.stoppedAt
      this.leanReady = false
      this.lean = 0
      this.boarding.begin(this.camera.position)
      this.phase = snap ? 'seated' : 'in'
      this.phaseTime = 0
      this.startPosition.copy(this.camera.position)
      this.startQuaternion.copy(this.camera.quaternion)
    } else if (mode === 'cinematic') {
      this.cinematic.reset()
    }
    this.setMode(mode)
    this.setFov(mode === 'ride' ? RIDE_FOV : FLY_FOV)
  }

  /** `keepView` keeps the camera's heading and pitch; otherwise a preset jump sets them next. */
  private toFly(keepView: boolean): void {
    if (this.mode === 'fly') {
      if (!keepView && this.following) {
        this.following = false
        state.following = false
      }
      return
    }
    this.showInterior(false)
    this.setMode('fly')
    this.setFov(this.flyFov)
    this.flight.holding = false
    if (keepView) this.teleportFlyerToCamera()
  }

  private teleportFlyerToCamera(): void {
    this.direction.set(0, 0, -1).applyQuaternion(this.camera.quaternion)
    const heading = Math.atan2(-this.direction.x, -this.direction.z)
    const pitch = Math.asin(Math.max(-1, Math.min(1, this.direction.y)))
    const p = this.camera.position
    this.flight.flyer.teleport(p.x, p.y, p.z, heading, pitch)
  }

  /** On a tall screen the vertical angle grows until the horizontal one is 60 degrees, but never past 85. */
  private setFov(fov: number, zoom = 1): void {
    const minHorizontal = (60 * Math.PI) / 180
    const maxVertical = 85
    const aspect = this.camera.aspect
    const least = (2 * Math.atan(Math.tan(minHorizontal / 2) / aspect) * 180) / Math.PI
    const unzoomed = Math.max(fov, Math.min(least, maxVertical))
    const wanted = zoom === 1 ? unzoomed : (2 * Math.atan(Math.tan((unzoomed * DEG) / 2) / zoom)) / DEG
    if (Math.abs(this.camera.fov - wanted) < 1e-4) return
    this.camera.fov = wanted
    this.camera.updateProjectionMatrix()
  }

  update(dt: number, now: number): void {
    if (this.intro) {
      this.updateIntro(dt)
      return
    }
    const controls = this.flight.controls
    if (this.mode === 'fly') {
      if (this.following && controls.active() && !this.flight.holding) {
        this.following = false
        state.following = false
        this.teleportFlyerToCamera()
      }
      if (this.following) this.updateFollow(dt)
      else this.flight.update(dt, this.camera, now)
      this.updateFlyFov(dt)
    } else {
      this.readLook(dt)
      if (this.mode === 'train') this.updateTrain(dt)
      else if (this.mode === 'ride') this.updateRide(dt)
      else this.updateCinematic(dt)
      // The flyer goes where the camera is, so streaming, audio and the
      // station readout follow the picture.
      this.flight.flyer.position.copy(this.camera.position)
    }
    this.snap = false
    if (this.inside) this.hideRiddenCoach()
  }

  /** Waits, with the train held, until `settled` or `INTRO_WAIT`. A non-null `at` holds a review shot's time. */
  startIntro(path: IntroPath, at: number | null, settled: () => boolean, prompt = false): void {
    if (this.mode !== 'fly') this.toFly(false)
    if (this.following) {
      this.following = false
      state.following = false
    }
    this.intro = path
    this.introHeld = at !== null
    this.introSettled = settled
    this.introWaitStart = performance.now()
    this.introSinceFloor = Infinity
    this.trains.setTime(path.startTime + (at ?? 0))
    this.trains.holding = true
    this.setFov(FLY_FOV)
    state.intro = at !== null ? 'playing' : prompt ? 'loading' : 'waiting'
    state.introTime = at ?? 0
    if (at !== null) path.refreshFloor()
    this.updateIntro(0)
  }

  playIntro(): void {
    if (!this.intro || state.intro !== 'ready') return
    state.intro = 'playing'
    this.trains.setTime(this.intro.startTime)
    this.trains.holding = this.introHeld
  }

  introTime(): number {
    if (!this.intro || state.intro !== 'playing') return 0
    return Math.max(0, this.trains.time - this.intro.startTime)
  }

  endIntro(): void {
    if (!this.intro) return
    this.intro = null
    state.intro = 'off'
    state.introTime = 0
    if (!this.introHeld) this.trains.holding = false
    const flyer = this.flight.flyer
    flyer.throttle = INTRO_THROTTLE
    state.throttle = INTRO_THROTTLE
    this.teleportFlyerToCamera()
    if (flyer.pitch < INTRO_MIN_PITCH) flyer.teleport(flyer.position.x, flyer.position.y, flyer.position.z, flyer.heading, INTRO_MIN_PITCH)
    // Mouse and joystick input made while it played would jolt the first frame of flight.
    const c = this.flight.controls
    c.mouseX = c.mouseY = 0
    this.flight.holding = this.introHeld
    this.flight.update(0, this.camera, performance.now())
  }

  private updateIntro(dt: number): void {
    const path = this.intro!
    if (state.intro === 'waiting' || state.intro === 'loading') {
      const waited = (performance.now() - this.introWaitStart) / 1000
      this.introSinceFloor += dt
      // The floor is read again while tiles arrive, so the start pose is right when it plays.
      if (this.introSinceFloor >= INTRO_REFLOOR) {
        this.introSinceFloor = 0
        path.refreshFloor()
      }
      if (waited >= INTRO_WAIT || (waited >= INTRO_WAIT_LEAST && this.introSettled())) {
        path.refreshFloor()
        this.trains.setTime(path.startTime)
        if (state.intro === 'loading') state.intro = 'ready'
        else {
          state.intro = 'playing'
          this.trains.holding = this.introHeld
        }
      }
    }
    const t = state.intro === 'playing' ? this.trains.time - path.startTime : 0
    path.pose(t, this.introPose)
    this.camera.position.copy(this.introPose.position)
    this.camera.lookAt(this.introPose.target)
    this.flight.flyer.position.copy(this.camera.position)
    // The controls are not read while it plays; wheel turns would pile up for the flyer.
    this.flight.controls.throttleSteps = 0
    if (t >= INTRO_SECONDS) this.endIntro()
  }

  /** Zoomed in, the look turns slower by the same factor, so the view moves as much on screen. */
  private readLook(dt: number): void {
    const c = this.flight.controls
    const zoomable = this.mode === 'train' || this.mode === 'ride'
    // The wheel and a controller's triggers zoom here instead of setting the throttle.
    const steps = c.throttleSteps + c.padThrottle * PAD_ZOOM_RATE * dt
    this.zoom = zoomable ? Math.max(1, Math.min(MAX_ZOOM, this.zoom * Math.pow(2, steps))) : 1
    c.throttleSteps = 0
    this.zoomShown += (this.zoom - this.zoomShown) * ease(dt, ZOOM_TAU)
    if (zoomable) this.setFov(this.mode === 'ride' ? RIDE_FOV : FLY_FOV, this.zoomShown)
    const k = FEEL.mouseRadiansPerPixel / this.zoomShown
    const rate = LOOK_RATE / this.zoomShown
    // Riding a train, the left stick walks, so the look comes from the right
    // stick, the touch look half, the mouse and the arrows.
    const inTrain = this.mode === 'ride'
    const turn = inTrain ? c.turn + c.touchTurn + c.dragTurn + c.padStrafe : c.turn + c.touchTurn + c.dragTurn + c.padTurn + c.padStrafe
    const pitch = inTrain ? c.pitch + c.touchPitch + c.dragPitch + c.padLift : c.pitch + c.touchPitch + c.dragPitch + c.padPitch + c.padLift
    const moved = c.mouseX !== 0 || c.mouseY !== 0 || turn !== 0 || pitch !== 0
    this.lookYaw -= c.mouseX * k + turn * rate * dt
    this.lookPitch -= c.mouseY * k - pitch * rate * dt
    c.mouseX = c.mouseY = 0
    this.sinceLook = moved ? 0 : this.sinceLook + dt
    if (this.mode === 'ride' && this.standing) {
      this.lookYaw = wrap(this.lookYaw)
      this.lookPitch = Math.max(-RIDE_PITCH_LIMIT, Math.min(RIDE_PITCH_LIMIT, this.lookPitch))
    } else if (this.mode === 'ride') {
      this.lookYaw = Math.max(-RIDE_YAW_LIMIT, Math.min(RIDE_YAW_LIMIT, this.lookYaw))
      this.lookPitch = Math.max(-RIDE_PITCH_LIMIT, Math.min(RIDE_PITCH_LIMIT, this.lookPitch))
    } else {
      this.lookYaw = wrap(this.lookYaw)
      this.lookPitch = Math.max(-MAX_LOOK_PITCH, Math.min(MAX_LOOK_PITCH, this.lookPitch))
    }
  }

  private updateFlyFov(dt: number): void {
    const flyer = this.flight.flyer
    const speed = this.flight.holding ? 0 : this.following ? this.trains.positions[this.train]!.speed : flyer.speed
    const want = FLY_FOV + FLY_FOV_WIDEN * smooth((speed - FLY_FOV_SLOW) / (FLY_FOV_FAST - FLY_FOV_SLOW))
    this.flyFov += (want - this.flyFov) * ease(dt, FOV_TAU)
    this.setFov(this.flyFov)
  }

  private updateFollow(dt: number): void {
    const flyer = this.flight.flyer
    this.follower.update(dt, flyer.position)
    this.pose.heading(this.train, this.direction)
    const heading = Math.atan2(-this.direction.x, -this.direction.z)
    flyer.heading += wrap(heading - flyer.heading) * ease(dt, FOLLOW_TAU)
    flyer.pitch += (-8 * DEG - flyer.pitch) * ease(dt, FOLLOW_TAU)
    flyer.bank = 0
    this.camera.position.copy(flyer.position)
    this.camera.rotation.set(flyer.pitch, flyer.heading, 0, 'YXZ')
  }

  private updateTrain(dt: number): void {
    this.chase.update(this.snap ? 0 : dt, this.trainEye)
    this.pose.sphere(this.train, this.sphere)
    if (this.snap) this.aim.copy(this.sphere.center)
    else this.aim.lerp(this.sphere.center, ease(dt, TRAIN_AIM_TAU))
    if (this.sinceLook > RECENTRE_DELAY) {
      const k = 1 - ease(dt, RECENTRE_TAU)
      this.lookYaw *= k
      this.lookPitch *= k
    }
    const dx = this.aim.x - this.trainEye.x
    const dy = this.aim.y - this.trainEye.y
    const dz = this.aim.z - this.trainEye.z
    const yaw = Math.atan2(-dx, -dz)
    const pitch = Math.atan2(dy, Math.hypot(dx, dz))
    this.camera.position.copy(this.trainEye)
    this.camera.rotation.set(Math.max(-MAX_LOOK_PITCH, Math.min(MAX_LOOK_PITCH, pitch + this.lookPitch)), yaw + this.lookYaw, 0, 'YXZ')
  }

  /** The side with the lower ground: it looks out over the valley instead of into the slope. */
  private valleySide(): number {
    const e = this.carMatrix.elements
    let sum = 0
    for (let i = 0; i < VALLEY_SAMPLES.length; i++) {
      const r = VALLEY_SAMPLES[i]!
      sum += this.groundAt(e[12]! + e[0]! * r, e[14]! + e[2]! * r) - this.groundAt(e[12]! - e[0]! * r, e[14]! - e[2]! * r)
    }
    return sum <= 0 ? 1 : -1
  }

  /** Runs on the train clock, so a held clock holds the lean with it. */
  private updateLean(): void {
    const speed = this.trains.positions[this.train]!.speed
    // A bend toward +x throws the body toward -x, which is a positive roll
    // about +z, whichever way the train runs.
    const accel = speed * speed * this.pose.curvature(this.train, this.rideCar)
    const want = Math.max(-LEAN_MAX, Math.min(LEAN_MAX, accel * LEAN_PER_ACCEL))
    const dt = Math.max(0, this.trains.time - this.leanTime)
    this.lean = this.leanReady ? this.lean + (want - this.lean) * ease(dt, LEAN_TAU) : want
    this.leanTime = this.trains.time
    this.leanReady = true
  }

  private seatPose(outPosition: Vector3, outQuaternion: Quaternion): void {
    this.carQuaternion.setFromRotationMatrix(this.carMatrix)
    this.leanQuaternion.setFromAxisAngle(this.zAxis, this.lean)
    if (this.standing) {
      this.walker.walk.eye(this.eyeLocal, this.moving)
      outPosition.copy(this.eyeLocal).applyMatrix4(this.carMatrix)
      this.euler.set(this.lookPitch, this.lookYaw, 0, 'YXZ')
      outQuaternion.setFromEuler(this.euler).premultiply(this.leanQuaternion).premultiply(this.carQuaternion)
      return
    }
    const seat = this.rideSeat!
    // Turning round in a seat, a passenger half rises and leans into the
    // aisle to see over the headrest; without it the view back is the
    // headrest a few centimetres from the eye.
    const offset = seat.facing * this.rideSide * RIDE_LOOK + this.lookYaw
    const rise = smooth((Math.abs(wrap(offset)) - LEAN_OUT_FROM) / (Math.PI - LEAN_OUT_FROM))
    seatEye(this.ridePlan, seat, this.eyeLocal)
    const aisle = seat.x === 0 ? 0 : -Math.sign(seat.x)
    this.eyeLocal.x += aisle * LEAN_OUT_AISLE * rise
    this.eyeLocal.y += LEAN_OUT_UP * rise
    outPosition.copy(this.eyeLocal).applyMatrix4(this.carMatrix)
    // A camera faces +z with a yaw of pi and -z with a yaw of 0; the window
    // side turns it toward the glass.
    const yaw = (seat.facing > 0 ? Math.PI : 0) + offset
    this.euler.set(this.lookPitch + RIDE_TILT, yaw, 0, 'YXZ')
    outQuaternion.setFromEuler(this.euler).premultiply(this.leanQuaternion).premultiply(this.carQuaternion)
  }

  private outsideWindow(out: Vector3): Vector3 {
    seatEye(this.ridePlan, this.rideSeat!, this.eyeLocal)
    return out.set((Math.abs(this.eyeLocal.x) + RIDE_APPROACH) * this.rideSide, this.eyeLocal.y + 0.3, this.eyeLocal.z).applyMatrix4(this.carMatrix)
  }

  /** Walking input: W and S, A and D, the left stick and the touch stick. */
  private walkInput(): void {
    const c = this.flight.controls
    const forward = Math.max(-1, Math.min(1, c.throttle + c.padPitch + c.touchLift))
    const right = Math.max(-1, Math.min(1, c.strafe + c.padTurn + c.touchStrafe))
    this.walkForward = forward
    this.walkRight = right
  }

  private updateWalk(dt: number): void {
    const forward = this.walkForward
    const right = this.walkRight
    if (!this.standing) {
      if (Math.hypot(forward, right) < STAND_UP) return
      this.standUp()
    }
    this.walker.train = this.train
    const moved = this.walker.step(forward, right, this.lookYaw, dt, this.turned)
    if (this.walker.car !== this.rideCar) {
      this.rideCar = this.walker.car
      this.ridePlan = this.walker.plan
      this.lookYaw = this.turned.yaw
      this.pose.carMatrix(this.train, this.rideCar, this.carMatrix)
    }
    const want = moved > 1e-5 ? 1 : 0
    this.moving += (want - this.moving) * ease(dt, 0.18)
  }

  private lookAt(from: Vector3, to: Vector3, out: Quaternion): Quaternion {
    this.look.lookAt(from, to, this.up)
    return out.setFromRotationMatrix(this.look)
  }

  private updateRide(dt: number): void {
    const camera = this.camera
    this.phaseTime += dt
    this.pose.carMatrix(this.train, this.rideCar, this.carMatrix)
    const pos = this.trains.positions[this.train]!
    if (pos.stoppedAt === '') this.rideStop = ''
    else if (pos.stoppedAt !== this.rideStop && this.phase === 'seated') {
      // A passenger may change sides at a station; never while running, so
      // the view cannot flip on a wiggle of the ground.
      this.rideStop = pos.stoppedAt
      const side = this.valleySide()
      if (!this.standing && side !== this.rideSide) this.takeSeat(side)
    }
    this.updateLean()
    if (this.phase === 'seated') {
      this.walkInput()
      this.updateWalk(dt)
    }
    this.seatPose(this.target, this.quaternion)
    if (this.phase === 'seated') {
      camera.position.copy(this.target)
      camera.quaternion.copy(this.quaternion)
    } else if (this.phase === 'in') {
      const u = this.phaseTime / RIDE_IN
      if (u >= 1) {
        // The cut: the camera was looking at this window from outside, so
        // the next frame from the seat reads as a step through it.
        this.phase = 'seated'
        camera.position.copy(this.target)
        camera.quaternion.copy(this.quaternion)
      } else {
        this.outsideWindow(this.point)
        this.boarding.point(this.train, this.rideCar, this.point, smooth(u), camera.position)
        this.glide.lift(camera.position, RIDE_IN_CLEAR)
        this.lookAt(camera.position, this.target, this.carQuaternion)
        camera.quaternion.slerpQuaternions(this.startQuaternion, this.carQuaternion, smooth(u * 1.6))
      }
    } else {
      const u = this.phaseTime / RIDE_OUT
      this.trainExit.start(this.head)
      this.trainExit.point(this.point)
      camera.position.lerpVectors(this.head, this.point, smooth(u))
      this.glide.lift(camera.position, RIDE_IN_CLEAR)
      this.trainExit.target(this.direction)
      this.direction.sub(camera.position)
      const yaw = Math.atan2(-this.direction.x, -this.direction.z)
      const pitch = Math.atan2(this.direction.y, Math.hypot(this.direction.x, this.direction.z))
      this.euler.set(pitch, yaw, 0, 'YXZ')
      camera.quaternion.setFromEuler(this.euler)
      if (u >= 1) {
        this.leaveRide()
        return
      }
    }
    // The world camera's rotation is read by the flyer teleport and the HUD
    // only through the quaternion, so the Euler is kept in step here.
    camera.rotation.setFromQuaternion(camera.quaternion, 'YXZ')
    this.local.copy(camera.position).applyMatrix4(this.inverse.copy(this.carMatrix).invert())
    this.showInterior(insideCar(this.ridePlan, this.local))
    if (this.inside) this.placeInteriors(dt)
  }

  /** The ridden car, and the next one while walking toward an open gangway, with the passage between. */
  private placeInteriors(dt: number): void {
    const interior = this.interior
    const plan = this.ridePlan
    interior.show(0, plan.variant)
    interior.place(0, this.carMatrix)
    const w = this.walker.walk
    const sign = w.z < 0 ? -1 : 1
    const near = this.standing && Math.abs(w.z) > plan.half - NEIGHBOUR_REACH && this.walker.gangway(this.train, this.rideCar, sign)
    this.neighbour = near ? this.walker.neighbour(this.train, this.rideCar, sign) : -1
    const gangway = interior.gangways[0]!
    gangway.mesh.visible = this.neighbour >= 0
    interior.lockDoors(0, (d) => Math.abs(d.z) > Math.abs(plan.ends[d.z < 0 ? 0 : 1].wall) - 0.2 && !this.walker.gangway(this.train, this.rideCar, Math.sign(d.z)))
    interior.updateDoors(0, this.standing ? w.x : 0, this.standing ? w.z : 0, this.standing, dt)
    if (this.neighbour >= 0) {
      const other = carPlan(this.walker.variantOf(this.train, this.neighbour))
      this.pose.carMatrix(this.train, this.neighbour, this.neighbourMatrix)
      interior.show(1, other.variant)
      interior.place(1, this.neighbourMatrix)
      const next = this.neighbour
      interior.lockDoors(1, (d) => Math.abs(d.z) > Math.abs(other.ends[d.z < 0 ? 0 : 1].wall) - 0.2 && !this.walker.gangway(this.train, next, Math.sign(d.z)))
      this.bToA.copy(this.carMatrix).invert().multiply(this.neighbourMatrix)
      const zA = plan.ends[sign < 0 ? 0 : 1].wall
      // The end of the other car that faces this one.
      this.point.set(0, 0, zA).applyMatrix4(this.inverse.copy(this.neighbourMatrix).invert().multiply(this.carMatrix))
      const zB = other.ends[this.point.z < 0 ? 0 : 1].wall
      gangway.update(zA, plan.floor(zA), zB, other.floor(zB), this.bToA)
      this.point.set(w.x, 0, w.z).applyMatrix4(this.inverse)
      interior.updateDoors(1, this.point.x, this.point.z, true, dt)
    } else interior.show(1, null)
  }

  private leaveSeat(): void {
    this.phase = 'out'
    this.phaseTime = 0
    this.trainExit.begin(this.train, this.rideCar, this.rideSide, this.eyeLocal)
    this.standing = false
    state.rideWalking = false
    // There is no easing out through rock: the next frame cuts to the tunnel mouth.
    if (this.trainExit.portal) this.phaseTime = RIDE_OUT
  }

  /** The flyer waits beside the train for the first input; at cruise it would fly straight into it. */
  private leaveRide(): void {
    this.toFly(true)
    this.flight.holding = true
  }

  private updateCinematic(dt: number): void {
    const t = this.train
    this.pose.sphere(t, this.sphere)
    this.pose.carCentre(t, 0, this.head)
    this.pose.carCentre(t, this.pose.middleCar(t), this.middle)
    this.pose.carCentre(t, this.pose.carCount(t) - 1, this.tail)
    this.pose.heading(t, this.direction)
    this.cinematic.update(dt, this.camera, this.sphere, this.trainPoints, this.direction, this.snap, this.tunnels.update(t))
    // Mouse look does not apply here: the camera's job is to hold the train.
    this.lookYaw = this.lookPitch = 0
  }

  get interiorShown(): boolean {
    return this.inside
  }

  private showInterior(on: boolean): void {
    this.inside = on
    state.rideWalking = on && this.standing
    state.rideSeated = on && this.seated
  }

  /** `Trains.update` rewrites every instance next frame, so nothing needs restoring. */
  private hideRiddenCoach(): boolean {
    let hidden = this.hideCar(this.rideCar, this.carMatrix)
    if (this.neighbour >= 0) hidden = this.hideCar(this.neighbour, this.pose.carMatrix(this.train, this.neighbour, this.neighbourMatrix)) && hidden
    return hidden
  }

  private hideCar(car: number, matrix: Matrix4): boolean {
    const mesh = this.carMeshes[this.trains.cars[this.train]![car]!.model]
    if (!mesh) return false
    // The car's interior as drawn for the outside view goes too; the ride draws its own.
    for (const inside of this.outsideInteriors) if (inside) hideInstanceAt(inside, matrix)
    return hideInstanceAt(mesh, matrix)
  }

  /** Its own camera has a 5 cm near plane. */
  renderInterior(renderer: WebGLRenderer): void {
    if (!this.inside) return
    const cam = this.interiorCamera
    cam.position.copy(this.camera.position)
    cam.quaternion.copy(this.camera.quaternion)
    if (cam.fov !== this.camera.fov || cam.aspect !== this.camera.aspect) {
      cam.fov = this.camera.fov
      cam.aspect = this.camera.aspect
      cam.updateProjectionMatrix()
    }
    this.interior.copyLights(this.lights.sun, this.lights.sky)
    const autoClear = renderer.autoClear
    const autoReset = renderer.info.autoReset
    renderer.autoClear = false
    renderer.info.autoReset = false
    renderer.clearDepth()
    renderer.render(this.interior.scene, cam)
    renderer.autoClear = autoClear
    renderer.info.autoReset = autoReset
  }

  writeState(): void {
    this.pose.nearest(this.camera.position)
    state.trainDistance = Math.round(this.pose.distance)
    state.cabinDistance = Infinity
    const onTrain = this.mode === 'ride'
    state.rideCable = false
    state.rideInRange = this.mode === 'ride' || this.pose.distance <= RIDE_RANGE
    state.rideChainage = onTrain ? chainageOfArc(this.trains.line, this.trains.positions[this.train]!.middle) : NaN
  }

  speed(): number {
    if (this.mode === 'ride' || this.mode === 'train' || this.following) return this.trains.positions[this.train]!.speed
    if (this.mode === 'cinematic') return 0
    return this.flight.holding ? 0 : this.flight.flyer.velocity.length()
  }

  private probe(): CameraProbe {
    const out: CameraProbe = { mode: this.mode }
    if (this.mode === 'ride') {
      this.pose.carMatrix(this.train, this.rideCar, this.carMatrix)
      this.inverse.copy(this.carMatrix).invert()
      const local = this.camera.position.clone().applyMatrix4(this.inverse)
      const forward = new Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).transformDirection(this.inverse)
      out.local = [local.x, local.y, local.z]
      out.localForward = [forward.x, forward.y, forward.z]
      const drawn = new Matrix4()
      this.trains.update(0, null)
      let best = Infinity
      const mesh = this.carMeshes[this.trains.cars[this.train]![this.rideCar]!.model]
      if (mesh) {
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, drawn)
          let diff = 0
          for (let k = 0; k < 16; k++) diff = Math.max(diff, Math.abs(drawn.elements[k]! - this.carMatrix.elements[k]!))
          best = Math.min(best, diff)
        }
      }
      out.drawnOffset = best
      out.side = this.rideSide
      out.lean = this.lean
      out.coachHidden = this.inside && this.hideRiddenCoach()
      out.car = this.rideCar
      out.variant = this.ridePlan.variant
      out.standing = this.standing
      if (this.rideSeat) {
        seatEye(this.ridePlan, this.rideSeat, this.point)
        out.seatEye = [this.point.x, this.point.y, this.point.z]
      }
    } else if (this.mode === 'cinematic') {
      this.pose.sphere(this.train, this.sphere)
      out.margin = this.cinematic.margin(this.camera, this.sphere)
      out.radius = this.sphere.radius
      out.distance = this.camera.position.distanceTo(this.sphere.center)
      out.spot = this.cinematic.current
      out.fov = this.camera.fov
      out.hidden = this.tunnels.update(this.train).hidden
    }
    const p = this.camera.position
    this.pose.nearest(p)
    out.trainDistance = this.pose.distance
    out.inTrain = insideTrain(this.pose, p, 0.3)
    out.overGround = p.y - this.groundAt(p.x, p.z)
    return out
  }

  private debugHook(): ReferenceCamerasDebug {
    return {
      mode: () => this.mode,
      set: (name) => {
        if (name === 'fly') this.toFly(true)
        else this.enter(name, true)
      },
      cycle: () => this.cycle(),
      follow: () => this.follow(),
      ride: () => this.ride(),
      select: (mode) => this.select(mode),
      seat: (car) => {
        this.train = this.pose.nearest(this.camera.position)
        this.enter('ride', true, Math.max(0, Math.min(this.pose.carCount(this.train) - 1, Math.round(car))))
        this.updateRide(0)
      },
      walk: (forward, right, seconds) => {
        const step = 1 / 60
        for (let t = 0; t < seconds; t += step) {
          this.walkForward = forward
          this.walkRight = right
          if (this.mode === 'ride' && this.phase === 'seated') {
            this.updateWalk(step)
            this.pose.carMatrix(this.train, this.rideCar, this.carMatrix)
            this.seatPose(this.camera.position, this.camera.quaternion)
          }
        }
        this.walkForward = this.walkRight = 0
        this.updateRide(0)
        return this.probe()
      },
      sit: () => this.sit(),
      stand: () => this.stand(),
      look: (direction) => {
        if (this.mode === 'ride') this.lookTo(direction)
      },
      lookAngles: (yaw, pitch) => {
        if (this.mode === 'ride') this.lookAngles(yaw, pitch)
      },
      probe: () => this.probe(),
      advance: (seconds, step) => {
        const rows: CameraProbe[] = []
        const steps = Math.max(1, Math.round(seconds / step))
        for (let i = 0; i < steps; i++) {
          this.trains.setTime(this.trains.time + step)
          this.trains.update(0, this.camera)
          this.update(step, performance.now())
          rows.push(this.probe())
        }
        return rows
      },
      spots: () => this.cinematic.count,
      trainsVisible: (on) => {
        this.trains.group.visible = on
      },
    }
  }

  dispose(): void {
    removeEventListener('keydown', this.keyDown)
    this.tap.dispose()
    this.interior.dispose()
    this.flight.onPresetJump = null
    delete hooks.__cameras
  }
}

/** Folds away the instance of `mesh` standing at `matrix`'s position. */
function hideInstanceAt(mesh: InstancedMesh, matrix: Matrix4): boolean {
  const e = mesh.instanceMatrix.array
  const m = matrix.elements
  for (let i = 0; i < mesh.count; i++) {
    const o = i * 16
    if (Math.abs(e[o + 12]! - m[12]!) < 0.05 && Math.abs(e[o + 13]! - m[13]!) < 0.05 && Math.abs(e[o + 14]! - m[14]!) < 0.05) {
      for (let k = 0; k < 11; k++) e[o + k] = 0
      mesh.instanceMatrix.needsUpdate = true
      return true
    }
  }
  return false
}
