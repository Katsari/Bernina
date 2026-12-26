// Run with `npm run test:drive`.
import { readFileSync } from 'node:fs'
import { FixedBoxes, SOLID_VEHICLE, SOLID_WALL } from '../../app/engine/solid-boxes'
import { ROAD_FLAG, type RoadPiece } from '../../app/engine/roads/network'
import { loadWorldData } from '../../app/engine/world-data'
import { lakeSurfaceAt } from '../../app/engine/underwater/view'
import {
  createDriveCameraState,
  cycleDriveCamView,
  stepDriveCamera,
  triggerDriveCameraShake,
} from '../../app/engine/drive/camera'
import { GR86_CONFIG, weatherGripMultiplier } from '../../app/engine/drive/config'
import {
  createDriveState,
  DriveSimulation,
  resetDriveState,
  type DriveEnv,
  type DriveInput,
} from '../../app/engine/drive/physics'
import { computeDriveSound, createDriveSoundParams } from '../../app/engine/drive/sound'
import { createSurfaceSample, RoadSurfaceIndex } from '../../app/engine/drive/surface'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

function makeStraightRoad(length: number, step: number, slope = 0, flags = 0, baseY = 100): RoadPiece {
  const n = Math.floor(length / step) + 1
  const x = new Float32Array(n)
  const y = new Float32Array(n)
  const z = new Float32Array(n)
  const tx = new Float32Array(n)
  const tz = new Float32Array(n)
  const half = new Float32Array(n)
  const shoulder = new Float32Array(n)
  const lane = new Float32Array(n)
  const fl = new Uint8Array(n)
  const sides = new Uint8Array(n)
  const along = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const s = i * step
    x[i] = 0
    y[i] = baseY + s * slope
    z[i] = s
    tx[i] = 0
    tz[i] = 1
    half[i] = 3.5
    shoulder[i] = 0.8
    lane[i] = 1.75
    fl[i] = flags
    sides[i] = 0
    along[i] = s
  }
  return {
    n,
    x,
    y,
    z,
    tx,
    tz,
    half,
    shoulder,
    lane,
    flags: fl,
    sides,
    along,
    klass: 1,
    ring: -1,
    headOpen: true,
    tailOpen: true,
    box: [-6, -2, 6, length + 2],
  }
}

const flatRoad = makeStraightRoad(800, 2.5, 0, 0, 100)
const bridgeRoad = makeStraightRoad(100, 2.5, 0.06, ROAD_FLAG.bridge, 112)
// Shift bridge road to x = 40 so both coexist cleanly.
for (let i = 0; i < bridgeRoad.n; i++) bridgeRoad.x[i] = 40
bridgeRoad.box = [34, -2, 46, 102]

const surfaceIndex = new RoadSurfaceIndex([flatRoad, bridgeRoad])
const flatTerrain = () => 99.5

// 1. Surface query & nearest road pose tests.
{
  const s = createSurfaceSample()
  surfaceIndex.sample(0, 50, 100, flatTerrain, null, s)
  check('asphalt surface detected on straight road', s.onRoad && s.kind === 'asphalt' && Math.abs(s.y - 100.005) < 0.02, `y=${s.y.toFixed(2)}`)

  surfaceIndex.sample(40, 50, 115, flatTerrain, null, s)
  const expectedBridgeY = 112 + 50 * 0.06 + 0.005
  check(
    'bridge deck height and slope normal sampled',
    s.onRoad && s.kind === 'bridge' && Math.abs(s.y - expectedBridgeY) < 0.02 && s.nz < -0.04,
    `y=${s.y.toFixed(2)} nz=${s.nz.toFixed(3)}`,
  )

  // Driving underneath the bridge at y = 100 should ignore the deck at y = 115.
  surfaceIndex.sample(40, 50, 100, flatTerrain, null, s)
  check('bridge deck above car is ignored', !s.onRoad && s.kind === 'grass', `kind=${s.kind} y=${s.y.toFixed(2)}`)

  // Stepping onto the roadside verge detects gravel shoulder independently from asphalt.
  surfaceIndex.sample(3.9, 50, 100, flatTerrain, null, s)
  check('roadside shoulder detected as gravel', !s.onRoad && s.kind === 'gravel', `kind=${s.kind} dist=${s.roadDist.toFixed(2)}`)

  // Monotone cubic Hermite smoothing across a segmented slope joint eliminates C0 kinks.
  const jointed = makeStraightRoad(100, 2.5, 0, 0, 100)
  for (let i = 0; i < jointed.n; i++) {
    const z = jointed.z[i]!
    jointed.y[i] = z <= 50 ? 100 : 100 + (z - 50) * 0.08
  }
  const jointIdx = new RoadSurfaceIndex([jointed])
  const sBefore = createSurfaceSample()
  const sAfter = createSurfaceSample()
  jointIdx.sample(0, 49.99, 100, flatTerrain, null, sBefore)
  jointIdx.sample(0, 50.01, 100, flatTerrain, null, sAfter)
  const normalJump = Math.abs(sAfter.nz - sBefore.nz)
  check(
    'cubic Hermite road seam keeps slope C1-continuous across segment joint',
    normalJump < 0.005,
    `nzBefore=${sBefore.nz.toFixed(4)} nzAfter=${sAfter.nz.toFixed(4)}`,
  )

  // Overlapping bridge directly over a lower road: car on bridge stays on bridge.
  const stackedBridge = makeStraightRoad(100, 2.5, 0, ROAD_FLAG.bridge, 110)
  const stackedIndex = new RoadSurfaceIndex([flatRoad, stackedBridge])
  stackedIndex.sample(0, 50, 110, flatTerrain, null, s)
  check('stacked bridge over lower road picks upper deck for car on bridge', s.onRoad && s.kind === 'bridge' && Math.abs(s.y - 110.04) < 0.05, `kind=${s.kind} y=${s.y.toFixed(2)}`)

  const pose = surfaceIndex.nearestRoadPose(12, 100, 0)
  check(
    'nearestRoadPose snaps to right-hand lane facing road',
    pose !== null && Math.abs(pose.x - -1.75) < 0.05 && Math.abs(pose.z - 100) < 0.5 && Math.abs(pose.yaw) < 0.05,
    pose ? `x=${pose.x.toFixed(2)} z=${pose.z.toFixed(2)} yaw=${pose.yaw.toFixed(2)}` : 'null',
  )
}

