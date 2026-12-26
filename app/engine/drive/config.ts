// Plain-data vehicle configuration for the 2022 Toyota GR86 in Drive Mode.
// All units are SI: metres, seconds, kilograms, radians, Newtons.
import type { Season, Weather } from '../api/state'

export type DriveSurfaceKind =
  | 'asphalt'
  | 'bridge'
  | 'gravel'
  | 'grass'
  | 'rock'
  | 'snow'
  | 'mud'
  | 'water'

export type DriveCamView = 'chase' | 'hood' | 'bumper'

export interface WheelSpec {
  readonly id: 'fl' | 'fr' | 'rl' | 'rr'
  readonly nodeName: 'wheel_fl' | 'wheel_fr' | 'wheel_rl' | 'wheel_rr'
  /** Hub offset in car local space (+X left, +Y up, +Z forward), metres. */
  readonly x: number
  readonly y: number
  readonly z: number
  readonly steered: boolean
  readonly driven: boolean
  readonly isFront: boolean
  readonly isLeft: boolean
}

/**
 * Per-surface tire & terramechanics parameters:
 * - Pacejka Magic Formula (B, C, D, E) for combined-slip friction ellipse
 * - Bekker-Wong pressure-sinkage (sinkModulus, sinkExp, maxSinkage)
 * - Janosi-Hanamoto shear deformation modulus (shearK) on soft soils
 * - Rolling drag & micro-bump roughness amplitude
 */
export interface SurfaceTireParams {
  /** Pacejka stiffness factor B. */
  readonly B: number
  /** Pacejka shape factor C. */
  readonly C: number
  /** Pacejka peak friction coefficient D (mu). */
  readonly D: number
  /** Pacejka curvature factor E. */
  readonly E: number
  /** Longitudinal slip ratio at peak traction. */
  readonly kappaPeak: number
  /** Lateral slip angle (rad) at peak cornering force. */
  readonly alphaPeak: number
  /** Base rolling resistance coefficient multiplier (1 = clean asphalt). */
  readonly rollingMult: number
  /** Bekker-Wong equivalent sinkage modulus (Pa / m^n); Infinity = rigid surface. */
  readonly sinkModulus: number
  /** Bekker-Wong sinkage exponent n. */
  readonly sinkExp: number
  /** Maximum physical sinkage for a passenger car tire, metres. */
  readonly maxSinkage: number
  /** Janosi-Hanamoto shear deformation modulus K (m); 0 = rigid/Pacejka only. */
  readonly shearK: number
  /** Compaction rolling resistance scale from sinkage. */
  readonly compactionDrag: number
  /** High-frequency surface micro-roughness amplitude, metres. */
  readonly roughnessAmp: number
  /** True when surface is paved road/bridge. */
  readonly paved: boolean
}

export const SURFACE_TIRE_PARAMS: Record<DriveSurfaceKind, SurfaceTireParams> = {
  asphalt: {
    B: 9.8,
    C: 1.42,
    D: 1.18,
    E: 0.25,
    kappaPeak: 0.14,
    alphaPeak: 0.15,
    rollingMult: 1.0,
    sinkModulus: Infinity,
    sinkExp: 1.0,
    maxSinkage: 0,
    shearK: 0,
    compactionDrag: 0,
    roughnessAmp: 0,
    paved: true,
  },
  bridge: {
    B: 9.5,
    C: 1.42,
    D: 1.14,
    E: 0.25,
    kappaPeak: 0.14,
    alphaPeak: 0.15,
    rollingMult: 1.0,
    sinkModulus: Infinity,
    sinkExp: 1.0,
    maxSinkage: 0,
    shearK: 0,
    compactionDrag: 0,
    roughnessAmp: 0.002,
    paved: true,
  },
  rock: {
    B: 8.5,
    C: 1.38,
    D: 0.92,
    E: 0.15,
    kappaPeak: 0.16,
    alphaPeak: 0.18,
    rollingMult: 1.7,
    sinkModulus: Infinity,
    sinkExp: 1.0,
    maxSinkage: 0,
    shearK: 0,
    compactionDrag: 0,
    roughnessAmp: 0.028,
    paved: false,
  },
  gravel: {
    B: 8.0,
    C: 1.34,
    D: 0.84,
    E: 0.08,
    kappaPeak: 0.19,
    alphaPeak: 0.20,
    rollingMult: 2.1,
    sinkModulus: 4.5e6,
    sinkExp: 0.9,
    maxSinkage: 0.032,
    shearK: 0.025,
    compactionDrag: 0.55,
    roughnessAmp: 0.018,
    paved: false,
  },
  grass: {
    B: 7.8,
    C: 1.32,
    D: 0.82,
    E: 0.05,
    kappaPeak: 0.20,
    alphaPeak: 0.19,
    rollingMult: 2.6,
    sinkModulus: 3.4e6,
    sinkExp: 0.88,
    maxSinkage: 0.038,
    shearK: 0.030,
    compactionDrag: 0.72,
    roughnessAmp: 0.022,
    paved: false,
  },
  snow: {
    B: 5.8,
    C: 1.26,
    D: 0.48,
    E: -0.1,
    kappaPeak: 0.26,
    alphaPeak: 0.28,
    rollingMult: 2.8,
    sinkModulus: 1.2e6,
    sinkExp: 1.05,
    maxSinkage: 0.095,
    shearK: 0.045,
    compactionDrag: 0.70,
    roughnessAmp: 0.016,
    paved: false,
  },
  mud: {
    B: 5.4,
    C: 1.22,
    D: 0.42,
    E: -0.15,
    kappaPeak: 0.28,
    alphaPeak: 0.30,
    rollingMult: 2.8,
    sinkModulus: 8.5e5,
    sinkExp: 0.85,
    maxSinkage: 0.11,
    shearK: 0.06,
    compactionDrag: 0.62,
    roughnessAmp: 0.022,
    paved: false,
  },
  water: {
    B: 6.0,
    C: 1.24,
    D: 0.48,
    E: -0.1,
    kappaPeak: 0.26,
    alphaPeak: 0.26,
    rollingMult: 2.8,
    sinkModulus: 9.5e5,
    sinkExp: 0.88,
    maxSinkage: 0.085,
    shearK: 0.055,
    compactionDrag: 0.65,
    roughnessAmp: 0.018,
    paved: false,
  },
}

