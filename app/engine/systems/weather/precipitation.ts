/**
 * Rain and snow, painted in `AIR_LOOK.particles` colours and lit by the
 * gouache light: instanced quads in boxes that wrap around the camera, so
 * the field is always full and the CPU writes a few uniforms a frame. Rain
 * is three draws: near streaks with splashes, mid streaks, and distant
 * curtains, so a storm reads at a distance and not as a wall in front of the
 * camera.
 */
import {
  DataTexture,
  FloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NearestFilter,
  PlaneGeometry,
  RedFormat,
  Vector3,
  type Group,
  type MeshBasicNodeMaterial,
  type PerspectiveCamera,
} from 'three/webgpu'
import {
  createCurtainMaterial,
  createCurtainUniforms,
  createRainMaterial,
  createRainUniforms,
  createSnowMaterial,
  createSnowUniforms,
  CURTAIN_LIFE,
  CURTAIN_PLACE,
  PRECIPITATION_SEED,
  type CurtainUniforms,
  type RainUniforms,
  type SnowUniforms,
} from '../../materials/nodes/weather'
import type { MaterialHandle } from '../../materials/nodes/handle'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { hexToLinear, type Rgb } from '../../lighting/color-script'
import { AIR_LOOK } from '../../painterly/look/air'
import {
  CURTAIN_COUNT,
  CURTAIN_FADE,
  CURTAIN_FAR,
  CURTAIN_NEAR,
  curtainOpacity,
  curtainShade,
  curtainsWanted,
  placeCurtain,
  RAIN_EXPOSURE,
  RAIN_LAYERS,
  RAIN_SEED_SALT,
  RAIN_SPEED,
  rainDensity,
  RANK_BAND,
  seeds,
  stormShare,
  type CurtainPlace,
  type RainStreakLayer,
} from '../../weather/rain'

/** Half the side of the snow box round the camera, metres. */
const SNOW_RADIUS = 60
const SNOW_COUNT = 9000
/** Fall speed of a flake, m/s. */
const SNOW_FALL = 1.3
/** Cells per side of the floor grid under the rain, one metre each, resampled five times a second. */
const GROUND_CELLS = 32
const GROUND_CELL = 1
const GROUND_INTERVAL = 0.2
/** Fall clock wrap, in seconds. Every drop jumps once per wrap, which in rain nobody sees. */
const TIME_WRAP = 600
/** Curtain clock wrap, in seconds; every curtain has died long before it. */
const CURTAIN_WRAP = 4000
const MAX_CAMERA_SPEED = 300
const RAIN_COLOUR = hexToLinear(AIR_LOOK.particles.rain)
const SNOW_COLOUR: Rgb = hexToLinear(AIR_LOOK.particles.snow)

export type FloorAt = (x: number, z: number) => number

function quadGeometry(): InstancedBufferGeometry {
  const quad = new PlaneGeometry(1, 1)
  const geometry = new InstancedBufferGeometry()
  geometry.index = quad.index
  geometry.setAttribute('position', quad.getAttribute('position'))
  geometry.instanceCount = 0
  return geometry
}

class RainField {
  readonly mesh: Mesh
  readonly uniforms: RainUniforms
  private readonly geometry: InstancedBufferGeometry
  private readonly handle: MaterialHandle<MeshBasicNodeMaterial>

  constructor(
    readonly layer: RainStreakLayer,
    readonly max: number,
    ground: DataTexture,
    frame: FrameUniforms,
  ) {
    const spec = RAIN_LAYERS[layer]
    this.geometry = quadGeometry()
    this.geometry.setAttribute(PRECIPITATION_SEED, new InstancedBufferAttribute(seeds(max, RAIN_SEED_SALT[layer], 4), 4))
    this.uniforms = createRainUniforms(spec.radius, ground)
    const u = this.uniforms
    u.speed.value = RAIN_SPEED
    u.exposure.value = RAIN_EXPOSURE
    u.inner.value = spec.inner
    u.opacity.value = spec.opacity
    u.count.value = max
    u.rankBand.value = RANK_BAND
    u.width.value.set(spec.width[0], spec.width[1])
    // Paler than the sky, or rain and overcast look alike; the nearer layer paler still.
    u.color.value.fromArray(RAIN_COLOUR).multiplyScalar(spec.bright / RAIN_LAYERS.near.bright)
    this.handle = createRainMaterial(frame, u, layer === 'near', `rain-${layer}`)
    this.mesh = new Mesh(this.geometry, this.handle.material)
    this.mesh.name = `rain-${layer}`
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.mesh.renderOrder = layer === 'mid' ? 11 : 12
  }