// 2. 0 to 100 km/h acceleration, automatic gear shifts, wheel spin, and braking to stop.
{
  const sim = new DriveSimulation()
  const state = createDriveState({ x: 0, y: 100, z: 10, yaw: 0 })
  const env: DriveEnv = {
    surface: surfaceIndex,
    terrainHeight: flatTerrain,
    waterHeight: null,
    solidsNear: null,
    weather: 'clear',
    season: 'summer',
  }
  const accelInput: DriveInput = { throttle: 1, brake: 0, steer: 0, handbrake: false }
  let timeTo100 = -1
  let maxGear = 1
  const dt = 1 / 60
  for (let f = 0; f < 60 * 10; f++) {
    sim.step(state, accelInput, env, dt)
    if (state.gear > maxGear) maxGear = state.gear
    if (timeTo100 < 0 && state.speedKmh >= 100) timeTo100 = (f + 1) * dt
  }
  check(
    '0 to 100 km/h in realistic GR86 window (4.0 to 8.5 s)',
    timeTo100 >= 4.0 && timeTo100 <= 8.5,
    `t=${timeTo100.toFixed(2)} s, final=${state.speedKmh.toFixed(1)} km/h`,
  )
  check('automatic gearbox shifts through gears', maxGear >= 3, `maxGear=${maxGear}`)

  // Wheel spin matches distance / radius within 5%.
  const distTravelled = state.z - 10
  const expectedSpin = distTravelled / GR86_CONFIG.wheelRadius
  const actualSpin = state.wheels[0]!.spin
  const spinErr = Math.abs(actualSpin - expectedSpin) / expectedSpin
  check('front wheel spin matches distance / radius', spinErr < 0.05, `err=${(spinErr * 100).toFixed(2)}%`)

  // Brake to full stop.
  const brakeInput: DriveInput = { throttle: 0, brake: 1, steer: 0, handbrake: false }
  for (let f = 0; f < 60 * 5; f++) {
    sim.step(state, brakeInput, env, dt)
    if (state.speedKmh < 0.5) break
  }
  check('brakes cleanly to a full stop', state.speedKmh < 1.0 && !Number.isNaN(state.x), `speed=${state.speedKmh.toFixed(2)} km/h`)
}

// 3. Natural friction-ellipse cornering breakaway (no drift button) + mechanical handbrake.
{
  const sim = new DriveSimulation()
  const state = createDriveState({ x: 0, y: 100, z: 10, yaw: 0 })
  state.vz = 26 // ~94 km/h
  for (let i = 0; i < 4; i++) state.wheels[i]!.omega = 26 / GR86_CONFIG.wheelRadius
  const env: DriveEnv = {
    surface: surfaceIndex,
    terrainHeight: () => 100,
    waterHeight: null,
    solidsNear: null,
    weather: 'clear',
    season: 'summer',
  }
  const dt = 1 / 60
  let maxSlip = 0
  let minGrip = 1
  let maxRoll = 0
  for (let f = 0; f < 90; f++) {
    // Push hard into a corner with throttle and steering, with no drift button.
    sim.step(state, { throttle: 0.9, brake: 0, steer: 1, handbrake: false }, env, dt)
    for (let i = 0; i < 4; i++) {
      if (state.wheels[i]!.slip > maxSlip) maxSlip = state.wheels[i]!.slip
    }
    if (state.gripNorm < minGrip) minGrip = state.gripNorm
    if (Math.abs(state.roll) > maxRoll) maxRoll = Math.abs(state.roll)
  }
  const finite = Number.isFinite(state.x) && Number.isFinite(state.y) && Number.isFinite(state.z) && Number.isFinite(state.yaw)
  check(
    'hard cornering saturates tire friction ellipse naturally without drift button',
    finite && state.yaw > 0.35 && maxSlip > 0.7 && minGrip < 0.75 && maxRoll > 0.01 && maxRoll < 0.25,
    `yaw=${state.yaw.toFixed(2)} rad, maxSlip=${maxSlip.toFixed(2)}, minGrip=${minGrip.toFixed(2)}, maxRoll=${maxRoll.toFixed(3)}`,
  )
}

