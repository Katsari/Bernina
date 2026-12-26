/**
 * three.js r186 on a compatibility-level device declares a depth texture
 * without a compare function as `texture_2d<f32>`, but still writes the
 * depth form of `textureGather`, which has no component argument. WGSL then
 * finds no overload, and GTAO, which gathers the scene depth, fails to
 * compile. This gives such a texture the colour form, reading channel 0.
 */
import { WGSLNodeBuilder, type Texture } from 'three/webgpu'

interface GatherBuilder {
  renderer: { backend: { compatibilityMode?: boolean | null } }
  generateTextureGather(texture: Texture, ...rest: unknown[]): string
}

interface DepthFlags {
  isDepthTexture?: boolean
  isCubeTexture?: boolean
  compareFunction?: unknown
}

let installed = false

export function installCompatibilityGather(): void {
  if (installed) return
  installed = true
  const prototype = WGSLNodeBuilder.prototype as unknown as GatherBuilder
  const gather = prototype.generateTextureGather
  prototype.generateTextureGather = function (this: GatherBuilder, texture: Texture, ...rest: unknown[]): string {
    const flags = texture as unknown as DepthFlags
    const declaredAsColour = this.renderer.backend.compatibilityMode === true && flags.isDepthTexture === true && flags.isCubeTexture !== true && flags.compareFunction === null
    return gather.call(this, declaredAsColour ? (Object.create(texture, { isDepthTexture: { value: false } }) as Texture) : texture, ...rest)
  }
}
