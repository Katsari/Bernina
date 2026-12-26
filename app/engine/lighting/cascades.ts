/**
 * Cascaded sun shadows that hold still as the camera moves, blended with the
 * world-fixed mountain shadow map.
 *
 * Each cascade is the smallest sphere round its slice of the view, so its
 * size never changes as the camera turns. The sphere's centre is snapped to
 * whole shadow texels in light space, so a shadow edge stays on the same
 * texels while the camera moves. The light sits far enough toward the sun
 * that every peak able to shade the sphere is drawn into the map.
 *
 * `CSMShadowNode` keeps its cascade fit in private methods; this file is the
 * one place that overrides them.
 */
import { Matrix4, Vector3, type DirectionalLight, type Node, type NodeBuilder, type NodeFrame, type PerspectiveCamera } from 'three/webgpu'
import { abs, float, max, min, mix, positionView, positionWorld, smoothstep, vec3, vec4 } from 'three/tsl'
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js'
import type { FrameUniforms } from './frame-uniforms'
import { cloudShadowLight } from './cloud-shadow'

/** World Y above the highest ground a shadow can come from, metres: Piz Bernina (4,049 m) less the 400 m offset, plus trees and masts. */
export const HIGHEST_CASTER_Y = 3700
/** Farthest toward the sun a cascade draws casters, metres. Longer shadows come from the mountain shadow map. */
export const MAX_CASTER_REACH = 12_000
/** Shadow camera depth, metres. Fixed, so the depth bias means the same distance in every cascade and at every sun height. */
export const SHADOW_DEPTH = 18_000
/** The last cascade fades out over this share of the shadow distance; the mountain map takes over across the same band. */
const FADE_SHARE = 0.25

export interface CascadeSphere {
  /** Distance of the centre in front of the camera, along its view axis, metres. */
  depth: number
  radius: number
}

/**
 * The smallest sphere round the part of a perspective view between two
 * depths along its axis. It depends only on the depths, the field of view and
 * the aspect, never on where the camera looks.
 *
 * @param tanHalfY Tangent of half the vertical field of view.
 */
export function sliceSphere(near: number, far: number, tanHalfY: number, aspect: number): CascadeSphere {
  // Squared distance from the axis to a corner, per metre of depth.
  const k2 = tanHalfY * tanHalfY * (1 + aspect * aspect)
  const depth = Math.min(far, ((near + far) * (1 + k2)) / 2)
  return { depth, radius: Math.sqrt((far - depth) ** 2 + far * far * k2) }
}

/**
 * The depth slices `CSMShadowNode` samples each cascade over, with the fade
 * band it blends across on each side, as spheres.
 *
 * @param breaks Far end of each cascade as a share of `far`, as `CSMShadowNode.breaks`.
 */
export function cascadeSpheres(breaks: readonly number[], near: number, far: number, tanHalfY: number, aspect: number): CascadeSphere[] {
  const last = breaks.length - 1
  return breaks.map((end, i) => {
    const start = i === 0 ? 0 : breaks[i - 1]!
    // CSMShadowNode's fade margin is 0.25 * edge^2 of the range, half on each side of a break.
    const below = i === 0 ? 0 : 0.125 * start * start
    const above = i === last ? 0 : 0.125 * end * end
    return sliceSphere(Math.max(near, (start - below) * far), (end + above) * far, tanHalfY, aspect)
  })
}

/**
 * Metres toward the sun a cascade must draw casters so the highest ground can
 * shade its lowest point, capped at `MAX_CASTER_REACH`.
 *
 * @param lowestY World Y of the bottom of the cascade's sphere.
 * @param sunY Upward part of the unit vector toward the sun.
 */
export function casterReach(lowestY: number, sunY: number): number {
  if (sunY <= 0) return MAX_CASTER_REACH
  return Math.min(MAX_CASTER_REACH, Math.max(0, HIGHEST_CASTER_Y - lowestY) / sunY)
}

/** Rounds a light-space coordinate to the nearest whole texel. */
export function snapToTexel(value: number, texel: number): number {
  return Math.round(value / texel) * texel
}

const _toSun = new Vector3()
const _forward = new Vector3()
const _centre = new Vector3()
const _orientation = new Matrix4()
const _inverse = new Matrix4()
const _up = new Vector3(0, 1, 0)

interface CascadeLight {
  position: Vector3
  target: { position: Vector3; updateMatrixWorld(): void; parent: unknown }
  shadow?: { camera: { left: number; right: number; top: number; bottom: number; near: number; far: number; layers: { mask: number }; updateProjectionMatrix(): void }; mapSize: { width: number }; autoUpdate: boolean; needsUpdate: boolean }
  parent: unknown
  updateMatrixWorld(): void
}

export interface StableCascadesOptions {
  cascades: number
  /** Metres from the eye the last cascade reaches. */
  distance: number
  /**
   * Cascades past the first redraw on alternate frames, taking turns. The
   * maps are fixed in the world, so a map a frame old is still right for
   * everything that stands still; only a moving train's shadow lags a frame.
   */
  staggered: boolean
}