// 3b. Independent 4-corner suspension tilt on single-side bump + per-wheel asymmetric shoulder pull & sinkage.
{
  const sim = new DriveSimulation()
  const envBase: DriveEnv = {
    surface: new RoadSurfaceIndex([]),
    terrainHeight: (x, _z) => (x > 0.2 ? 100.12 : 100.0),
    waterHeight: null,
    solidsNear: null,
    weather: 'clear',
    season: 'summer',
  }
  const bumpCar = createDriveState({ x: 0, y: 100, z: 20, yaw: 0 })
  bumpCar.vz = 6
  for (let i = 0; i < 4; i++) bumpCar.wheels[i]!.omega = 6 / GR86_CONFIG.wheelRadius
  let maxCompDiff = 0
  for (let f = 0; f < 30; f++) {
    sim.step(bumpCar, { throttle: 0.15, brake: 0, steer: 0, handbrake: false }, envBase, 1 / 60)
    const diff = bumpCar.wheels[0]!.compression - bumpCar.wheels[1]!.compression
    if (diff > maxCompDiff) maxCompDiff = diff
  }
  check(
    'independent corner springs tilt chassis directly over single-side bump',
    bumpCar.roll > 0.02 && maxCompDiff > 0.015,
    `roll=${bumpCar.roll.toFixed(3)} rad, peakCompDiff=${maxCompDiff.toFixed(3)} m`,
  )

  // Left wheels on asphalt (x > -3.5), right wheels off onto wet mud/off-road (x < -3.6 -> right side in +Z heading).
  const splitCar = createDriveState({ x: -3.55, y: 100, z: 20, yaw: 0 })
  splitCar.vz = 14
  for (let i = 0; i < 4; i++) splitCar.wheels[i]!.omega = 14 / GR86_CONFIG.wheelRadius
  const splitEnv: DriveEnv = {
    surface: surfaceIndex,
    terrainHeight: () => 100,
    waterHeight: null,
    solidsNear: null,
    weather: 'rain',
    season: 'summer',
  }
  for (let f = 0; f < 40; f++) {
    sim.step(splitCar, { throttle: 0.4, brake: 0, steer: 0, handbrake: false }, splitEnv, 1 / 60)
  }
  const leftSurf = splitCar.wheels[0]!.surface
  const rightSurf = splitCar.wheels[1]!.surface
  const rightSink = splitCar.wheels[1]!.sinkage
  const splitSnd = createDriveSoundParams()
  computeDriveSound(splitCar, splitSnd)
  check(
    'split-mu asphalt/mud pulls car toward soft right side with Bekker-Wong sinkage and wheel rumble',
    leftSurf === 'asphalt' &&
      (rightSurf === 'mud' || rightSurf === 'gravel') &&
      rightSink > 0.004 &&
      splitCar.yaw < -0.005 &&
      splitSnd.rumbleGain > 0.05,
    `L=${leftSurf} R=${rightSurf} sink=${(rightSink * 1000).toFixed(1)}mm yaw=${splitCar.yaw.toFixed(3)} rumble=${splitSnd.rumbleGain.toFixed(2)}`,
  )
}