export const GR86_CONFIG = {
  // Exact dimensions from public/models/cars/gr86.glb (4.26 m x 1.99 m x 1.29 m).
  length: 4.26,
  width: 1.82,
  height: 1.29,
  halfLength: 2.13,
  halfWidth: 0.91,
  wheelbase: 2.532,
  trackWidth: 1.554,
  wheelRadius: 0.315,
  tireWidth: 0.215,
  tirePatchLength: 0.165,
  wheelInertia: 1.15,
  // Wheel hubs from scripts/car-model.ts output.
  wheels: [
    { id: 'fl', nodeName: 'wheel_fl', x: 0.773, y: 0.315, z: 1.249, steered: true, driven: false, isFront: true, isLeft: true },
    { id: 'fr', nodeName: 'wheel_fr', x: -0.773, y: 0.315, z: 1.249, steered: true, driven: false, isFront: true, isLeft: false },
    { id: 'rl', nodeName: 'wheel_rl', x: 0.782, y: 0.315, z: -1.283, steered: false, driven: true, isFront: false, isLeft: true },
    { id: 'rr', nodeName: 'wheel_rr', x: -0.780, y: 0.315, z: -1.283, steered: false, driven: true, isFront: false, isLeft: false },
  ] as readonly WheelSpec[],

  mass: 1275,
  gravity: 9.81,
  /** Low boxer-engine center of mass height above ground, metres. */
  comHeight: 0.46,
  /** Sprung chassis moments of inertia (kg * m^2). */
  pitchInertia: 1850,
  rollInertia: 440,
  yawInertia: 2050,

  // Independent 4-corner spring-damper suspension with asymmetric bump/rebound & anti-roll bars.
  /** Compression travel above static ride height, metres. */
  suspensionMaxUp: 0.095,
  /** Droop travel below static ride height, metres. */
  suspensionMaxDown: 0.085,
  frontSpringRate: 30500,
  rearSpringRate: 27500,
  /** Softer compression damping absorbs bumps and rail crossings smoothly. */
  frontBumpDamping: 2350,
  rearBumpDamping: 2150,
  /** Stronger rebound damping kills pogo-stick oscillation after crests and landings. */
  frontReboundDamping: 4300,
  rearReboundDamping: 3950,
  /** Progressive rubber bump-stop stiffness near full compression, N/m. */
  bumpStopStiffness: 185000,
  /** Front and rear anti-roll (sway) bar stiffness, N/m per differential deflection. */
  frontAntiRoll: 16000,
  rearAntiRoll: 11800,
  /** Minimal road clearance so tires sit flush on asphalt without floating. */
  roadVisualOffset: 0.005,

  // Powertrain: 2.4L naturally aspirated boxer engine + Torsen LSD + 6-speed gearbox.
  idleRpm: 850,
  redlineRpm: 7500,
  shiftUpRpm: 7050,
  shiftDownRpm: 3150,
  shiftDuration: 0.12,
  /** Peak engine torque at flywheel, N*m (2.4L boxer tuned briskly for alpine grades, ~6s 0-100 km/h). */
  peakEngineTorque: 265,
  drivetrainEfficiency: 0.90,
  reverseWheelTorque: 1650,
  /** Total service brake torque across all 4 wheels, N*m (62% front / 38% rear). */
  maxBrakeTorque: 8400,
  frontBrakeBias: 0.62,
  /** Mechanical rear-axle parking/handbrake torque per rear wheel, N*m (no fake drift magic). */
  handbrakeWheelTorque: 2600,
  engineBrakeTorque: 95,
  /** Torsen limited-slip differential lock bias (0 = open, 1 = spool). */
  lsdLockFactor: 0.38,
  finalDrive: 4.1,
  // Gear ratios for gears 1..6.
  gearRatios: [3.626, 2.188, 1.541, 1.213, 1.0, 0.767] as readonly number[],
  reverseRatio: 3.437,
  maxForwardSpeed: 68, // ~245 km/h
  maxReverseSpeed: 15,

  // Aerodynamics.
  aeroDrag: 0.34,
  rollingResistance: 0.014,
  downforceCoeff: 0.52,

  // Direct speed-sensitive Ackermann steering (zero artificial counter-steer or drift assist).
  maxSteerLowSpeed: 0.54,
  maxSteerHighSpeed: 0.14,
  steerSpeedRef: 56,
  steerRiseRate: 6.0,
  steerReturnRate: 11.0,
  /** Sub-linear tire load sensitivity exponent (F_z^loadExp); < 1 makes weight transfer real. */
  loadSensitivityExp: 0.90,
  /** Subtle aerodynamic / chassis yaw damping at speed. */
  yawAeroDamping: 0.32,

  // Physics stepping and recovery thresholds.
  fixedDt: 1 / 120,
  maxFrameDt: 0.05,
  maxSubSteps: 6,
  impactStumbleSpeed: 12.0,
  impactStumbleDuration: 0.4,
  flippedResetDelay: 2.2,
  submergedResetDelay: 1.5,
  waterSubmergeDepth: 0.78,
  resetFadeDuration: 0.3,
} as const