  get radius(): number {
    return this.uniforms.radius.value
  }

  /** @param density Share of `max` shown, 0 to 1; drops past it fade out by rank, so only the ones that can show are drawn. */
  set(density: number): void {
    this.uniforms.density.value = density
    const count = density > 0 ? Math.min(this.max, Math.ceil(this.max * (density + RANK_BAND))) : 0
    this.geometry.instanceCount = count
    this.mesh.visible = count > 0
  }

  dispose(): void {
    this.geometry.dispose()
    this.handle.dispose()
  }
}

/** Each curtain is placed once on the CPU and fades in the shader; only a rebirth writes its attributes. */
class RainCurtains {
  readonly mesh: Mesh
  readonly uniforms: CurtainUniforms
  private readonly geometry: InstancedBufferGeometry
  private readonly handle: MaterialHandle<MeshBasicNodeMaterial>
  private readonly place: InstancedBufferAttribute
  private readonly life: InstancedBufferAttribute
  private readonly deaths: Float32Array
  private readonly spot: CurtainPlace = { x: 0, z: 0, foot: 0, width: 0, life: 0 }
  private seed = 0x1b873593

  constructor(readonly max: number, frame: FrameUniforms) {
    this.geometry = quadGeometry()
    this.place = new InstancedBufferAttribute(new Float32Array(max * 4), 4)
    this.life = new InstancedBufferAttribute(new Float32Array(max * 3), 3)
    for (let i = 0; i < max; i++) this.life.setX(i, -1e4)
    this.geometry.setAttribute(CURTAIN_PLACE, this.place)
    this.geometry.setAttribute(CURTAIN_LIFE, this.life)
    this.geometry.instanceCount = max
    this.deaths = new Float32Array(max).fill(-1)
    this.uniforms = createCurtainUniforms()
    this.uniforms.speed.value = RAIN_SPEED
    this.uniforms.fade.value = CURTAIN_FADE
    this.uniforms.range.value.set(CURTAIN_NEAR, CURTAIN_FAR)
    this.handle = createCurtainMaterial(frame, this.uniforms)
    this.mesh = new Mesh(this.geometry, this.handle.material)
    this.mesh.name = 'rain-curtains'
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.mesh.renderOrder = 10
  }

  private random = (): number => {
    let s = this.seed
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    this.seed = s
    return (s >>> 0) / 4294967296
  }

  /** A slot past `wanted` finishes its life and stays empty. @param now Seconds on the curtain clock. */
  update(now: number, wanted: number, eye: Vector3, forwardX: number, forwardZ: number, floorAt: FloorAt): void {
    let alive = 0
    for (let i = 0; i < this.max; i++) {
      if (this.deaths[i]! <= now) continue
      // Out of its range the shader hides a curtain; freeing the slot keeps curtains in view on a long flight.
      const d = Math.hypot(this.place.getX(i) - eye.x, this.place.getY(i) - eye.z)
      if (d < CURTAIN_NEAR * 0.55 || d > CURTAIN_FAR * 1.4) this.deaths[i] = -1
      else alive++
    }
    // The first curtains of a spell start part way through their lives, so they neither fade in nor die together.
    const first = alive === 0
    let changed = false
    for (let i = 0; i < this.max && alive < wanted; i++) {
      if (this.deaths[i]! > now) continue
      const spot = placeCurtain(this.random, eye.x, eye.z, forwardX, forwardZ, floorAt, this.spot)
      const born = now - (first ? this.random() * 0.6 * spot.life : 0)
      this.place.setXYZW(i, spot.x, spot.z, spot.foot, spot.width)
      this.life.setXYZ(i, born, spot.life, this.random())
      this.deaths[i] = born + spot.life
      alive++
      changed = true
    }
    if (changed) {
      this.place.needsUpdate = true
      this.life.needsUpdate = true
    }
    this.uniforms.time.value = now
    this.mesh.visible = alive > 0
  }