// 4. Guardrail wall-slide deflection and AI vehicle bump response.
{
  const boxes = new FixedBoxes()
  // Wall running along Z at x = 3.5 (left guardrail), halfLength = 100, halfWidth = 0.25, height = 1.2.
  boxes.add(SOLID_WALL, 3.5, 99.8, 100, 0, 1, 100, 0.25, 1.2)
  // AI vehicle ahead at (0, 100, 45).
  boxes.add(SOLID_VEHICLE, 0, 100, 45, 0, 1, 2.2, 0.95, 1.5)

  const sim = new DriveSimulation()
  const env: DriveEnv = {
    surface: surfaceIndex,
    terrainHeight: flatTerrain,
    waterHeight: null,
    solidsNear: boxes.layer,
    weather: 'clear',
    season: 'summer',
  }

  // Glancing hit into left guardrail: car should deflect back inward (x < 3.5) and keep forward speed (wall-slide).
  const wallCar = createDriveState({ x: 1.5, y: 100, z: 10, yaw: 0.35 })
  wallCar.vx = Math.sin(0.35) * 18
  wallCar.vz = Math.cos(0.35) * 18
  let hitWall = false
  for (let f = 0; f < 45; f++) {
    sim.step(wallCar, { throttle: 0.5, brake: 0, steer: 0, handbrake: false }, env, 1 / 60)
    if (wallCar.hadImpact && wallCar.impact.kind === 'wall') hitWall = true
  }
  check(
    'guardrail collision deflects outward and wall-slides without sticking',
    hitWall && wallCar.x < 3.5 && wallCar.vz > 6 && wallCar.yaw < 0.35,
    `hit=${hitWall} x=${wallCar.x.toFixed(2)} vz=${wallCar.vz.toFixed(1)} yaw=${wallCar.yaw.toFixed(2)}`,
  )

  // Head-on bump into AI traffic vehicle.
  const trafficCar = createDriveState({ x: 0, y: 100, z: 38, yaw: 0 })
  trafficCar.vz = 15
  let hitVehicle = false
  for (let f = 0; f < 30; f++) {
    sim.step(trafficCar, { throttle: 0.4, brake: 0, steer: 0, handbrake: false }, env, 1 / 60)
    if (trafficCar.hadImpact && trafficCar.impact.kind === 'vehicle') hitVehicle = true
  }
  check(
    'AI vehicle collision emits vehicle impact and triggers stumble',
    hitVehicle && trafficCar.stumbleTimer > 0 && trafficCar.z < 44,
    `hit=${hitVehicle} stumble=${trafficCar.stumbleTimer.toFixed(2)} z=${trafficCar.z.toFixed(2)}`,
  )

  // Reset restores clean zero velocity.
  resetDriveState(trafficCar, { x: 0, y: 100, z: 10, yaw: 0 })
  check('resetDriveState zeroes velocity and timers', trafficCar.speedKmh === 0 && trafficCar.stumbleTimer === 0)

  // Deep water with lake bed floats initially, floods progressively, pitches nose-down, and auto-resets after ~4.5-5.5 s.
  const wetCar = createDriveState({ x: 80, y: 100, z: 50, yaw: 0 })
  wetCar.vz = 12
  const wetEnv: DriveEnv = {
    ...env,
    terrainHeight: () => 100,
    waterHeight: null,
    waterBed: (_x, _z, out) => {
      out.surfaceY = 100
      out.bedY = 97
    },
  }
  let sawFloating = false
  let resetAtSec = -1
  let floodAt2s = 0
  let resetAt2s = false
  let minPitchWhileFlooding = 0
  for (let f = 0; f < 60 * 6.5; f++) {
    sim.step(wetCar, { throttle: 0.4, brake: 0, steer: 0, handbrake: false }, wetEnv, 1 / 60)
    const t = (f + 1) / 60
    if (wetCar.floating) sawFloating = true
    if (wetCar.pitch < minPitchWhileFlooding) minPitchWhileFlooding = wetCar.pitch
    if (f === 119) {
      floodAt2s = wetCar.floodLevel
      resetAt2s = wetCar.needsAutoReset
    }
    if (resetAtSec < 0 && wetCar.needsAutoReset) resetAtSec = t
  }
  check(
    'deep lake entry splashes, floats initially, floods progressively, pitches nose-down, and resets after ~4.5-5.5 s',
    wetCar.waterEntryCount > 0 &&
      sawFloating &&
      floodAt2s > 0.35 &&
      floodAt2s < 0.85 &&
      !resetAt2s &&
      minPitchWhileFlooding < -0.12 &&
      wetCar.y < 98.8 &&
      resetAtSec >= 4.2 &&
      resetAtSec <= 5.8,
    `entry=${wetCar.waterEntryCount} float=${sawFloating} flood2s=${floodAt2s.toFixed(2)} minPitch=${minPitchWhileFlooding.toFixed(2)} y=${wetCar.y.toFixed(2)} resetAt=${resetAtSec.toFixed(2)}s`,
  )

  // Shallow alpine river fording (0.45 m): car drives through with realistic drag and never triggers auto-reset.
  const riverCar = createDriveState({ x: 80, y: 99.55, z: 50, yaw: 0 })
  riverCar.vz = 8
  for (let i = 0; i < 4; i++) riverCar.wheels[i]!.omega = 8 / GR86_CONFIG.wheelRadius
  const riverEnv: DriveEnv = {
    ...env,
    terrainHeight: () => 99.55,
    waterHeight: null,
    waterBed: (_x, _z, out) => {
      out.surfaceY = 100
      out.bedY = 99.55
    },
  }
  for (let f = 0; f < 60 * 3; f++) {
    sim.step(riverCar, { throttle: 0.9, brake: 0, steer: 0, handbrake: false }, riverEnv, 1 / 60)
  }
  check(
    'shallow river fording (0.45 m) stays driveable with drag and zero auto-reset after 3 s',
    !riverCar.needsAutoReset &&
      riverCar.floodLevel === 0 &&
      riverCar.waterDepth > 0.35 &&
      riverCar.waterDepth < 0.65 &&
      riverCar.forwardSpeed > 1.8 &&
      riverCar.z > 58,
    `vFwd=${riverCar.forwardSpeed.toFixed(2)}m/s z=${riverCar.z.toFixed(1)} depth=${riverCar.waterDepth.toFixed(2)}m flood=${riverCar.floodLevel.toFixed(2)}`,
  )

  // Airborne drop follows ballistic arc and detects hard landing.
  const jumpCar = createDriveState({ x: 80, y: 110, z: 50, yaw: 0 })
  const jumpEnv: DriveEnv = { ...env, terrainHeight: () => 100 }
  let sawHardLanding = false
  let minBodyHeave = 0
  for (let f = 0; f < 60 * 2; f++) {
    sim.step(jumpCar, { throttle: 0, brake: 0, steer: 0, handbrake: false }, jumpEnv, 1 / 60)
    if (jumpCar.hardLanding > 0.2) sawHardLanding = true
    if (jumpCar.bodyHeave < minBodyHeave) minBodyHeave = jumpCar.bodyHeave
  }
  const jumpSnd = createDriveSoundParams()
  computeDriveSound(jumpCar, jumpSnd)
  check(
    'airborne drop lands with hydraulic compression and landing sound',
    sawHardLanding && minBodyHeave < -0.02 && jumpSnd.landingCount > 0 && jumpSnd.landingIntensity > 0.2 && Math.abs(jumpCar.y - 100) < 0.3,
    `y=${jumpCar.y.toFixed(2)} heave=${minBodyHeave.toFixed(3)} landings=${jumpSnd.landingCount}`,
  )

  // Steep 30-degree off-road mountain slope must slow the 2WD coupe down instead of climbing effortlessly.
  const climbCar = createDriveState({ x: 80, y: 100, z: 50, yaw: 0 })
  climbCar.vz = 15
  climbCar.forwardSpeed = 15
  const steepEnv: DriveEnv = { ...env, terrainHeight: (_x, z) => 100 + (z - 50) * Math.tan(Math.PI / 6) }
  for (let f = 0; f < 60 * 5; f++) {
    sim.step(climbCar, { throttle: 1, brake: 0, steer: 0, handbrake: false }, steepEnv, 1 / 60)
  }
  check(
    'steep 30-degree off-road mountain slope stalls the 2WD coupe',
    climbCar.forwardSpeed < 2.0,
    `vFwd=${climbCar.forwardSpeed.toFixed(2)} m/s`,
  )

  // Stopped car on a 7% mountain slope must stay 100% static (no creep, no pitch/roll rocking).
  const slopeCar = createDriveState({ x: 80, y: 100, z: 50, yaw: 0 })
  const slopeEnv: DriveEnv = { ...env, terrainHeight: (_x, z) => 100 + (z - 50) * 0.07 }
  for (let f = 0; f < 60; f++) {
    sim.step(slopeCar, { throttle: 0, brake: 0, steer: 0, handbrake: false }, slopeEnv, 1 / 60)
  }
  const restX = slopeCar.x
  const restY = slopeCar.y
  const restZ = slopeCar.z
  let maxDrift = 0
  let maxBodyRock = 0
  for (let f = 0; f < 120; f++) {
    sim.step(slopeCar, { throttle: 0, brake: 0, steer: 0, handbrake: false }, slopeEnv, 1 / 60)
    maxDrift = Math.max(maxDrift, Math.hypot(slopeCar.x - restX, slopeCar.z - restZ), Math.abs(slopeCar.y - restY))
    maxBodyRock = Math.max(maxBodyRock, Math.abs(slopeCar.bodyPitch), Math.abs(slopeCar.bodyRoll))
  }
  check(
    'stopped car on 7% mountain slope stays completely static',
    maxDrift < 0.001 && maxBodyRock < 0.002,
    `drift=${maxDrift.toFixed(4)} rock=${maxBodyRock.toFixed(4)}`,
  )

  // Meadow (grass) straight launch & cornering stability: planted and controllable without wild icy spin-out.
  const meadowEnv: DriveEnv = {
    surface: new RoadSurfaceIndex([]),
    terrainHeight: () => 100,
    waterHeight: null,
    solidsNear: null,
    weather: 'clear',
    season: 'summer',
  }
  const meadowCar = createDriveState({ x: 0, y: 100, z: 0, yaw: 0 })
  let maxStraightYawErr = 0
  for (let f = 0; f < 60 * 3; f++) {
    sim.step(meadowCar, { throttle: 1, brake: 0, steer: 0, handbrake: false }, meadowEnv, 1 / 60)
    if (Math.abs(meadowCar.yaw) > maxStraightYawErr) maxStraightYawErr = Math.abs(meadowCar.yaw)
  }
  const launchKmh = meadowCar.speedKmh
  let maxMeadowLatSpeed = 0
  let maxMeadowYawRate = 0
  for (let f = 0; f < 60 * 2.5; f++) {
    sim.step(meadowCar, { throttle: 0.85, brake: 0, steer: 0.65, handbrake: false }, meadowEnv, 1 / 60)
    if (Math.abs(meadowCar.lateralSpeed) > maxMeadowLatSpeed) maxMeadowLatSpeed = Math.abs(meadowCar.lateralSpeed)
    if (Math.abs(meadowCar.yawRate) > maxMeadowYawRate) maxMeadowYawRate = Math.abs(meadowCar.yawRate)
  }
  check(
    'meadow (grass) launch and cornering stay planted and controllable without spinning out',
    meadowCar.surface === 'grass' &&
      launchKmh > 30 &&
      maxStraightYawErr < 0.04 &&
      meadowCar.yaw > 0.45 &&
      meadowCar.yaw < 2.8 &&
      maxMeadowLatSpeed < 3.2 &&
      maxMeadowYawRate < 1.4 &&
      meadowCar.forwardSpeed > 6,
    `launch=${launchKmh.toFixed(1)}km/h yaw=${meadowCar.yaw.toFixed(2)} maxLat=${maxMeadowLatSpeed.toFixed(2)}m/s maxYawRate=${maxMeadowYawRate.toFixed(2)}`,
  )

  // Handbrake on meadow still allows intentional controlled drift when desired.
  const hbMeadowCar = createDriveState({ x: 0, y: 100, z: 0, yaw: 0 })
  hbMeadowCar.vz = 14
  for (let i = 0; i < 4; i++) hbMeadowCar.wheels[i]!.omega = 14 / GR86_CONFIG.wheelRadius
  let maxHbLat = 0
  for (let f = 0; f < 55; f++) {
    sim.step(hbMeadowCar, { throttle: 0.4, brake: 0, steer: 0.8, handbrake: true }, meadowEnv, 1 / 60)
    if (Math.abs(hbMeadowCar.lateralSpeed) > maxHbLat) maxHbLat = Math.abs(hbMeadowCar.lateralSpeed)
  }
  check(
    'handbrake on meadow bypasses stability and initiates intentional slide',
    maxHbLat > 2.2 && hbMeadowCar.yaw > 0.4,
    `maxHbLat=${maxHbLat.toFixed(2)}m/s yaw=${hbMeadowCar.yaw.toFixed(2)}`,
  )

  // Climbable 3D rock dome (0.65 m tall boulder): smoothly lifts & articulates suspension without brick-walling or launching.
  const rockCar = createDriveState({ x: 0, y: 100, z: 0, yaw: 0 })
  rockCar.vz = 7.5
  for (let i = 0; i < 4; i++) rockCar.wheels[i]!.omega = 7.5 / GR86_CONFIG.wheelRadius
  const rockEnv: DriveEnv = {
    surface: new RoadSurfaceIndex([]),
    terrainHeight: () => 100,
    waterHeight: null,
    solidsNear: null,
    rocksNear: (_x, _z, _reach, out) => {
      // Single climbable rock dome ahead at (0, 100, 10), radius 1.8 x 0.65 x 1.8 m.
      out.push(0, 100, 10, 1.8, 0.65, 1.8, 0.3)
    },
    weather: 'clear',
    season: 'summer',
  }
  let peakRockY = 100
  let maxRockVy = 0
  let sawRockSurface = false
  let maxRockPitch = 0
  for (let f = 0; f < 60 * 3.5; f++) {
    sim.step(rockCar, { throttle: 0.75, brake: 0, steer: 0, handbrake: false }, rockEnv, 1 / 60)
    if (rockCar.y > peakRockY) peakRockY = rockCar.y
    if (rockCar.vy > maxRockVy) maxRockVy = rockCar.vy
    if (Math.abs(rockCar.pitch) > maxRockPitch) maxRockPitch = Math.abs(rockCar.pitch)
    for (let i = 0; i < 4; i++) {
      if (rockCar.wheels[i]!.surface === 'rock') sawRockSurface = true
    }
  }
  check(
    'climbable 0.65 m rock dome lifts and articulates suspension smoothly without brick-walling or launching',
    sawRockSurface &&
      peakRockY > 100.38 &&
      peakRockY < 101.2 &&
      maxRockVy < 2.6 &&
      maxRockPitch > 0.08 &&
      rockCar.z > 14,
    `peakY=${peakRockY.toFixed(2)} maxVy=${maxRockVy.toFixed(2)} maxPitch=${maxRockPitch.toFixed(2)} endZ=${rockCar.z.toFixed(1)}`,
  )

  // Moving train car registered as SOLID_WALL: car rebounds with off-center yaw kick, smooth scrape, bounded vy, zero train recoil.
  const trainBoxes = new FixedBoxes()
  // Train car running alongside the lane (z in [4, 28], side wall at x = 1.25).
  trainBoxes.add(SOLID_WALL, 2.6, 100, 16, 0, 1, 12.0, 1.35, 3.6)
  const trainEnv: DriveEnv = {
    surface: surfaceIndex,
    terrainHeight: flatTerrain,
    waterHeight: null,
    solidsNear: trainBoxes.layer,
    weather: 'clear',
    season: 'summer',
  }
  const trainCar = createDriveState({ x: 0.2, y: 100, z: 8, yaw: 0.32 })
  trainCar.vx = Math.sin(0.32) * 18
  trainCar.vz = Math.cos(0.32) * 18
  let hitTrain = false
  let trainImpactKind: 'wall' | 'vehicle' | '' = ''
  let maxTrainVy = 0
  let minTrainYawRate = 0
  for (let f = 0; f < 50; f++) {
    sim.step(trainCar, { throttle: 0.4, brake: 0, steer: 0, handbrake: false }, trainEnv, 1 / 60)
    if (trainCar.hadImpact) {
      hitTrain = true
      trainImpactKind = trainCar.impact.kind
    }
    if (trainCar.vy > maxTrainVy) maxTrainVy = trainCar.vy
    if (trainCar.yawRate < minTrainYawRate) minTrainYawRate = trainCar.yawRate
  }
  check(
    'train SOLID_WALL collision rebounds player car with yaw kick, wall-scrape, bounded vy, and zero train recoil',
    hitTrain &&
      trainImpactKind === 'wall' &&
      trainCar.x < 1.25 &&
      minTrainYawRate < -0.25 &&
      trainCar.vz > 5 &&
      maxTrainVy <= 1.25,
    `kind=${trainImpactKind} x=${trainCar.x.toFixed(2)} minYawRate=${minTrainYawRate.toFixed(2)} vz=${trainCar.vz.toFixed(1)} maxVy=${maxTrainVy.toFixed(2)}`,
  )
}

