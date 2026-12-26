// Pure-TS camera rig for Drive Mode supporting 3 views: chase, hood, bumper.
// Spring-damped follow, look-into-turn yaw lead, speed FOV ramp, auto-recentering
// orbit offset, impact shake, and ground clearance clamp.
import { DRIVE_CAMERA_CONFIG, type DriveCamView } from './config'
import type { DriveState } from './physics'

export const DRIVE_CAM_VIEWS: readonly DriveCamView[] = ['chase', 'hood', 'bumper']

export interface DriveCameraState {
  view: DriveCamView
  /** World camera position (smoothed base + temporary impact shake). */
  x: number
  y: number
  z: number
  /** Persistent smoothed base position without shake (prevents random-walk drift). */
  baseX: number
  baseY: number
  baseZ: number
  /** World look-at target. */
  lookX: number
  lookY: number
  lookZ: number
  fov: number

  /** Smoothed chase yaw in radians. */
  followYaw: number
  /** User orbit offset in radians (mouse drag or right stick). */
  orbitYaw: number
  orbitPitch: number
  orbitIdleTime: number

  /** Decaying impact shake intensity 0..1. */
  shake: number
  shakePhase: number
  /** Elastic distance pull-back (+) on accel / lunge (-) on braking, metres. */
  elasticDist: number
  rumblePhase: number
  initialized: boolean
}

export function createDriveCameraState(): DriveCameraState {
  return {
    view: 'chase',
    x: 0,
    y: 2,
    z: -6,
    baseX: 0,
    baseY: 2,
    baseZ: -6,
    lookX: 0,
    lookY: 1,
    lookZ: 0,
    fov: DRIVE_CAMERA_CONFIG.chaseFovBase,
    followYaw: 0,
    orbitYaw: 0,
    orbitPitch: 0,
    orbitIdleTime: 0,
    shake: 0,
    shakePhase: 0,
    elasticDist: 0,
    rumblePhase: 0,
    initialized: false,
  }
}

export function cycleDriveCamView(cam: DriveCameraState): DriveCamView {
  const idx = DRIVE_CAM_VIEWS.indexOf(cam.view)
  cam.view = DRIVE_CAM_VIEWS[(idx + 1) % DRIVE_CAM_VIEWS.length]!
  return cam.view
}

export function applyDriveOrbit(cam: DriveCameraState, deltaYaw: number, deltaPitch: number): void {
  cam.orbitYaw += deltaYaw
  cam.orbitPitch = Math.max(-0.22, Math.min(0.45, cam.orbitPitch + deltaPitch))
  cam.orbitIdleTime = 0
}

export function triggerDriveCameraShake(cam: DriveCameraState, intensity: number): void {
  cam.shake = Math.min(1, Math.max(cam.shake, intensity))
}

function wrapAngle(a: number): number {
  let r = a
  while (r > Math.PI) r -= Math.PI * 2
  while (r < -Math.PI) r += Math.PI * 2
  return r
}

export type CameraFloorSampler = (x: number, z: number, eyeY?: number) => number

