// Engine binding for Drive Mode: coordinates entering/exiting car mode with
// FlightSystem, CamerasSystem, and BirdSystem, updates reactive HUD telemetry,
// and exposes window.__drive for visual checks and browser tests.
import type { DriveCamView } from '../../drive/config'
import type { DriveInput } from '../../drive/physics'
import type { RoadPose } from '../../drive/surface'
import { WORLD } from '../../geo'
import type { CamerasSystem } from '../../systems/cameras'
import { DriveSystem, type DriveReadout } from '../../systems/drive'
import type { FlightSystem } from '../../systems/flight'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'

export interface DriveDebug {
  enter(): void
  exit(): void
  place(x: number, y: number, z: number, yaw?: number): void
  input(input: DriveInput | null): void
  camera(view: DriveCamView): void
  reset(): void
  state(): DriveReadout
}

declare global {
  interface Window {
    __drive?: DriveDebug
  }
}

export interface DriveBindingHandle extends SystemBinding<DriveSystem> {
  exitDrive(): void
}

export function driveBinding(
  inputs: BindingInputs,
  flight: FlightSystem,
  cameras: CamerasSystem,
  exitEagle: () => void,
  onVehicleImpact?: (id: number, vx: number, vz: number, yawRate: number) => void,
  onCarHazard?: (x: number, z: number, active: boolean) => void,
): DriveBindingHandle {
  const drive = new DriveSystem({
    weather: () => state.weather,
    season: () => state.season,
    dayTime: () => state.dayTime,
    isBlocked: () => state.paused || state.photoMode,
    onVehicleImpact,
    onCarHazard,
  })

  let enterToken = 0
  let pendingPose: RoadPose | null = null

  function activateDriveNow(): void {
    if (drive.isActive()) return
    // Exit eagle mode, intro, follow, or ride cleanly before taking over the camera.
    if (state.eagle) exitEagle()
    cameras.endIntro()
    cameras.followAtOnce(false)
    if (cameras.read().mode !== 'fly') cameras.select('fly')
    flight.park(true)
    const flyer = flight.shared?.flyer
    const nearX = flyer ? flyer.position.x : 0
    const nearZ = flyer ? flyer.position.z : 0
    const preferYaw = flyer ? Math.atan2(-Math.sin(flyer.heading), -Math.cos(flyer.heading)) : 0
    drive.setActive(true, nearX, nearZ, preferYaw)
    if (pendingPose) {
      drive.place(pendingPose)
      pendingPose = null
    }
    state.camera = 'drive'
  }

  function enterDrive(): void {
    if (drive.isActive()) return
    if (drive.isModelReady()) {
      activateDriveNow()
      return
    }
    // Wait until gr86.glb is loaded before switching the camera so the car appears on frame 1.
    const token = ++enterToken
    void drive.preload().then((ok) => {
      if (!ok || token !== enterToken || drive.isActive()) return
      activateDriveNow()
    })
  }

  function exitDrive(unparkFlight = true): void {
    enterToken++
    pendingPose = null
    if (!drive.isActive()) return
    const r = drive.readout()
    drive.setActive(false)
    // Carry the flyer to the car's position so exiting to Flight/Eagle resumes seamlessly.
    const flyer = flight.shared?.flyer
    if (flyer) {
      flyer.teleport(r.x, r.y + 8, r.z, Math.atan2(-Math.sin(r.yaw), -Math.cos(r.yaw)), -0.1)
    }
    if (unparkFlight) flight.park(false)
    if (state.camera === 'drive') state.camera = 'fly'
  }

  const debug: DriveDebug = {
    enter: () => enterDrive(),
    exit: () => exitDrive(true),
    place: (x: number, y: number, z: number, yaw = 0) => {
      const pose: RoadPose = { x, y, z, yaw }
      if (!drive.isActive()) {
        pendingPose = pose
        enterDrive()
        return
      }
      drive.place(pose)
    },
    input: (inp: DriveInput | null) => drive.setScriptedInput(inp),
    camera: (view: DriveCamView) => drive.setCameraView(view),
    reset: () => drive.requestReset(),
    state: () => drive.readout(),
  }
  window.__drive = debug

  let startedFromUrl = inputs.options.camera === 'drive'

  return {
    system: drive,
    exitDrive: () => exitDrive(false),
    command(command) {
      switch (command.name) {
        case 'camera':
          if (command.camera === 'drive') {
            enterDrive()
            return true
          }
          enterToken++
          pendingPose = null
          return false
        case 'drive': {
          const want = command.on ?? !drive.isActive()
          if (want) enterDrive()
          else exitDrive(true)
          return true
        }
        case 'driveCamera':
          if (command.view) drive.setCameraView(command.view)
          else drive.cycleCamera()
          return true
        case 'driveReset':
          drive.requestReset()
          return true
        default:
          return false
      }
    },
    shot(next) {
      if (next.camera === 'drive') enterDrive()
      else if (drive.isActive()) exitDrive(next.camera === 'fly')
    },
    writeState() {
      // Honor ?cam=drive once the engine is initialized and ready.
      if (startedFromUrl && state.ready) {
        startedFromUrl = false
        enterDrive()
      }
      // If eagle mode was activated while driving, yield cleanly and unpark flight.
      if (drive.isActive() && state.eagle) {
        exitDrive(true)
        return
      }
      const r = drive.readout()
      if (r.active) {
        state.camera = 'drive'
        state.speed = r.speedKmh
        state.altitude = Math.round(r.y + WORLD.elevationOffset)
        state.altitudeAboveGround = 0
      }
      state.driveSpeedKmh = r.speedKmh
      state.driveGear = r.gear
      state.driveRpmNorm = r.rpmNorm
      state.driveCamView = r.camView
      state.driveOffRoad = r.offRoad
      state.driveFlipped = r.flipped
      state.driveResetting = r.resetting
      state.driveResetFade = r.resetFade
      state.driveGripPct = Math.round(r.gripNorm * 100)
      state.driveSurface = r.surface
      state.driveWheelGripFL = r.wheelGrip[0]
      state.driveWheelGripFR = r.wheelGrip[1]
      state.driveWheelGripRL = r.wheelGrip[2]
      state.driveWheelGripRR = r.wheelGrip[3]
    },
    dispose() {
      enterToken++
      pendingPose = null
      delete window.__drive
      if (state.camera === 'drive') state.camera = 'fly'
    },
  }
}
