// Pre-allocated zero-allocation particle pools for Drive Mode:
// impact sparks on wall/vehicle hits and tire spray, snow plumes, or off-road dust.
import {
  BoxGeometry,
  Color,
  InstancedMesh,
  Matrix4,
  PlaneGeometry,
  Quaternion,
  Vector3,
  type PerspectiveCamera,
  type Scene,
} from 'three/webgpu'
import type { Season, Weather } from '../../api/state'
import type { DriveImpact } from '../../drive/collisions'
import type { DriveState } from '../../drive/physics'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { createDriveSkidMaterial, createDriveSparkMaterial, createDriveSprayMaterial } from '../../materials/nodes/car'

const MAX_SPARKS = 64
const MAX_PUFFS = 160
const MAX_SKIDS = 256

interface Spark {
  life: number
  maxLife: number
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
}

interface Puff {
  life: number
  maxLife: number
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  gravity: number
  baseScale: number
}

const DUST_COLOR = new Color(0x9a8c76)
const MUD_COLOR = new Color(0x5c4a38)
const SNOW_COLOR = new Color(0xdce6f0)
const SPRAY_COLOR = new Color(0xbcc6d0)
const WATER_SPLASH_COLOR = new Color(0xe4f5fa)
const WATER_PLUME_COLOR = new Color(0xaedbe6)
const SMOKE_COLOR = new Color(0xced2d6)

export class DriveEffects {
  private readonly sparks: Spark[] = []
  private readonly puffs: Puff[] = []
  private sparkCursor = 0
  private puffCursor = 0
  private skidCursor = 0
  private skidCount = 0
  private readonly prevSkidX = [0, 0, 0, 0]
  private readonly prevSkidY = [0, 0, 0, 0]
  private readonly prevSkidZ = [0, 0, 0, 0]
  private readonly hasPrevSkid = [false, false, false, false]
  private readonly wheelEmitCarry = [0, 0, 0, 0]
  private bowEmitCarry = 0
  private floodEmitCarry = 0

  private readonly sparkGeo: BoxGeometry
  private readonly puffGeo: PlaneGeometry
  private readonly skidGeo: PlaneGeometry
  private readonly sparkMat: ReturnType<typeof createDriveSparkMaterial>
  private readonly puffMat: ReturnType<typeof createDriveSprayMaterial>
  private readonly skidMat: ReturnType<typeof createDriveSkidMaterial>
  private readonly sparkMesh: InstancedMesh
  private readonly puffMesh: InstancedMesh
  private readonly skidMesh: InstancedMesh

  private readonly tmpMat = new Matrix4()
  private readonly tmpPos = new Vector3()
  private readonly tmpQuat = new Quaternion()
  private readonly tmpScale = new Vector3()
  private readonly tmpDir = new Vector3()
  private readonly upAxis = new Vector3(0, 1, 0)
  private readonly zeroMat = new Matrix4().makeScale(0, 0, 0)

  constructor(private readonly scene: Scene, frame: FrameUniforms) {
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({ life: 0, maxLife: 0.35, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 })
    }
    for (let i = 0; i < MAX_PUFFS; i++) {
      this.puffs.push({ life: 0, maxLife: 0.6, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, gravity: 0, baseScale: 0.25 })
    }

    this.sparkGeo = new BoxGeometry(0.03, 0.28, 0.03)
    this.puffGeo = new PlaneGeometry(1.0, 1.0)
    this.skidGeo = new PlaneGeometry(0.20, 1.0)
    this.skidGeo.rotateX(-Math.PI / 2)
    this.sparkMat = createDriveSparkMaterial()
    this.puffMat = createDriveSprayMaterial(frame)
    this.skidMat = createDriveSkidMaterial()