export function stepDriveCamera(
  cam: DriveCameraState,
  car: DriveState,
  dt: number,
  groundHeight: CameraFloorSampler | null,
): void {
  const cfg = DRIVE_CAMERA_CONFIG
  const safeDt = Math.min(0.05, Math.max(0, dt))

  if (!cam.initialized) {
    cam.followYaw = car.yaw
    const s = Math.sin(car.yaw)
    const c = Math.cos(car.yaw)
    cam.baseX = car.x - s * cfg.chaseDistance
    cam.baseY = car.y + cfg.chaseHeight
    cam.baseZ = car.z - c * cfg.chaseDistance
    cam.x = cam.baseX
    cam.y = cam.baseY
    cam.z = cam.baseZ
    cam.lookX = car.x + s * cfg.chaseLookAhead
    cam.lookY = car.y + cfg.chaseLookHeight
    cam.lookZ = car.z + c * cfg.chaseLookAhead
    cam.fov = cfg.chaseFovBase
    cam.initialized = true
  }

  // Decay camera shake (only from real collisions/landings; zero idle or road shake).
  if (cam.shake > 0.001) {
    cam.shake = Math.max(0, cam.shake - safeDt * 3.4)
    cam.shakePhase += safeDt * 42
  } else {
    cam.shake = 0
  }

  // Auto-recenter user orbit when driving.
  cam.orbitIdleTime += safeDt
  if (cam.orbitIdleTime >= cfg.orbitRecenterDelay && car.speedKmh > 6) {
    const k = 1 - Math.exp(-cfg.orbitRecenterRate * safeDt)
    cam.orbitYaw *= 1 - k
    cam.orbitPitch *= 1 - k
  }

  // Speed-based FOV ramp (NFS2 sense of speed: 54 to 76 deg).
  const speedNorm = Math.min(1, Math.abs(car.forwardSpeed) / cfg.chaseFovSpeedRef)
  const targetFov = cfg.chaseFovBase + (cfg.chaseFovMax - cfg.chaseFovBase) * Math.pow(speedNorm, 1.35)
  cam.fov += (targetFov - cam.fov) * (1 - Math.exp(-6.5 * safeDt))

  // Smooth elastic pull-back on hard acceleration / lunge forward on heavy braking.
  const targetElastic = Math.max(-0.48, Math.min(0.82, car.lonAccel * 0.09))
  cam.elasticDist += (targetElastic - cam.elasticDist) * (1 - Math.exp(-5.0 * safeDt))

  // Smooth asphalt has ZERO camera rumble; unpaved wheels or rail crossings add subtle tactile shake.
  let unpavedGrounded = 0
  let onTrackWheels = 0
  for (let i = 0; i < 4; i++) {
    const w = car.wheels[i]!
    if (!w.grounded) continue
    if (w.surface !== 'asphalt' && w.surface !== 'bridge') unpavedGrounded++
    if (w.onTrack) onTrackWheels++
  }
  const offRoadRumble =
    (unpavedGrounded > 0 || onTrackWheels > 0) && car.speedKmh > 10
      ? Math.min(1, car.speedKmh / 65) * (unpavedGrounded * 0.0035 + onTrackWheels * 0.006)
      : 0
  if (offRoadRumble > 0) cam.rumblePhase += safeDt * 20

  const sinCar = Math.sin(car.yaw)
  const cosCar = Math.cos(car.yaw)
  const leftX = cosCar
  const leftZ = -sinCar

  const shakeAmp = cam.shake * cam.shake * 0.24
  const shakeX = Math.sin(cam.shakePhase * 1.3) * shakeAmp + Math.sin(cam.rumblePhase * 1.7) * offRoadRumble
  const shakeY = Math.cos(cam.shakePhase * 1.9) * shakeAmp * 0.65 + Math.cos(cam.rumblePhase * 2.3) * offRoadRumble * 0.7

  if (cam.view === 'hood' || cam.view === 'bumper') {
    const off = cam.view === 'hood' ? cfg.hoodOffset : cfg.bumperOffset
    cam.baseX = car.x + off[0] * leftX + off[2] * sinCar
    cam.baseY = car.y + off[1] + Math.sin(car.roadPitch) * off[2]
    cam.baseZ = car.z + off[0] * leftZ + off[2] * cosCar
    cam.x = cam.baseX + shakeX * 0.3
    cam.y = cam.baseY + shakeY * 0.3
    cam.z = cam.baseZ

    const lookYaw = car.yaw + cam.orbitYaw
    const lookPitch = car.roadPitch - cam.orbitPitch * 0.5
    const ls = Math.sin(lookYaw)
    const lc = Math.cos(lookYaw)
    cam.lookX = cam.x + ls * 30
    cam.lookY = cam.y + Math.sin(lookPitch) * 30
    cam.lookZ = cam.z + lc * 30
    cam.followYaw = car.yaw
    return
  }

  // Chase view: velocity-blended yaw tracking so natural tire slides swing the camera out smoothly.
  // Keep camera behind the car during reverse maneuvers instead of spinning 180 degrees.
  const velSpeed = Math.hypot(car.vx, car.vz)
  const velYaw = velSpeed > 5 && car.forwardSpeed > 1 ? Math.atan2(car.vx, car.vz) : car.yaw
  const driftBlend = car.forwardSpeed > 1 ? Math.min(0.55, car.driftSlip * 0.45 + Math.min(0.30, Math.abs(car.lateralSpeed) / 14)) : 0
  const desiredBaseYaw = car.yaw + wrapAngle(velYaw - car.yaw) * driftBlend
  const yawStiff = cfg.chaseYawStiffness * (1 - driftBlend * 0.45)
  const yawDiff = wrapAngle(desiredBaseYaw - cam.followYaw)
  cam.followYaw += yawDiff * (1 - Math.exp(-yawStiff * safeDt))

  const leadYaw = Math.max(-cfg.chaseLeadYawMax, Math.min(cfg.chaseLeadYawMax, car.steerAngle * 0.34 * speedNorm))
  const totalYaw = cam.followYaw + cam.orbitYaw - leadYaw * 0.45
  const s = Math.sin(totalYaw)
  const c = Math.cos(totalYaw)

  const dist = cfg.chaseDistance + speedNorm * 0.55 + cam.elasticDist
  // As the car floods and sinks into a deep lake, lower chase height slightly so the eye
  // follows cleanly beneath the water surface and engages Bernina's underwater view.
  const floodDrop = Math.max(0, Math.min(1, car.floodLevel)) * 0.58
  const elev = cfg.chaseHeight * (1 - floodDrop * 0.65) + Math.sin(cam.orbitPitch) * dist * 0.65 - cam.elasticDist * 0.06
  const horizDist = dist * Math.cos(cam.orbitPitch * 0.5)

  const wantX = car.x - s * horizDist
  const wantZ = car.z - c * horizDist
  let wantY = car.y + elev

  // Prevent camera from dipping underground while ignoring overhead bridge decks.
  if (groundHeight) {
    const gy = groundHeight(wantX, wantZ, car.y + 1.5)
    if (wantY < gy + cfg.groundClearance) wantY = gy + cfg.groundClearance
  }

  // Frame-rate-independent exponential follow (zero frame-pacing stutter, shake never accumulates).
  const posAlpha = 1 - Math.exp(-cfg.chasePosStiffness * safeDt)
  const vertAlpha = 1 - Math.exp(-10.5 * safeDt)
  cam.baseX += (wantX - cam.baseX) * posAlpha
  cam.baseY += (wantY - cam.baseY) * vertAlpha
  cam.baseZ += (wantZ - cam.baseZ) * posAlpha

  // Hard floor clamp on smoothed base so steep hills or first frames never dip underground.
  if (groundHeight) {
    const gy = groundHeight(cam.baseX, cam.baseZ, car.y + 1.5)
    if (cam.baseY < gy + cfg.groundClearance) cam.baseY = gy + cfg.groundClearance
  }

  cam.x = cam.baseX + shakeX
  cam.y = cam.baseY + shakeY
  cam.z = cam.baseZ

  // Smooth look target so horizon stays calm and level over road elevation changes.
  const lookYaw = car.yaw + leadYaw
  const wantLookX = car.x + Math.sin(lookYaw) * cfg.chaseLookAhead
  const wantLookY = car.y + cfg.chaseLookHeight + Math.sin(car.roadPitch) * 1.0
  const wantLookZ = car.z + Math.cos(lookYaw) * cfg.chaseLookAhead
  const lookAlpha = 1 - Math.exp(-16 * safeDt)
  cam.lookX += (wantLookX - cam.lookX) * lookAlpha
  cam.lookY += (wantLookY - cam.lookY) * vertAlpha
  cam.lookZ += (wantLookZ - cam.lookZ) * lookAlpha
}
