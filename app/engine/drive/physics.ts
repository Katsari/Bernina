// Pure-TS 4-wheel per-corner suspension and tire-dynamics simulation for Bernina Drive Mode.
// Fixed 120 Hz step with:
// - 4 independent corner springs, asymmetric bump/rebound dampers, progressive bump stops,
//   and front/rear anti-roll bars driving real chassis heave, pitch, and roll directly;
// - Per-wheel surface classification, Bekker-Wong pressure-sinkage, compaction rolling drag,
//   and Janosi-Hanamoto / Pacejka combined-slip friction ellipse with sub-linear load sensitivity;
// - True Ackermann steering, Torsen limited-slip rear differential, 6-speed gearbox,
//   zero artificial drift button or steering assist, and zero per-frame allocations.
import type { Season, Weather } from '../api/state'
import type { SolidLayer } from '../solid-boxes'
import type { LandCover } from '../terrain/land-cover'
import {
  GR86_CONFIG,
  SURFACE_TIRE_PARAMS,
  weatherGripMultiplier,
  type DriveSurfaceKind,
} from './config'
import { createDriveImpact, DriveCollider, type DriveImpact } from './collisions'
import {
  createSurfaceSample,
  type HeightSampler,
  type RoadPose,
  type RoadSurfaceIndex,
  type SurfaceTerrainContext,
  type WaterBedSampler,
} from './surface'

export interface DriveInput {
  /** 0..1 accelerator. */
  throttle: number
  /** 0..1 brake / reverse pedal. */
  brake: number
  /** -1 (right) to +1 (left). */
  steer: number
  /** Mechanical rear parking/handbrake lever (pure brake torque on RL/RR, no arcade drift magic). */
  handbrake: boolean
}

export interface DriveWheelState {
  grounded: boolean
  /** Vertical hub offset relative to chassis rest height, metres. */
  offsetY: number
  /** Current suspension spring compression from fully extended droop, metres. */
  compression: number
  /** Vertical normal load on this tire contact patch, Newtons. */
  loadN: number
  /** Bekker-Wong soft-soil sinkage depth beneath this tire, metres. */
  sinkage: number
  /** Wheel angular velocity around its spin axle, rad/s. */
  omega: number
  /** Cumulative spin angle around local +X, radians. */
  spin: number
  /** Front wheel Ackermann steer angle around local +Y, radians (+ is left). */
  steer: number
  /** Longitudinal slip ratio kappa (dimensionless). */
  slipRatio: number
  /** Lateral slip angle alpha (radians). */
  slipAngle: number
  /** Normalized combined friction-ellipse utilization (0 = rolling, 1 = peak grip, >1 = sliding). */
  slip: number
  /** Remaining available grip margin 0..1 (drops toward 0 as tire approaches/exceeds breakaway). */
  grip: number
  /** True when rolling over railway ballast or steel rails. */
  onTrack: boolean
  surface: DriveSurfaceKind
  worldX: number
  worldY: number
  worldZ: number
}

export interface DriveState {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  /** Heading in radians (0 = +Z, +PI/2 = +X). */
  yaw: number
  /** True physical nose-up pitch in radians (integrated from 4-corner spring & tire torques). */
  pitch: number
  /** True physical right-lean roll in radians (+ leans right, left side up). */
  roll: number
  /** Underlying road slope pitch/roll (for smooth camera horizon tracking). */
  roadPitch: number
  roadRoll: number
  /** Dynamic chassis pitch/roll/heave relative to road slope (derived from real suspension state). */
  bodyPitch: number
  bodyRoll: number
  bodyPitchRate: number
  bodyRollRate: number
  bodyHeave: number
  bodyHeaveRate: number
  yawRate: number
  pitchRate: number
  rollRate: number

  /** Current smoothed nominal front steer angle, radians (+ is left). */
  steerAngle: number
  /** Forward speed along car nose, m/s (negative in reverse). */
  forwardSpeed: number
  /** Lateral speed along car left axis, m/s. */
  lateralSpeed: number
  /** Total horizontal speed, km/h. */
  speedKmh: number

  /** -1 = reverse, 1..6 = forward gears. */
  gear: number
  rpm: number
  /** Normalized 0..1 between idle and redline. */
  rpmNorm: number
  shiftTimer: number

  /** Normalized 0..1 throttle and brake outputs (for brake lights and audio). */
  throttleOut: number
  braking: boolean
  reversing: boolean
  handbrake: boolean
  /** Aggregate normalized tire slide intensity 0..1 across loaded wheels (for audio & camera). */
  driftSlip: number
  /** Load-weighted remaining grip margin 0..1 across grounded tires (for HUD traction feedback). */
  gripNorm: number
  /** Latest longitudinal acceleration m/s^2 (for elastic chase camera lag). */
  lonAccel: number
  /** Landing impact impulse 0..1 on the frame the car touches down from air-time. */
  hardLanding: number
  /** Seconds spent continuously airborne (groundedCount === 0). */
  airTime: number
  /** Monotonic landing counter + intensity so 20 Hz audio never drops a landing thud. */
  landingCount: number
  landingIntensity: number
  /** Monotonic suspension jolt counter + intensity (rails, curbs, sharp ruts). */
  bumpCount: number
  bumpIntensity: number
  /** Current water immersion depth (column depth when in water), metres (0 when dry). */
  waterDepth: number
  /** World Y of the water surface when in water, else -Infinity. */
  waterSurfaceY: number
  /** Progressive engine bay / hull flooding 0..1 in deep water. */
  floodLevel: number
  /** True while the hull is floating buoyantly in deep water. */
  floating: boolean
  /** Monotonic counter + intensity when plunging into water (for splash burst VFX & audio). */
  waterEntryCount: number
  waterEntryIntensity: number

  surface: DriveSurfaceKind
  offRoad: boolean
  groundedCount: number
  stumbleTimer: number
  reverseHoldTimer: number
  flippedTimer: number
  submergedTimer: number
  needsAutoReset: boolean
  accumulator: number

  wheels: [DriveWheelState, DriveWheelState, DriveWheelState, DriveWheelState]
  /** Latest impact in the current frame; check `hadImpact` before reading. */
  hadImpact: boolean
  /** Monotonic counter incremented on every impact so 20 Hz audio never drops a hit. */
  impactCount: number
  impact: DriveImpact
}

export interface DriveEnv {
  surface: RoadSurfaceIndex
  terrainHeight: HeightSampler
  waterHeight: HeightSampler | null
  waterBed?: WaterBedSampler | null
  landCover?: LandCover | null
  snowLineY?: number
  solidsNear: SolidLayer | null
  /** Optional climbable rock domes query packing 7 floats each: [x, baseY, z, radiusX, radiusY, radiusZ, yaw]. */
  rocksNear?: ((x: number, z: number, reach: number, out: number[]) => void) | null
  weather: Weather
  season: Season
}

const STATIC_LOAD_FRONT =
  (GR86_CONFIG.mass * GR86_CONFIG.gravity * Math.abs(GR86_CONFIG.wheels[2]!.z)) /
  GR86_CONFIG.wheelbase /
  2
const STATIC_LOAD_REAR =
  (GR86_CONFIG.mass * GR86_CONFIG.gravity * GR86_CONFIG.wheels[0]!.z) /
  GR86_CONFIG.wheelbase /
  2
const STATIC_SAG_FRONT = STATIC_LOAD_FRONT / GR86_CONFIG.frontSpringRate
const STATIC_SAG_REAR = STATIC_LOAD_REAR / GR86_CONFIG.rearSpringRate
const NOMINAL_WHEEL_LOAD = (GR86_CONFIG.mass * GR86_CONFIG.gravity) / 4
const TIRE_PATCH_AREA = GR86_CONFIG.tireWidth * GR86_CONFIG.tirePatchLength

function createWheel(isFront: boolean): DriveWheelState {
  const staticLoad = isFront ? STATIC_LOAD_FRONT : STATIC_LOAD_REAR
  const staticSag = isFront ? STATIC_SAG_FRONT : STATIC_SAG_REAR
  return {
    grounded: true,
    offsetY: 0,
    compression: staticSag,
    loadN: staticLoad,
    sinkage: 0,
    omega: 0,
    spin: 0,
    steer: 0,
    slipRatio: 0,
    slipAngle: 0,
    slip: 0,
    grip: 1,
    onTrack: false,
    surface: 'asphalt',
    worldX: 0,
    worldY: 0,
    worldZ: 0,
  }
}