  reset(): void {
    this.deaths.fill(-1)
    for (let i = 0; i < this.max; i++) this.life.setX(i, -1e4)
    this.life.needsUpdate = true
  }

  dispose(): void {
    this.geometry.dispose()
    this.handle.dispose()
  }
}

class SnowField {
  readonly mesh: Mesh
  readonly uniforms: SnowUniforms
  private readonly geometry: InstancedBufferGeometry
  private readonly handle: MaterialHandle<MeshBasicNodeMaterial>

  constructor(readonly max: number, frame: FrameUniforms) {
    this.geometry = quadGeometry()
    this.geometry.setAttribute(PRECIPITATION_SEED, new InstancedBufferAttribute(seeds(max, 2), 3))
    this.uniforms = createSnowUniforms(SNOW_RADIUS)
    this.uniforms.color.value.fromArray(SNOW_COLOUR)
    this.handle = createSnowMaterial(frame, this.uniforms)
    this.mesh = new Mesh(this.geometry, this.handle.material)
    this.mesh.name = 'snow'
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.mesh.renderOrder = 10
  }

  /** @param amount 0 to 1.5. */
  set(amount: number, share: number): void {
    const count = Math.round((this.max * share * Math.min(amount, 1.5)) / 1.5)
    this.geometry.instanceCount = count
    this.mesh.visible = count > 0
  }

  dispose(): void {
    this.geometry.dispose()
    this.handle.dispose()
  }
}

/** What the weather shows this frame. */
export interface PrecipitationInput {
  /** 0 to 1.5: 1 is a shower, 1.5 a storm. */
  rain: number
  /** 0 to 1. */
  snow: number
  /** The storm gust envelope, 0 lull to 1 peak. */
  gust: number
  /** Wind carrying the drops and flakes, m/s. */
  wind: Vector3
  /** World size of one screen pixel one metre from the camera. */
  pixel: number
  /** Share of the full counts drawn, 0 to 1. */
  share: number
  /** True under water: nothing falls. */
  hidden: boolean
}

export class Precipitation {
  private readonly rainLayers: RainField[]
  private readonly curtains: RainCurtains
  private readonly snow: SnowField
  private time = 0
  private rainTime = 0
  private curtainTime = 0
  private rainClock = 0
  private readonly groundTexture: DataTexture
  private readonly groundHeights = new Float32Array(GROUND_CELLS * GROUND_CELLS)
  private sinceGround = Infinity
  private readonly lastCamera = new Vector3()
  private tracked = false
  private readonly cameraVelocity = new Vector3()
  private readonly cameraStep = new Vector3()
  private readonly forward = new Vector3(0, 0, -1)
  private readonly snowVelocity = new Vector3()

  constructor(
    group: Group,
    private readonly floorAt: FloorAt,
    frame: FrameUniforms,
  ) {
    this.groundTexture = new DataTexture(this.groundHeights, GROUND_CELLS, GROUND_CELLS, RedFormat, FloatType)
    this.groundTexture.minFilter = NearestFilter
    this.groundTexture.magFilter = NearestFilter
    this.groundTexture.generateMipmaps = false
    this.groundTexture.needsUpdate = true
    this.rainLayers = (['mid', 'near'] as RainStreakLayer[]).map((layer) => new RainField(layer, RAIN_LAYERS[layer].count, this.groundTexture, frame))
    this.curtains = new RainCurtains(CURTAIN_COUNT, frame)
    this.snow = new SnowField(SNOW_COUNT, frame)
    group.add(this.curtains.mesh, ...this.rainLayers.map((l) => l.mesh), this.snow.mesh)
  }

  /** Instances drawn now, over every field. */
  get drawn(): number {
    let n = 0
    for (const layer of this.rainLayers) if (layer.mesh.visible) n += (layer.mesh.geometry as InstancedBufferGeometry).instanceCount
    if (this.snow.mesh.visible) n += (this.snow.mesh.geometry as InstancedBufferGeometry).instanceCount
    return n
  }

  get curtainsShown(): boolean {
    return this.curtains.mesh.visible
  }