// 5. Weather grip, camera views, and audio parameter mapping.
{
  const dryGrip = weatherGripMultiplier('clear', 'summer')
  const snowGrip = weatherGripMultiplier('snow', 'winter')
  check('winter snow grip is significantly lower than dry summer', snowGrip < dryGrip * 0.55, `dry=${dryGrip} snow=${snowGrip.toFixed(2)}`)

  const cam = createDriveCameraState()
  const car = createDriveState({ x: 0, y: 100, z: 10, yaw: 0 })
  car.vz = 25
  car.forwardSpeed = 25
  car.speedKmh = 90
  car.rpm = 5200
  car.rpmNorm = 0.66
  car.throttleOut = 0.9
  car.driftSlip = 0.6

  triggerDriveCameraShake(cam, 0.8)
  stepDriveCamera(cam, car, 1 / 60, () => 101.5)
  check('chase camera respects ground clearance', cam.y >= 101.5 + 0.4, `camY=${cam.y.toFixed(2)}`)
  check('camera cycles chase -> hood -> bumper -> chase', cycleDriveCamView(cam) === 'hood' && cycleDriveCamView(cam) === 'bumper' && cycleDriveCamView(cam) === 'chase')

  const snd = createDriveSoundParams()
  computeDriveSound(car, snd)
  check(
    'sound mapping produces valid engine pitch, squeal, and wind',
    snd.engineFreqHz > 100 && snd.squealGain > 0.2 && snd.windGain > 0.2,
    `freq=${snd.engineFreqHz.toFixed(0)}Hz squeal=${snd.squealGain.toFixed(2)} wind=${snd.windGain.toFixed(2)}`,
  )
}