export class StableCascades extends CSMShadowNode {
  private spheres: CascadeSphere[] = []
  private fittedFov = 0
  private fittedAspect = 0
  private fittedNear = 0
  private readonly staggered: boolean
  /** Frames each cascade map was redrawn, for the stats. */
  readonly redraws: number[]

  constructor(
    light: DirectionalLight,
    options: StableCascadesOptions,
    private readonly frame: FrameUniforms,
  ) {
    super(light, { cascades: options.cascades, maxFar: options.distance, mode: 'practical' })
    this.fade = true
    this.staggered = options.staggered
    this.redraws = new Array<number>(options.cascades).fill(0)
  }

  /** Sets the layers every cascade's shadow camera draws. Cascades made later copy the sun's shadow camera instead. */
  setCasterLayers(mask: number): void {
    for (const cascade of this.lights) (cascade as CascadeLight).shadow!.camera.layers.mask = mask
  }

  /** Called by `updateFrustums` after the breaks are set. */
  protected _updateShadowBounds(): void {
    const camera = this.camera as PerspectiveCamera
    const far = Math.min(camera.far, this.maxFar)
    const tanHalfY = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom
    this.spheres = cascadeSpheres(this.breaks, camera.near, far, tanHalfY, camera.aspect)
    this.fittedFov = camera.fov
    this.fittedAspect = camera.aspect
    this.fittedNear = camera.near
    for (let i = 0; i < this.lights.length; i++) {
      const shadowCamera = (this.lights[i] as CascadeLight).shadow!.camera
      const r = this.spheres[i]!.radius
      shadowCamera.left = -r
      shadowCamera.right = r
      shadowCamera.top = r
      shadowCamera.bottom = -r
      shadowCamera.near = 1
      shadowCamera.far = SHADOW_DEPTH
      shadowCamera.updateProjectionMatrix()
    }
  }

  override updateBefore(frame: NodeFrame): undefined {
    const camera = this.camera as PerspectiveCamera
    if (camera.fov !== this.fittedFov || camera.aspect !== this.fittedAspect || camera.near !== this.fittedNear) this.updateFrustums()
    const light = this.light as DirectionalLight
    const parent = light.parent
    _toSun.subVectors(light.position, light.target.position).normalize()
    // Rotation only: light space shares the world origin, so snapped texels are fixed in the world.
    _orientation.lookAt(light.position, light.target.position, _up)
    _inverse.copy(_orientation).invert()
    _forward.set(0, 0, -1).transformDirection(camera.matrixWorld)
    for (let i = 0; i < this.lights.length; i++) {
      const cascade = this.lights[i] as CascadeLight
      if (cascade.parent === null && parent) {
        parent.add(cascade.target as never)
        parent.add(cascade as never)
      }
      const shadow = cascade.shadow!
      if (this.staggered && i > 0) {
        shadow.autoUpdate = false
        shadow.needsUpdate = (frame.frameId + i) % 2 === 0
      }
      if (shadow.autoUpdate || shadow.needsUpdate) this.redraws[i]!++
      const { depth, radius } = this.spheres[i]!
      _centre.setFromMatrixPosition(camera.matrixWorld).addScaledVector(_forward, depth)
      const reach = casterReach(_centre.y - radius, _toSun.y)
      _centre.applyMatrix4(_inverse)
      const texel = (2 * radius) / shadow.mapSize.width
      _centre.x = snapToTexel(_centre.x, texel)
      _centre.y = snapToTexel(_centre.y, texel)
      _centre.z += radius + reach
      _centre.applyMatrix4(_orientation)
      cascade.position.copy(_centre)
      cascade.target.position.copy(_centre).sub(_toSun)
      cascade.updateMatrixWorld()
      cascade.target.updateMatrixWorld()
    }
    return undefined
  }

  /**
   * The cascades' light (1 lit, 0 shadowed) with the mountain map: near the
   * eye the cascades decide and only the map's deep shadow is added, for
   * peaks beyond a cascade's reach; across the last cascade's fade the map
   * takes over, and past it the map alone shades. Cloud shadows darken all of it.
   */
  override setup(builder: NodeBuilder): Node<'vec4'> {
    const cascaded = super.setup(builder) as Node<'vec4'>
    const f = this.frame
    const uv = positionWorld.xz.mul(f.mountainShadowScale).add(0.5)
    const both = f.mountainShadow.sample(uv)
    // The ground past the box has no map; its edge texels would smear outward.
    const edge = abs(uv.sub(0.5))
    const inside = float(1).sub(smoothstep(0.485, 0.5, max(edge.x, edge.y)))
    const mountainLit = float(1).sub(mix(both.r, both.g, f.mountainShadowBlend).mul(inside))
    const core = smoothstep(0, 0.2, mountainLit)
    const distance = this.maxFar
    const near = float(1).sub(smoothstep(distance * (1 - FADE_SHARE), distance, positionView.z.negate()))
    return vec4(mix(vec3(mountainLit), min(cascaded.rgb, vec3(core)), near).mul(cloudShadowLight(f)), 1)
  }
}
