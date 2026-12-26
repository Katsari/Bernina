/**
 * The sun and sky light for the node renderer: one directional light with
 * stable cascaded shadow maps round the camera and the mountain shadow map
 * past them, and a hemisphere fill. Both take their direction and colour
 * from the frame uniforms each frame.
 */
import { DirectionalLight, HemisphereLight, PCFShadowMap, type Camera, type Scene, type WebGPURenderer } from 'three/webgpu'
import type { TierSettings } from '../render/settings'
import type { FrameUniforms } from './frame-uniforms'
import { StableCascades } from './cascades'

export interface SunLight {
  sun: DirectionalLight
  sky: HemisphereLight
  /** Moves the light round the camera and copies the frame uniforms in; call once a frame before rendering. */
  follow(camera: Camera): void
  /** Frames each cascade map was redrawn since the sun was made; empty without shadows. */
  cascadeRedraws(): readonly number[]
  /**
   * Puts the lights in the scene or takes them out, and sets the renderer's
   * shadow switch for this sun. A sun kept out of the scene keeps its
   * lights, so materials built for them are built once.
   */
  show(on: boolean): void
  /** Draws only the objects on `mask`'s layers into the shadow maps, or with null the usual ones again. */
  casterLayers(mask: number | null): void
  dispose(): void
}

/** How far out along the sun direction the light sits, metres. Only its direction matters; the cascades place themselves. */
const SUN_DISTANCE = 6000
/**
 * Layer of meshes drawn only into the shadow maps, such as the coarse
 * terrain casters. The main camera sees layer 0 alone.
 */
export const SHADOW_CASTER_LAYER = 1
/** The layers the shadow maps draw: layer 0 and the casters' own. */
const CASTER_LAYERS = 1 | (1 << SHADOW_CASTER_LAYER)
/** Depth offset against shadow acne on the long, shallow slopes a 2048 map spreads over kilometres; a share of `SHADOW_DEPTH`. */
const SHADOW_BIAS = -0.0004
/**
 * Texels of the filter round each shadow lookup: a soft edge, as sun
 * shadows show under the half-degree sun and the haze.
 */
const SHADOW_SOFTNESS = 3
/**
 * Share of the sun a near shadow takes away. Some sun always reaches
 * shaded ground through gaps and by bouncing off what is round it, so
 * shade stays a deep, cool colour and never falls to black.
 */
const SHADOW_STRENGTH = 0.86

/** Owns the renderer's shadow map switch while shown. Made shown. */
export function createSun(renderer: WebGPURenderer, scene: Scene, settings: TierSettings, frame: FrameUniforms): SunLight {
  const sun = new DirectionalLight()
  const sky = new HemisphereLight()
  const show = (on: boolean): void => {
    if (on) {
      renderer.shadowMap.enabled = settings.shadowCascades > 0
      renderer.shadowMap.type = PCFShadowMap
      scene.add(sun, sun.target, sky)
    } else {
      scene.remove(sun, sun.target, sky)
    }
  }
  show(true)
  let csm: StableCascades | null = null
  if (settings.shadowCascades > 0) {
    sun.castShadow = true
    sun.shadow.mapSize.set(settings.shadowMapSize, settings.shadowMapSize)
    sun.shadow.bias = SHADOW_BIAS
    // Set before the cascades are made: each clones this shadow.
    sun.shadow.radius = SHADOW_SOFTNESS
    sun.shadow.intensity = SHADOW_STRENGTH
    // Every cascade clones this camera, so each sees layer 0 and the casters' layer.
    sun.shadow.camera.layers.mask = CASTER_LAYERS
    csm = new StableCascades(sun, {
      cascades: settings.shadowCascades,
      distance: settings.shadowDistance,
      staggered: settings.shadowStaggered,
    }, frame)
    sun.shadow.shadowNode = csm
  }
  return {
    sun,
    sky,
    follow(camera) {
      const direction = frame.sunDirection.value
      sun.color.copy(frame.sunColor.value)
      sun.intensity = 1
      sky.color.copy(frame.skyLight.value)
      sky.groundColor.copy(frame.groundLight.value)
      sky.intensity = 1
      sun.target.position.copy(camera.position)
      sun.position.copy(direction).multiplyScalar(SUN_DISTANCE).add(camera.position)
    },
    cascadeRedraws: () => csm?.redraws ?? [],
    show,
    casterLayers(mask) {
      const layers = mask ?? CASTER_LAYERS
      sun.shadow.camera.layers.mask = layers
      csm?.setCasterLayers(layers)
    },
    dispose() {
      csm?.dispose()
      sun.dispose()
      sky.dispose()
      scene.remove(sun, sun.target, sky)
    },
  }
}
