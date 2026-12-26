/**
 * The overlay drawn after the temporal resolve (`render/overlay.ts`): the
 * motes in the air round the eagle, added onto the frame where they are
 * nearer than the scene, and the speed vignette. The overlay scene is drawn
 * at the scene's scale with a camera of its own that has no jitter, so the
 * resolve can neither smear nor drop a mote.
 */
import { Fn, float, getViewPosition, length, pass, screenUV, smoothstep, uniform, vec2, vec4 } from 'three/tsl'
import type { PassNode } from 'three/webgpu'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { OverlayScene } from '../overlay'
import type { RenderPass } from '../pass'

/** Metres a mote may lie behind the scene's surface and still show, so one touching the ground does not flicker in and out. */
const DEPTH_SOFT = 0.3
/** The vignette darkens from this distance from the frame's middle (half the height is 0.5) out to `VIGNETTE_EDGE`. */
const VIGNETTE_START = 0.3
const VIGNETTE_EDGE = 0.95

export function motesPass(_uniforms: FrameUniforms, overlay: OverlayScene): RenderPass {
  let drawn: PassNode | null = null
  return {
    name: 'motes',
    enabled: () => true,
    build(frame, settings) {
      const motes = pass(overlay.scene, overlay.camera)
      if (settings.sceneScale !== 1) motes.setResolutionScale(settings.sceneScale)
      drawn = motes
      const light = motes.getTextureNode('output')
      const moteDepth = motes.getTextureNode('depth')
      // Uniforms on the cameras' own matrices; the pipeline's quad pass has a camera of its own.
      const sceneInverse = uniform(frame.camera.projectionMatrixInverse)
      const overlayInverse = uniform(overlay.camera.projectionMatrixInverse)
      const aspect = uniform(1)
      const camera = frame.camera as { aspect?: number }
      aspect.onFrameUpdate(() => camera.aspect ?? 1)
      const color = Fn(() => {
        const base = frame.color
        const added = light.sample(screenUV).rgb
        const sceneDistance = getViewPosition(screenUV, frame.depth.sample(screenUV).r, sceneInverse).z.negate()
        const moteDistance = getViewPosition(screenUV, moteDepth.sample(screenUV).r, overlayInverse).z.negate()
        const shown = smoothstep(-DEPTH_SOFT, DEPTH_SOFT, sceneDistance.sub(moteDistance))
        const offset = screenUV.sub(0.5).mul(vec2(aspect, 1))
        const dark = float(1).sub(overlay.vignette.mul(smoothstep(VIGNETTE_START, VIGNETTE_EDGE, length(offset))))
        return vec4(base.rgb.add(added.mul(shown)).mul(dark), base.a)
      })()
      return { ...frame, color }
    },
    dispose() {
      drawn?.dispose()
      drawn = null
    },
  }
}
