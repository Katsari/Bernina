/**
 * Lets a draw outside the animation loop count as a frame of its own.
 * three.js draws the scene pass and each shadow map once a frame, so a
 * second draw in the same frame, such as a precompile draw under the
 * loading screen, would build its objects for neither. Private renderer
 * members are touched only here.
 */
import type { WebGPURenderer } from 'three/webgpu'

interface FrameInternals {
  _nodes: { nodeFrame: { update(): void } }
}

/** Starts a new node frame, as the animation loop does before each frame. */
export function beginNodeFrame(renderer: WebGPURenderer): void {
  ;(renderer as unknown as FrameInternals)._nodes.nodeFrame.update()
}