export function createDriveState(pose: RoadPose): DriveState {
  const initPitch = clamp(pose.pitch ?? 0, -0.68, 0.68)
  return {
    x: pose.x,
    y: pose.y,
    z: pose.z,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: pose.yaw,
    pitch: initPitch,
    roll: 0,
    roadPitch: initPitch,
    roadRoll: 0,
    bodyPitch: 0,
    bodyRoll: 0,
    bodyPitchRate: 0,
    bodyRollRate: 0,
    bodyHeave: 0,
    bodyHeaveRate: 0,
    yawRate: 0,
    pitchRate: 0,
    rollRate: 0,
    steerAngle: 0,
    forwardSpeed: 0,
    lateralSpeed: 0,
    speedKmh: 0,
    gear: 1,
    rpm: GR86_CONFIG.idleRpm,
    rpmNorm: 0,
    shiftTimer: 0,
    throttleOut: 0,
    braking: false,
    reversing: false,
    handbrake: false,
    driftSlip: 0,
    gripNorm: 1,
    lonAccel: 0,
    hardLanding: 0,
    airTime: 0,
    landingCount: 0,
    landingIntensity: 0,
    bumpCount: 0,
    bumpIntensity: 0,
    waterDepth: 0,
    waterSurfaceY: -Infinity,
    floodLevel: 0,
    floating: false,
    waterEntryCount: 0,
    waterEntryIntensity: 0,
    surface: 'asphalt',
    offRoad: false,
    groundedCount: 4,
    stumbleTimer: 0,
    reverseHoldTimer: 0,
    flippedTimer: 0,
    submergedTimer: 0,
    needsAutoReset: false,
    accumulator: 0,
    wheels: [createWheel(true), createWheel(true), createWheel(false), createWheel(false)],
    hadImpact: false,
    impactCount: 0,
    impact: createDriveImpact(),
  }
}

