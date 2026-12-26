/**
 * Photo mode's depth of field: a single-pass scatter-as-gather blur of the
 * temporal resolve's output, before the tone map, so
 * bright highlights stay HDR and open into soft discs. It joins the output
 * shader with no target of its own, and only while photo mode asks for it:
 * the graph shows another output without it the rest of the time, so
 * flight does not carry its shader.
 *
 * Each pixel gathers a golden-angle spiral of samples as wide as its own
 * blur, or as the blur of a nearer object that may spill over it. A sample
 * counts when its own blur disc reaches the pixel; a sample behind the
 * pixel may not spill more than the pixel's own blur allows, so a sharp
 * subject keeps its edge against a soft background.
 */
import { Fn, If, Loop, abs, cos, float, getViewPosition, max, min, mix, screenSize, screenUV, select, sin, smoothstep, sqrt, uniform, vec2, vec4 } from 'three/tsl'
import type { Node, PerspectiveCamera, TextureNode } from 'three/webgpu'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { RenderPass } from '../pass'

const SAMPLES = 48
/** Taps round a pixel that look for a nearer object whose blur may spill over it. */
const REACH_TAPS = 8
const GOLDEN_ANGLE = 2.399963
/** Below this many pixels of blur the pixel is left as the resolve drew it. */
const SHARP_PX = 0.5

export function depthOfFieldPass(uniforms: FrameUniforms): RenderPass {
  return {
    name: 'depth-of-field',
    enabled: (settings) => settings.antiAliasing !== 'none',
    active: () => uniforms.photoDofOn.value > 0.5,
    build(frame) {
      const source = frame.colorTexture
      if (!source) return frame
      const depth: TextureNode = frame.depth
      const projectionInverse = uniform((frame.camera as PerspectiveCamera).projectionMatrixInverse)
      /** Metres along the view, from the scene depth at `uv`. */
      const viewDepth = (uv: Node<'vec2'>): Node<'float'> => getViewPosition(uv, depth.sample(uv).r, projectionInverse).z.negate()
      /** Radius in pixels of the blur disc of a point `z` metres away. */
      const blurRadius = (z: Node<'float'>): Node<'float'> =>
        min(abs(uniforms.photoFocusInverse.sub(float(1).div(max(z, 0.01)))).mul(uniforms.photoDofScale), uniforms.photoDofMax).mul(screenSize.y).mul(0.5)

      const color = Fn(() => {
        const out = vec4(frame.color).toVar()
        const texel = vec2(1).div(screenSize).toVar()
        const centreZ = viewDepth(screenUV).toVar()
        const centreBlur = blurRadius(centreZ).toVar()
        const widest = uniforms.photoDofMax.mul(screenSize.y).mul(0.5).toVar()
        // A nearer object within half the widest blur may spill over this pixel.
        const reach = centreBlur.toVar()
        Loop(REACH_TAPS, ({ i }) => {
          const angle = float(i).mul((2 * Math.PI) / REACH_TAPS)
          const tap = screenUV.add(vec2(cos(angle), sin(angle)).mul(widest.mul(0.5)).mul(texel))
          const z = viewDepth(tap)
          reach.assign(select(z.lessThan(centreZ), max(reach, blurRadius(z)), reach))
        })
        If(reach.greaterThan(SHARP_PX), () => {
          const sum = out.rgb.toVar()
          const count = float(1).toVar()
          Loop(SAMPLES, ({ i }) => {
            const k = float(i)
            const radius = sqrt(k.add(0.5).div(SAMPLES)).mul(reach)
            const angle = k.mul(GOLDEN_ANGLE)
            const tap = screenUV.add(vec2(cos(angle), sin(angle)).mul(radius).mul(texel))
            const z = viewDepth(tap)
            const own = blurRadius(z)
            const spill = select(z.greaterThan(centreZ), min(own, centreBlur.mul(2)), own)
            const weight = smoothstep(radius.sub(1), radius.add(1), spill)
            sum.addAssign(mix(sum.div(count), source.sample(tap).rgb.max(0), weight))
            count.addAssign(1)
          })
          out.rgb.assign(sum.div(count))
        })
        return out
      })()
      return { ...frame, color }
    },
    dispose() {},
  }
}
