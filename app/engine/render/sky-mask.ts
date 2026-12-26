/**
 * Where the scene drew nothing, so the sky shows: the depth target reads at
 * least this there. One definition for every pass.
 */
import { float } from 'three/tsl'
import type { TextureNode } from 'three/webgpu'

export const SKY_DEPTH = 0.999999

/** A depth read as the passes take it: `frame.depth.sample(uv).r`. */
type DepthRead = ReturnType<TextureNode['sample']>['r']

/** True where `depth` is sky, as a boolean node for `select` and `If`. */
export function isSky(depth: DepthRead) {
  return depth.greaterThanEqual(float(SKY_DEPTH))
}