export function resetDriveState(state: DriveState, pose: RoadPose): void {
  const initPitch = clamp(pose.pitch ?? 0, -0.68, 0.68)
  state.x = pose.x
  state.y = pose.y
  state.z = pose.z
  state.vx = 0
  state.vy = 0
  state.vz = 0
  state.yaw = pose.yaw
  state.pitch = initPitch
  state.roll = 0
  state.roadPitch = initPitch
  state.roadRoll = 0
  state.bodyPitch = 0
  state.bodyRoll = 0
  state.bodyPitchRate = 0
  state.bodyRollRate = 0
  state.bodyHeave = 0
  state.bodyHeaveRate = 0
  state.yawRate = 0
  state.pitchRate = 0
  state.rollRate = 0
  state.steerAngle = 0
  state.forwardSpeed = 0
  state.lateralSpeed = 0
  state.speedKmh = 0
  state.gear = 1
  state.rpm = GR86_CONFIG.idleRpm
  state.rpmNorm = 0
  state.shiftTimer = 0
  state.throttleOut = 0
  state.braking = false
  state.reversing = false
  state.handbrake = false
  state.driftSlip = 0
  state.gripNorm = 1
  state.lonAccel = 0
  state.hardLanding = 0
  state.airTime = 0
  state.landingIntensity = 0
  state.bumpIntensity = 0
  state.waterDepth = 0
  state.waterSurfaceY = -Infinity
  state.floodLevel = 0
  state.floating = false
  state.waterEntryIntensity = 0
  state.surface = 'asphalt'
  state.offRoad = false
  state.groundedCount = 4
  state.stumbleTimer = 0
  state.reverseHoldTimer = 0
  state.flippedTimer = 0
  state.submergedTimer = 0
  state.needsAutoReset = false
  state.accumulator = 0
  state.hadImpact = false
  state.impact.intensity = 0
  for (let i = 0; i < 4; i++) {
    const spec = GR86_CONFIG.wheels[i]!
    const w = state.wheels[i]!
    w.grounded = true
    w.offsetY = 0
    w.compression = spec.isFront ? STATIC_SAG_FRONT : STATIC_SAG_REAR
    w.loadN = spec.isFront ? STATIC_LOAD_FRONT : STATIC_LOAD_REAR
    w.sinkage = 0
    w.omega = 0
    w.steer = 0
    w.slipRatio = 0
    w.slipAngle = 0
    w.slip = 0
    w.grip = 1
    w.onTrack = false
    w.surface = 'asphalt'
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/** Smooth torque curve for a 2.4L naturally aspirated boxer engine (0..1 RPM norm -> 0.58..1.02). */
function torqueCurve(rpmNorm: number): number {
  if (rpmNorm < 0.25) return 0.58 + rpmNorm * 1.25
  if (rpmNorm < 0.78) return 0.8925 + (rpmNorm - 0.25) * 0.24
  return Math.max(0.76, 1.02 - (rpmNorm - 0.78) * 1.05)
}

/**
 * Simplified Pacejka Magic Formula evaluated for normalized combined slip s >= 0
 * (where s = hypot(kappa / kappaPeak, alpha / alphaPeak), so s = 1 is peak grip).
 */
function pacejkaNormalized(s: number, B: number, C: number, E: number): number {
  if (s <= 1e-6) return 0
  // Keep peak slip near s = 1.0 across both rigid asphalt and soft off-road soils.
  const bNorm = clamp(B * 0.165, 1.05, 1.75)
  const bx = bNorm * s
  return Math.sin(C * Math.atan(bx - E * (bx - Math.atan(bx))))
}

// Minimum forward ground speed (m/s) before automatic upshift from gear (index + 1) -> (index + 2).
const UPSHIFT_MIN_SPEED = [11.5, 20.0, 29.0, 38.0, 47.0] as const

export class DriveSimulation {
  private readonly collider = new DriveCollider()
  private readonly sampleScratch = createSurfaceSample()
  private readonly stepImpact = createDriveImpact()
  private readonly terrainCtxScratch: SurfaceTerrainContext = {}
  private readonly wheelGroundY = new Float64Array(4)
  private readonly wheelWaterY = new Float64Array(4)
  private readonly wheelOnRoad = new Uint8Array(4)
  private readonly wheelComp = new Float64Array(4)
  private readonly wheelPrevComp = new Float64Array(4)
  private readonly wheelPrevGrounded = new Uint8Array(4)
  private readonly wheelNormalLoad = new Float64Array(4)
  private readonly wheelDriveTorque = new Float64Array(4)
  private readonly wheelBrakeTorque = new Float64Array(4)
  private readonly wheelForceLongBody = new Float64Array(4)
  private readonly wheelForceLatBody = new Float64Array(4)
  private readonly rawCornerForce = new Float64Array(4)
  private readonly rockScratch: number[] = []
  private readonly wheelOnRock = new Uint8Array(4)
  private readonly wheelRockSlopeX = new Float64Array(4)
  private readonly wheelRockSlopeZ = new Float64Array(4)
  private waterWaveTime = 0
  private prevWaterSubmerge = 0
  private initializedForState: DriveState | null = null

  /** Advances the vehicle simulation by `frameDt` seconds using exact frame-matched substeps (<= 1/120 s). */
  step(state: DriveState, input: DriveInput, env: DriveEnv, frameDt: number): void {
    const dt = clamp(frameDt, 0, GR86_CONFIG.maxFrameDt)
    state.hadImpact = false
    state.impact.intensity = 0
    state.hardLanding = 0
    if (dt <= 0) return

    if (this.initializedForState !== state) {
      this.initializedForState = state
      this.prevWaterSubmerge = 0
      for (let i = 0; i < 4; i++) {
        this.wheelPrevComp[i] = state.wheels[i]!.compression
        this.wheelPrevGrounded[i] = state.wheels[i]!.grounded ? 1 : 0
      }
    }

    const steps = Math.max(1, Math.min(GR86_CONFIG.maxSubSteps, Math.ceil(dt / GR86_CONFIG.fixedDt)))
    const h = dt / steps
    for (let s = 0; s < steps; s++) {
      this.substep(state, input, env, h)
    }
  }

  private substep(state: DriveState, input: DriveInput, env: DriveEnv, dt: number): void {
    const cfg = GR86_CONFIG
    const throttle = clamp(input.throttle, 0, 1)
    const brake = clamp(input.brake, 0, 1)
    const steerIn = clamp(input.steer, -1, 1)
    const handbrake = input.handbrake

    if (state.stumbleTimer > 0) state.stumbleTimer = Math.max(0, state.stumbleTimer - dt)
    if (state.shiftTimer > 0) state.shiftTimer = Math.max(0, state.shiftTimer - dt)

    const sinY = Math.sin(state.yaw)
    const cosY = Math.cos(state.yaw)
    // Car horizontal basis in XZ: forward = (sinY, cosY), left = (cosY, -sinY).
    const fwdX = sinY
    const fwdZ = cosY
    const leftX = cosY
    const leftZ = -sinY

    const sinP = Math.sin(state.pitch)
    const cosP = Math.cos(state.pitch)
    const sinR = Math.sin(state.roll)
    const cosR = Math.cos(state.roll)

    // Current local chassis velocities.
    let vFwd = state.vx * fwdX + state.vz * fwdZ
    let vLat = state.vx * leftX + state.vz * leftZ
    const absSpeed = Math.hypot(vFwd, vLat)

    // Populate zero-allocation terrain surface context.
    this.terrainCtxScratch.landCover = env.landCover ?? null
    this.terrainCtxScratch.snowLineY = env.snowLineY
    this.terrainCtxScratch.weather = env.weather
    this.terrainCtxScratch.season = env.season

    // Query nearby climbable rock domes once per substep (7 floats per dome: x, baseY, z, rx, ry, rz, yaw).
    this.rockScratch.length = 0
    if (env.rocksNear) {
      env.rocksNear(state.x, state.z, 12, this.rockScratch)
    }

    // 1. Sample 4 independent wheel contacts (smooth C1 road splines, gravel shoulders, rails, rocks, biome land cover, water).
    let groundedCount = 0
    let onRoadCount = 0
    let bridgeCount = 0
    let offRoadSoftCount = 0
    let anyOnRock = false
    let waterColumnDepthMax = 0
    let hullSubmergeMax = 0
    let hullSubmergeSum = 0
    let waterSurfaceMax = -Infinity
    let waterSubmergedWheels = 0

    const prevGroundedCount = state.groundedCount
    for (let i = 0; i < 4; i++) {
      const spec = cfg.wheels[i]!
      const w = state.wheels[i]!
      const wx = state.x + spec.x * leftX + spec.z * fwdX
      const wz = state.z + spec.x * leftZ + spec.z * fwdZ
      const cornerY = state.y + spec.z * sinP + spec.x * sinR

      const s = env.surface.sample(
        wx,
        wz,
        cornerY,
        env.terrainHeight,
        env.waterHeight,
        this.sampleScratch,
        env.waterBed,
        this.terrainCtxScratch,
      )

      const surfParams = SURFACE_TIRE_PARAMS[s.kind]
      // High-frequency spatial micro-roughness per wheel (zero on smooth asphalt).
      const rough =
        surfParams.roughnessAmp > 0
          ? (Math.sin(wx * 2.3 + wz * 1.4) * Math.cos(wz * 2.7 - wx * 1.6) +
              0.45 * Math.sin(wx * 5.8 - wz * 4.9)) *
            surfParams.roughnessAmp
          : 0

      // Bekker-Wong pressure-sinkage on soft soils (gravel, grass, snow, mud, water).
      let targetSink = 0
      if (surfParams.sinkModulus < Infinity && w.loadN > 50) {
        const pressure = w.loadN / TIRE_PATCH_AREA
        const staticSink = Math.pow(pressure / surfParams.sinkModulus, 1 / surfParams.sinkExp)
        const spinExcavation = 1 + 0.65 * clamp(Math.abs(w.slipRatio) - 0.18, 0, 1)
        targetSink = Math.min(surfParams.maxSinkage, staticSink * spinExcavation)
      }
      w.sinkage += (targetSink - w.sinkage) * Math.min(1, 10 * dt)

      let gy = s.y + rough - w.sinkage
      let wheelSurf: DriveSurfaceKind = s.kind
      this.wheelOnRock[i] = 0
      this.wheelRockSlopeX[i] = 0
      this.wheelRockSlopeZ[i] = 0

      // Climbable 3D rock domes: analytical ellipsoid elevation and outward slope gradient.
      for (let ri = 0; ri + 6 < this.rockScratch.length; ri += 7) {
        const rx = this.rockScratch[ri]!
        const baseY = this.rockScratch[ri + 1]!
        const rz = this.rockScratch[ri + 2]!
        const radiusX = this.rockScratch[ri + 3]!
        const radiusY = this.rockScratch[ri + 4]!
        const radiusZ = this.rockScratch[ri + 5]!
        const ryaw = this.rockScratch[ri + 6]!
        const effRx = radiusX + 0.24
        const effRz = radiusZ + 0.24
        const dx = wx - rx
        const dz = wz - rz
        const maxR = effRx > effRz ? effRx : effRz
        if (dx * dx + dz * dz < maxR * maxR) {
          const rcy = Math.cos(-ryaw)
          const rsy = Math.sin(-ryaw)
          const lx = (dx * rcy - dz * rsy) / effRx
          const lz = (dx * rsy + dz * rcy) / effRz
          const r2 = lx * lx + lz * lz
          if (r2 < 1.0) {
            const hDome = Math.sqrt(Math.max(0.01, 1 - r2))
            const rockY = baseY + radiusY * hDome
            if (rockY > gy) {
              gy = rockY
              wheelSurf = 'rock'
              w.sinkage = 0
              this.wheelOnRock[i] = 1
              anyOnRock = true
              const dLocalX = -(radiusY * lx) / (effRx * hDome)
              const dLocalZ = -(radiusY * lz) / (effRz * hDome)
              this.wheelRockSlopeX[i] = clamp(dLocalX * rcy + dLocalZ * rsy, -1.1, 1.1)
              this.wheelRockSlopeZ[i] = clamp(-dLocalX * rsy + dLocalZ * rcy, -1.1, 1.1)
            }
          }
        }
      }

      this.wheelGroundY[i] = gy
      this.wheelWaterY[i] = s.waterY
      this.wheelOnRoad[i] = s.onRoad ? 1 : 0
      w.worldX = wx
      w.worldY = gy
      w.worldZ = wz
      w.surface = wheelSurf
      w.onTrack = s.onTrack

      if (s.onRoad && this.wheelOnRock[i] === 0) onRoadCount++
      if (wheelSurf === 'bridge') bridgeCount++
      if (wheelSurf === 'grass' || wheelSurf === 'gravel' || wheelSurf === 'snow' || wheelSurf === 'mud') {
        offRoadSoftCount++
      }
      if (s.waterY > gy) {
        const colDepth = s.waterY - gy
        const subHere = Math.max(0, s.waterY - cornerY)
        if (subHere > 0.02) {
          if (colDepth > waterColumnDepthMax) waterColumnDepthMax = colDepth
          if (subHere > hullSubmergeMax) hullSubmergeMax = subHere
          hullSubmergeSum += subHere
          if (s.waterY > waterSurfaceMax) waterSurfaceMax = s.waterY
          if (subHere > 0.05) waterSubmergedWheels++
        }
      }

      const staticSag = spec.isFront ? STATIC_SAG_FRONT : STATIC_SAG_REAR
      const delta = gy - cornerY
      const comp = staticSag + delta
      this.wheelComp[i] = comp
      if (comp > 0) {
        w.grounded = true
        w.compression = comp
        groundedCount++
      } else {
        w.grounded = false
        w.compression = 0
      }
    }

    const inWater = hullSubmergeMax > 0.05
    const inDeepWater = inWater && waterColumnDepthMax >= cfg.waterSubmergeDepth
    state.groundedCount = groundedCount
    state.waterDepth = inWater ? Math.max(waterColumnDepthMax, hullSubmergeMax) : 0
    state.waterSurfaceY = inWater ? waterSurfaceMax : -Infinity
    state.offRoad = onRoadCount === 0
    // Representative dominant surface for camera/sound hints (per-wheel physics uses w.surface directly).
    state.surface = this.pickDominantSurface(state, hullSubmergeMax, bridgeCount, onRoadCount)

    // Trigger one-shot water splash burst when plunging past shallow water entry threshold.
    if (this.prevWaterSubmerge <= 0.12 && hullSubmergeMax > 0.12) {
      const entrySpeed = absSpeed + Math.max(0, -state.vy) * 1.4
      if (entrySpeed > 2.0 || (inDeepWater && entrySpeed > 0.6)) {
        state.waterEntryCount++
        state.waterEntryIntensity = clamp(entrySpeed / 14, 0.25, 1.0)
        state.bumpCount++
        state.bumpIntensity = Math.max(state.bumpIntensity, state.waterEntryIntensity * 0.75)
      }
    }
    this.prevWaterSubmerge = hullSubmergeMax
    const frontGroundAvg = (this.wheelGroundY[0]! + this.wheelGroundY[1]!) * 0.5
    const rearGroundAvg = (this.wheelGroundY[2]! + this.wheelGroundY[3]!) * 0.5
    const leftGroundAvg = (this.wheelGroundY[0]! + this.wheelGroundY[2]!) * 0.5
    const rightGroundAvg = (this.wheelGroundY[1]! + this.wheelGroundY[3]!) * 0.5
    const roadPitchNow = Math.atan2(frontGroundAvg - rearGroundAvg, cfg.wheelbase)
    const roadRollNow = Math.atan2(leftGroundAvg - rightGroundAvg, cfg.trackWidth)

    // 2. Four independent corner springs, asymmetric bump/rebound dampers, progressive bump stops, and anti-roll bars.
    // Clamp compression and total corner normal force so stepping onto a steep roadside curb or embankment
    // never injects multi-hundred-kilonewton catapult impulses into the chassis.
    const rawCornerForce = this.rawCornerForce
    let maxCornerImpulse = 0
    for (let i = 0; i < 4; i++) {
      const spec = cfg.wheels[i]!
      const w = state.wheels[i]!
      const staticSag = spec.isFront ? STATIC_SAG_FRONT : STATIC_SAG_REAR
      const staticLoad = spec.isFront ? STATIC_LOAD_FRONT : STATIC_LOAD_REAR
      const maxPhysComp = staticSag + cfg.suspensionMaxUp * 1.45
      const comp = Math.min(this.wheelComp[i]!, maxPhysComp)
      const wasGrounded = this.wheelPrevGrounded[i] === 1

      if (w.grounded) {
        const cornerVy = state.vy + spec.z * cosP * state.pitchRate + spec.x * cosR * state.rollRate
        const vComp = wasGrounded
          ? clamp((comp - this.wheelPrevComp[i]!) / dt, -6, 6)
          : clamp(-cornerVy, -8, 8)

        const kSpring = spec.isFront ? cfg.frontSpringRate : cfg.rearSpringRate
        const cDamp =
          vComp >= 0
            ? spec.isFront
              ? cfg.frontBumpDamping
              : cfg.rearBumpDamping
            : spec.isFront
              ? cfg.frontReboundDamping
              : cfg.rearReboundDamping

        const delta = comp - staticSag
        const bumpStart = cfg.suspensionMaxUp * 0.72
        let fBumpStop = 0
        if (delta > bumpStart) {
          const ex = Math.min(delta - bumpStart, cfg.suspensionMaxUp * 0.73)
          fBumpStop = cfg.bumpStopStiffness * ex * (1 + ex * 4)
        }

        const maxCornerN = staticLoad * 3.2
        // Subtle alpine meadow tussock chatter when rolling over grass off-road.
        const grassChatter =
          w.surface === 'grass' && absSpeed > 0.5 ? Math.sin(w.worldX * 4.5 + w.worldZ * 3.7) * 320 : 0
        rawCornerForce[i] = clamp(kSpring * comp + cDamp * vComp + fBumpStop + grassChatter, 0, maxCornerN)

        // Detect sharp per-wheel bump/rail/curb jolts for audio/camera feedback.
        if (wasGrounded && vComp > 1.35 && absSpeed > 3) {
          const imp = clamp((vComp - 1.2) / 4.2, 0, 1)
          if (imp > maxCornerImpulse) maxCornerImpulse = imp
        }
      } else {
        rawCornerForce[i] = 0
      }

      this.wheelPrevComp[i] = w.grounded ? comp : 0
      this.wheelPrevGrounded[i] = w.grounded ? 1 : 0
    }

    if (maxCornerImpulse > 0.18) {
      state.bumpCount++
      state.bumpIntensity = maxCornerImpulse
    }

    // Front and rear anti-roll (sway) bars couple left and right wheel deflections per axle.
    const compFL = Math.min(state.wheels[0]!.compression, STATIC_SAG_FRONT + cfg.suspensionMaxUp * 1.45)
    const compFR = Math.min(state.wheels[1]!.compression, STATIC_SAG_FRONT + cfg.suspensionMaxUp * 1.45)
    const compRL = Math.min(state.wheels[2]!.compression, STATIC_SAG_REAR + cfg.suspensionMaxUp * 1.45)
    const compRR = Math.min(state.wheels[3]!.compression, STATIC_SAG_REAR + cfg.suspensionMaxUp * 1.45)
    const arbFront = clamp(cfg.frontAntiRoll * (compFL - compFR), -STATIC_LOAD_FRONT * 0.9, STATIC_LOAD_FRONT * 0.9)
    const arbRear = clamp(cfg.rearAntiRoll * (compRL - compRR), -STATIC_LOAD_REAR * 0.9, STATIC_LOAD_REAR * 0.9)

    this.wheelNormalLoad[0] = state.wheels[0]!.grounded ? clamp(rawCornerForce[0]! + arbFront, 0, STATIC_LOAD_FRONT * 3.4) : 0
    this.wheelNormalLoad[1] = state.wheels[1]!.grounded ? clamp(rawCornerForce[1]! - arbFront, 0, STATIC_LOAD_FRONT * 3.4) : 0
    this.wheelNormalLoad[2] = state.wheels[2]!.grounded ? clamp(rawCornerForce[2]! + arbRear, 0, STATIC_LOAD_REAR * 3.4) : 0
    this.wheelNormalLoad[3] = state.wheels[3]!.grounded ? clamp(rawCornerForce[3]! - arbRear, 0, STATIC_LOAD_REAR * 3.4) : 0

    for (let i = 0; i < 4; i++) {
      state.wheels[i]!.loadN = this.wheelNormalLoad[i]!
    }

    // Detect heavy touchdown from airborne jump.
    const registerLanding = (impactVy: number, airSec: number) => {
      if (impactVy > 1.35 || airSec > 0.12) {
        const intensity = clamp(Math.max((impactVy - 0.9) / 7.5, airSec * 0.72), 0.18, 1.0)
        state.hardLanding = Math.max(state.hardLanding, intensity)
        state.landingCount++
        state.landingIntensity = intensity
        if (intensity > 0.4) {
          const scrub = 1 - (intensity - 0.4) * 0.14
          vFwd *= scrub
          vLat *= scrub
        }
      }
    }

    if (groundedCount > 0) {
      if (prevGroundedCount === 0) {
        registerLanding(-state.vy, state.airTime)
      }
      state.airTime = 0
    } else {
      state.airTime += dt
    }

    // 3. Direct speed-sensitive Ackermann steering (zero artificial counter-steer assist).
    const speedBlend = clamp(absSpeed / cfg.steerSpeedRef, 0, 1)
    const maxSteer = cfg.maxSteerLowSpeed + (cfg.maxSteerHighSpeed - cfg.maxSteerLowSpeed) * Math.pow(speedBlend, 0.75)
    const targetSteer = steerIn * maxSteer
    const steerRate = Math.abs(targetSteer) > Math.abs(state.steerAngle) ? cfg.steerRiseRate : cfg.steerReturnRate
    state.steerAngle += (targetSteer - state.steerAngle) * Math.min(1, steerRate * dt)

    // Ackermann inner/outer front wheel geometry.
    let steerFL = 0
    let steerFR = 0
    if (Math.abs(state.steerAngle) > 1e-4) {
      const sign = Math.sign(state.steerAngle)
      const rTurn = cfg.wheelbase / Math.tan(Math.abs(state.steerAngle))
      const halfT = cfg.trackWidth * 0.5
      const inner = Math.atan(cfg.wheelbase / Math.max(0.9, rTurn - halfT)) * sign
      const outer = Math.atan(cfg.wheelbase / (rTurn + halfT)) * sign
      if (sign > 0) {
        steerFL = inner
        steerFR = outer
      } else {
        steerFL = outer
        steerFR = inner
      }
    }
    state.wheels[0]!.steer = steerFL
    state.wheels[1]!.steer = steerFR
    state.wheels[2]!.steer = 0
    state.wheels[3]!.steer = 0

    // 4. Powertrain, automatic 6-speed gearbox, Torsen LSD torque split, and brake distribution.
    const stumbleScale = state.stumbleTimer > 0 ? 0.35 : 1.0
    const engineAlive = clamp(1 - state.floodLevel * 1.35, 0, 1)
    const weatherMult = weatherGripMultiplier(env.weather, env.season)
    let braking = false
    let reversing = false

    // Decide forward vs reverse intent: require a brief 0.25 s pause at standstill before
    // engaging reverse so hard braking brings the car to a clean stop instead of snapping backwards.
    if (state.gear === -1) {
      if ((throttle > 0.05 && vFwd > -0.8) || (brake < 0.02 && absSpeed < 0.35)) {
        state.gear = 1
        state.reverseHoldTimer = 0
      }
    } else if (brake > 0.1 && vFwd < 0.2 && throttle < 0.05) {
      state.reverseHoldTimer += dt
      if (state.reverseHoldTimer >= 0.25) {
        state.gear = -1
      }
    } else {
      state.reverseHoldTimer = 0
    }

    // Compute engine RPM from rear driven axle speed, capped close to ground speed when
    // grounded so wheelspin on wet/loose surfaces cannot thrash the automatic gearbox.
    const drivenOmegaAvg = (state.wheels[2]!.omega + state.wheels[3]!.omega) * 0.5
    const groundOmega = Math.max(0, vFwd / cfg.wheelRadius)
    const effectiveFwdOmega =
      groundedCount > 0 ? Math.min(Math.max(0, drivenOmegaAvg), groundOmega * 1.15 + 3.5) : Math.max(0, drivenOmegaAvg)
    let totalDriveTorque = 0
    let totalEngineBrakeTorque = 0
    let serviceBrakePedal = 0

    if (state.gear === -1) {
      reversing = true
      const wheelRpm = (Math.abs(drivenOmegaAvg) / (2 * Math.PI)) * 60
      const targetRpm = clamp(wheelRpm * cfg.reverseRatio * cfg.finalDrive, cfg.idleRpm, cfg.redlineRpm * 0.85)
      state.rpm += (targetRpm + brake * 350 - state.rpm) * Math.min(1, 12 * dt)
      state.rpmNorm = clamp((state.rpm - cfg.idleRpm) / (cfg.redlineRpm - cfg.idleRpm), 0, 1)

      if (brake > 0.05 && -vFwd < cfg.maxReverseSpeed) {
        totalDriveTorque = -brake * cfg.reverseWheelTorque * stumbleScale * engineAlive
      } else if (throttle > 0.05) {
        braking = true
        serviceBrakePedal = throttle
      }
    } else {
      const ratio = cfg.gearRatios[state.gear - 1]!
      const wheelRpm = (effectiveFwdOmega / (2 * Math.PI)) * 60
      const targetRpm = clamp(wheelRpm * ratio * cfg.finalDrive, cfg.idleRpm, cfg.redlineRpm)
      state.rpm += (targetRpm + throttle * 380 * engineAlive - state.rpm) * Math.min(1, 14 * dt)
      state.rpm = clamp(state.rpm, cfg.idleRpm, cfg.redlineRpm)
      state.rpmNorm = clamp((state.rpm - cfg.idleRpm) / (cfg.redlineRpm - cfg.idleRpm), 0, 1) * engineAlive

      if (state.shiftTimer <= 0) {
        const minUpshiftV = UPSHIFT_MIN_SPEED[state.gear - 1] ?? Infinity
        if (
          state.rpm >= cfg.shiftUpRpm &&
          state.gear < cfg.gearRatios.length &&
          throttle > 0.15 &&
          vFwd >= minUpshiftV
        ) {
          state.gear++
          state.shiftTimer = cfg.shiftDuration
        } else if (state.rpm <= cfg.shiftDownRpm && state.gear > 1) {
          state.gear--
          state.shiftTimer = cfg.shiftDuration * 0.7
        }
      }

      if (throttle > 0.02 && vFwd < cfg.maxForwardSpeed && state.shiftTimer <= 0 && engineAlive > 0.01) {
        const gearMult = cfg.gearRatios[state.gear - 1]! * cfg.finalDrive * cfg.drivetrainEfficiency
        let driveTorque = throttle * cfg.peakEngineTorque * torqueCurve(state.rpmNorm) * gearMult * stumbleScale * engineAlive

        // Factory GR86 traction control (TRC): trims excessive forward wheelspin torque
        // smoothly near peak tire slip so binary keyboard full-throttle launches stay
        // planted on both pavement and alpine meadows; bypassed when pulling the handbrake.
        if (!handbrake && groundedCount >= 2) {
          const wRLs = state.wheels[2]!
          const wRRs = state.wheels[3]!
          const pRL = SURFACE_TIRE_PARAMS[wRLs.surface]
          const pRR = SURFACE_TIRE_PARAMS[wRRs.surface]
          const rearPeak = Math.min(pRL.kappaPeak, pRR.kappaPeak)
          const rearPaved = pRL.paved && pRR.paved
          if (rearPaved) {
            const rearFwdSlip = Math.max(wRLs.slipRatio, wRRs.slipRatio)
            const tcsStart = rearPeak * 0.65
            const tcsSpan = rearPeak * 0.75
            if (rearFwdSlip > tcsStart) {
              const cutFrac = clamp((rearFwdSlip - tcsStart) / tcsSpan, 0, 1)
              driveTorque *= 1 - cutFrac * 0.66
            }
          } else {
            // Off-road traction-limited cap (inspired by shipwreck-bay-6x6): hold rear torque near
            // the actual soil friction limit so tires deliver peak forward thrust without blowing
            // through the friction ellipse and losing rear lateral grip on alpine meadows.
            const muRL = pRL.D * (0.72 + 0.28 * weatherMult)
            const muRR = pRR.D * (0.72 + 0.28 * weatherMult)
            const availRearForce =
              Math.min(this.wheelNormalLoad[2]!, NOMINAL_WHEEL_LOAD * 2.2) * muRL +
              Math.min(this.wheelNormalLoad[3]!, NOMINAL_WHEEL_LOAD * 2.2) * muRR
            const steerReserve = clamp(1 - Math.abs(state.steerAngle) * 1.4 - Math.abs(vLat) * 0.12, 0.42, 1.0)
            const tractionTorqueCap = availRearForce * cfg.wheelRadius * 1.02 * steerReserve
            if (driveTorque > tractionTorqueCap) {
              driveTorque = tractionTorqueCap
            }
          }
        }
        totalDriveTorque = driveTorque
      } else if (throttle <= 0.02) {
        totalEngineBrakeTorque = cfg.engineBrakeTorque * ratio * 0.45
      }

      if (brake > 0.02) {
        braking = true
        serviceBrakePedal = brake
      }
    }

    // Torsen limited-slip differential splits drive torque between RL (2) and RR (3)
    // biasing torque toward the slower (better-gripping) rear wheel.
    const wRL = state.wheels[2]!
    const wRR = state.wheels[3]!
    const omegaDiff = wRL.omega - wRR.omega
    const lsdBias = clamp(omegaDiff * 0.12, -1, 1) * cfg.lsdLockFactor
    const shareRL = 0.5 - lsdBias * 0.5
    const shareRR = 0.5 + lsdBias * 0.5

    this.wheelDriveTorque[0] = 0
    this.wheelDriveTorque[1] = 0
    this.wheelDriveTorque[2] = totalDriveTorque * shareRL
    this.wheelDriveTorque[3] = totalDriveTorque * shareRR

    const frontBrakePerWheel = serviceBrakePedal * cfg.maxBrakeTorque * cfg.frontBrakeBias * 0.5
    const rearBrakePerWheel = serviceBrakePedal * cfg.maxBrakeTorque * (1 - cfg.frontBrakeBias) * 0.5
    const hbTorque = handbrake ? cfg.handbrakeWheelTorque : 0
    this.wheelBrakeTorque[0] = frontBrakePerWheel
    this.wheelBrakeTorque[1] = frontBrakePerWheel
    this.wheelBrakeTorque[2] = rearBrakePerWheel + hbTorque
    this.wheelBrakeTorque[3] = rearBrakePerWheel + hbTorque

    // 5. Automatic hill-hold at standstill so parked car on steep alpine grades stays 100% static.
    const avgGroundYNow =
      (this.wheelGroundY[0]! + this.wheelGroundY[1]! + this.wheelGroundY[2]! + this.wheelGroundY[3]!) * 0.25
    const activelyReversing = state.gear === -1 && brake > 0.05
    const atRest =
      groundedCount >= 2 &&
      !inWater &&
      throttle < 0.02 &&
      !activelyReversing &&
      Math.abs(state.vy) < 0.35 &&
      Math.abs(state.y - avgGroundYNow) < 0.035 &&
      (absSpeed < 0.38 || ((braking || handbrake) && absSpeed < 0.72))

    let sumFxBody = 0 // +X left
    let sumFzBody = 0 // +Z forward
    let sumYawTorque = 0
    let sumTirePitchTorque = 0
    let sumTireRollTorque = 0

    let weightedSlip = 0
    let weightedGrip = 0
    let totalLoadForTelemetry = 0

    if (atRest) {
      vFwd = 0
      vLat = 0
      state.yawRate = 0
      state.lonAccel = 0
      state.driftSlip = 0
      state.gripNorm = 1
      for (let i = 0; i < 4; i++) {
        const w = state.wheels[i]!
        w.omega = 0
        w.slipRatio = 0
        w.slipAngle = 0
        w.slip = 0
        w.grip = 1
        this.wheelForceLongBody[i] = 0
        this.wheelForceLatBody[i] = 0
      }
      // Settle chassis cleanly onto static slope equilibrium with zero creep or rocking.
      const avgGroundY = (this.wheelGroundY[0]! + this.wheelGroundY[1]! + this.wheelGroundY[2]! + this.wheelGroundY[3]!) * 0.25
      state.vy *= Math.max(0, 1 - 14 * dt)
      state.y += (avgGroundY - state.y) * Math.min(1, 14 * dt)
      if (Math.abs(avgGroundY - state.y) < 0.008) {
        state.y = avgGroundY
        state.vy = 0
      }
      const targetP = clamp(roadPitchNow, -0.75, 0.75)
      const targetR = clamp(roadRollNow, -0.75, 0.75)
      state.pitchRate *= Math.max(0, 1 - 16 * dt)
      state.rollRate *= Math.max(0, 1 - 16 * dt)
      state.pitch += (targetP - state.pitch) * Math.min(1, 16 * dt)
      state.roll += (targetR - state.roll) * Math.min(1, 16 * dt)
      if (Math.abs(targetP - state.pitch) < 0.0005) {
        state.pitch = targetP
        state.pitchRate = 0
      }
      if (Math.abs(targetR - state.roll) < 0.0005) {
        state.roll = targetR
        state.rollRate = 0
      }
      state.roadPitch = state.pitch
      state.roadRoll = state.roll
      state.bodyPitch = 0
      state.bodyRoll = 0
      state.bodyPitchRate = 0
      state.bodyRollRate = 0
      state.bodyHeave = 0
      state.bodyHeaveRate = 0
    } else {
      // 6. Per-wheel tire forces via unconditionally stable implicit wheel spin + Pacejka / Janosi-Hanamoto friction ellipse.
      const sinRoadP = Math.sin(clamp(roadPitchNow, -0.68, 0.68))
      const sinRoadR = Math.sin(clamp(roadRollNow, -0.68, 0.68))
      let latDampSum = 0
      let yawDampSum = 0

      for (let i = 0; i < 4; i++) {
        const spec = cfg.wheels[i]!
        const w = state.wheels[i]!
        const fz = this.wheelNormalLoad[i]!
        const params = SURFACE_TIRE_PARAMS[w.surface]

        // Contact-patch velocity in body frame: v_body + omega_yaw x r.
        const vBx = vLat + state.yawRate * spec.z
        const vBz = vFwd - state.yawRate * spec.x
        const sinD = Math.sin(w.steer)
        const cosD = Math.cos(w.steer)
        // Rotate into wheel heading frame.
        const vLongW = vBz * cosD + vBx * sinD
        const vLatW = -vBz * sinD + vBx * cosD
        const wheelSpeed = Math.hypot(vLongW, vLatW)

        if (!w.grounded || fz <= 1) {
          // Airborne wheel spins freely under drivetrain/brake torque and aerodynamic drag.
          const tDrive = this.wheelDriveTorque[i]!
          const tBrake = this.wheelBrakeTorque[i]!
          let omegaNext = w.omega + (tDrive / cfg.wheelInertia) * dt
          if (tBrake > 0 && Math.abs(omegaNext) > 0) {
            const brakeDecel = (tBrake / cfg.wheelInertia) * dt
            omegaNext = Math.abs(omegaNext) <= brakeDecel ? 0 : omegaNext - Math.sign(omegaNext) * brakeDecel
          }
          omegaNext *= Math.max(0, 1 - 0.8 * dt)
          w.omega = clamp(omegaNext, -240, 240)
          w.spin += w.omega * dt
          w.slipRatio = 0
          w.slipAngle = 0
          w.slip = 0
          w.grip = 0
          this.wheelForceLongBody[i] = 0
          this.wheelForceLatBody[i] = 0
          continue
        }

        // Sub-linear tire load sensitivity with physically bounded contact normal load.
        const fzTire = Math.min(fz, NOMINAL_WHEEL_LOAD * 2.5)
        const fzEff = fzTire * Math.pow(Math.max(100, fzTire) / NOMINAL_WHEEL_LOAD, cfg.loadSensitivityExp - 1)
        const surfWeatherMult = params.paved ? weatherMult : 0.72 + 0.28 * weatherMult
        const muPeak = params.D * surfWeatherMult

        // Steep loose off-road faces lose shear cohesion under a 2WD sports coupe.
        const steepPenalty =
          !params.paved && Math.abs(sinRoadP) > 0.14
            ? clamp(1 - (Math.abs(sinRoadP) - 0.14) * 2.2, 0.22, 1.0)
            : 1.0
        const maxGripForce = fzEff * muPeak * steepPenalty

        // Low-speed relaxation denominators prevent singular slip ratios at standstill.
        const vRefLong = Math.max(Math.abs(vLongW), 1.8)
        const vRefLat = Math.max(Math.abs(vLongW), 2.6)
        const omegaFree = vLongW / cfg.wheelRadius
        const alpha = -Math.atan2(vLatW, vRefLat)
        const sy = alpha / params.alphaPeak
        const tanAlpha = Math.tan(clamp(alpha, -1.2, 1.2))
        const bNorm = clamp(params.B * 0.165, 1.05, 1.75)

        // Analytical zero-slip longitudinal torque slope (N*m*s/rad) for backward Euler stability.
        const c0 =
          maxGripForce *
          ((bNorm * params.C) / params.kappaPeak) *
          ((cfg.wheelRadius * cfg.wheelRadius) / vRefLong) /
          (1 + sy * sy * 0.65)

        const tDrive = this.wheelDriveTorque[i]!
        const tEngBrake =
          spec.driven && totalEngineBrakeTorque > 0 && Math.abs(w.omega) > 0.1
            ? Math.sign(w.omega) * totalEngineBrakeTorque * 0.5 * clamp(Math.abs(w.omega) / 4, 0, 1)
            : 0
        const tBrakeRaw = this.wheelBrakeTorque[i]!
        const isRearHandbrake = handbrake && !spec.isFront
        let tBrake = tBrakeRaw
        const prevKappa = clamp((w.omega * cfg.wheelRadius - vLongW) / vRefLong, -2.0, 2.0)
        // 4-channel ABS modulates service brake torque near peak braking slip; handbrake bypasses ABS.
        if (tBrake > 0 && !isRearHandbrake && Math.abs(vLongW) > 3.0) {
          const brakeSlip = -prevKappa * Math.sign(vLongW)
          if (brakeSlip > params.kappaPeak * 1.05) {
            const absScale = clamp(1 - (brakeSlip - params.kappaPeak * 1.05) / (params.kappaPeak * 0.9), 0.12, 1.0)
            tBrake *= absScale
          }
        }

        // 2-iteration secant backward Euler solve for wheel spin omega:
        // unconditionally stable at all speeds (0..250 km/h) and all surfaces, eliminating explicit Euler oscillation.
        const tExt = tDrive - tEngBrake
        let omegaNext = w.omega
        let wheelLocked = false
        for (let iter = 0; iter < 2; iter++) {
          const kIter = clamp((omegaNext * cfg.wheelRadius - vLongW) / vRefLong, -2.0, 2.0)
          const sxIter = kIter / params.kappaPeak
          const sCombIter = Math.hypot(sxIter, sy)
          let cSec = c0
          const dOm = omegaNext - omegaFree
          if (Math.abs(dOm) > 1e-3 && sCombIter > 1e-5) {
            let muIter = pacejkaNormalized(sCombIter, params.B, params.C, params.E)
            if (params.shearK > 0) {
              const shearDisp = Math.hypot(kIter, tanAlpha) * cfg.tirePatchLength
              const jhFactor = 1 - Math.exp(-shearDisp / params.shearK)
              muIter = muIter * 0.65 + jhFactor * 0.35
            }
            const fLongIter = maxGripForce * muIter * (sxIter / sCombIter)
            const tTireIter = fLongIter * cfg.wheelRadius
            const sec = tTireIter / dOm
            cSec = sec > 0 ? sec : c0 * 0.15
          }

          let cand = (cfg.wheelInertia * w.omega + dt * (tExt + cSec * omegaFree)) / (cfg.wheelInertia + dt * cSec)
          wheelLocked = false
          if (tBrake > 0) {
            const brakeDelta = (tBrake * dt) / (cfg.wheelInertia + dt * cSec)
            if (Math.abs(cand) <= brakeDelta) {
              cand = 0
              wheelLocked = true
            } else {
              cand -= Math.sign(cand) * brakeDelta
            }
          }
          omegaNext = clamp(cand, -240, 240)
        }

        // Evaluate final combined-slip Pacejka / Janosi-Hanamoto forces at the converged implicit omega.
        const kappa = clamp((omegaNext * cfg.wheelRadius - vLongW) / vRefLong, -2.0, 2.0)
        const sx = kappa / params.kappaPeak
        const sComb = Math.hypot(sx, sy)

        let muFactor = pacejkaNormalized(sComb, params.B, params.C, params.E)
        if (params.shearK > 0 && sComb > 1e-5) {
          const shearDisp = Math.hypot(kappa, tanAlpha) * cfg.tirePatchLength
          const jhFactor = 1 - Math.exp(-shearDisp / params.shearK)
          muFactor = muFactor * 0.65 + jhFactor * 0.35
        }

        const totalTireForce = maxGripForce * muFactor
        let fLongW = 0
        let fLatW = 0
        if (sComb > 1e-5) {
          fLongW = totalTireForce * (sx / sComb)
          fLatW = totalTireForce * (sy / sComb)
        }

        // Static brake lockup directly resists motion up to available brake/friction limit.
        if (wheelLocked && Math.abs(vLongW) > 0.04) {
          const lockForce = Math.min(maxGripForce, tBrake / cfg.wheelRadius)
          const lockRatio = clamp(Math.abs(vLongW) / 0.55, 0, 1)
          const targetBrakeF = -Math.sign(vLongW) * lockForce * lockRatio
          fLongW = fLongW * 0.25 + targetBrakeF * 0.75
        }

        // Smooth low-speed lateral force fade to zero at standstill so parked tires never drift.
        const lowSpeedLatFade = clamp(wheelSpeed / 0.55, 0, 1)
        fLatW *= lowSpeedLatFade

        // Clamp combined (fLongW, fLatW) strictly inside the friction ellipse envelope.
        const forceMag = Math.hypot(fLongW, fLatW)
        const maxAllowed = maxGripForce * 1.02
        if (forceMag > maxAllowed && forceMag > 1e-5) {
          const scale = maxAllowed / forceMag
          fLongW *= scale
          fLatW *= scale
        }

        // Rolling resistance + Bekker-Wong compaction drag + grass brush drag opposing wheel travel.
        const rollCoeff = cfg.rollingResistance * params.rollingMult + params.compactionDrag * w.sinkage
        const offRoadSlopeDrag = !params.paved ? 1 + Math.abs(sinRoadP) * 3.8 : 1
        const grassBrushN = w.surface === 'grass' ? 45 + Math.abs(vLongW) * 18 : 0
        const fRollDrag =
          Math.abs(vLongW) > 0.02
            ? -Math.sign(vLongW) *
              (fzTire * rollCoeff * offRoadSlopeDrag + grassBrushN) *
              clamp(Math.abs(vLongW) / 0.4, 0, 1)
            : 0

        w.omega = omegaNext
        w.spin += w.omega * dt
        w.slipRatio = kappa
        w.slipAngle = alpha
        w.slip = clamp(sComb, 0, 2.0)
        // Remaining grip margin: planted (82-100%) inside elastic ellipse, amber approaching peak, red when sliding.
        w.grip =
          sComb <= 0.75
            ? 1 - (sComb / 0.75) * 0.18
            : clamp(0.82 - (sComb - 0.75) * 0.92, 0, 0.82)

        // Accumulate cornering stiffness for low-speed implicit lateral/yaw stability damping.
        const cornerStiff = maxGripForce * ((bNorm * params.C) / params.alphaPeak) * lowSpeedLatFade
        latDampSum += cornerStiff / vRefLat
        yawDampSum += (cornerStiff * (spec.z * spec.z + spec.x * spec.x)) / vRefLat

        // Include rolling + compaction drag in longitudinal contact force on chassis.
        const fLongTotalW = fLongW + fRollDrag

        // Rotate wheel contact forces back into car body frame (+X left, +Z forward).
        const fXBody = fLongTotalW * sinD + fLatW * cosD
        const fZBody = fLongTotalW * cosD - fLatW * sinD
        this.wheelForceLatBody[i] = fXBody
        this.wheelForceLongBody[i] = fZBody

        sumFxBody += fXBody
        sumFzBody += fZBody
        // Analytical gravity grade pull along climbable rock dome slopes.
        if (this.wheelOnRock[i] === 1) {
          const rockGradeF = cfg.mass * cfg.gravity * 0.25 * 0.55
          const rgx = -this.wheelRockSlopeX[i]! * rockGradeF
          const rgz = -this.wheelRockSlopeZ[i]! * rockGradeF
          sumFxBody += rgx * leftX + rgz * leftZ
          sumFzBody += rgx * fwdX + rgz * fwdZ
        }
        // Yaw torque around +Y: r x F = (z * Fx - x * Fz).
        // Asymmetric surface grip or soft-shoulder drag on left vs right wheels pulls the car directly!
        sumYawTorque += spec.z * fXBody - spec.x * fZBody
        // Tire contact patch sits below CoM by comHeight -> creates physical squat/dive and body roll!
        sumTirePitchTorque += fZBody * cfg.comHeight
        sumTireRollTorque += fXBody * cfg.comHeight

        weightedSlip += Math.min(1, Math.max(0, (sComb - 0.72) / 0.75)) * fzTire
        weightedGrip += w.grip * fzTire
        totalLoadForTelemetry += fzTire
      }

      // 7. Aerodynamics, ground-contact slope gravity, water buoyancy & hydrodynamic drag.
      const downforce = cfg.downforceCoeff * absSpeed * absSpeed
      const aeroDragLong = -vFwd * Math.abs(vFwd) * cfg.aeroDrag
      const aeroDragLat = -vLat * Math.abs(vLat) * cfg.aeroDrag * 1.4
      // Gravity acts horizontally along the road grade only through ground contact (zero when airborne).
      const groundedShare = groundedCount * 0.25
      const slopeForceLong = -cfg.mass * cfg.gravity * sinRoadP * groundedShare
      const slopeForceLat = -cfg.mass * cfg.gravity * sinRoadR * groundedShare

      // Progressive off-road stability & yaw-rate damping (grass, gravel, snow, mud) when not
      // pulling the handbrake so meadow driving feels planted and responsive instead of icy.
      let offRoadYawStabilizer = 0
      let offRoadLatDamp = 0
      if (offRoadSoftCount >= 3 && groundedCount >= 2 && !handbrake && !inWater && absSpeed > 0.6) {
        const speedBlendOff = clamp(absSpeed / 2.8, 0, 1)
        const targetYawOff = clamp((vFwd / cfg.wheelbase) * Math.tan(state.steerAngle) * 0.82, -1.25, 1.25)
        offRoadYawStabilizer = (targetYawOff - state.yawRate) * 6400 * speedBlendOff
        offRoadLatDamp = -vLat * 2600 * speedBlendOff
      }

      const totalLongForce = sumFzBody + aeroDragLong + slopeForceLong
      const totalLatForce = sumFxBody + aeroDragLat + slopeForceLat + offRoadLatDamp

      const lonAccel = totalLongForce / cfg.mass
      const latAccel = totalLatForce / cfg.mass
      state.lonAccel = lonAccel

      // Integrate horizontal local velocities with low-speed implicit damping guard so lateral tire stiffness never rings.
      vFwd += (lonAccel + state.yawRate * vLat) * dt
      const latNext = vLat + (latAccel - state.yawRate * vFwd) * dt
      if (absSpeed < 5.0 && Math.abs(steerIn) < 0.05 && latDampSum > 0 && vLat * latNext < 0) {
        vLat = vLat / (1 + (latDampSum / cfg.mass) * dt)
      } else {
        vLat = latNext
      }

      // Progressive deep-water flooding (engine bay takes on water over ~3.5 s, draining if you escape to shallows).
      const avgSubmerge = hullSubmergeSum * 0.25
      if (inDeepWater) {
        const floodRate = 0.27 + Math.min(0.08, Math.max(0, waterColumnDepthMax - cfg.waterSubmergeDepth) * 0.025)
        state.floodLevel = Math.min(1, state.floodLevel + floodRate * dt)
        if (state.floodLevel >= 0.98) state.submergedTimer += dt
      } else if (state.floodLevel > 0) {
        state.floodLevel = Math.max(0, state.floodLevel - 0.35 * dt)
        state.submergedTimer = 0
      } else {
        state.submergedTimer = 0
      }

      // Unconditionally stable quadratic + linear hydrodynamic drag when fording rivers or floating in lakes.
      if (inWater) {
        const subFrac = clamp(avgSubmerge / 0.85, 0, 1)
        const speedH = Math.hypot(vFwd, vLat)
        const linearRate = inDeepWater ? 0.45 + subFrac * 1.15 : 0.14 + subFrac * 0.28
        const quadRate = (inDeepWater ? 0.24 : 0.14) * subFrac + waterSubmergedWheels * 0.015
        const denom = 1 + (linearRate + quadRate * speedH) * dt
        vFwd /= denom
        vLat /= denom
      }

      // Water-rudder yaw response when floating in deep water while the engine still has power.
      const waterYawTorque =
        inDeepWater && groundedCount <= 1
          ? state.steerAngle * 950 * engineAlive * clamp(absSpeed / 2.5, 0, 1) - state.yawRate * 1200
          : 0

      // Integrate yaw rate from per-wheel tire moments + off-road stability + subtle aero yaw damping.
      const yawAccel =
        (sumYawTorque + offRoadYawStabilizer + waterYawTorque - state.yawRate * cfg.yawAeroDamping * absSpeed * 4.5) /
        cfg.yawInertia
      const yawNext = clamp(state.yawRate + yawAccel * dt, -3.0, 3.0)
      if (absSpeed < 5.0 && Math.abs(steerIn) < 0.05 && yawDampSum > 0 && state.yawRate * yawNext < 0) {
        state.yawRate = state.yawRate / (1 + (yawDampSum / cfg.yawInertia) * dt)
      } else {
        state.yawRate = yawNext
      }
      if (groundedCount === 0 && !inWater) {
        state.yawRate *= Math.max(0, 1 - 0.85 * dt)
      }

      // 8. Integrate vertical chassis heave, pitch, and roll directly from the 4 corner springs & tire moments.
      let sumVertForce = -cfg.mass * cfg.gravity - downforce
      let sumSpringPitchTorque = 0
      let sumSpringRollTorque = 0

      for (let i = 0; i < 4; i++) {
        const spec = cfg.wheels[i]!
        const fz = this.wheelNormalLoad[i]!
        sumVertForce += fz
        // Positive fz at front (+z) pushes nose UP (+pitch).
        sumSpringPitchTorque += fz * spec.z
        // Positive fz at left (+x) pushes left UP (+roll, leaning right).
        sumSpringRollTorque += fz * spec.x
      }

      // Archimedes hull buoyancy, gentle wave bobbing, and progressive loss of buoyancy as the car floods.
      let floating = false
      let waveRollTorque = 0
      if (inWater) {
        this.waterWaveTime += dt
        const buoyancyScale = Math.max(0.16, 1 - state.floodLevel * 0.84)
        // Shallow streams (< 0.45 m) only displace tires/sills so wheels keep riverbed traction;
        // deeper water (> 0.45 m) engages full hull/cabin displacement so the car floats cleanly.
        const shallowLift = Math.min(avgSubmerge, 0.45) * 0.45
        const hullLift = Math.max(0, avgSubmerge - 0.42) * 2.45
        const buoyForce = clamp(shallowLift + hullLift, 0, 1.45) * cfg.mass * cfg.gravity * buoyancyScale
        const waveBob = inDeepWater ? Math.sin(this.waterWaveTime * 2.4) * cfg.mass * 0.85 * buoyancyScale : 0
        waveRollTorque = inDeepWater ? Math.cos(this.waterWaveTime * 1.9) * 140 * buoyancyScale : 0
        const vertWaterDrag = state.vy * cfg.mass * (2.2 + clamp(avgSubmerge, 0, 1) * 1.8)
        sumVertForce += buoyForce + waveBob - vertWaterDrag
        floating = inDeepWater && groundedCount <= 1 && avgSubmerge > 0.18 && state.floodLevel < 0.78
      }
      state.floating = floating

      state.vy = clamp(state.vy + (sumVertForce / cfg.mass) * dt, -30, anyOnRock ? 1.65 : 8.5)
      state.y += state.vy * dt

      // Prevent undercarriage from penetrating road/ground or straddled climbable rock domes.
      const avgGroundY = (this.wheelGroundY[0]! + this.wheelGroundY[1]! + this.wheelGroundY[2]! + this.wheelGroundY[3]!) * 0.25
      let minChassisY = avgGroundY - cfg.suspensionMaxUp * 1.05
      if (this.rockScratch.length >= 7) {
        for (let ri = 0; ri + 6 < this.rockScratch.length; ri += 7) {
          const rx = this.rockScratch[ri]!
          const baseY = this.rockScratch[ri + 1]!
          const rz = this.rockScratch[ri + 2]!
          const radiusX = this.rockScratch[ri + 3]!
          const radiusY = this.rockScratch[ri + 4]!
          const radiusZ = this.rockScratch[ri + 5]!
          const ryaw = this.rockScratch[ri + 6]!
          const effRx = radiusX + 0.22
          const effRz = radiusZ + 0.22
          const maxR = effRx > effRz ? effRx : effRz
          const dx = state.x - rx
          const dz = state.z - rz
          if (dx * dx + dz * dz < maxR * maxR) {
            const rcy = Math.cos(-ryaw)
            const rsy = Math.sin(-ryaw)
            const lx = (dx * rcy - dz * rsy) / effRx
            const lz = (dx * rsy + dz * rcy) / effRz
            const r2 = lx * lx + lz * lz
            if (r2 < 1.0) {
              const rockBellyY = baseY + radiusY * Math.sqrt(1 - r2) - 0.14
              if (rockBellyY > minChassisY) minChassisY = rockBellyY
            }
          }
        }
      }
      if (state.y < minChassisY) {
        if (prevGroundedCount === 0 && !inWater && -state.vy > 1.35) {
          registerLanding(-state.vy, state.airTime)
          state.airTime = 0
        }
        state.y = minChassisY
        const slopeVy = clamp(vFwd * sinRoadP, -4, anyOnRock ? 1.55 : 3.0)
        if (state.vy < slopeVy) state.vy = slopeVy
      }

      if (groundedCount > 0) {
        const floodNosePitchTorque = inDeepWater ? -state.floodLevel * 1200 : 0
        const pitchAcc =
          (sumSpringPitchTorque + sumTirePitchTorque + floodNosePitchTorque - state.pitchRate * 340) / cfg.pitchInertia
        const rollAcc = (sumSpringRollTorque + sumTireRollTorque + waveRollTorque - state.rollRate * 180) / cfg.rollInertia
        state.pitchRate = clamp(state.pitchRate + pitchAcc * dt, -2.5, 2.5)
        state.rollRate = clamp(state.rollRate + rollAcc * dt, -3.0, 3.0)
        state.pitch = clamp(state.pitch + state.pitchRate * dt, -0.68, 0.68)
        state.roll = clamp(state.roll + state.rollRate * dt, -0.68, 0.68)
      } else if (inWater) {
        // Buoyant metacentric stability with realistic nose-down sinking pitch as the front engine bay floods.
        const targetWaterPitch = -state.floodLevel * 0.34
        const pitchAcc = ((targetWaterPitch - state.pitch) * 3200 - state.pitchRate * 1400) / cfg.pitchInertia
        const rollAcc = (-state.roll * 1600 - state.rollRate * 650 + waveRollTorque) / cfg.rollInertia
        state.pitchRate = clamp(state.pitchRate + pitchAcc * dt, -2.0, 2.0)
        state.rollRate = clamp(state.rollRate + rollAcc * dt, -2.2, 2.2)
        state.pitch = clamp(state.pitch + state.pitchRate * dt, -0.65, 0.65)
        state.roll = clamp(state.roll + state.rollRate * dt, -0.65, 0.65)
      } else {
        // Gentle aerodynamic self-leveling in mid-air prevents tumbling upside down over crests or bumps.
        state.pitchRate += (-state.pitch * 3.5 - state.pitchRate * 2.8) * dt
        state.rollRate += (-state.roll * 4.0 - state.rollRate * 3.0) * dt
        state.pitchRate = clamp(state.pitchRate, -2.2, 2.2)
        state.rollRate = clamp(state.rollRate, -2.5, 2.5)
        state.pitch = clamp(state.pitch + state.pitchRate * dt, -0.65, 0.65)
        state.roll = clamp(state.roll + state.rollRate * dt, -0.65, 0.65)
      }

      // Track smooth road slope and derive body-relative suspension offsets for camera/readouts.
      const slopeLerp = 1 - Math.exp(-8 * dt)
      state.roadPitch += (clamp(roadPitchNow, -0.68, 0.68) - state.roadPitch) * slopeLerp
      state.roadRoll += (clamp(roadRollNow, -0.68, 0.68) - state.roadRoll) * slopeLerp
      state.bodyPitch = state.pitch - state.roadPitch
      state.bodyRoll = state.roll - state.roadRoll
      state.bodyPitchRate = state.pitchRate
      state.bodyRollRate = state.rollRate
      state.bodyHeave = clamp(state.y - avgGroundY, -0.14, 0.14)
      state.bodyHeaveRate = state.vy

      // Telemetry aggregates from loaded tires.
      const targetDriftSlip = totalLoadForTelemetry > 10 ? clamp(weightedSlip / totalLoadForTelemetry, 0, 1) : 0
      const targetGripNorm = totalLoadForTelemetry > 10 ? clamp(weightedGrip / totalLoadForTelemetry, 0, 1) : 0
      state.driftSlip += (targetDriftSlip - state.driftSlip) * Math.min(1, 14 * dt)
      state.gripNorm += (targetGripNorm - state.gripNorm) * Math.min(1, 14 * dt)
    }

    // 9. Integrate yaw and world horizontal position.
    state.yaw += state.yawRate * dt
    const nSin = Math.sin(state.yaw)
    const nCos = Math.cos(state.yaw)
    state.vx = vFwd * nSin + vLat * nCos
    state.vz = vFwd * nCos - vLat * nSin
    state.x += state.vx * dt
    state.z += state.vz * dt

    // 10. Resolve solid collisions (parapets, gallery pillars, buildings, walls, AI traffic).
    if (this.collider.resolve(state, env.solidsNear, this.stepImpact)) {
      const firstHitThisFrame = !state.hadImpact
      if (this.stepImpact.intensity > state.impact.intensity) {
        if (firstHitThisFrame) state.impactCount++
        state.hadImpact = true
        state.impact.intensity = this.stepImpact.intensity
        state.impact.speed = this.stepImpact.speed
        state.impact.worldX = this.stepImpact.worldX
        state.impact.worldY = this.stepImpact.worldY
        state.impact.worldZ = this.stepImpact.worldZ
        state.impact.nx = this.stepImpact.nx
        state.impact.nz = this.stepImpact.nz
        state.impact.kind = this.stepImpact.kind
        state.impact.solidId = this.stepImpact.solidId
      }
      if (this.stepImpact.speed >= cfg.impactStumbleSpeed) {
        state.stumbleTimer = cfg.impactStumbleDuration
      }
      // Apply bounded chassis recoil at most once per frame so multi-substep contacts never flip or launch the car.
      if (firstHitThisFrame) {
        const kImp = Math.min(1, this.stepImpact.intensity)
        const localNx = this.stepImpact.nx * nCos - this.stepImpact.nz * nSin
        const localNz = this.stepImpact.nx * nSin + this.stepImpact.nz * nCos
        state.pitchRate = clamp(state.pitchRate - localNz * kImp * 0.65, -2.2, 2.2)
        state.rollRate = clamp(state.rollRate + localNx * kImp * 0.72, -2.4, 2.4)
      }
      if (state.vy > 1.2) state.vy = 1.2
    }

    // 11. Recompute visual wheel hub vertical offset relative to the integrated chassis orientation.
    const fSinP = Math.sin(state.pitch)
    const fSinR = Math.sin(state.roll)
    for (let i = 0; i < 4; i++) {
      const spec = cfg.wheels[i]!
      const w = state.wheels[i]!
      const cornerY = state.y + spec.z * fSinP + spec.x * fSinR
      const delta = this.wheelGroundY[i]! - cornerY
      w.offsetY = w.grounded ? clamp(delta, -cfg.suspensionMaxDown, cfg.suspensionMaxUp) : -cfg.suspensionMaxDown
    }

    // 12. Flipped / submerged auto-recovery timers.
    // Ignore underlying lakebed slope when floating in water so deep bathymetry walls never trip flippedTimer.
    const steepTilt =
      Math.abs(state.pitch) > 0.62 ||
      Math.abs(state.roll) > 0.62 ||
      (!inWater && groundedCount > 0 && (Math.abs(roadPitchNow) > 0.85 || Math.abs(roadRollNow) > 0.85))
    if (steepTilt) state.flippedTimer += dt
    else state.flippedTimer = Math.max(0, state.flippedTimer - dt * 2)

    if (state.flippedTimer >= cfg.flippedResetDelay || state.submergedTimer >= cfg.submergedResetDelay) {
      state.needsAutoReset = true
    }

    // Finite-state guard so a degenerate terrain/collision sample can never inject NaN.
    if (!Number.isFinite(state.x) || !Number.isFinite(state.y) || !Number.isFinite(state.z)) {
      state.vx = 0
      state.vy = 0
      state.vz = 0
      state.pitch = 0
      state.roll = 0
      state.pitchRate = 0
      state.rollRate = 0
      state.yawRate = 0
      state.needsAutoReset = true
    }

    // 13. Final readouts.
    state.forwardSpeed = state.vx * nSin + state.vz * nCos
    state.lateralSpeed = state.vx * nCos - state.vz * nSin
    state.speedKmh = Math.hypot(state.vx, state.vz) * 3.6
    state.throttleOut = throttle
    state.braking = braking
    state.reversing = reversing
    state.handbrake = handbrake
  }

  private pickDominantSurface(
    state: DriveState,
    waterDepthMax: number,
    bridgeCount: number,
    onRoadCount: number,
  ): DriveSurfaceKind {
    if (waterDepthMax > 0.12) return 'water'
    if (bridgeCount > 0) return 'bridge'
    if (onRoadCount >= 2) return 'asphalt'
    // Pick the softest / most notable off-road surface currently beneath the tires.
    const priority: DriveSurfaceKind[] = ['water', 'mud', 'snow', 'gravel', 'grass', 'rock', 'asphalt', 'bridge']
    for (let p = 0; p < priority.length; p++) {
      const kind = priority[p]!
      for (let i = 0; i < 4; i++) {
        if (state.wheels[i]!.surface === kind) return kind
      }
    }
    return 'asphalt'
  }
}
