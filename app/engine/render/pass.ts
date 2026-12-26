/**
 * One step of the render graph. A pass takes the frame so far and returns it
 * with its own work added; it owns the nodes and targets it made and frees
 * them in `dispose`. The graph asks `enabled` once, when it is built, so a
 * tier change means a new graph, never a branch inside a pass.
 */
import type { Camera, Node, RenderTarget, TextureNode } from 'three/webgpu'
import type { TierSettings } from './settings'

export interface FrameBuffers {
  /** Colour of the frame so far: linear HDR until the tone map, linear display colour from 0 to 1 after it. */
  color: Node<'vec4'>
  /** The scene pass's own colour, before any pass. */
  scene: TextureNode
  depth: TextureNode
  /** View-space normals packed to RGB; alpha 1 on foliage. */
  normal: TextureNode
  velocity: TextureNode
  /** Where lakes mirror the sky, and how much; layout in `materials/nodes/lib/lake-mirror.ts`. */
  mirror: TextureNode
  camera: Camera
  /** `color` as a texture a pass can sample round each pixel, once a pass has drawn it into one; else absent. */
  colorTexture?: TextureNode
  /** Linear HDR colour with the exposure applied, as the tone map took it; set from the tone map on. */
  hdr?: Node<'vec4'>
  /** Smoothed structure tensor of the display colour, (Jxx, Jyy, Jxy), at quarter size; set from the structure tensor on. */
  tensor?: TextureNode
  /** Glow in display units, still to be added after the paint; set by the glow pass. */
  glow?: Node<'vec3'>
}

export interface RenderPass {
  readonly name: string
  enabled(settings: TierSettings): boolean
  /**
   * For a pass that is only wanted now and then, such as photo mode's: the
   * graph then builds an output of its own with it (and no other such pass)
   * and shows that one only while this returns true, so the usual frame does
   * not carry its shader. The passes after it are made again for each such
   * output, so they must keep no state of their own.
   */
  active?(): boolean
  build(frame: FrameBuffers, settings: TierSettings): FrameBuffers
  /** Targets this pass draws into, by name, for the frame checks. */
  targets?(): Record<string, RenderTarget>
  /** Whether the graph's frames reach the screen; see `RenderGraph.show`. */
  show?(shown: boolean): void
  dispose(): void
}
