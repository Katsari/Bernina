/**
 * Soft halation round the brightest things in the frame, as in Ghibli skies:
 * the sun, its reflection on water, and lamps and lit windows at night. It
 * blooms the HDR colour above a threshold, before the tone map flattened
 * it, so only real light sources glow and sunlit snow does not.
 *
 * The glow joins the frame at one of two places, by the look's
 * `beforePaint`: here, before the structure tensor, so the Kuwahara paints
 * over it; or at the end of the gouache grade, over the finished paint.
 */
import type { Node } from 'three/webgpu'
import { Fn, dot, exp, float, max, min, smoothstep, vec3, vec4 } from 'three/tsl'
import BloomNode from 'three/addons/tsl/display/BloomNode.js'
import { FRAME_LOOK } from '../../painterly/look/frame'
import { lookColour, lookNumber } from '../look-uniforms'
import type { RenderPass } from '../pass'
import { paintLeftOut } from '../settings'

const LUMA = vec3(0.2126, 0.7152, 0.0722)
/** The glow's size against the output. */
const GLOW_SCALE = 0.25

export function glowPass(): RenderPass {
  let bloom: BloomNode | null = null
  return {
    name: 'glow',
    enabled: (settings) => !paintLeftOut(settings, 'glow'),
    build(frame) {
      const hdr = frame.hdr
      if (!hdr) return frame
      const look = FRAME_LOOK.glow
      const threshold = lookNumber(() => look.threshold)
      const knee = lookNumber(() => Math.max(look.knee, 1e-3))
      const cap = lookNumber(() => look.cap)
      const strength = lookNumber(() => look.strength)
      const spread = lookNumber(() => look.spread)
      const tint = lookColour(() => look.tint)
      const before = lookNumber(() => (look.beforePaint ? 1 : 0))

      const source = Fn(() => {
        const light = hdr.rgb.max(0).toVar()
        const luminance = dot(light, LUMA).toVar()
        const held = light.mul(min(cap.div(max(luminance, 1e-4)), 1))
        // Karis weight suppresses single-pixel specular fireflies before quarter-res downsampling.
        const karis = float(1).div(luminance.add(1))
        return vec4(held.mul(smoothstep(threshold, threshold.add(knee), luminance)).mul(karis), 1)
      })()
      bloom = new BloomNode(source, 1, spread, 0)
      // A soft halation loses nothing at quarter size, and the blur chain costs a quarter of half size.
      bloom.setResolutionScale(GLOW_SCALE)
      // The source carries its own threshold and knee; this passes every lit pixel of it, and 0 would divide by zero.
      bloom.smoothWidth.value = 1e-4
      const glow: Node<'vec3'> = vec3(1).sub(exp(bloom.rgb.negate())).mul(tint).mul(strength)
      const display = frame.color.rgb
      const beforeShare = glow.mul(before)
      const painted = vec3(1).sub(vec3(1).sub(display).mul(vec3(1).sub(beforeShare)))
      return { ...frame, color: vec4(painted, frame.color.a), glow: glow.mul(before.oneMinus()) }
    },
    dispose() {
      bloom?.dispose()
      bloom = null
    },
  }
}
