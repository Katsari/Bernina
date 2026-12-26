/**
 * Every camera beyond free flight: following a train (`follow`), the chase
 * view behind it (`train`), riding it (`ride`: boarding through a window, a
 * window seat on the valley side, standing up to walk the car and through
 * open gangways, getting off beside the train), riding a cable car cabin
 * (`ride` too, whichever is nearer), the cinematic spots along the line, and
 * the intro flight round the Brusio spiral.
 *
 * The system runs after the trains and the cable cars, so the seat and the
 * car or cabin it sits in come from the same positions. It drives the
 * flight through `CameraFlight`: while another camera has the view, the
 * flight is parked and the flyer is carried along, so flight resumes where
 * the view is.
 */
import { Euler, Matrix4, type PerspectiveCamera, Quaternion, Sphere, Vector3 } from 'three/webgpu'
import type { CableFleet } from '../../cablecars/fleet'
import type { CableModelFactory } from '../../cablecars/models'
import { FEEL, flightPreset, type Flight } from '../../flight'
import { toWorld } from '../../geo'
import { portalFaces } from '../../track/portal-faces'
import { RiderLight } from '../../track/rider-light'
import { planTunnels, type TunnelPlan } from '../../track/tunnel-plan'
import type { TrainFleet } from '../../train/fleet'
import { carPlan, type CarPlan, type Seat } from '../../train/interiors/plans'
import { chainageOfArc, MAX_CARS } from '../../train/layout'
import type { InteriorModelFactory } from '../../train/models'
import { TrainPose } from '../../train/pose'
import type { FrameContext, System, SystemContext } from '../system'
import { Boarding } from './board'
import { CabinRide, pickRide } from './cabin'
import { CabinInterior } from './cabin-interior'
import { Chase, Follow, Glide, Ground } from './chase'
import { Cinematic, TunnelWatch } from './cinematic'
import { insideTrain, TrainExit, WINDOW_OUT as RIDE_APPROACH } from './exit'
import { RideInteriors } from './interiors'
import type { RideLook } from './looks'
import { INTRO_SECONDS, IntroPath, type IntroPose } from './intro'
import { TwoFingerTap } from './tap'
import { insideCar, nearestSeat, nearestWalkable, pickSeat, seatEye, TrainWalker } from './walker'

export type CameraMode = 'fly' | 'train' | 'ride' | 'cinematic'
export const CAMERA_MODES: readonly CameraMode[] = ['fly', 'train', 'ride', 'cinematic']
/** `loading` while the world loads round the spiral, `ready` until the player starts it, `waiting` while a replay waits for the ground. */
export type IntroPhase = 'off' | 'loading' | 'ready' | 'waiting' | 'playing'

/** The shared flight the cameras carry: parked, it neither moves the flyer nor the camera. */
export interface CameraFlight {
  readonly flight: Flight | null
  park(on: boolean): void
}

/** The trains the cameras ride on. */
export interface CameraTrains {
  readonly fleet: TrainFleet | null
  /** Draws the cars `train * MAX_CARS + car` only into the shadow maps; an empty list shows them all. */
  hide(cars: readonly number[]): void
}

/** The cable car cabins the cameras ride in. */
export interface CameraCables {
  readonly fleet: CableFleet | null
  /** The cabin a rider is in, whose interior seen from outside is hidden; -1 for none. */
  hideInterior(index: number): void
}

export interface CamerasOptions {
  start: CameraMode
  look: RideLook | ''
  /** With `start` 'ride': the unit and car to start in. */
  startCar: { unit: number; car: number } | null
  /** With `start` 'ride': the cable car cabin to start in, by index; wins over `startCar`. */
  startCabin: number | null
  flight: CameraFlight
  trains: CameraTrains
  cables: CameraCables
  interiors: InteriorModelFactory
  /** The ridden cabin's interior comes from these models. */
  cabinModels: CableModelFactory
  /** Plays the intro flight round the Brusio spiral once the world is drawn. */
  intro: boolean
  /** With `start` 'fly' and no intro: starts following the train nearest the start, already in place. */
  follow: boolean
  /** Seconds into the intro to start at and hold, for shots; null plays it from the start. */
  introAt: number | null
  /** True while Drive Mode owns the camera and keys. */
  driving?: () => boolean
}

/** What the HUD shows of the cameras. */
export interface CameraReadout {
  mode: CameraMode
  following: boolean
  /** Metres to the nearest car's middle. */
  trainDistance: number
  /** Metres to the nearest cable car cabin's middle, Infinity when there are none. */
  cabinDistance: number
  rideInRange: boolean
  /** True while the ride is in a cable car cabin rather than a train. */
  rideCable: boolean
  /** Standing inside a ridden train or cabin, free to walk. */
  walking: boolean
  /** Seated inside a ridden train or cabin. */
  seated: boolean
  /** Metres from St. Moritz of the ridden train's middle, NaN when not riding. */
  rideChainage: number
  /** m/s of whatever carries the view, 0 when it stands still. */
  speed: number
  intro: IntroPhase
  /** Seconds into the intro flight. */
  introTime: number
  /** Metres from the Brusio spiral's middle, where the intro flies. */
  brusioDistance: number
}

/** What the old engine's debug probe reported, for the browser tests. */
export interface CameraProbe {
  mode: CameraMode
  local?: [number, number, number]
  localForward?: [number, number, number]
  coachHidden?: boolean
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
  trainDistance?: number
  inTrain?: boolean
  overGround?: number
  /** Riding a cable car: the cabin, the ride phase, the body's swing in radians, and whether the eye is inside it. */
  cabin?: number
  phase?: string
  swing?: number
  inside?: boolean
  stance?: string
  /** Any mode: metres to the nearest cabin's middle, and whether the eye is in the last ridden cabin. */
  cabinDistance?: number
  inCabin?: boolean
}

export interface CamerasDebug {
  mode(): CameraMode
  set(name: CameraMode): void
  cycle(): void
  follow(): void
  ride(): void
  /** Takes a seat in car `car` of train `unit`, or of the train nearest the camera. */
  seat(car: number, unit?: number): void
  /** Rides cable car cabin `index`, wherever the camera is. */
  cabin(index: number): void
  walk(forward: number, right: number, seconds: number): CameraProbe
  sit(): void
  stand(): void
  select(mode: CameraMode): void
  look(direction: RideLook): void
  lookAngles(yaw: number, pitch: number): void
  probe(): CameraProbe
  spots(): number
  near(): number
}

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
/** Follow turns the view this far past the train toward where it is going, so it runs into open frame, and tilts up this much so the mountains get the top of it. */
const FOLLOW_LEAD = 14 * DEG
const FOLLOW_TILT = 6 * DEG

