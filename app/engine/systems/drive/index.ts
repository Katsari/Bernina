// Drive Mode 3D engine system: lazy-loads public/models/cars/gr86.glb,
// applies TSL gouache car materials, runs the 4-wheel raycast simulation,
// animates wheel steering/spin/suspension, drives chase/hood/bumper cameras,
// handles 0.3 s road resets, and feeds telemetry to HUD and audio.
import {
  Group,
  Mesh,
  SphereGeometry,
  Vector3,
  type Object3D,
  type Texture,
  type Vector4,
} from 'three/webgpu'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { Season, Weather } from '../../api/state'
import {
  applyDriveOrbit,
  createDriveCameraState,
  cycleDriveCamView,
  stepDriveCamera,
  triggerDriveCameraShake,
  type DriveCameraState,
} from '../../drive/camera'
import { GR86_CONFIG, type DriveCamView, type DriveSurfaceKind } from '../../drive/config'
import {
  createDriveState,
  DriveSimulation,
  resetDriveState,
  type DriveEnv,
  type DriveInput,
  type DriveState,
} from '../../drive/physics'
import { computeDriveSound, createDriveSoundParams, type DriveSoundParams } from '../../drive/sound'
import { RoadSurfaceIndex, type RoadPose, type WaterBedSampler } from '../../drive/surface'
import {
  createCarHeadlightBulbMaterial,
  createCarLogoMaterial,
  createCarMaterials,
  type CarMaterialSet,
} from '../../materials/nodes/car'
import { CAR_TRACK_STAMPS } from '../../lighting/frame-uniforms'
import { lakeSurfaceAt } from '../../underwater/view'
import { ATLAS_METRES } from '../../water/depth-atlas'
import { waterAt as riverWaterAt } from '../../water/rivers'
import type { SolidLayer } from '../../solid-boxes'
import type { FrameContext, System, SystemContext } from '../system'
import { DriveEffects } from './effects'

const MODEL_URL = '/models/cars/gr86.glb'
const DECODER_PATH = '/draco/'

export interface DriveReadout {
  active: boolean
  speedKmh: number
  gear: number
  rpmNorm: number
  camView: DriveCamView
  offRoad: boolean
  flipped: boolean
  resetting: boolean
  resetFade: number
  gripNorm: number
  surface: DriveSurfaceKind
  wheelGrip: [number, number, number, number]
  wheelSlip: [number, number, number, number]
  x: number
  y: number
  z: number
  yaw: number
}

export interface DriveWeatherReader {
  weather(): Weather
  season(): Season
  dayTime(): number
  isBlocked?(): boolean
  onVehicleImpact?: (id: number, vx: number, vz: number, yawRate: number) => void
  onCarHazard?: (x: number, z: number, active: boolean) => void
}

interface WheelRig {
  steerPivot: Group
  spinGroup: Object3D
  baseY: number
}

export class DriveSystem implements System {
  readonly name = 'drive'

  private context: SystemContext | null = null
  private surface: RoadSurfaceIndex | null = null
  private waterAt: ((x: number, z: number) => number) | null = null
  private waterBedAt: WaterBedSampler | null = null
  private solidsNear: SolidLayer | null = null
  private rocksNear: ((x: number, z: number, reach: number, out: number[]) => void) | null = null
  private materials: CarMaterialSet | null = null
  private logoMat: ReturnType<typeof createCarLogoMaterial> | null = null
  private logoTex: Texture | null = null
  private bulbMat: ReturnType<typeof createCarHeadlightBulbMaterial> | null = null
  private effects: DriveEffects | null = null

  private readonly root = new Group()
  private readonly bodyGroup = new Group()
  private readonly wheelRigs: (WheelRig | null)[] = [null, null, null, null]

  private modelLoaded = false
  private modelLoading = false
  private modelWaiters: ((ok: boolean) => void)[] = []
  private disposed = false

