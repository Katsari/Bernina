/**
 * Photo mode's filter on the displayed colour, after the gouache grade, so the
 * screen shows what the saved photo holds. It joins the output shader, with
 * no target of its own, and outside photo mode a uniform branch skips it.
 */
import { clamp, Fn, If, vec4 } from 'three/tsl'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { RenderPass } from '../pass'
import { fromSrgb, toSrgb } from '../srgb'

export function photoFilterPass(uniforms: FrameUniforms): RenderPass {
  return {
    name: 'photo-filter',
    enabled: () => true,
    build(frame) {
      const color = Fn(() => {
        const out = vec4(frame.color).toVar()
        If(uniforms.photoFilterOn.greaterThan(0.5), () => {
          // The matrix works on sRGB values, as the saved photo's bytes are.
          const shown = toSrgb(out.rgb)
          const filtered = clamp(uniforms.photoFilter.mul(vec4(shown, 1)).xyz, 0, 1)
          out.rgb.assign(fromSrgb(filtered))
        })
        return out
      })()
      return { ...frame, color }
    },
    dispose() {},
  }
}