    this.sparkMesh = new InstancedMesh(this.sparkGeo, this.sparkMat.material, MAX_SPARKS)
    this.sparkMesh.name = 'drive_sparks'
    this.sparkMesh.frustumCulled = false
    this.sparkMesh.castShadow = false
    this.sparkMesh.receiveShadow = false
    this.sparkMesh.renderOrder = 1
    this.sparkMesh.visible = false

    this.puffMesh = new InstancedMesh(this.puffGeo, this.puffMat.material, MAX_PUFFS)
    this.puffMesh.name = 'drive_spray'
    this.puffMesh.frustumCulled = false
    this.puffMesh.castShadow = false
    this.puffMesh.receiveShadow = false
    // Draw splash and spray plumes after transparent lakes (-1) and rivers (-0.5).
    this.puffMesh.renderOrder = 1
    this.puffMesh.visible = false

    this.skidMesh = new InstancedMesh(this.skidGeo, this.skidMat.material, MAX_SKIDS)
    this.skidMesh.name = 'drive_skidmarks'
    this.skidMesh.frustumCulled = false
    this.skidMesh.castShadow = false
    this.skidMesh.receiveShadow = false
    this.skidMesh.visible = false

    for (let i = 0; i < MAX_SPARKS; i++) this.sparkMesh.setMatrixAt(i, this.zeroMat)
    for (let i = 0; i < MAX_PUFFS; i++) {
      this.puffMesh.setMatrixAt(i, this.zeroMat)
      this.puffMesh.setColorAt(i, SMOKE_COLOR)
    }
    for (let i = 0; i < MAX_SKIDS; i++) this.skidMesh.setMatrixAt(i, this.zeroMat)

