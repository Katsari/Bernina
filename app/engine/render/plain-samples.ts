/**
 * three.js r186's `TextureNode.sample(uv)` clones the node without its uv
 * first, which turns on the texture's uv matrix, and keeps it on once the
 * uv is set. The matrix is a uniform updated for each object drawn, so
 * every sampled read wrote one more per-object uniform: the terrain carries
 * eight, and 85 of the game's shaders carry some. No texture in the game
 * moves its uvs (offset, repeat, rotation and centre stay at their
 * defaults), so a sampled read leaves the matrix out and reads the same
 * texels. Must be installed before any material is built.
 */
import { TextureNode } from 'three/webgpu'

interface Sampling {
  sample(uv: unknown): { setUpdateMatrix(value: boolean): unknown }
}

let installed = false

export function installPlainSamples(): void {
  if (installed) return
  installed = true
  const prototype = TextureNode.prototype as unknown as Sampling
  const sample = prototype.sample
  prototype.sample = function (this: Sampling, uv: unknown) {
    const read = sample.call(this, uv)
    read.setUpdateMatrix(false)
    return read
  }
}
