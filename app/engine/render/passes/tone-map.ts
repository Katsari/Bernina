/**
 * Exposure and AgX tone mapping, from linear HDR to linear display colour
 * from 0 to 1. Every look decision happens after it, in the gouache passes,
 * on what the eye sees. The renderer's own tone mapping is off; its output
 * transform only encodes to sRGB.
 */
import { Fn, clamp, float, log2, mat3, max, pow, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { RenderPass } from '../pass'

// AgX as three.js has it (`agxToneMapping` in ToneMappingFunctions.js).
const SRGB_TO_REC2020 = mat3(vec3(0.6274, 0.0691, 0.0164), vec3(0.3293, 0.9195, 0.088), vec3(0.0433, 0.0113, 0.8956))
const REC2020_TO_SRGB = mat3(vec3(1.6605, -0.1246, -0.0182), vec3(-0.5876, 1.1329, -0.1006), vec3(-0.0728, -0.0083, 1.1187))
const AGX_INSET = mat3(
  vec3(0.856627153315983, 0.137318972929847, 0.11189821299995),
  vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903),
  vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859),
)
const AGX_OUTSET = mat3(
  vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826),
  vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294),
  vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405),
)
const AGX_MIN_EV = -12.47393
const AGX_MAX_EV = 4.026069

const agxCurve = Fn(([x]: [Node<'vec3'>]) => {
  const x2 = x.mul(x)
  const x4 = x2.mul(x2)
  return x4.mul(x2).mul(15.5).sub(x4.mul(x).mul(40.14)).add(x4.mul(31.96)).sub(x2.mul(x).mul(6.868)).add(x2.mul(0.4298)).add(x.mul(0.1191)).sub(0.00232)
})

export function toneMapPass(uniforms: FrameUniforms): RenderPass {
  return {
    name: 'tone-map',
    enabled: () => true,
    build(frame) {
      const hdr = vec4(frame.color.rgb.mul(uniforms.exposure), frame.color.a)
      const color = Fn(() => {
        const linear = SRGB_TO_REC2020.mul(hdr.rgb)
        const logged = log2(max(AGX_INSET.mul(linear), 1e-10)).sub(AGX_MIN_EV).div(AGX_MAX_EV - AGX_MIN_EV)
        const curved = agxCurve(clamp(logged, 0, 1))
        const display = REC2020_TO_SRGB.mul(pow(AGX_OUTSET.mul(curved).max(0), vec3(2.2)))
        return vec4(clamp(display, 0, 1), float(frame.color.a))
      })()
      // The resolve's texture holds HDR colour, so later passes must make their own of the display colour.
      return { ...frame, color, hdr, colorTexture: undefined }
    },
    dispose() {},
  }
}