    this.scene.add(this.sparkMesh)
    this.scene.add(this.puffMesh)
    this.scene.add(this.skidMesh)
  }

  emitImpactSparks(impact: DriveImpact): void {
    const count = Math.min(24, Math.max(6, Math.round(impact.intensity * 26)))
    for (let i = 0; i < count; i++) {
      const s = this.sparks[this.sparkCursor]!
      this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS
      const spread = 3.5 + impact.intensity * 6.5
      s.maxLife = 0.22 + Math.random() * 0.28
      s.life = s.maxLife
      s.x = impact.worldX + (Math.random() - 0.5) * 0.2
      s.y = impact.worldY + (Math.random() - 0.5) * 0.2
      s.z = impact.worldZ + (Math.random() - 0.5) * 0.2
      s.vx = impact.nx * (2.5 + Math.random() * spread) + (Math.random() - 0.5) * spread
      s.vy = 1.8 + Math.random() * 4.5
      s.vz = impact.nz * (2.5 + Math.random() * spread) + (Math.random() - 0.5) * spread
    }
  }

  /** Emits a dramatic burst of bright turquoise-white water plumes arching up around the bumper and wheels on entry. */
  emitWaterSplash(car: DriveState, impactSpeed: number): void {
    const strength = Math.min(1, Math.max(0.25, impactSpeed / 14))
    const sinY = Math.sin(car.yaw)
    const cosY = Math.cos(car.yaw)
    const leftX = cosY
    const leftZ = -sinY
    const waterY = Number.isFinite(car.waterSurfaceY) ? car.waterSurfaceY : car.y + 0.15
    const count = Math.round(24 + strength * 22)

    for (let i = 0; i < count; i++) {
      const p = this.puffs[this.puffCursor]!
      this.puffMesh.setColorAt(this.puffCursor, i % 3 === 0 ? WATER_PLUME_COLOR : WATER_SPLASH_COLOR)
      this.puffCursor = (this.puffCursor + 1) % MAX_PUFFS

      // Concentrate primary bow plumes around the front fenders/bumper and secondary plumes around all 4 wheels.
      const side = i % 2 === 0 ? 1 : -1
      const along = i < count * 0.6 ? 1.55 + Math.random() * 0.65 : (Math.random() - 0.5) * 3.4
      const across = side * (0.65 + Math.random() * 0.55)
      const outward = (2.4 + Math.random() * 4.4) * (0.55 + strength * 0.85)

      p.maxLife = 0.55 + Math.random() * 0.45
      p.life = p.maxLife
      p.x = car.x + sinY * along + leftX * across
      p.y = waterY + 0.12 + Math.random() * 0.18
      p.z = car.z + cosY * along + leftZ * across
      p.vx = car.vx * 0.25 + leftX * side * outward + sinY * (Math.random() - 0.3) * 2.2
      p.vy = (2.4 + Math.random() * 3.6) * (0.6 + strength * 0.75)
      p.vz = car.vz * 0.25 + leftZ * side * outward + cosY * (Math.random() - 0.3) * 2.2
      p.gravity = 8.6
      p.baseScale = 0.48 + strength * 0.52 + Math.random() * 0.25
    }
    if (this.puffMesh.instanceColor) this.puffMesh.instanceColor.needsUpdate = true
  }

  /** Emits an outward ring of dust/smoke puffs from all 4 wheels (and undercarriage sparks on hard tarmac drops). */
  emitLandingBurst(car: DriveState, intensity: number): void {
    const onTarmac = car.surface === 'asphalt' || car.surface === 'bridge'
    const puffColor = car.surface === 'water' ? WATER_SPLASH_COLOR : onTarmac ? SMOKE_COLOR : DUST_COLOR
    const puffsPerWheel = Math.max(2, Math.round(2 + intensity * 4))
    const waterY = Number.isFinite(car.waterSurfaceY) ? car.waterSurfaceY : -Infinity
    for (let wi = 0; wi < 4; wi++) {
      const w = car.wheels[wi]!
      for (let k = 0; k < puffsPerWheel; k++) {
        const p = this.puffs[this.puffCursor]!
        this.puffMesh.setColorAt(this.puffCursor, puffColor)
        this.puffCursor = (this.puffCursor + 1) % MAX_PUFFS
        const ang = Math.random() * Math.PI * 2
        const radialSpd = (1.6 + Math.random() * 3.4) * (0.6 + intensity)
        p.maxLife = 0.36 + Math.random() * 0.28
        p.life = p.maxLife
        p.x = w.worldX + Math.cos(ang) * 0.2
        p.y = Math.max(w.worldY, waterY) + 0.1
        p.z = w.worldZ + Math.sin(ang) * 0.2
        p.vx = car.vx * 0.22 + Math.cos(ang) * radialSpd * 0.65
        p.vy = 0.22 + Math.random() * 0.55 * intensity
        p.vz = car.vz * 0.22 + Math.sin(ang) * radialSpd * 0.65
        p.gravity = car.surface === 'water' ? 6.5 : 0
        p.baseScale = 0.24 + intensity * 0.28
      }
    }
    if (this.puffMesh.instanceColor) this.puffMesh.instanceColor.needsUpdate = true

    if (onTarmac && intensity > 0.42) {
      const sparkCount = Math.min(20, Math.round(intensity * 22))
      for (let i = 0; i < sparkCount; i++) {
        const s = this.sparks[this.sparkCursor]!
        this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS
        const ang = Math.random() * Math.PI * 2
        const spd = 2.5 + Math.random() * 5.5
        s.maxLife = 0.2 + Math.random() * 0.25
        s.life = s.maxLife
        s.x = car.x + (Math.random() - 0.5) * 1.4
        s.y = car.y + 0.12
        s.z = car.z + (Math.random() - 0.5) * 2.6
        s.vx = car.vx * 0.4 + Math.cos(ang) * spd
        s.vy = 1.4 + Math.random() * 3.2
        s.vz = car.vz * 0.4 + Math.sin(ang) * spd
      }
    }
  }

  update(car: DriveState, weather: Weather, season: Season, dt: number, active: boolean, camera?: PerspectiveCamera): void {
    if (!active) {
      this.sparkMesh.visible = false
      this.puffMesh.visible = false
      this.skidMesh.visible = false
      return
    }

    // Stamp dark rubber skidmarks independently from ANY of the 4 wheels when that tire
    // genuinely breaks past its friction ellipse on tarmac/bridge (heavy lockup, drift, or handbrake).
    let stamped = false
    for (let wi = 0; wi < 4; wi++) {
      const w = car.wheels[wi]!
      const wheelOnTarmac = w.surface === 'asphalt' || w.surface === 'bridge'
      const wheelSliding = w.grounded && wheelOnTarmac && car.speedKmh > 16 && (w.slip > 1.12 || (car.handbrake && wi >= 2 && car.speedKmh > 20))
      if (!wheelSliding) {
        this.hasPrevSkid[wi] = false
        continue
      }
      if (!this.hasPrevSkid[wi]) {
        this.prevSkidX[wi] = w.worldX
        this.prevSkidY[wi] = w.worldY
        this.prevSkidZ[wi] = w.worldZ
        this.hasPrevSkid[wi] = true
        continue
      }
      const px = this.prevSkidX[wi]!
      const py = this.prevSkidY[wi]!
      const pz = this.prevSkidZ[wi]!
      const dx = w.worldX - px
      const dz = w.worldZ - pz
      const dist = Math.hypot(dx, dz)
      if (dist > 4.0) {
        this.prevSkidX[wi] = w.worldX
        this.prevSkidY[wi] = w.worldY
        this.prevSkidZ[wi] = w.worldZ
        continue
      }
      if (dist >= 0.28) {
        const yaw = Math.atan2(dx, dz)
        this.tmpPos.set((px + w.worldX) * 0.5, (py + w.worldY) * 0.5 + 0.028, (pz + w.worldZ) * 0.5)
        this.tmpQuat.setFromAxisAngle(this.upAxis, yaw)
        this.tmpScale.set(1, 1, dist + 0.08)
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale)
        this.skidMesh.setMatrixAt(this.skidCursor, this.tmpMat)
        this.skidCursor = (this.skidCursor + 1) % MAX_SKIDS
        if (this.skidCount < MAX_SKIDS) this.skidCount++
        this.prevSkidX[wi] = w.worldX
        this.prevSkidY[wi] = w.worldY
        this.prevSkidZ[wi] = w.worldZ
        stamped = true
      }
    }
    if (stamped) {
      this.skidMesh.visible = true
      this.skidMesh.instanceMatrix.needsUpdate = true
    }
    if (this.skidCount > 0) this.skidMesh.visible = true

    // Per-wheel tire spray, dust, mud, snow plumes, and tarmac smoke driven by each tire's
    // own surface kind and slip ratio/angle (e.g. right wheels on gravel shoulder emit dust
    // while left wheels on asphalt stay clean).
    const wetRoad = weather === 'rain' || weather === 'storm'
    const snowyWeather = weather === 'snow' || season === 'winter'
    const waterY = Number.isFinite(car.waterSurfaceY) ? car.waterSurfaceY : -Infinity
    let puffColorDirty = false
    for (let wi = 0; wi < 4; wi++) {
      const w = car.wheels[wi]!
      const wheelInWater = w.surface === 'water' || car.waterDepth > 0.05
      if (!w.grounded && !wheelInWater) continue

      let rate = 0
      let color = SMOKE_COLOR
      let scaleMin = 0.22
      let scaleMax = 0.40
      let lifeBase = 0.38
      let liftVy = 0.28
      let grav = 0

      if (wheelInWater && (car.speedKmh > 2.5 || Math.abs(w.omega) > 2.5)) {
        const depthBoost = Math.min(1.6, 0.55 + car.waterDepth * 0.9)
        rate = (8 + Math.min(18, car.speedKmh * 0.55)) * depthBoost
        color = wi < 2 ? WATER_SPLASH_COLOR : WATER_PLUME_COLOR
        scaleMin = 0.30
        scaleMax = 0.62
        lifeBase = 0.42
        liftVy = 0.95 + Math.min(1.8, car.speedKmh * 0.045)
        grav = 6.2
      } else if (car.speedKmh > 12 || w.slip > 1.18) {
        if (w.surface === 'mud') {
          rate = 6 + Math.min(10, car.speedKmh * 0.14 + Math.max(0, w.slip - 0.8) * 6)
          color = MUD_COLOR
          scaleMin = 0.20
          scaleMax = 0.36
          lifeBase = 0.36
          liftVy = 0.30
        } else if (w.surface === 'snow') {
          rate = 6 + Math.min(10, car.speedKmh * 0.14 + Math.max(0, w.slip - 0.8) * 5)
          color = SNOW_COLOR
          scaleMin = 0.22
          scaleMax = 0.38
          lifeBase = 0.40
          liftVy = 0.28
        } else if (w.surface === 'gravel' || w.surface === 'grass' || w.surface === 'rock') {
          rate = 5 + Math.min(9, car.speedKmh * 0.12 + Math.max(0, w.slip - 0.8) * 5)
          color = DUST_COLOR
          scaleMin = 0.20
          scaleMax = 0.36
          lifeBase = 0.40
          liftVy = 0.24
        } else {
          // Paved asphalt / bridge: emit crisp tire smoke only on genuine heavy slip / handbrake drift;
          // emit fine low-slung rain mist only at higher cruising speed.
          const hardSlide = w.slip > 1.18 && (car.speedKmh > 14 || Math.abs(w.slipRatio) > 0.38)
          const hbSlide = car.handbrake && wi >= 2 && car.speedKmh > 22
          if (hardSlide || hbSlide) {
            const excess = Math.max(0, w.slip - 1.15)
            rate = 5 + Math.min(9, excess * 10 + (hbSlide ? 4 : 0))
            color = SMOKE_COLOR
            scaleMin = 0.20
            scaleMax = 0.38
            lifeBase = 0.42
            liftVy = 0.24
          } else if (wetRoad && car.speedKmh > 34) {
            // Subtle rooster-tail water mist, stronger on rear tires.
            const rearShare = wi >= 2 ? 1.0 : 0.45
            rate = (3 + Math.min(6, (car.speedKmh - 34) * 0.08)) * rearShare
            color = SPRAY_COLOR
            scaleMin = 0.16
            scaleMax = 0.28
            lifeBase = 0.28
            liftVy = 0.18
          } else if (snowyWeather && car.speedKmh > 38 && wi >= 2) {
            rate = 3 + Math.min(5, (car.speedKmh - 38) * 0.06)
            color = SNOW_COLOR
            scaleMin = 0.16
            scaleMax = 0.28
            lifeBase = 0.30
            liftVy = 0.18
          }
        }
      }
      if (rate <= 0) continue

      this.wheelEmitCarry[wi] = this.wheelEmitCarry[wi]! + rate * dt
      while (this.wheelEmitCarry[wi]! >= 1) {
        this.wheelEmitCarry[wi] = this.wheelEmitCarry[wi]! - 1
        const p = this.puffs[this.puffCursor]!
        this.puffMesh.setColorAt(this.puffCursor, color)
        puffColorDirty = true
        this.puffCursor = (this.puffCursor + 1) % MAX_PUFFS

        p.maxLife = lifeBase + Math.random() * 0.22
        p.life = p.maxLife
        p.x = w.worldX + (Math.random() - 0.5) * 0.16
        // Spawn water plumes directly at the visible water surface so they never hide beneath the lakebed.
        p.y = (wheelInWater && waterY > -1e5 ? waterY : w.worldY) + 0.10
        p.z = w.worldZ + (Math.random() - 0.5) * 0.16
        p.vx = -car.vx * 0.08 + (Math.random() - 0.5) * (wheelInWater ? 1.45 : 0.65)
        p.vy = liftVy + Math.random() * (wheelInWater ? 0.85 : 0.32)
        p.vz = -car.vz * 0.08 + (Math.random() - 0.5) * (wheelInWater ? 1.45 : 0.65)
        p.gravity = grav
        const speedFrac = Math.min(1, car.speedKmh / (wheelInWater ? 45 : 120) + Math.max(0, w.slip - 1.1) * 0.35)
        p.baseScale = scaleMin + (scaleMax - scaleMin) * speedFrac
      }
    }

    // Continuous bow wake V-spray when driving through rivers and lake shorelines.
    if (car.waterDepth > 0.08 && car.speedKmh > 4 && waterY > -1e5) {
      const sinY = Math.sin(car.yaw)
      const cosY = Math.cos(car.yaw)
      const leftX = cosY
      const leftZ = -sinY
      const depthScale = Math.min(1.5, 0.5 + car.waterDepth * 0.9)
      const bowRate = (10 + Math.min(24, car.speedKmh * 0.65)) * depthScale
      this.bowEmitCarry += bowRate * dt
      while (this.bowEmitCarry >= 1) {
        this.bowEmitCarry -= 1
        const side = Math.random() < 0.5 ? 1 : -1
        const p = this.puffs[this.puffCursor]!
        this.puffMesh.setColorAt(this.puffCursor, side > 0 ? WATER_SPLASH_COLOR : WATER_PLUME_COLOR)
        puffColorDirty = true
        this.puffCursor = (this.puffCursor + 1) % MAX_PUFFS

        const outSpd = (1.6 + Math.min(3.5, car.speedKmh * 0.09)) * (0.7 + Math.random() * 0.6)
        p.maxLife = 0.42 + Math.random() * 0.28
        p.life = p.maxLife
        p.x = car.x + sinY * 1.82 + leftX * side * 0.78
        p.y = waterY + 0.12
        p.z = car.z + cosY * 1.82 + leftZ * side * 0.78
        p.vx = car.vx * 0.25 + leftX * side * outSpd
        p.vy = 1.15 + Math.min(2.2, car.speedKmh * 0.055) + Math.random() * 0.65
        p.vz = car.vz * 0.25 + leftZ * side * outSpd
        p.gravity = 7.2
        p.baseScale = 0.34 + Math.min(0.45, car.speedKmh * 0.012 + car.waterDepth * 0.22)
      }
    } else {
      this.bowEmitCarry = 0
    }

    // Surface foam and escaping air bubbles while the car floods and sinks in deep water.
    if (car.floodLevel > 0.1 && car.floodLevel < 0.99 && waterY > -1e5) {
      const bubbleRate = 8 + car.floodLevel * 12
      this.floodEmitCarry += bubbleRate * dt
      while (this.floodEmitCarry >= 1) {
        this.floodEmitCarry -= 1
        const p = this.puffs[this.puffCursor]!
        this.puffMesh.setColorAt(this.puffCursor, WATER_SPLASH_COLOR)
        puffColorDirty = true
        this.puffCursor = (this.puffCursor + 1) % MAX_PUFFS
        const ang = Math.random() * Math.PI * 2
        const rad = Math.random() * 1.4
        p.maxLife = 0.5 + Math.random() * 0.35
        p.life = p.maxLife
        p.x = car.x + Math.cos(ang) * rad
        p.y = waterY + 0.08
        p.z = car.z + Math.sin(ang) * rad
        p.vx = Math.cos(ang) * (0.35 + Math.random() * 0.5)
        p.vy = 0.25 + Math.random() * 0.35
        p.vz = Math.sin(ang) * (0.35 + Math.random() * 0.5)
        p.gravity = 0.8
        p.baseScale = 0.36 + Math.random() * 0.32
      }
    } else {
      this.floodEmitCarry = 0
    }
    if (puffColorDirty && this.puffMesh.instanceColor) this.puffMesh.instanceColor.needsUpdate = true

    // Integrate sparks.
    let anySpark = false
    for (let i = 0; i < MAX_SPARKS; i++) {
      const s = this.sparks[i]!
      if (s.life <= 0) {
        this.sparkMesh.setMatrixAt(i, this.zeroMat)
        continue
      }
      anySpark = true
      s.life -= dt
      s.vy -= 14.0 * dt
      s.x += s.vx * dt
      s.y += s.vy * dt
      s.z += s.vz * dt
      const alpha = Math.max(0, s.life / s.maxLife)
      this.tmpPos.set(s.x, s.y, s.z)
      this.tmpDir.set(s.vx, s.vy, s.vz)
      const spd = this.tmpDir.length()
      if (spd > 0.01) {
        this.tmpDir.divideScalar(spd)
        this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir)
      } else {
        this.tmpQuat.identity()
      }
      this.tmpScale.set(alpha, alpha * (0.6 + spd * 0.08), alpha)
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale)
      this.sparkMesh.setMatrixAt(i, this.tmpMat)
    }
    this.sparkMesh.visible = anySpark
    if (anySpark) this.sparkMesh.instanceMatrix.needsUpdate = true

    // Integrate wispy billboard puffs facing the camera.
    let anyPuff = false
    for (let i = 0; i < MAX_PUFFS; i++) {
      const p = this.puffs[i]!
      if (p.life <= 0) {
        this.puffMesh.setMatrixAt(i, this.zeroMat)
        continue
      }
      anyPuff = true
      p.life -= dt
      if (p.gravity > 0) p.vy -= p.gravity * dt
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.z += p.vz * dt
      p.vx *= Math.max(0, 1 - 2.2 * dt)
      p.vz *= Math.max(0, 1 - 2.2 * dt)
      const t = 1 - Math.max(0, p.life / p.maxLife)
      // Smooth bell curve size expansion and dissipation (compact plumes that never engulf the car).
      const fade = Math.sin(t * Math.PI)
      const scale = p.baseScale * (0.55 + t * 1.25) * Math.max(0.05, fade)
      this.tmpPos.set(p.x, p.y, p.z)
      if (camera) this.tmpQuat.copy(camera.quaternion)
      else this.tmpQuat.identity()
      this.tmpScale.set(scale, scale, scale)
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale)
      this.puffMesh.setMatrixAt(i, this.tmpMat)
    }
    this.puffMesh.visible = anyPuff
    if (anyPuff) this.puffMesh.instanceMatrix.needsUpdate = true
  }

  clear(): void {
    for (const s of this.sparks) s.life = 0
    for (const p of this.puffs) p.life = 0
    for (let i = 0; i < MAX_SKIDS; i++) this.skidMesh.setMatrixAt(i, this.zeroMat)
    this.skidMesh.instanceMatrix.needsUpdate = true
    this.skidCount = 0
    this.skidCursor = 0
    this.hasPrevSkid[0] = false
    this.hasPrevSkid[1] = false
    this.hasPrevSkid[2] = false
    this.hasPrevSkid[3] = false
    this.wheelEmitCarry[0] = 0
    this.wheelEmitCarry[1] = 0
    this.wheelEmitCarry[2] = 0
    this.wheelEmitCarry[3] = 0
    this.bowEmitCarry = 0
    this.floodEmitCarry = 0
    this.sparkMesh.visible = false
    this.puffMesh.visible = false
    this.skidMesh.visible = false
  }

  dispose(): void {
    this.scene.remove(this.sparkMesh)
    this.scene.remove(this.puffMesh)
    this.scene.remove(this.skidMesh)
    this.sparkMesh.dispose()
    this.puffMesh.dispose()
    this.skidMesh.dispose()
    this.sparkGeo.dispose()
    this.puffGeo.dispose()
    this.skidGeo.dispose()
    this.sparkMat.dispose()
    this.puffMat.dispose()
    this.skidMat.dispose()
  }
}
