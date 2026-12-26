/**
 * Draws a mesh round the eye, such as the coach a rider sits in, in front of
 * the whole world without a pass of its own. The world's near plane is
 * metres out for depth precision over 60 km, which would cut away a seat back
 * a few centimetres from the eye. The layer keeps its own near plane and
 * squeezes its depth into a sliver just behind the world's near plane, so it
 * always draws over the world and still sorts within itself.
 */
import type { Material, Node } from 'three/webgpu'
import { Fn, cameraNear, cameraProjectionMatrix, mrt, positionView, vec4 } from 'three/tsl'
import { NORMAL_FLAG, sceneNormalOutput } from './soft-foliage'

/** Share of the world's near distance the layer's whole depth range takes. */
const LAYER_DEPTH = 0.002

/**
 * The clip position for `material.vertexNode`. `near` and `far` are the
 * layer's own planes in metres; anything nearer than `near` is cut away.
 * Works with either backend, since it goes through the camera's own
 * projection matrix.
 */
export function nearLayerClip(near: number, far: number): Node<'vec4'> {
  return Fn(() => {
    const clip = cameraProjectionMatrix.mul(vec4(positionView, 1))
    const depth = positionView.z.negate()
    const layer = depth.reciprocal().mul(-near).add(1).mul(far / (far - near))
    // The depth this point stands for: just past the world's near plane, in the layer's order.
    const stand = cameraNear.mul(layer.mul(LAYER_DEPTH).add(1))
    const standIn = cameraProjectionMatrix.mul(vec4(0, 0, stand.negate(), 1))
    return vec4(clip.xy, standIn.z.div(standIn.w).mul(clip.w), clip.w)
  })()
}

/**
 * Flags `material` in the scene's normal target. The layer's squeezed depth
 * reads to GTAO as a flat wall at the world's near plane, which would darken
 * every floor, wall and ceiling seen at a slant.
 */
export function markNearLayer(material: Material & { mrtNode: Node | null }): void {
  material.mrtNode = mrt({ normal: sceneNormalOutput(NORMAL_FLAG.nearLayer) })
}