// 6. Regression: dry & rain full-throttle launches maintain high grip, smooth gear shifts, and zero wheel oscillation.
{
  for (const weather of ['clear', 'rain'] as const) {
    const sim = new DriveSimulation()
    const st = createDriveState({ x: 0, y: 100, z: 10, yaw: 0 })
    const env: DriveEnv = {
      surface: surfaceIndex,
      terrainHeight: flatTerrain,
      waterHeight: null,
      solidsNear: null,
      weather,
      season: 'summer',
    }
    let minGrip = 1
    let maxFrontSlip = 0
    let gearDownshifts = 0
    let prevGear = 1
    let timeTo80 = -1
    const dt = 1 / 60
    for (let f = 0; f < 60 * 7; f++) {
      sim.step(st, { throttle: 1, brake: 0, steer: 0, handbrake: false }, env, dt)
      if (st.gripNorm < minGrip) minGrip = st.gripNorm
      maxFrontSlip = Math.max(maxFrontSlip, st.wheels[0]!.slip, st.wheels[1]!.slip)
      if (st.gear < prevGear) gearDownshifts++
      prevGear = st.gear
      if (timeTo80 < 0 && st.speedKmh >= 80) timeTo80 = (f + 1) * dt
    }
    const minGripReq = weather === 'clear' ? 0.78 : 0.65
    check(
      `${weather} asphalt full-throttle launch (0-80 km/h) stays planted with monotonic gears`,
      timeTo80 > 2.5 && timeTo80 < 6.8 && minGrip >= minGripReq && maxFrontSlip < 0.15 && gearDownshifts === 0,
      `t80=${timeTo80.toFixed(2)}s minGrip=${Math.round(minGrip * 100)}% frontSlip=${maxFrontSlip.toFixed(3)} downshifts=${gearDownshifts}`,
    )
  }
}