export const RIDE_RANGE = 150
/** The flight preset the intro flight starts from: over the Brusio spiral. */
export const INTRO_PRESET = 'brusio'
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
/** Metres from a car end within which a standing rider's next car is the one at that end, whichever way the eye looks. */
const NEIGHBOUR_REACH = 5
/** How far along the car the eye must look, as the cosine to its axis, to change which end's next car is drawn. */
const FACED_END = 0.3
/** Stick or key deflection that gets a seated rider up to walk. */
const STAND_UP = 0.25
/** Near plane in metres while the eye is inside a tunnel tube, whose wall can be a metre away. */
const TUNNEL_NEAR = 0.3

const LOOK_RATE = 70 * DEG
const MAX_LOOK_PITCH = 80 * DEG
/** The mouse wheel zooms the train and ride views up to this magnification; the ease takes about half a second. */
const MAX_ZOOM = 4
const ZOOM_TAU = 0.15
/** A fully pressed trigger doubles or halves the zoom this many times a second. */
const PAD_ZOOM_RATE = 1.5

/** Seconds the intro waits at most for the ground round the spiral, and at least. */
const INTRO_WAIT = 40
const INTRO_WAIT_LEAST = 1
const INTRO_REFLOOR = 1
/** The flyer's throttle when the intro hands over: a slow drift, so the throttle prompt has something to teach. */
const INTRO_THROTTLE = 0.5
const INTRO_MIN_PITCH = -12 * DEG

type RidePhase = 'in' | 'seated' | 'out'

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

interface Live {
  camera: PerspectiveCamera
  fleet: TrainFleet
  pose: TrainPose
  boarding: Boarding
  groundAt: (x: number, z: number) => number
  glide: Glide
  follower: Follow
  chase: Chase
  cinematic: Cinematic
  tunnels: TunnelWatch
  trainExit: TrainExit
  walker: TrainWalker
  interior: RideInteriors
  tap: TwoFingerTap
  plans: TunnelPlan[]
  intro: IntroPath
  /** Null when there are no cable cars. */
  cabin: CabinRide | null
  cabinInterior: CabinInterior
  /** The near plane the engine made the camera with, in metres. */
  baseNear: number
}

export class CamerasSystem implements System {
  readonly name = 'cameras'
  mode: CameraMode = 'fly'
  following = false
  /** Set to ask the HUD to say a train must be nearer to ride it. */
  rideTooFar = false

  private live: Live | null = null
  private disposed = false
  private readonly rider = new RiderLight()
  private readonly readout: CameraReadout = {
    mode: 'fly', following: false, trainDistance: Infinity, cabinDistance: Infinity, rideInRange: false, rideCable: false, walking: false, seated: false,
    rideChainage: NaN, speed: 0, intro: 'off', introTime: 0, brusioDistance: Infinity,
  }
  private train = 0
  private riding: 'train' | 'cable' = 'train'
  private flyFov = FLY_FOV
  private offEagle: (() => void) | null = null
  private eagleOn = false
  private readonly trainEye = new Vector3()
  private readonly aim = new Vector3()
  private readonly followAim = new Vector3()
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
  /** The end of the ridden car the eye last faced along it, -1 or 1. */
  private facedEnd = 1
  /** Whether the eye has left the ridden car through its end door, so the next car's shell is round it too. */
  private pastEnd = false
  private readonly forward = new Vector3()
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
  private readonly hiddenCars: number[] = []
  private readonly startPosition = new Vector3()
  private readonly startQuaternion = new Quaternion()
  private introPhase: IntroPhase = 'off'
  private introOn = false
  private introWaitStart = 0
  private introSinceFloor = 0
  private introHeld = false
  private introSettled: () => boolean = () => true
  private readonly introPose: IntroPose = { position: new Vector3(), target: new Vector3() }
  private brusio = { x: 0, z: 0 }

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

  constructor(private readonly options: CamerasOptions) {}

  private get flight(): Flight | null {
    return this.options.flight.flight
  }

