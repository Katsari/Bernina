/**
 * The wind curls, laid over the frame after the paint and the grade at the
 * full output size, so neither the paint filter nor the scene's upscaling
 * reaches them. The curl target holds premultiplied colour, and in alpha
 * the share of the frame each pixel lets through. Each curl hides itself
 * behind the scene's surface, reading the scene depth this pass hands to
 * the overlay, so the target needs no depth of its own.
 */
import { Fn, pass, screenUV, vec4 } from 'three/tsl'
import { UnsignedByteType, type PassNode } from 'three/webgpu'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { OverlayScene } from '../overlay'
import type { RenderPass } from '../pass'

export function windCurlsPass(_uniforms: FrameUniforms, overlay: OverlayScene): RenderPass {
  let drawn: PassNode | null = null
  let depth: OverlayScene['sceneDepth']['value'] | null = null
  return {
    name: 'wind-curls',
    enabled: () => true,
    build(frame) {
      // Display colour and a share fit in 8 bits; MSAA and a depth target would cost more than the strokes.
      const curls = pass(overlay.curls, overlay.camera, { type: UnsignedByteType, samples: 0, depthBuffer: false })
      drawn = curls
      depth = frame.depth.value
      overlay.sceneDepth.value = depth
      const paint = curls.getTextureNode('output')
      const color = Fn(() => {
        const base = frame.color
        const curl = paint.sample(screenUV)
        return vec4(base.rgb.mul(curl.a).add(curl.rgb), base.a)
      })()
      return { ...frame, color }
    },
    show(shown) {
      if (shown && depth) overlay.sceneDepth.value = depth
    },
    dispose() {
      drawn?.dispose()
      drawn = null
      depth = null
    },
  }
}