// 7. Regression: high-speed collision with moving oncoming traffic car next to a steep hillside
// never launches vertically, never flips upside down, and never floats/accelerates in mid-air.
{
  const hillside = (x: number, _z: number) => (x > 4.0 ? 100 + Math.min(8, (x - 4.0) * 1.8) : 99.8)
  let npcZ = 35
  const movingNpc: DriveEnv['solidsNear'] = (_x, z, reach, out) => {
    if (Math.abs(npcZ - z) < reach + 3) {
      out.box(SOLID_VEHICLE, 1, 1.5, 100, npcZ, 0, -1, 2.25, 0.95, 1.5)
    }
  }
  const sim = new DriveSimulation()
  const st = createDriveState({ x: 2.2, y: 100, z: 20, yaw: 0 })
  st.vz = 22
  for (let i = 0; i < 4; i++) st.wheels[i]!.omega = 22 / GR86_CONFIG.wheelRadius
  const env: DriveEnv = {
    surface: surfaceIndex,
    terrainHeight: hillside,
    waterHeight: null,
    solidsNear: movingNpc,
    weather: 'clear',
    season: 'summer',
  }
  let maxY = 100
  let maxVy = 0
  let maxAir = 0
  let maxPitch = 0
  let maxRoll = 0
  let allFinite = true
  for (let f = 0; f < 300; f++) {
    npcZ -= 15 / 60
    sim.step(st, { throttle: 0.5, brake: 0, steer: 0, handbrake: false }, env, 1 / 60)
    if (st.y > maxY) maxY = st.y
    if (st.vy > maxVy) maxVy = st.vy
    if (st.airTime > maxAir) maxAir = st.airTime
    if (Math.abs(st.pitch) > maxPitch) maxPitch = Math.abs(st.pitch)
    if (Math.abs(st.roll) > maxRoll) maxRoll = Math.abs(st.roll)
    if (!Number.isFinite(st.x) || !Number.isFinite(st.y) || !Number.isFinite(st.z) || !Number.isFinite(st.vy)) {
      allFinite = false
    }
  }
  check(
    'oncoming traffic collision near steep hillside stays grounded with no launch or upside-down flip',
    allFinite && maxY - 100 < 1.5 && maxVy < 3.0 && maxAir < 0.3 && maxPitch < 0.7 && maxRoll < 0.7,
    `lift=${(maxY - 100).toFixed(2)}m maxVy=${maxVy.toFixed(2)} air=${maxAir.toFixed(2)}s maxP=${maxPitch.toFixed(2)} maxR=${maxRoll.toFixed(2)}`,
  )
}

// 8. Steep 12% Bernina Pass uphill climb, brake to zero, reverse maneuver, and snow/mud off-road sanity.
{
  const hillRoad = makeStraightRoad(400, 2.5, 0.12, 0, 100)
  const hillIdx = new RoadSurfaceIndex([hillRoad])
  const sim = new DriveSimulation()
  const st = createDriveState({ x: 0, y: 101.2, z: 10, yaw: 0 })
  const env: DriveEnv = {
    surface: hillIdx,
    terrainHeight: (_x, z) => 100 + z * 0.12 - 0.5,
    waterHeight: null,
    solidsNear: null,
    weather: 'clear',
    season: 'summer',
  }
  // Settle parked car onto the 12% slope before launching uphill.
  for (let f = 0; f < 30; f++) {
    sim.step(st, { throttle: 0, brake: 0, steer: 0, handbrake: false }, env, 1 / 60)
  }
  let minHillGrip = 1
  for (let f = 0; f < 60 * 5; f++) {
    sim.step(st, { throttle: 1, brake: 0, steer: 0, handbrake: false }, env, 1 / 60)
    if (st.gripNorm < minHillGrip) minHillGrip = st.gripNorm
  }
  const peakHillKmh = st.speedKmh
  // Brake to full stop on 12% hill, then hold brake to engage reverse.
  for (let f = 0; f < 60 * 4; f++) {
    sim.step(st, { throttle: 0, brake: 1, steer: 0, handbrake: false }, env, 1 / 60)
  }
  const cam = createDriveCameraState()
  for (let f = 0; f < 60; f++) {
    sim.step(st, { throttle: 0, brake: 1, steer: 0, handbrake: false }, env, 1 / 60)
    stepDriveCamera(cam, st, 1 / 60, null)
  }
  check(
    '12% Bernina Pass uphill climb reaches > 50 km/h cleanly, then reverses without camera whip',
    peakHillKmh > 50 && minHillGrip >= 0.7 && st.gear === -1 && st.forwardSpeed < -3.0 && Math.abs(cam.followYaw - st.yaw) < 0.25,
    `hillKmh=${peakHillKmh.toFixed(1)} minGrip=${Math.round(minHillGrip * 100)}% gear=${st.gear} revV=${st.forwardSpeed.toFixed(1)} camYawErr=${Math.abs(cam.followYaw - st.yaw).toFixed(2)}`,
  )

  // Snow and mud off-road traction + Bekker-Wong sinkage sanity.
  for (const cond of [
    { label: 'snow', weather: 'snow' as const, season: 'winter' as const },
    { label: 'mud', weather: 'rain' as const, season: 'summer' as const },
  ]) {
    const offCar = createDriveState({ x: 80, y: 100, z: 50, yaw: 0 })
    const offEnv: DriveEnv = {
      surface: new RoadSurfaceIndex([]),
      terrainHeight: () => 100,
      waterHeight: null,
      solidsNear: null,
      weather: cond.weather,
      season: cond.season,
    }
    for (let f = 0; f < 60 * 4; f++) {
      sim.step(offCar, { throttle: 0.85, brake: 0, steer: 0, handbrake: false }, offEnv, 1 / 60)
    }
    const finite = Number.isFinite(offCar.x) && Number.isFinite(offCar.y) && Number.isFinite(offCar.speedKmh)
    const sinkMm = offCar.wheels[2]!.sinkage * 1000
    check(
      `off-road ${cond.label} drives cleanly with Bekker-Wong sinkage and no stall/NaN`,
      finite && offCar.surface === cond.label && offCar.speedKmh > 12 && offCar.speedKmh < 85 && sinkMm > 10,
      `surf=${offCar.surface} kmh=${offCar.speedKmh.toFixed(1)} sink=${sinkMm.toFixed(1)}mm grip=${Math.round(offCar.gripNorm * 100)}%`,
    )
  }
}