  async init(context: SystemContext): Promise<void> {
    const fleet = this.options.trains.fleet
    if (!fleet) throw new Error('the cameras start after the trains')
    const camera = context.camera
    const data = context.data
    const groundAt = context.heightAt
    const coverAt = (x: number, z: number) => data.forest.coverage(x, z)
    const pose = new TrainPose(fleet)
    const ground = new Ground(groundAt, coverAt)
    const glide = new Glide(ground)
    const tunnels = new TunnelWatch(pose, fleet.line)
    const spiral = flightPreset(INTRO_PRESET)
    this.brusio = toWorld(spiral.lookLat, spiral.lookLon)
    const interior = new RideInteriors(context.uniforms, this.options.interiors())
    const cables = this.options.cables.fleet
    const cabinInterior = new CabinInterior(context.uniforms, interior.uniforms, this.options.cabinModels())
    if (cables && cables.cabinCount > 0) cabinInterior.use(cables.cabinPlan(0).spec, cables.cabinSide(0))
    // The ride's materials are compiled now, on the car most often ridden, so boarding does not stall a frame.
    if (context.renderer) {
      interior.show(0, 'coach')
      interior.show(1, 'coach')
      interior.gangway.mesh.visible = true
      cabinInterior.visible = cables !== null && cables.cabinCount > 0
      await context.precompile(interior.group)
      if (cabinInterior.visible) await context.precompile(cabinInterior.group)
      interior.hide()
      cabinInterior.visible = false
      if (this.disposed) {
        interior.dispose()
        cabinInterior.dispose()
        return
      }
    }
    interior.addTo(context.scene)
    cabinInterior.addTo(context.scene)
    this.live = {
      camera,
      fleet,
      pose,
      boarding: new Boarding(pose),
      groundAt,
      glide,
      follower: new Follow(pose, ground, glide),
      chase: new Chase(pose, ground, glide),
      cinematic: new Cinematic(fleet.line, groundAt, coverAt),
      tunnels,
      trainExit: new TrainExit(pose, tunnels, groundAt),
      walker: new TrainWalker(pose),
      interior,
      tap: new TwoFingerTap(context.canvas, () => this.cycle()),
      plans: planTunnels(fleet.line, portalFaces(fleet.line, data.field), groundAt),
      intro: new IntroPath(fleet.frame, fleet.table, ground, this.brusio),
      cabin: cables && cables.cabinCount > 0 ? new CabinRide(cables, glide, context.floorAt) : null,
      cabinInterior,
      baseNear: camera.near,
    }
    const flight = this.flight
    if (flight) flight.onPresetJump = () => this.toFly(false)
    this.offEagle = context.events.on('eagleFlying', ({ on }) => this.handToEagle(on))
    addEventListener('keydown', this.keyDown)
    const { start, startCar, startCabin, look } = this.options
    const cabin = this.live.cabin
    if (start === 'ride' && startCabin !== null && cabin && startCabin >= 0 && startCabin < cabin.cars.cabinCount) this.enter('ride', true, undefined, Math.round(startCabin))
    else if (start === 'ride' && startCar && startCar.unit >= 0 && startCar.unit < fleet.positions.length && fleet.positions[startCar.unit]!.active) {
      // The ride takes the train nearest the eye, so the eye starts at that car.
      pose.carCentre(startCar.unit, 0, camera.position)
      this.enter('ride', true, Math.max(0, Math.min(pose.carCount(startCar.unit) - 1, Math.round(startCar.car))))
    } else if (start !== 'fly') this.enter(start, true)
    else if (this.options.follow && !this.options.intro && flight) this.startFollowing(true)
    if (this.mode === 'ride' && look !== '') this.lookTo(look)
    // The first flight waits under the loading screen until the first frame is drawn round the spiral.
    if (this.options.intro) this.startIntro(this.options.introAt, () => !context.streaming.hurry, true)
    this.step(0)
  }

