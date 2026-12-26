import { abs, float, max, mix, sample, screenUV, step, unpackRGBToNormal, vec3, vec4 } from 'three/tsl'
import { ao } from 'three/addons/tsl/display/GTAONode.js'
import type GTAONode from 'three/addons/tsl/display/GTAONode.js'
import type { RenderPass } from '../pass'
import { NORMAL_FLAG } from '../../materials/nodes/lib/soft-foliage'
import { FRAME_LOOK } from '../../painterly/look/frame'
import { lookNumber } from '../look-uniforms'

/** World-space metres GTAO looks for occluders. */
const AO_RADIUS = 2
/** The darkest AO takes a tree crown to: light scatters through leaves, so a crown's inside is never black. */
const FOLIAGE_AO_FLOOR = 0.6
/** The darkest it takes anything else: light bounces into corners and under eaves, so shade stays soft. */
const SOLID_AO_FLOOR = 0.5

/** GTAO from depth and normals, darkening the colour toward its own hue as paint does, never toward grey. */
export function ambientOcclusionPass(): RenderPass {
  let node: GTAONode | null = null
  return {
    name: 'ambient-occlusion',
    enabled: (settings) => settings.ambientOcclusion,
    build(frame, settings) {
      const normals = frame.normal
      node = ao(frame.depth, sample((uv) => unpackRGBToNormal(normals.sample(uv))), frame.camera)
      // GTAO sizes itself from the drawing buffer, not from the scene pass it reads.
      node.resolutionScale = settings.sceneScale * settings.aoScale
      node.radius.value = AO_RADIUS
      // A new noise pattern each frame, which the temporal resolve averages away; a fixed one shows as dots.
      node.useTemporalFiltering = settings.antiAliasing !== 'none'
      const occlusion = node.getTextureNode().r
      const flag = normals.sample(screenUV).a
      const nearLayer = step(abs(flag.sub(NORMAL_FLAG.nearLayer)), 0.1)
      const kept = mix(max(occlusion, mix(SOLID_AO_FLOOR, FOLIAGE_AO_FLOOR, flag)), 1, nearLayer)
      const colour = frame.color.rgb
      const hue = colour.div(max(max(max(colour.r, colour.g), colour.b), 1e-4))
      const tint = mix(vec3(1), mix(vec3(1), hue, lookNumber(() => FRAME_LOOK.occlusion.hue)), float(1).sub(kept))
      return { ...frame, color: vec4(colour.mul(kept).mul(tint), frame.color.a) }
    },
    dispose() {
      node?.dispose()
      node = null
    },
  }
}