export const SURFACE_GRIP: Record<DriveSurfaceKind, number> = {
  asphalt: SURFACE_TIRE_PARAMS.asphalt.D,
  bridge: SURFACE_TIRE_PARAMS.bridge.D,
  rock: SURFACE_TIRE_PARAMS.rock.D,
  gravel: SURFACE_TIRE_PARAMS.gravel.D,
  grass: SURFACE_TIRE_PARAMS.grass.D,
  snow: SURFACE_TIRE_PARAMS.snow.D,
  mud: SURFACE_TIRE_PARAMS.mud.D,
  water: SURFACE_TIRE_PARAMS.water.D,
}

export const SURFACE_DRAG: Record<DriveSurfaceKind, number> = {
  asphalt: SURFACE_TIRE_PARAMS.asphalt.rollingMult,
  bridge: SURFACE_TIRE_PARAMS.bridge.rollingMult,
  rock: SURFACE_TIRE_PARAMS.rock.rollingMult,
  gravel: SURFACE_TIRE_PARAMS.gravel.rollingMult,
  grass: SURFACE_TIRE_PARAMS.grass.rollingMult,
  snow: SURFACE_TIRE_PARAMS.snow.rollingMult,
  mud: SURFACE_TIRE_PARAMS.mud.rollingMult,
  water: SURFACE_TIRE_PARAMS.water.rollingMult,
}

export function weatherGripMultiplier(weather: Weather, season: Season): number {
  let mult = 1.0
  if (weather === 'rain') mult = 0.82
  else if (weather === 'storm') mult = 0.74
  else if (weather === 'snow') mult = 0.56
  else if (weather === 'fog') mult = 0.94
  if (season === 'winter') mult *= 0.85
  return mult
}

export const DRIVE_CAMERA_CONFIG = {
  chaseDistance: 4.95,
  chaseHeight: 1.54,
  chaseLookAhead: 3.8,
  chaseLookHeight: 0.86,
  chasePosStiffness: 17.5,
  chaseYawStiffness: 6.4,
  chaseLeadYawMax: 0.28,
  chaseFovBase: 54,
  chaseFovMax: 76,
  chaseFovSpeedRef: 54,
  orbitRecenterDelay: 1.4,
  orbitRecenterRate: 4.5,
  hoodOffset: [0, 1.18, 0.52] as readonly [number, number, number],
  bumperOffset: [0, 0.56, 2.05] as readonly [number, number, number],
  groundClearance: 0.45,
} as const