  private active = false
  private readonly sim = new DriveSimulation()
  private readonly car: DriveState = createDriveState({ x: 0, y: 0, z: 0, yaw: 0 })
  private readonly camState: DriveCameraState = createDriveCameraState()
  private readonly soundParams: DriveSoundParams = createDriveSoundParams()
  private readonly input: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: false }
  private scriptedInput: DriveInput | null = null

  private resetPhase: 'idle' | 'out' | 'in' = 'idle'
  private resetTimer = 0
  private resetFade = 0
  private pendingResetPose: RoadPose | null = null

  // Keyboard & mouse state.
  private readonly keys = new Set<string>()
  private dragging = false
  private lastPointerX = 0
  private lastPointerY = 0
  private prevPadY = false
  private prevPadX = false

  private readonly tmpTarget = new Vector3()
  private readonly envScratch: DriveEnv = {
    surface: null as unknown as RoadSurfaceIndex,
    terrainHeight: () => 0,
    waterHeight: null,
    solidsNear: null,
    weather: 'clear',
    season: 'summer',
  }
  private readonly readoutScratch: DriveReadout = {
    active: false,
    speedKmh: 0,
    gear: 1,
    rpmNorm: 0,
    camView: 'chase',
    offRoad: false,
    flipped: false,
    resetting: false,
    resetFade: 0,
    gripNorm: 1,
    surface: 'asphalt',
    wheelGrip: [1, 1, 1, 1],
    wheelSlip: [0, 0, 0, 0],
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
  }
  private readonly soundSnapshot = { active: false, params: this.soundParams }
  private lastSeenBumpCount = 0
  private lastSeenWaterEntryCount = 0
  private streetsIndexed = false
  private trackCursor = 0
  private readonly lastTrackX = [0, 0, 0, 0]
  private readonly lastTrackZ = [0, 0, 0, 0]
  private readonly hasLastTrack = [false, false, false, false]
  private savedNear = 2.0
  private nearModified = false

  constructor(private readonly weatherReader: DriveWeatherReader) {
    this.root.name = 'drive_car_root'
    this.root.visible = false
  }

  async init(context: SystemContext): Promise<void> {
    this.context = context
    this.surface = new RoadSurfaceIndex(context.data.roads.pieces, context.data.line)
    this.waterAt = lakeSurfaceAt(context.data.atlas)
    const atlas = context.data.atlas
    const ribbons = context.data.ribbons
    this.waterBedAt = (x, z, out) => {
      const terrainY = context.heightAt(x, z)
      // Check lakes first using the real stamped terrain lakebed so the car rests ON the visible
      // bed and never sinks beneath opaque shoreline ground.
      const rects = atlas.rects
      for (let k = 0; k < rects.length; k++) {
        const r = rects[k]!
        if (x < r.x0 || z < r.z0 || x > r.x0 + (r.w - 1) * ATLAS_METRES || z > r.z0 + (r.h - 1) * ATLAS_METRES) continue
        const shore = atlas.shoreIn(k, x, z)
        if (shore > 0 && terrainY < r.surface - 0.03) {
          const bedY = Math.min(r.surface - 0.08, terrainY)
          if (r.surface > out.surfaceY) {
            out.surfaceY = r.surface
            out.bedY = bedY
          }
        }
      }
      // Check rivers and streams using the actual rendered ribbon surface Y and terrain bed
      // so the car wades visibly IN the river water instead of sinking beneath opaque ground.
      if (out.surfaceY === -Infinity && ribbons.length > 0) {
        const hit = riverWaterAt(ribbons, x, z, 0)
        if (hit) {
          const pos = hit.ribbon.geometry.getAttribute('position')
          const sy = pos ? pos.getY(hit.section * 2) : terrainY + 0.25
          if (sy > terrainY - 0.08) {
            const nomDepth = Math.min(0.55, Math.max(0.18, hit.ribbon.depth[hit.section]! * 0.65))
            out.surfaceY = sy
            out.bedY = Math.max(terrainY - 0.12, Math.min(terrainY, sy - nomDepth))
          }
        }
      }
    }
    this.solidsNear = (x, z, reach, out) => context.ground.solidsNear(x, z, reach, out)
    this.rocksNear = (x, z, reach, out) => context.ground.rocksNear(x, z, reach, out)
    this.effects = new DriveEffects(context.scene, context.uniforms)

    this.bodyGroup.name = 'car_sprung_body'
    this.root.add(this.bodyGroup)

    context.scene.add(this.root)
    this.bindEvents(context.canvas)
  }

  /** Enters or exits Drive Mode. When entering, spawns on the nearest road to (nearX, nearZ). */
  setActive(on: boolean, nearX?: number, nearZ?: number, preferYaw?: number): void {
    if (this.active === on) return
    this.active = on
    this.root.visible = on
    if (!on) {
      this.keys.clear()
      this.dragging = false
      this.resetPhase = 'idle'
      this.resetFade = 0
      this.effects?.clear()
      this.weatherReader.onCarHazard?.(0, 0, false)
      if (this.context) {
        this.context.uniforms.carHeadlightPos.value.w = 0
        this.context.uniforms.carShadowPos.value.w = 0
        this.context.uniforms.carTracksOn.value = 0
        const tracks = this.context.uniforms.carTracks.array as Vector4[]
        for (let i = 0; i < CAR_TRACK_STAMPS; i++) tracks[i]!.set(0, 0, 0, 0)
      }
      this.hasLastTrack.fill(false)
      this.restoreNear()
      return
    }

    this.ensureModelLoaded()
    const pose = this.findSpawnPose(nearX ?? 0, nearZ ?? 0, preferYaw)
    resetDriveState(this.car, pose)
    this.camState.initialized = false
    this.syncCarTransform()
  }

  isActive(): boolean {
    return this.active
  }

  isModelReady(): boolean {
    return this.modelLoaded
  }

  /** Preloads gr86.glb and resolves once the car meshes are attached and ready to draw. */
  preload(): Promise<boolean> {
    if (this.modelLoaded) return Promise.resolve(true)
    if (this.disposed) return Promise.resolve(false)
    this.ensureModelLoaded()
    return new Promise((resolve) => {
      this.modelWaiters.push(resolve)
    })
  }

  /** Teleports the car directly to a world pose (used by tests and review scripts). */
  place(pose: RoadPose): void {
    resetDriveState(this.car, pose)
    this.camState.initialized = false
    this.syncCarTransform()
  }

  /** Overrides player input while non-null (used by automated visual checks). */
  setScriptedInput(input: DriveInput | null): void {
    this.scriptedInput = input
  }

  cycleCamera(): DriveCamView {
    return cycleDriveCamView(this.camState)
  }

  setCameraView(view: DriveCamView): void {
    this.camState.view = view
  }

  /** Triggers a smooth 0.3 s fade reset onto the nearest open road lane. */
  requestReset(): void {
    if (!this.active || this.resetPhase !== 'idle') return
    this.pendingResetPose = this.findSpawnPose(this.car.x, this.car.z, this.car.yaw)
    this.resetPhase = 'out'
    this.resetTimer = 0
  }

  sound(): DriveSoundParams {
    return this.soundParams
  }

  soundSnapshotRead(): { active: boolean; params: DriveSoundParams } {
    this.soundSnapshot.active = this.active
    return this.soundSnapshot
  }

  readout(): DriveReadout {
    const r = this.readoutScratch
    r.active = this.active
    r.speedKmh = Math.round(this.car.speedKmh)
    r.gear = this.car.gear
    r.rpmNorm = this.car.rpmNorm
    r.camView = this.camState.view
    r.offRoad = this.car.offRoad
    r.flipped = this.car.flippedTimer > 0.5
    r.resetting = this.resetPhase !== 'idle'
    r.resetFade = this.resetFade
    r.gripNorm = this.car.gripNorm
    r.surface = this.car.surface
    for (let i = 0; i < 4; i++) {
      const w = this.car.wheels[i]!
      r.wheelGrip[i] = w.grip
      r.wheelSlip[i] = Math.min(1, w.slip)
    }
    r.x = this.car.x
    r.y = this.car.y
    r.z = this.car.z
    r.yaw = this.car.yaw
    return r
  }

  update(frame: FrameContext): void {
    if (!this.active || !this.context || !this.surface) return

    const dt = frame.dt
    this.updateResetFade(dt)

    if (this.resetPhase === 'idle' && dt > 0) {
      if (!this.streetsIndexed && this.context.data.streets) {
        this.streetsIndexed = true
        this.surface.indexStreets(this.context.data.streets)
      }
      this.sampleInputs(dt)
      const env = this.envScratch
      env.surface = this.surface
      env.terrainHeight = this.context.heightAt
      env.waterHeight = this.waterAt
      env.waterBed = this.waterBedAt
      env.landCover = this.context.data.landCover
      env.snowLineY = this.context.uniforms.snowLineY.value
      env.solidsNear = this.solidsNear
      env.rocksNear = this.rocksNear
      env.weather = this.weatherReader.weather()
      env.season = this.weatherReader.season()
      this.sim.step(this.car, this.scriptedInput ?? this.input, env, dt)

      if (this.car.waterEntryCount !== this.lastSeenWaterEntryCount) {
        this.lastSeenWaterEntryCount = this.car.waterEntryCount
        const splashSpeed = 2.5 + this.car.waterEntryIntensity * 14
        this.effects?.emitWaterSplash(this.car, splashSpeed)
        triggerDriveCameraShake(this.camState, Math.min(0.65, 0.18 + this.car.waterEntryIntensity * 0.45))
      }

      if (this.car.bumpCount !== this.lastSeenBumpCount) {
        this.lastSeenBumpCount = this.car.bumpCount
        if (this.car.bumpIntensity > 0.32) {
          triggerDriveCameraShake(this.camState, this.car.bumpIntensity * 0.28)
        }
      }

      if (this.car.hadImpact) {
        triggerDriveCameraShake(this.camState, this.car.impact.intensity)
        this.effects?.emitImpactSparks(this.car.impact)
        if (this.car.impact.kind === 'vehicle' && this.car.impact.solidId >= 0) {
          const imp = this.car.impact
          const push = Math.max(4, imp.speed * 0.85)
          const spin = (Math.random() - 0.5) * 3.2 * imp.intensity
          this.weatherReader.onVehicleImpact?.(imp.solidId, -imp.nx * push, -imp.nz * push, spin)
        }
      }
      if (this.car.hardLanding > 0.15) {
        triggerDriveCameraShake(this.camState, this.car.hardLanding * 0.85)
        this.effects?.emitLandingBurst(this.car, this.car.hardLanding)
      }
      if (this.car.needsAutoReset) {
        this.car.needsAutoReset = false
        this.requestReset()
      }
      this.weatherReader.onCarHazard?.(this.car.x, this.car.z, this.car.speedKmh > 4)
    } else if (dt <= 0) {
      this.car.hadImpact = false
      this.car.impact.intensity = 0
    }

    this.syncCarTransform()
    this.updateLights()
    this.effects?.update(this.car, this.weatherReader.weather(), this.weatherReader.season(), dt, this.active, frame.camera)
    computeDriveSound(this.car, this.soundParams)

    // Update camera rig and push directly to scene camera.
    stepDriveCamera(this.camState, this.car, dt, this.context.floorAt)
    frame.camera.position.set(this.camState.x, this.camState.y, this.camState.z)
    this.tmpTarget.set(this.camState.lookX, this.camState.lookY, this.camState.lookZ)
    frame.camera.lookAt(this.tmpTarget)

    // Lower near plane for hood/bumper views so the hood/fenders do not clip at 2 m.
    const wantNear = this.camState.view === 'chase' ? this.savedNear : 0.25
    let projDirty = false
    if (!this.nearModified && this.camState.view !== 'chase') {
      this.savedNear = frame.camera.near
      this.nearModified = true
    }
    if (Math.abs(frame.camera.near - wantNear) > 0.01) {
      frame.camera.near = wantNear
      projDirty = true
    }
    if (Math.abs(frame.camera.fov - this.camState.fov) > 0.05) {
      frame.camera.fov = this.camState.fov
      projDirty = true
    }
    if (projDirty) frame.camera.updateProjectionMatrix()
  }

  private restoreNear(): void {
    if (!this.nearModified || !this.context) return
    this.nearModified = false
    this.context.camera.near = this.savedNear
    this.context.camera.updateProjectionMatrix()
  }

  private findSpawnPose(x: number, z: number, preferYaw?: number): RoadPose {
    if (!this.surface) return { x, y: this.context?.heightAt(x, z) ?? 0, z, yaw: preferYaw ?? 0 }
    return this.surface.nearestRoadPose(x, z, preferYaw, 800) ?? this.surface.fallbackPose()
  }

  private updateResetFade(dt: number): void {
    const half = GR86_CONFIG.resetFadeDuration * 0.5
    if (this.resetPhase === 'out') {
      this.resetTimer += dt
      this.resetFade = Math.min(1, this.resetTimer / half)
      if (this.resetTimer >= half) {
        const pose = this.pendingResetPose ?? this.findSpawnPose(this.car.x, this.car.z, this.car.yaw)
        resetDriveState(this.car, pose)
        this.camState.initialized = false
        this.pendingResetPose = null
        this.resetPhase = 'in'
        this.resetTimer = 0
      }
    } else if (this.resetPhase === 'in') {
      this.resetTimer += dt
      this.resetFade = Math.max(0, 1 - this.resetTimer / half)
      if (this.resetTimer >= half) {
        this.resetPhase = 'idle'
        this.resetFade = 0
      }
    }
  }

  private sampleInputs(dt: number): void {
    const fwd = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0
    const back = this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0
    const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0
    const right = this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0
    let throttle = fwd
    let brake = back
    let steer = left - right
    let handbrake = this.keys.has('Space')

    // Merge standard Gamepad input when connected.
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : []
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i]
      if (!pad || !pad.connected) continue
      const rt = pad.buttons[7]?.value ?? 0
      const lt = pad.buttons[6]?.value ?? 0
      const lx = pad.axes[0] ?? 0
      const rx = pad.axes[2] ?? 0
      const ry = pad.axes[3] ?? 0
      if (rt > 0.05) throttle = Math.max(throttle, rt)
      if (lt > 0.05) brake = Math.max(brake, lt)
      if (Math.abs(lx) > 0.1) steer = -lx
      if (pad.buttons[0]?.pressed || pad.buttons[1]?.pressed) handbrake = true

      if (Math.abs(rx) > 0.15 || Math.abs(ry) > 0.15) {
        applyDriveOrbit(this.camState, -rx * 2.2 * dt, ry * 1.2 * dt)
      }

      const padY = Boolean(pad.buttons[3]?.pressed)
      if (padY && !this.prevPadY) this.cycleCamera()
      this.prevPadY = padY

      const padX = Boolean(pad.buttons[2]?.pressed)
      if (padX && !this.prevPadX) this.requestReset()
      this.prevPadX = padX
      break
    }

    this.input.throttle = throttle
    this.input.brake = brake
    this.input.steer = steer
    this.input.handbrake = handbrake
  }

  private syncCarTransform(): void {
    this.root.position.set(this.car.x, this.car.y, this.car.z)
    // Root takes the true physical chassis orientation integrated from the 4 corner springs,
    // dampers, anti-roll bars, and tire pitch/roll moments — no separate cosmetic body tilt.
    this.root.rotation.order = 'YXZ'
    this.root.rotation.set(-this.car.pitch, this.car.yaw, this.car.roll)
    this.bodyGroup.rotation.set(0, 0, 0)
    // Lowered sports-coupe stance (-0.025 m) keeps tires tucked snugly inside the wheel arches.
    this.bodyGroup.position.y = -0.025

    for (let i = 0; i < 4; i++) {
      const rig = this.wheelRigs[i]
      const w = this.car.wheels[i]!
      if (!rig) continue
      rig.steerPivot.position.y = rig.baseY + w.offsetY
      rig.steerPivot.rotation.y = w.steer
      rig.spinGroup.rotation.x = w.spin
    }
  }

  private updateLights(): void {
    if (!this.materials || !this.context) return
    const night = this.context.uniforms.night.value
    const weather = this.weatherReader.weather()
    const fogBoost = weather === 'fog' || weather === 'storm' ? 0.65 : 0
    const headVal = Math.min(1, Math.max(night, fogBoost))
    this.materials.headlight.value = headVal
    this.materials.brake.value = this.car.braking || this.car.handbrake ? 1.0 : 0.0
    this.materials.reverse.value = this.car.reversing ? 1.0 : 0.0

    // Project twin headlight cones and underbody shadow directly onto roads and terrain.
    const sinY = Math.sin(this.car.yaw)
    const cosY = Math.cos(this.car.yaw)
    const cosP = Math.cos(this.car.pitch)
    const sinP = Math.sin(this.car.pitch)
    const noseX = this.car.x + sinY * 1.80
    const noseY = this.car.y + 0.64 + sinP * 1.80
    const noseZ = this.car.z + cosY * 1.80
    const beamIntensity = this.active && headVal > 0.05 ? headVal * 0.92 : 0
    this.context.uniforms.carHeadlightPos.value.set(noseX, noseY, noseZ, beamIntensity)
    this.context.uniforms.carHeadlightDir.value.set(sinY * cosP, sinP - 0.075, cosY * cosP, 0)

    const shadowStrength = this.active && this.modelLoaded && this.car.waterDepth < 0.25 ? 1.0 : 0.0
    this.context.uniforms.carShadowPos.value.set(this.car.x, this.car.y, this.car.z, shadowStrength)
    this.context.uniforms.carShadowAxis.value.set(sinY, cosY, 0, 0)
    this.stampWheelTracks()
  }

  private stampWheelTracks(): void {
    if (!this.context || !this.active) return
    const tracks = this.context.uniforms.carTracks.array as Vector4[]
    for (let i = 0; i < 4; i++) {
      const w = this.car.wheels[i]!
      const soft = w.grounded && (w.surface === 'snow' || w.surface === 'mud' || w.surface === 'grass' || w.surface === 'gravel')
      if (!soft) {
        this.hasLastTrack[i] = false
        continue
      }
      const dx = w.worldX - this.lastTrackX[i]!
      const dz = w.worldZ - this.lastTrackZ[i]!
      if (this.hasLastTrack[i] && dx * dx + dz * dz < 0.55 * 0.55) continue
      this.lastTrackX[i] = w.worldX
      this.lastTrackZ[i] = w.worldZ
      this.hasLastTrack[i] = true
      const depth = Math.min(1, 0.35 + w.sinkage * 6.5 + Math.min(0.35, w.slip * 0.25))
      const rutMode = w.surface === 'snow' || w.surface === 'mud' ? 1 : 0.45
      tracks[this.trackCursor]!.set(w.worldX, w.worldZ, depth, rutMode)
      this.trackCursor = (this.trackCursor + 1) % CAR_TRACK_STAMPS
      this.context.uniforms.carTracksOn.value = 1
    }
  }

  private ensureModelLoaded(): void {
    if (this.modelLoaded || this.modelLoading || !this.context) return
    this.modelLoading = true
    const ctx = this.context
    const mats = createCarMaterials(ctx.uniforms)
    this.materials = mats

    const draco = new DRACOLoader().setDecoderPath(DECODER_PATH)
    const loader = new GLTFLoader().setDRACOLoader(draco)

    loader.load(
      MODEL_URL,
      (gltf) => {
        draco.dispose()
        if (this.disposed) {
          gltf.scene.traverse((obj) => {
            if (obj instanceof Mesh) {
              obj.geometry.dispose()
              if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose())
              else obj.material?.dispose()
            }
          })
          return
        }
        const model = gltf.scene
        const fallbackMat = mats.byName.get('trim')!
        const SHADOW_CASTERS = new Set(['paint', 'tire', 'rim', 'trim', 'black_trim'])

        model.traverse((obj) => {
          if (obj instanceof Mesh) {
            const oldMat = obj.material
            const firstOld = Array.isArray(oldMat) ? oldMat[0] : oldMat
            const rawName = firstOld?.name
            let tslMat = (rawName ? mats.byName.get(rawName) : undefined) ?? fallbackMat
            if (rawName === 'logo' && firstOld && 'map' in firstOld && firstOld.map) {
              const badgeTex = firstOld.map as Texture
              if (!this.logoMat) {
                this.logoTex = badgeTex
                this.logoMat = createCarLogoMaterial(ctx.uniforms, badgeTex)
              }
              tslMat = this.logoMat.material
            }
            obj.material = tslMat
            if (Array.isArray(oldMat)) oldMat.forEach((m) => m.dispose())
            else oldMat?.dispose()
            obj.castShadow = rawName !== undefined && SHADOW_CASTERS.has(rawName)
            obj.receiveShadow = true
          }
        })

        // Keep wheels attached to root (unsprung) so tires stay planted on the road,
        // and move the chassis/lights into bodyGroup (sprung) for squat, dive, and body roll.
        for (let i = 0; i < 4; i++) {
          const spec = GR86_CONFIG.wheels[i]!
          const wheelObj = model.getObjectByName(spec.nodeName)
          if (!wheelObj) continue
          const pivot = new Group()
          pivot.name = `${spec.nodeName}_pivot`
          pivot.position.copy(wheelObj.position)
          this.root.add(pivot)
          wheelObj.position.set(0, 0, 0)
          pivot.add(wheelObj)
          this.wheelRigs[i] = {
            steerPivot: pivot,
            spinGroup: wheelObj,
            baseY: spec.y,
          }
        }

        // Physical glowing LED projector bulbs seated inside the left and right GR86 headlamps.
        const bulbMat = createCarHeadlightBulbMaterial(ctx.uniforms, mats.headlight)
        this.bulbMat = bulbMat
        const bulbGeo = new SphereGeometry(0.055, 12, 10)
        for (const side of [-1, 1]) {
          const bulb = new Mesh(bulbGeo, bulbMat.material)
          bulb.name = side < 0 ? 'car_headlight_bulb_r' : 'car_headlight_bulb_l'
          bulb.position.set(side * 0.62, 0.64, 1.78)
          bulb.scale.set(1.15, 0.72, 0.65)
          bulb.castShadow = false
          bulb.receiveShadow = false
          this.bodyGroup.add(bulb)
        }

        this.bodyGroup.add(model)
        this.modelLoaded = true
        this.modelLoading = false
        this.syncCarTransform()
        this.flushModelWaiters(true)
      },
      undefined,
      (err) => {
        draco.dispose()
        this.materials?.dispose()
        this.materials = null
        this.modelLoading = false
        this.flushModelWaiters(false)
        console.error('Failed to load Drive Mode car model:', err)
      },
    )
  }

  private flushModelWaiters(ok: boolean): void {
    if (this.modelWaiters.length === 0) return
    const waiters = this.modelWaiters.splice(0, this.modelWaiters.length)
    for (const resolve of waiters) resolve(ok)
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.active || this.weatherReader.isBlocked?.()) return
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const target = e.target as HTMLElement | null
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
    this.keys.add(e.code)
    if (e.code === 'KeyV' && !e.repeat) {
      e.preventDefault()
      this.cycleCamera()
    } else if (e.code === 'KeyR' && !e.repeat) {
      e.preventDefault()
      this.requestReset()
    } else if (
      (e.code === 'Space' && !(target instanceof HTMLButtonElement)) ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault()
    }
  }

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code)
  }

  private readonly onBlur = (): void => {
    this.keys.clear()
    this.dragging = false
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (!this.active || this.weatherReader.isBlocked?.() || e.button !== 0) return
    this.dragging = true
    this.lastPointerX = e.clientX
    this.lastPointerY = e.clientY
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.active || !this.dragging) return
    const dx = e.clientX - this.lastPointerX
    const dy = e.clientY - this.lastPointerY
    this.lastPointerX = e.clientX
    this.lastPointerY = e.clientY
    applyDriveOrbit(this.camState, -dx * 0.005, dy * 0.004)
  }

  private readonly onPointerUp = (): void => {
    this.dragging = false
  }

  private bindEvents(canvas: HTMLCanvasElement): void {
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
    canvas.addEventListener('pointerdown', this.onPointerDown)
    window.addEventListener('pointermove', this.onPointerMove)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('pointercancel', this.onPointerUp)
  }

  private unbindEvents(): void {
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onBlur)
    this.context?.canvas.removeEventListener('pointerdown', this.onPointerDown)
    window.removeEventListener('pointermove', this.onPointerMove)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('pointercancel', this.onPointerUp)
  }

  dispose(): void {
    this.disposed = true
    this.flushModelWaiters(false)
    this.restoreNear()
    this.unbindEvents()
    this.effects?.dispose()
    this.effects = null
    this.materials?.dispose()
    this.materials = null
    this.logoMat?.dispose()
    this.logoMat = null
    this.logoTex?.dispose()
    this.logoTex = null
    this.bulbMat?.dispose()
    this.bulbMat = null
    if (this.context) {
      this.context.uniforms.carHeadlightPos.value.w = 0
      this.context.uniforms.carShadowPos.value.w = 0
    }
    this.root.traverse((obj) => {
      if (obj instanceof Mesh) obj.geometry.dispose()
    })
    this.context?.scene.remove(this.root)
    this.context = null
  }
}
