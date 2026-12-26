/**
 * The structure tensor of the display colour, which tells the Kuwahara which
 * way strokes run and how strongly. A 3x3 Sobel per colour channel, packed
 * as (Jxx, Jyy, Jxy), at quarter size, then a separable Gaussian so the
 * stroke direction holds steady from frame to frame. The stroke direction
 * changes slowly across the picture, so a quarter-size tensor read with
 * bilinear filtering steers the brush as a half-size one does.
 *
 * It also draws the display colour into a texture at output size, which the
 * Kuwahara samples round each pixel.
 */
import { HalfFloatType } from 'three/webgpu'
import type { Node, RenderTarget, RTTNode, TextureNode } from 'three/webgpu'
import { Fn, convertToTexture, dot, exp, float, rtt, uv, vec2, vec4 } from 'three/tsl'
import { FRAME_LOOK } from '../../painterly/look/frame'
import { lookNumber } from '../look-uniforms'
import type { RenderPass } from '../pass'
import { paintLeftOut } from '../settings'
import { sizeOf } from '../texel'

/** The tensor's size against the output. */
const TENSOR_SCALE = 0.25
/** Taps each side of the centre in each Gaussian direction, in tensor pixels: three sigma at the widest smoothing. */
const GAUSS_REACH = 6

function sobel(source: TextureNode): Node<'vec4'> {
  return Fn(() => {
    // Two output pixels apart, the scale of the strokes, whatever the tensor's size; a bilinear read between them averages four.
    const step = vec2(2).div(sizeOf(source))
    const at = uv()
    const tap = (x: number, y: number): Node<'vec3'> => source.sample(at.add(step.mul(vec2(x, y)))).rgb
    const nw = tap(-1, -1).toVar()
    const n = tap(0, -1).toVar()
    const ne = tap(1, -1).toVar()
    const w = tap(-1, 0).toVar()
    const e = tap(1, 0).toVar()
    const sw = tap(-1, 1).toVar()
    const s = tap(0, 1).toVar()
    const se = tap(1, 1).toVar()
    const gx = ne.add(e.mul(2)).add(se).sub(nw).sub(w.mul(2)).sub(sw).mul(0.25)
    const gy = sw.add(s.mul(2)).add(se).sub(nw).sub(n.mul(2)).sub(ne).mul(0.25)
    return vec4(dot(gx, gx), dot(gy, gy), dot(gx, gy), 1)
  })()
}

/**
 * One direction of the Gaussian, `GAUSS_REACH` texels each side. Each pair
 * of neighbouring taps is one bilinear read placed between them by their
 * weights, which sums the same, so 13 taps cost 7 reads.
 */
function gaussian(input: TextureNode, axis: [number, number], sigma: Node<'float'>): Node<'vec4'> {
  return Fn(() => {
    const step = vec2(axis[0], axis[1]).div(sizeOf(input))
    const at = uv()
    const sum = input.sample(at).rgb.toVar()
    const total = float(1).toVar()
    const spread = float(-0.5).div(sigma.mul(sigma)).toVar()
    for (let k = 1; k < GAUSS_REACH; k += 2) {
      const inner = exp(spread.mul(k * k))
      const outer = exp(spread.mul((k + 1) * (k + 1)))
      const weight = inner.add(outer).toVar()
      const offset = step.mul(inner.mul(k).add(outer.mul(k + 1)).div(weight)).toVar()
      sum.addAssign(input.sample(at.add(offset)).rgb.add(input.sample(at.sub(offset)).rgb).mul(weight))
      total.addAssign(weight.mul(2))
    }
    return vec4(sum.div(total), 1)
  })()
}

export function structureTensorPass(): RenderPass {
  let made: RTTNode[] = []
  return {
    name: 'structure-tensor',
    enabled: (settings) => !paintLeftOut(settings, 'paint'),
    build(frame, settings) {
      const source = convertToTexture(frame.color)
      source.renderTarget!.texture.name = 'paint.source'
      if (paintLeftOut(settings, 'tensor')) {
        made = [source]
        return { ...frame, colorTexture: source }
      }
      // The look gives the smoothing in half-size pixels.
      const sigma = lookNumber(() => FRAME_LOOK.tensor.smoothing * TENSOR_SCALE * 2)
      const small = { type: HalfFloatType, resolutionScale: TENSOR_SCALE }
      const raw = rtt(sobel(source), null, null, small)
      raw.renderTarget!.texture.name = 'paint.tensor'
      const across = rtt(gaussian(raw, [1, 0], sigma), null, null, small)
      across.renderTarget!.texture.name = 'paint.tensor'
      const smooth = rtt(gaussian(across, [0, 1], sigma), null, null, small)
      smooth.renderTarget!.texture.name = 'paint.tensor'
      made = [source, raw, across, smooth]
      return { ...frame, colorTexture: source, tensor: smooth }
    },
    targets(): Record<string, RenderTarget> {
      const [source, raw, , smooth] = made
      return source && raw && smooth ? { 'paint source': source.renderTarget!, 'paint tensor': raw.renderTarget!, 'paint tensor smoothed': smooth.renderTarget! } : {}
    },
    dispose() {
      for (const node of made) node.dispose()
      made = []
    },
  }
}
