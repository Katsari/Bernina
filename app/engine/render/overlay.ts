/**
 * What the render graph draws after the temporal resolve, so upscaling can
 * neither smear nor drop it: a scene of its own, seen from a camera that
 * copies the game's camera without the resolve's sub-pixel jitter, and the
 * speed vignette laid over the frame in the same step. A second scene,
 * `curls`, is drawn at full size after the paint, so the paint filter
 * cannot smear it either.
 */
import { Color, DepthTexture, PerspectiveCamera, Scene, type TextureNode, type UniformNode } from 'three/webgpu'
import { screenUV, texture, uniform } from 'three/tsl'

export interface OverlayScene {
  scene: Scene
  /** Drawn after the paint by `render/passes/wind-curls.ts`, with the same camera. */
  curls: Scene
  /** The shown graph's scene depth read at the pixel being drawn, so a curl can hide behind the land; the graph sets its texture. */
  sceneDepth: TextureNode
  /** Copied from the game's camera each frame, before the frame is drawn. */
  camera: PerspectiveCamera
  /** 0 to 1: how much the frame's corners darken. */
  vignette: UniformNode<'float', number>
}

export function createOverlay(): OverlayScene {
  const scene = new Scene()
  // Cleared to black, since the overlay adds its light to the frame.
  scene.background = new Color(0, 0, 0)
  const curls = new Scene()
  // Clear alpha 1 is the frame let through; each curl's blend lowers it (`materials/nodes/wind-curls.ts`).
  curls.background = new Color(0, 0, 0)
  // A depth texture from the start, so the shader is built for one.
  const sceneDepth = texture(new DepthTexture(1, 1), screenUV)
  return { scene, curls, sceneDepth, camera: new PerspectiveCamera(), vignette: uniform(0) }
}