  private trackCamera(dt: number, camera: PerspectiveCamera): void {
    const eye = camera.position
    if (this.tracked && dt > 1e-4) {
      this.cameraStep.subVectors(eye, this.lastCamera).divideScalar(dt)
      // A cut or a teleport is not a speed.
      if (this.cameraStep.length() > MAX_CAMERA_SPEED) this.cameraStep.set(0, 0, 0)
      this.cameraVelocity.lerp(this.cameraStep, 1 - Math.exp(-dt / 0.1))
    }
    this.tracked = true
    this.lastCamera.copy(eye)
    camera.getWorldDirection(this.forward)
    for (const layer of this.rainLayers) layer.uniforms.cameraVelocity.value.copy(this.cameraVelocity)
    if (this.sinceGround >= GROUND_INTERVAL) this.sampleGround(eye)
  }

  private sampleGround(eye: Vector3): void {
    this.sinceGround = 0
    const half = ((GROUND_CELLS - 1) * GROUND_CELL) / 2
    // Snapped to whole cells, so a still camera keeps the same samples.
    const x0 = Math.round(eye.x / GROUND_CELL) * GROUND_CELL - half
    const z0 = Math.round(eye.z / GROUND_CELL) * GROUND_CELL - half
    for (let j = 0; j < GROUND_CELLS; j++) {
      for (let i = 0; i < GROUND_CELLS; i++) this.groundHeights[j * GROUND_CELLS + i] = this.floorAt(x0 + i * GROUND_CELL, z0 + j * GROUND_CELL)
    }
    this.groundTexture.needsUpdate = true
    for (const layer of this.rainLayers) layer.uniforms.groundMap.value.set(x0, z0, 1 / GROUND_CELL, GROUND_CELLS)
  }

  /** Every frame. Allocates nothing. */
  update(dt: number, camera: PerspectiveCamera, input: PrecipitationInput): void {
    // 20 pi seconds holds a whole number of both snow sway periods (0.7 and 0.5 radians a second), so the wrap shows no jump.
    this.time = (this.time + dt) % (20 * Math.PI)
    this.rainTime = (this.rainTime + dt) % TIME_WRAP
    this.rainClock = (this.rainClock + dt) % 10000
    this.curtainTime += dt
    if (this.curtainTime > CURTAIN_WRAP) {
      this.curtainTime = 0
      this.curtains.reset()
    }
    this.sinceGround += dt
    const { wind, pixel, share } = input
    const snowAmount = input.hidden ? 0 : input.snow * 1.5
    this.snow.set(snowAmount, share)
    const strength = input.hidden ? 0 : input.rain
    if (strength > 0 || snowAmount > 0) this.trackCamera(dt, camera)
    else this.tracked = false

    const density = rainDensity(strength, input.gust, this.rainClock) * share
    for (const layer of this.rainLayers) {
      layer.set(density)
      if (density <= 0) continue
      const u = layer.uniforms
      u.time.value = this.rainTime
      advance(u.drift.value, wind, dt, layer.radius * 2)
      u.wind.value.copy(wind)
      u.pixel.value = pixel
    }

    const c = this.curtains.uniforms
    this.curtains.update(this.curtainTime, curtainsWanted(strength, this.curtains.max), this.lastCamera, this.forward.x, this.forward.z, this.floorAt)
    c.wind.value.copy(wind)
    c.opacity.value = curtainOpacity(strength) * Math.min(1, strength * 2)
    c.shade.value = curtainShade(strength)

    if (snowAmount > 0) {
      const s = this.snow.uniforms
      this.snowVelocity.set(wind.x * 0.6, -SNOW_FALL, wind.z * 0.6)
      advance(s.offset.value, this.snowVelocity, dt, SNOW_RADIUS * 2)
      s.time.value = this.time
      s.pixel.value = pixel
    }
  }

  dispose(): void {
    for (const layer of this.rainLayers) layer.dispose()
    this.curtains.dispose()
    this.snow.dispose()
    this.groundTexture.dispose()
  }
}

function advance(offset: Vector3, velocity: Vector3, dt: number, side: number): void {
  offset.x = (((offset.x + velocity.x * dt) % side) + side) % side
  offset.y = (((offset.y + velocity.y * dt) % side) + side) % side
  offset.z = (((offset.z + velocity.z * dt) % side) + side) % side
}