  private readonly keyDown = (event: KeyboardEvent): void => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
    if (this.options.driving?.()) return
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    if (event.code === 'KeyC') this.cycle()
    // The eagle cannot ride or fly beside a train; only the drone has those keys.
    else if (event.code === 'KeyF' && !this.eagleOn) this.follow()
    else if (event.code === 'KeyR' && !this.eagleOn) this.ride()
    else if (event.code === 'Space' && this.walking) this.sit()
    else return
    event.preventDefault()
  }

  cycle(): void {
    if (this.introOn) return
    const next = CAMERA_MODES[(CAMERA_MODES.indexOf(this.mode) + 1) % CAMERA_MODES.length]!
    if (next === 'fly') this.toFly(true)
    else this.enter(next, false)
  }

  follow(): void {
    const live = this.live
    const flight = this.flight
    if (this.introOn || !live || !flight) return
    if (this.mode === 'fly' && this.following) {
      this.setFollowing(false)
      this.teleportFlyerToCamera()
      return
    }
    if (this.mode !== 'fly') this.toFly(true)
    this.startFollowing(false)
  }

  /** Starts following the train nearest the camera, already in place, or stops when `on` is false; for shots. */
  followAtOnce(on: boolean): void {
    if (this.introOn || !this.live || !this.flight || on === (this.mode === 'fly' && this.following)) return
    if (!on) {
      this.setFollowing(false)
      return
    }
    if (this.mode !== 'fly') this.toFly(true)
    this.startFollowing(true)
    this.step(0)
  }

  /** `snap` puts the camera in place at once instead of gliding there. */
  private startFollowing(snap: boolean): void {
    const live = this.live!
    const flight = this.flight!
    this.train = live.pose.nearest(live.camera.position)
    live.follower.begin(this.train, live.camera.position, snap, flight.flyer.position)
    this.setFollowing(true)
    this.snap = snap
    flight.holding = false
  }

  ride(): void {
    const live = this.live
    if (this.introOn || !live) return
    if (this.mode === 'ride') {
      if (this.riding === 'cable') live.cabin!.leave()
      else if (this.phase !== 'out') this.leaveSeat()
      return
    }
    live.pose.nearest(live.camera.position)
    live.cabin?.nearestTo(live.camera.position)
    if (pickRide(live.pose.distance, live.cabin?.distance ?? Infinity, RIDE_RANGE) === null) {
      this.rideTooFar = true
      return
    }
    this.enter('ride', false)
  }

  select(mode: CameraMode): void {
    if (this.introOn || mode === this.mode) return
    // Flight from a ride gets off the way R does, beside the train or cabin.
    if (mode === 'ride' || (mode === 'fly' && this.mode === 'ride')) this.ride()
    else if (mode === 'fly') this.toFly(true)
    else this.enter(mode, false)
  }

  /** True while standing in a ridden train or cabin, free to walk. */
  get walking(): boolean {
    if (this.mode !== 'ride') return false
    return this.riding === 'cable' ? this.live!.cabin!.standing : this.standing
  }

  /** True while seated in a ridden train or cabin seat, once the boarding glide has ended. */
  get seated(): boolean {
    if (this.mode !== 'ride') return false
    if (this.riding === 'cable') return this.live!.cabin!.phase === 'seated' && this.live!.cabin!.stance === 'seat'
    return this.phase === 'seated' && !this.standing
  }

  /** Sits down in the nearest seat of the car or cabin; in a train, looking out of its window. */
  sit(): void {
    const live = this.live
    if (!this.walking || !live) return
    if (this.riding === 'cable') {
      live.cabin!.sit()
      this.lookYaw = this.lookPitch = 0
      return
    }
    const w = live.walker.walk
    this.rideSeat = nearestSeat(this.ridePlan, w.x, w.z, this.point)
    this.rideSide = this.rideSeat.side
    this.standing = false
    this.lookYaw = this.lookPitch = 0
  }

  /** Gets up from the seat, as the first step of a walk would. */
  stand(): void {
    if (!this.seated) return
    if (this.riding === 'cable') this.live!.cabin!.stand()
    else this.standUp()
  }

  /** Gets up from the seat into the aisle beside it, facing the way the seat looked. */
  private standUp(): void {
    const live = this.live!
    const seat = this.rideSeat!
    const plan = this.ridePlan
    const spot = nearestWalkable(plan, seat.x * 0.3, seat.z + seat.facing * 0.5)
    live.walker.begin(this.train, this.rideCar, spot.x, spot.z)
    this.lookYaw = wrap((seat.facing > 0 ? Math.PI : 0) + seat.facing * this.rideSide * RIDE_LOOK + this.lookYaw)
    this.standing = true
    this.moving = 0
  }

  /** +1 when the train runs toward the ridden car's body +z. */
  private travel(): number {
    this.live!.pose.heading(this.train, this.direction)
    const e = this.carMatrix.elements
    return this.direction.x * e[8]! + this.direction.y * e[9]! + this.direction.z * e[10]! >= 0 ? 1 : -1
  }

  /** Takes a window seat on `side` in the ridden car, near the one held before. */
  private takeSeat(side: number): void {
    this.ridePlan = carPlan(this.live!.walker.variantOf(this.train, this.rideCar))
    this.rideSeat = pickSeat(this.ridePlan, side, this.travel(), this.rideSeat?.z ?? 0)
    this.rideSide = this.rideSeat.side
  }

  private setFollowing(on: boolean): void {
    this.following = on
    this.options.flight.park(this.parked())
  }

  private setMode(mode: CameraMode): void {
    this.mode = mode
    if (mode !== 'fly') this.following = false
    this.options.flight.park(this.parked())
  }

  private parked(): boolean {
    return this.mode !== 'fly' || this.following || this.introOn
  }

  /** Left and right as seen facing the direction of travel. */
  private lookTo(look: RideLook): void {
    const across = { left: 90, right: -90, back: 180, 'ahead-left': 40, 'ahead-right': -40, forward: 0, up: 0 }[look]
    this.lookAngles(across, look === 'up' ? RIDE_PITCH_LIMIT / DEG : 0)
  }

  private lookAngles(yaw: number, pitch: number): void {
    if (this.riding === 'cable') {
      this.lookYaw = wrap(yaw * DEG)
      this.lookPitch = Math.max(-RIDE_PITCH_LIMIT, Math.min(RIDE_PITCH_LIMIT, pitch * DEG))
      return
    }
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

  /** A ride goes to cabin `cabin` when given, else to the nearer of a train and a cabin in reach. */
  private enter(mode: CameraMode, snap: boolean, car?: number, cabin?: number): void {
    const live = this.live
    if (!live) return
    const camera = live.camera
    this.train = live.pose.nearest(camera.position)
    const cabinIndex = mode === 'ride' ? (cabin ?? this.cabinInReach(car)) : -1
    this.snap = snap
    this.lookYaw = this.lookPitch = 0
    this.zoom = this.zoomShown = 1
    this.sinceLook = Infinity
    this.showInterior(false)
    if (mode === 'train') {
      live.chase.begin(this.train, camera.position, snap, this.trainEye)
      live.pose.sphere(this.train, this.sphere)
      this.aim.copy(this.sphere.center)
    } else if (mode === 'ride' && cabinIndex >= 0) {
      const ride = live.cabin!
      this.riding = 'cable'
      ride.begin(cabinIndex, camera.position, camera.quaternion, snap)
      live.cabinInterior.use(ride.cars.cabinPlan(cabinIndex).spec, ride.side)
    } else if (mode === 'ride') {
      this.riding = 'train'
      this.rideCar = car ?? live.pose.nearestCar(this.train, camera.position)
      live.pose.carMatrix(this.train, this.rideCar, this.carMatrix)
      this.rideSeat = null
      this.standing = false
      this.neighbour = -1
      this.takeSeat(this.valleySide())
      this.rideStop = live.fleet.positions[this.train]!.stoppedAt
      this.leanReady = false
      this.lean = 0
      live.boarding.begin(camera.position)
      this.phase = snap ? 'seated' : 'in'
      this.phaseTime = 0
      this.startPosition.copy(camera.position)
      this.startQuaternion.copy(camera.quaternion)
    } else if (mode === 'cinematic') {
      live.cinematic.reset()
    }
    this.setMode(mode)
    this.setFov(mode === 'ride' ? RIDE_FOV : FLY_FOV)
  }

  /** The cabin to ride when it is in reach and nearer than the train `enter` found, else -1. */
  private cabinInReach(car: number | undefined): number {
    const live = this.live!
    if (!live.cabin || car !== undefined) return -1
    const index = live.cabin.nearestTo(live.camera.position)
    return pickRide(live.pose.distance, live.cabin.distance, RIDE_RANGE) === 'cable' ? index : -1
  }

  /** `keepView` keeps the camera's heading and pitch; otherwise a preset jump sets them next. */
  private toFly(keepView: boolean): void {
    if (this.mode === 'fly') {
      if (!keepView && this.following) this.setFollowing(false)
      return
    }
    this.showInterior(false)
    this.setMode('fly')
    this.setFov(this.flyFov)
    const flight = this.flight
    if (flight) flight.holding = false
    if (keepView) this.teleportFlyerToCamera()
  }

  private teleportFlyerToCamera(): void {
    const live = this.live
    const flight = this.flight
    if (!live || !flight) return
    this.direction.set(0, 0, -1).applyQuaternion(live.camera.quaternion)
    const heading = Math.atan2(-this.direction.x, -this.direction.z)
    const pitch = Math.asin(Math.max(-1, Math.min(1, this.direction.y)))
    const p = live.camera.position
    flight.flyer.teleport(p.x, p.y, p.z, heading, pitch)
  }

  /** On a tall screen the vertical angle grows until the horizontal one is 60 degrees, but never past 85. */
  private setFov(fov: number, zoom = 1): void {
    const camera = this.live?.camera
    if (!camera) return
    const minHorizontal = (60 * Math.PI) / 180
    const maxVertical = 85
    const least = (2 * Math.atan(Math.tan(minHorizontal / 2) / camera.aspect) * 180) / Math.PI
    const unzoomed = Math.max(fov, Math.min(least, maxVertical))
    const wanted = zoom === 1 ? unzoomed : (2 * Math.atan(Math.tan((unzoomed * DEG) / 2) / zoom)) / DEG
    if (Math.abs(camera.fov - wanted) < 1e-4) return
    camera.fov = wanted
    camera.updateProjectionMatrix()
  }

  update(frame: FrameContext): void {
    this.step(frame.dt)
  }

  private step(dt: number): void {
    const live = this.live
    const flight = this.flight
    if (!live || !flight) return
    if (this.introOn) this.updateIntro(dt)
    else if (this.mode === 'fly') {
      if (this.following && flight.controls.active() && !flight.holding) {
        this.setFollowing(false)
        this.teleportFlyerToCamera()
      }
      if (this.following) this.updateFollow(dt)
      this.updateFlyFov(dt)
    } else {
      this.readLook(dt)
      if (this.mode === 'train') this.updateTrain(dt)
      else if (this.mode === 'ride' && this.riding === 'cable') this.updateCabin(dt)
      else if (this.mode === 'ride') this.updateRide(dt)
      else this.updateCinematic(dt)
      // The flyer goes where the camera is, so streaming and the station readout follow the picture.
      flight.flyer.position.copy(live.camera.position)
    }
    this.snap = false
    this.hideRiddenCars()
    this.followLight(dt)
  }

  /** The eye's adaptation to the tunnel light, the interior's lamps, and a near plane that clears a tube wall or the floor under the flyer. */
  private followLight(dt: number): void {
    const live = this.live!
    const camera = live.camera
    const p = camera.position
    const target = this.rider.sample(live.plans, p.x, p.y, p.z)
    this.rider.update(dt, target, dt === 0)
    live.interior.uniforms.tunnelLight.value = this.rider.level
    const flyer = this.mode === 'fly' && !this.following && !this.introOn ? this.flight?.flyer : undefined
    const near = this.rider.inside ? TUNNEL_NEAR : flyer ? Math.min(live.baseNear, flyer.nearLimit) : live.baseNear
    if (camera.near !== near) {
      camera.near = near
      camera.updateProjectionMatrix()
    }
  }

  private hideRiddenCars(): void {
    const cars = this.hiddenCars
    cars.length = 0
    if (this.inside && this.riding === 'train') {
      cars.push(this.train * MAX_CARS + this.rideCar)
      if (this.neighbour >= 0 && this.pastEnd) cars.push(this.train * MAX_CARS + this.neighbour)
    }
    this.options.trains.hide(cars)
  }

  /** Waits, with the trains held, until `settled` or `INTRO_WAIT`. A non-null `at` holds a review shot's time. */
  startIntro(at: number | null, settled: () => boolean, prompt = false): void {
    const live = this.live
    if (!live) return
    if (this.mode !== 'fly') this.toFly(false)
    if (this.following) this.setFollowing(false)
    this.introOn = true
    this.options.flight.park(true)
    this.introHeld = at !== null
    this.introSettled = settled
    this.introWaitStart = performance.now()
    this.introSinceFloor = Infinity
    live.fleet.setTime(live.intro.startTime + (at ?? 0))
    live.fleet.holding = true
    this.setFov(FLY_FOV)
    this.introPhase = at !== null ? 'playing' : prompt ? 'loading' : 'waiting'
    if (at !== null) live.intro.refreshFloor()
    this.updateIntro(0)
  }

  playIntro(): void {
    const live = this.live
    if (!live || !this.introOn || this.introPhase !== 'ready') return
    this.introPhase = 'playing'
    live.fleet.setTime(live.intro.startTime)
    live.fleet.holding = this.introHeld
  }

  introTime(): number {
    const live = this.live
    if (!live || !this.introOn || this.introPhase !== 'playing') return 0
    return Math.max(0, live.fleet.time - live.intro.startTime)
  }

  endIntro(): void {
    const live = this.live
    const flight = this.flight
    if (!live || !flight || !this.introOn) return
    this.introOn = false
    this.introPhase = 'off'
    if (!this.introHeld) live.fleet.holding = false
    this.options.flight.park(this.parked())
    const flyer = flight.flyer
    flyer.throttle = INTRO_THROTTLE
    this.teleportFlyerToCamera()
    if (flyer.pitch < INTRO_MIN_PITCH) flyer.teleport(flyer.position.x, flyer.position.y, flyer.position.z, flyer.heading, INTRO_MIN_PITCH)
    // Mouse and joystick input made while it played would jolt the first frame of flight.
    const c = flight.controls
    c.mouseX = c.mouseY = 0
    flight.holding = this.introHeld
  }

  private updateIntro(dt: number): void {
    const live = this.live!
    const path = live.intro
    if (this.introPhase === 'waiting' || this.introPhase === 'loading') {
      const waited = (performance.now() - this.introWaitStart) / 1000
      this.introSinceFloor += dt
      // The floor is read again while tiles arrive, so the start pose is right when it plays.
      if (this.introSinceFloor >= INTRO_REFLOOR) {
        this.introSinceFloor = 0
        path.refreshFloor()
      }
      if (waited >= INTRO_WAIT || (waited >= INTRO_WAIT_LEAST && this.introSettled())) {
        path.refreshFloor()
        live.fleet.setTime(path.startTime)
        if (this.introPhase === 'loading') this.introPhase = 'ready'
        else {
          this.introPhase = 'playing'
          live.fleet.holding = this.introHeld
        }
      }
    }
    const t = this.introPhase === 'playing' ? live.fleet.time - path.startTime : 0
    path.pose(t, this.introPose)
    live.camera.position.copy(this.introPose.position)
    live.camera.lookAt(this.introPose.target)
    const flight = this.flight!
    flight.flyer.position.copy(live.camera.position)
    // The controls are not read while it plays; wheel turns would pile up for the flyer.
    flight.controls.throttleSteps = 0
    if (t >= INTRO_SECONDS) this.endIntro()
  }

  /** Zoomed in, the look turns slower by the same factor, so the view moves as much on screen. */
  private readLook(dt: number): void {
    const c = this.flight!.controls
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
    if (this.mode === 'ride' && this.riding === 'cable') {
      this.lookYaw = wrap(this.lookYaw)
      this.lookPitch = Math.max(-RIDE_PITCH_LIMIT, Math.min(RIDE_PITCH_LIMIT, this.lookPitch))
    } else if (this.mode === 'ride' && this.standing) {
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
    const flight = this.flight!
    const wanted = flight.pilot?.fov
    if (wanted !== undefined) {
      this.flyFov = wanted
      this.setFov(wanted)
      return
    }
    const speed = flight.holding ? 0 : this.following ? this.live!.fleet.positions[this.train]!.speed : flight.flyer.speed
    const want = FLY_FOV + FLY_FOV_WIDEN * smooth((speed - FLY_FOV_SLOW) / (FLY_FOV_FAST - FLY_FOV_SLOW))
    this.flyFov += (want - this.flyFov) * ease(dt, FOV_TAU)
    this.setFov(this.flyFov)
  }

  private updateFollow(dt: number): void {
    const live = this.live!
    const flyer = this.flight!.flyer
    live.follower.update(this.snap ? 0 : dt, flyer.position)
    const aim = live.follower.aim(this.followAim)
    const dx = aim.x - flyer.position.x
    const dz = aim.z - flyer.position.z
    let heading = Math.atan2(-dx, -dz)
    live.pose.heading(this.train, this.direction)
    // How far a turn of the view moves it toward the train's travel; scaled, so a train coming head-on does not flip the lead from side to side.
    const toward = -Math.cos(heading) * this.direction.x + Math.sin(heading) * this.direction.z
    heading += FOLLOW_LEAD * Math.max(-1, Math.min(1, toward * 2))
    const pitch = Math.atan2(aim.y - flyer.position.y, Math.hypot(dx, dz)) + FOLLOW_TILT
    const k = this.snap ? 1 : ease(dt, FOLLOW_TAU / 3)
    flyer.heading += wrap(heading - flyer.heading) * k
    flyer.pitch += (pitch - flyer.pitch) * k
    flyer.bank = 0
    live.camera.position.copy(flyer.position)
    live.camera.rotation.set(flyer.pitch, flyer.heading, 0, 'YXZ')
  }

  private updateTrain(dt: number): void {
    const live = this.live!
    live.chase.update(this.snap ? 0 : dt, this.trainEye)
    live.pose.sphere(this.train, this.sphere)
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
    live.camera.position.copy(this.trainEye)
    live.camera.rotation.set(Math.max(-MAX_LOOK_PITCH, Math.min(MAX_LOOK_PITCH, pitch + this.lookPitch)), yaw + this.lookYaw, 0, 'YXZ')
  }

  /** The side with the lower ground: it looks out over the valley instead of into the slope. */
  private valleySide(): number {
    const groundAt = this.live!.groundAt
    const e = this.carMatrix.elements
    let sum = 0
    for (let i = 0; i < VALLEY_SAMPLES.length; i++) {
      const r = VALLEY_SAMPLES[i]!
      sum += groundAt(e[12]! + e[0]! * r, e[14]! + e[2]! * r) - groundAt(e[12]! - e[0]! * r, e[14]! - e[2]! * r)
    }
    return sum <= 0 ? 1 : -1
  }

  /** Runs on the train clock, so a held clock holds the lean with it. */
  private updateLean(): void {
    const live = this.live!
    const speed = live.fleet.positions[this.train]!.speed
    // A bend toward +x throws the body toward -x, which is a positive roll
    // about +z, whichever way the train runs.
    const accel = speed * speed * live.pose.curvature(this.train, this.rideCar)
    const want = Math.max(-LEAN_MAX, Math.min(LEAN_MAX, accel * LEAN_PER_ACCEL))
    const dt = Math.max(0, live.fleet.time - this.leanTime)
    this.lean = this.leanReady ? this.lean + (want - this.lean) * ease(dt, LEAN_TAU) : want
    this.leanTime = live.fleet.time
    this.leanReady = true
  }

  private seatPose(outPosition: Vector3, outQuaternion: Quaternion): void {
    this.carQuaternion.setFromRotationMatrix(this.carMatrix)
    this.leanQuaternion.setFromAxisAngle(this.zAxis, this.lean)
    if (this.standing) {
      this.live!.walker.walk.eye(this.eyeLocal, this.moving)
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
    const c = this.flight!.controls
    this.walkForward = Math.max(-1, Math.min(1, c.throttle + c.padPitch + c.touchLift))
    this.walkRight = Math.max(-1, Math.min(1, c.strafe + c.padTurn + c.touchStrafe))
  }

  private updateWalk(dt: number): void {
    const live = this.live!
    const forward = this.walkForward
    const right = this.walkRight
    if (!this.standing) {
      if (Math.hypot(forward, right) < STAND_UP) return
      this.standUp()
    }
    live.walker.train = this.train
    const moved = live.walker.step(forward, right, this.lookYaw, dt, this.turned)
    if (live.walker.car !== this.rideCar) {
      this.rideCar = live.walker.car
      this.ridePlan = live.walker.plan
      this.lookYaw = this.turned.yaw
      live.pose.carMatrix(this.train, this.rideCar, this.carMatrix)
    }
    const want = moved > 1e-5 ? 1 : 0
    this.moving += (want - this.moving) * ease(dt, 0.18)
  }

  private lookAt(from: Vector3, to: Vector3, out: Quaternion): Quaternion {
    this.look.lookAt(from, to, this.up)
    return out.setFromRotationMatrix(this.look)
  }

  private updateRide(dt: number): void {
    const live = this.live!
    const camera = live.camera
    this.phaseTime += dt
    live.pose.carMatrix(this.train, this.rideCar, this.carMatrix)
    const pos = live.fleet.positions[this.train]!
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
        live.boarding.point(this.train, this.rideCar, this.point, smooth(u), camera.position)
        live.glide.lift(camera.position, RIDE_IN_CLEAR)
        this.lookAt(camera.position, this.target, this.carQuaternion)
        camera.quaternion.slerpQuaternions(this.startQuaternion, this.carQuaternion, smooth(u * 1.6))
      }
    } else {
      const u = this.phaseTime / RIDE_OUT
      live.trainExit.start(this.head)
      live.trainExit.point(this.point)
      camera.position.lerpVectors(this.head, this.point, smooth(u))
      live.glide.lift(camera.position, RIDE_IN_CLEAR)
      live.trainExit.target(this.direction)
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
    camera.updateMatrixWorld()
    this.local.copy(camera.position).applyMatrix4(this.inverse.copy(this.carMatrix).invert())
    this.showInterior(insideCar(this.ridePlan, this.local))
    if (this.inside) this.placeInteriors(dt)
  }

  /**
   * The ridden car, and through the end door the eye faces, or walks
   * toward, the next car with the passage between. Inside the car the next
   * one shows only through that door, and its shell stays drawn for the view
   * out of the side windows.
   */
  private placeInteriors(dt: number): void {
    const live = this.live!
    const interior = live.interior
    const walker = live.walker
    const plan = this.ridePlan
    interior.show(0, plan.variant)
    interior.place(0, this.carMatrix)
    const w = walker.walk
    const ahead = this.forward.set(0, 0, -1).applyQuaternion(live.camera.quaternion).transformDirection(this.inverse).z
    if (Math.abs(ahead) > FACED_END) this.facedEnd = ahead < 0 ? -1 : 1
    const nearEnd = this.standing && Math.abs(w.z) > plan.half - NEIGHBOUR_REACH
    const sign = nearEnd ? (w.z < 0 ? -1 : 1) : this.facedEnd
    this.neighbour = walker.gangway(this.train, this.rideCar, sign) ? walker.neighbour(this.train, this.rideCar, sign) : -1
    const gangway = interior.gangway
    gangway.mesh.visible = this.neighbour >= 0
    interior.lockDoors(0, (d) => Math.abs(d.z) > Math.abs(plan.ends[d.z < 0 ? 0 : 1].wall) - 0.2 && !walker.gangway(this.train, this.rideCar, Math.sign(d.z)))
    interior.updateDoors(0, this.standing ? w.x : 0, this.standing ? w.z : 0, this.standing, dt)
    const zA = plan.ends[sign < 0 ? 0 : 1].wall
    this.pastEnd = sign * this.local.z > sign * zA
    const door = interior.uniforms
    door.doorClip.value = this.pastEnd ? 0 : 1
    door.doorToCar.value.copy(this.inverse)
    door.doorEye.value.copy(this.local)
    door.doorZ.value = zA
    door.doorFloor.value = plan.floor(zA)
    if (this.neighbour >= 0) {
      const other = carPlan(walker.variantOf(this.train, this.neighbour))
      live.pose.carMatrix(this.train, this.neighbour, this.neighbourMatrix)
      interior.show(1, other.variant)
      interior.place(1, this.neighbourMatrix)
      const next = this.neighbour
      interior.lockDoors(1, (d) => Math.abs(d.z) > Math.abs(other.ends[d.z < 0 ? 0 : 1].wall) - 0.2 && !walker.gangway(this.train, next, Math.sign(d.z)))
      this.bToA.copy(this.carMatrix).invert().multiply(this.neighbourMatrix)
      // The end of the other car that faces this one.
      this.point.set(0, 0, zA).applyMatrix4(this.inverse.copy(this.neighbourMatrix).invert().multiply(this.carMatrix))
      const zB = other.ends[this.point.z < 0 ? 0 : 1].wall
      gangway.update(zA, plan.floor(zA), zB, other.floor(zB), this.bToA)
      this.point.set(w.x, 0, w.z).applyMatrix4(this.inverse)
      interior.updateDoors(1, this.point.x, this.point.z, this.standing, dt)
    } else interior.show(1, null)
  }

  /** `input` reads the controls; the debug walk sets the walk itself. */
  private updateCabin(dt: number, input = true): void {
    const live = this.live!
    const camera = live.camera
    const ride = live.cabin!
    if (ride.phase === 'seated') {
      if (input) this.walkInput()
      ride.walk(this.walkForward, this.walkRight, this.lookYaw, dt)
    }
    if (!ride.update(dt, this.lookYaw, this.lookPitch, camera.position, camera.quaternion)) {
      this.leaveRide()
      return
    }
    camera.rotation.setFromQuaternion(camera.quaternion, 'YXZ')
    camera.updateMatrixWorld()
    this.showInterior(ride.contains(camera.position))
    this.options.cables.hideInterior(this.inside ? ride.index : -1)
    if (this.inside) live.cabinInterior.place(ride.matrix)
  }

  private leaveSeat(): void {
    const live = this.live!
    this.phase = 'out'
    this.phaseTime = 0
    live.trainExit.begin(this.train, this.rideCar, this.rideSide, this.eyeLocal)
    this.standing = false
    // There is no easing out through rock: the next frame cuts to the tunnel mouth.
    if (live.trainExit.portal) this.phaseTime = RIDE_OUT
  }

  /** The flyer waits beside the train for the first input; at cruise it would fly straight into it. */
  private leaveRide(): void {
    this.toFly(true)
    const flight = this.flight
    if (flight) flight.holding = true
  }

  private updateCinematic(dt: number): void {
    const live = this.live!
    const t = this.train
    const pose = live.pose
    pose.sphere(t, this.sphere)
    pose.carCentre(t, 0, this.head)
    pose.carCentre(t, pose.middleCar(t), this.middle)
    pose.carCentre(t, pose.carCount(t) - 1, this.tail)
    pose.heading(t, this.direction)
    live.cinematic.update(dt, live.camera, this.sphere, this.trainPoints, this.direction, this.snap, live.tunnels.update(t))
    // Mouse look does not apply here: the camera's job is to hold the train.
    this.lookYaw = this.lookPitch = 0
  }

  private showInterior(on: boolean): void {
    this.inside = on
    const live = this.live
    if (live) live.cabinInterior.visible = on && this.riding === 'cable'
    if (!on) {
      this.neighbour = -1
      live?.interior.hide()
      this.options.cables.hideInterior(-1)
    }
  }

  stats(): Record<string, number | string> {
    const camera = this.live?.camera
    return {
      camera: this.mode,
      cameraNear: camera ? camera.near : 0,
      riderLight: Math.round(this.rider.level * 100) / 100,
      rideInterior: this.inside ? 1 : 0,
      rideCable: this.mode === 'ride' && this.riding === 'cable' ? 1 : 0,
      cabinInteriorTriangles: this.live ? this.live.cabinInterior.triangles() : 0,
    }
  }

  /** The HUD's view of the cameras, refreshed on each call. */
  read(): CameraReadout {
    const out = this.readout
    const live = this.live
    const flight = this.flight
    out.mode = this.mode
    out.following = this.following
    out.walking = this.inside && this.walking
    out.seated = this.inside && this.seated
    out.intro = this.introPhase
    out.introTime = Math.round(this.introTime() * 10) / 10
    if (!live) return out
    const p = live.camera.position
    live.pose.nearest(p)
    out.trainDistance = Math.round(live.pose.distance)
    const cabin = live.cabin
    cabin?.nearestTo(p)
    out.cabinDistance = cabin ? Math.round(cabin.distance) : Infinity
    const onCable = this.mode === 'ride' && this.riding === 'cable'
    out.rideCable = onCable
    out.rideInRange = this.mode === 'ride' || live.pose.distance <= RIDE_RANGE || out.cabinDistance <= RIDE_RANGE
    out.rideChainage = this.mode === 'ride' && !onCable ? chainageOfArc(live.fleet.line, live.fleet.positions[this.train]!.middle) : NaN
    const riding = this.mode === 'ride' || this.mode === 'train' || this.following
    out.speed = onCable ? Math.abs(cabin!.speed) : riding ? live.fleet.positions[this.train]!.speed : this.mode === 'cinematic' || !flight || flight.holding ? 0 : flight.flyer.velocity.length()
    out.brusioDistance = Math.round(Math.hypot(p.x - this.brusio.x, p.z - this.brusio.z))
    return out
  }

  private probe(): CameraProbe {
    const live = this.live!
    const camera = live.camera
    const out: CameraProbe = { mode: this.mode }
    const cabin = live.cabin
    if (this.mode === 'ride' && this.riding === 'cable') {
      const ride = cabin!
      this.inverse.copy(ride.matrix).invert()
      const local = camera.position.clone().applyMatrix4(this.inverse)
      const forward = new Vector3(0, 0, -1).applyQuaternion(camera.quaternion).transformDirection(this.inverse)
      out.local = [local.x, local.y, local.z]
      out.localForward = [forward.x, forward.y, forward.z]
      out.cabin = ride.index
      out.phase = ride.phase
      out.swing = ride.cars.cabinSwing(ride.index)
      out.inside = this.inside
      out.standing = ride.standing
      out.stance = ride.stance
    } else if (this.mode === 'ride') {
      live.pose.carMatrix(this.train, this.rideCar, this.carMatrix)
      this.inverse.copy(this.carMatrix).invert()
      const local = camera.position.clone().applyMatrix4(this.inverse)
      const forward = new Vector3(0, 0, -1).applyQuaternion(camera.quaternion).transformDirection(this.inverse)
      out.local = [local.x, local.y, local.z]
      out.localForward = [forward.x, forward.y, forward.z]
      out.side = this.rideSide
      out.lean = this.lean
      out.coachHidden = this.inside && this.hiddenCars.length > 0
      out.car = this.rideCar
      out.variant = this.ridePlan.variant
      out.standing = this.standing
      if (this.rideSeat) {
        seatEye(this.ridePlan, this.rideSeat, this.point)
        out.seatEye = [this.point.x, this.point.y, this.point.z]
      }
    } else if (this.mode === 'cinematic') {
      live.pose.sphere(this.train, this.sphere)
      out.margin = live.cinematic.margin(camera, this.sphere)
      out.radius = this.sphere.radius
      out.distance = camera.position.distanceTo(this.sphere.center)
      out.spot = live.cinematic.current
      out.fov = camera.fov
      out.hidden = live.tunnels.update(this.train).hidden
    }
    const p = camera.position
    live.pose.nearest(p)
    out.trainDistance = live.pose.distance
    out.inTrain = insideTrain(live.pose, p, 0.3)
    out.overGround = p.y - live.groundAt(p.x, p.z)
    if (cabin) {
      cabin.nearestTo(p)
      out.cabinDistance = cabin.distance
      out.inCabin = cabin.index >= 0 && cabin.contains(p)
    }
    return out
  }

  /** The window hook the browser tests drive the cameras with. */
  debug(): CamerasDebug {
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
      cabin: (index) => {
        const cabin = this.live?.cabin
        if (!cabin || index < 0 || index >= cabin.cars.cabinCount) return
        this.enter('ride', true, undefined, Math.round(index))
        this.updateCabin(0, false)
      },
      seat: (car, unit) => {
        const live = this.live
        if (!live) return
        // The ride takes the train nearest the eye, so the eye starts at the car asked for.
        if (unit !== undefined && live.fleet.positions[unit]?.active) live.pose.carCentre(unit, 0, live.camera.position)
        this.train = live.pose.nearest(live.camera.position)
        this.enter('ride', true, Math.max(0, Math.min(live.pose.carCount(this.train) - 1, Math.round(car))))
        this.updateRide(0)
        this.hideRiddenCars()
      },
      walk: (forward, right, seconds) => {
        const step = 1 / 60
        for (let t = 0; t < seconds; t += step) {
          this.walkForward = forward
          this.walkRight = right
          if (this.mode === 'ride' && this.riding === 'cable') this.updateCabin(step, false)
          else if (this.mode === 'ride' && this.phase === 'seated') {
            this.updateWalk(step)
            this.live!.pose.carMatrix(this.train, this.rideCar, this.carMatrix)
            this.seatPose(this.live!.camera.position, this.live!.camera.quaternion)
          }
        }
        this.walkForward = this.walkRight = 0
        if (this.mode === 'ride' && this.riding === 'cable') this.updateCabin(0, false)
        else if (this.mode === 'ride') this.updateRide(0)
        this.hideRiddenCars()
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
      spots: () => this.live?.cinematic.count ?? 0,
      near: () => this.live?.camera.near ?? 0,
    }
  }

  /** The eagle flies itself and moves the camera, so any other view gives way to free flight, keeping where it looks. */
  private handToEagle(on: boolean): void {
    this.eagleOn = on
    if (!on || this.introOn) return
    if (this.mode !== 'fly') this.toFly(true)
    else if (this.following) this.setFollowing(false)
  }

  dispose(): void {
    this.disposed = true
    this.offEagle?.()
    removeEventListener('keydown', this.keyDown)
    const live = this.live
    this.live = null
    if (!live) return
    live.tap.dispose()
    live.interior.dispose()
    live.cabinInterior.dispose()
    const flight = this.flight
    if (flight) flight.onPresetJump = null
    this.options.flight.park(false)
    live.camera.near = live.baseNear
    live.camera.updateProjectionMatrix()
  }
}