// 9. Real Bernina WorldData driving verification (St. Moritz, Ospizio Bernina, Poschiavo, Brusio/Tirano)
// across clear, rain, winter snow, and village streets.
{
  const fetchBytes = async (path: string): Promise<ArrayBuffer> => {
    const buffer = readFileSync(`public${path}`)
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
  }
  const data = await loadWorldData(fetchBytes)
  const realSurf = new RoadSurfaceIndex(data.roads.pieces, data.line)
  if (data.streets) realSurf.indexStreets(data.streets)
  const heightAt = (x: number, z: number) => data.field.sampleHeight(x, z)
  const waterAt = lakeSurfaceAt(data.atlas)

  const openPieces = data.roads.pieces.filter((p) => p.n >= 30 && !(p.flags[10]! & (ROAD_FLAG.tunnel | ROAD_FLAG.passage)))
  openPieces.sort((a, b) => a.z[10]! - b.z[10]!)
  const sections = [
    { name: 'St. Moritz', piece: openPieces[0]! },
    { name: 'Ospizio Bernina', piece: openPieces[Math.floor(openPieces.length * 0.35)]! },
    { name: 'Poschiavo', piece: openPieces[Math.floor(openPieces.length * 0.65)]! },
    { name: 'Brusio/Tirano', piece: openPieces[openPieces.length - 1]! },
  ]

  const sampleScratch = createSurfaceSample()
  for (const cond of [
    { label: 'clear', weather: 'clear' as const, season: 'summer' as const, minGripReq: 0.78, minSpeedKmh: 60 },
    { label: 'rain', weather: 'rain' as const, season: 'summer' as const, minGripReq: 0.68, minSpeedKmh: 52 },
    { label: 'winter snow', weather: 'snow' as const, season: 'winter' as const, minGripReq: 0.42, minSpeedKmh: 28 },
  ]) {
    let worstGrip = 1
    let worstLiftVy = 0
    let worstOff = 0
    let slowestMax = Infinity
    for (const sec of sections) {
      const p = sec.piece
      const idx = 8
      const tx = p.tx[idx]!
      const tz = p.tz[idx]!
      const lane = p.lane[idx]!
      const sim = new DriveSimulation()
      const st = createDriveState({
        x: p.x[idx]! - tz * lane,
        y: p.y[idx]!,
        z: p.z[idx]! + tx * lane,
        yaw: Math.atan2(tx, tz),
      })
      const env: DriveEnv = {
        surface: realSurf,
        terrainHeight: heightAt,
        waterHeight: waterAt,
        landCover: data.landCover,
        snowLineY: 2350,
        solidsNear: null,
        weather: cond.weather,
        season: cond.season,
      }
      // Settle onto local road grade before driving off.
      for (let f = 0; f < 15; f++) {
        sim.step(st, { throttle: 0, brake: 0, steer: 0, handbrake: false }, env, 1 / 60)
      }
      let secMaxKmh = 0
      for (let f = 0; f < 240; f++) {
        realSurf.sample(st.x, st.z, st.y, heightAt, waterAt, sampleScratch)
        let steer = 0
        if (sampleScratch.onRoad) {
          const roadYaw = Math.atan2(sampleScratch.tx, sampleScratch.tz)
          let yawErr = roadYaw - st.yaw
          while (yawErr > Math.PI) yawErr -= Math.PI * 2
          while (yawErr < -Math.PI) yawErr += Math.PI * 2
          steer = Math.max(-0.8, Math.min(0.8, yawErr * 2.2 - (lane - sampleScratch.lateralOffset) * 0.12))
        }
        const targetKmh = cond.weather === 'snow' ? 50 : 75
        sim.step(st, { throttle: st.speedKmh < targetKmh ? 0.9 : 0.3, brake: 0, steer, handbrake: false }, env, 1 / 60)
        if (!st.offRoad && st.gripNorm < worstGrip) worstGrip = st.gripNorm
        if (st.offRoad) worstOff++
        if (st.vy > worstLiftVy) worstLiftVy = st.vy
        if (st.speedKmh > secMaxKmh) secMaxKmh = st.speedKmh
      }
      if (secMaxKmh < slowestMax) slowestMax = secMaxKmh
    }
    check(
      `real Bernina highway driving (${cond.label}) stays planted across all 4 pass sections`,
      worstGrip >= cond.minGripReq && worstLiftVy < 1.5 && worstOff === 0 && slowestMax > cond.minSpeedKmh,
      `minGrip=${Math.round(worstGrip * 100)}% maxVy=${worstLiftVy.toFixed(2)} slowest=${slowestMax.toFixed(1)} km/h off=${worstOff}`,
    )
  }
}

if (failures > 0) {
  console.error(`\n${failures} drive test(s) failed.`)
  process.exit(1)
}
console.log('\nAll drive tests passed.')
