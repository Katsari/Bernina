/**
 * One full-screen draw into an RGBA8 target the size of an image, read back
 * as rows top down. Used once per shot, never in the frame loop.
 */
import { DataTexture, LinearFilter, NearestFilter, NodeMaterial, QuadMesh, RenderTarget, type Node, type WebGPURenderer } from 'three/webgpu'

/** An RGBA8 texture of `rgba`, rows top down, sampled with v 0 at the top row. */
export function imageTexture(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, smooth: boolean): DataTexture {
  const bytes = rgba instanceof Uint8Array ? rgba : new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength)
  const texture = new DataTexture(bytes, width, height)
  texture.magFilter = texture.minFilter = smooth ? LinearFilter : NearestFilter
  texture.flipY = false
  texture.needsUpdate = true
  return texture
}

/**
 * Draws `fragment`, a vec4 of 0 to 1 per pixel, over a `width` by `height`
 * target and resolves its pixels, rows top down. Everything it made is
 * disposed before it resolves.
 */
export async function drawImage(renderer: WebGPURenderer, fragment: Node<'vec4'>, width: number, height: number): Promise<Uint8Array> {
  const target = new RenderTarget(width, height, { depthBuffer: false })
  const material = new NodeMaterial()
  material.fragmentNode = fragment
  material.depthTest = false
  material.depthWrite = false
  // The quad's geometry is shared by every QuadMesh, so only the material is disposed.
  const quad = new QuadMesh(material)
  const before = renderer.getRenderTarget()
  try {
    renderer.setRenderTarget(target)
    quad.render(renderer)
    renderer.setRenderTarget(before)
    const read = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
    return unpadRows(new Uint8Array(read.buffer, read.byteOffset, read.byteLength), width, height, !isWebGpu(renderer))
  } finally {
    target.dispose()
    material.dispose()
  }
}

/** three's backends carry this flag, but its types leave it out. */
function isWebGpu(renderer: WebGPURenderer): boolean {
  return (renderer.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend === true
}

/**
 * WebGPU copies rows padded to 256 bytes, top row first; WebGL2 packs them
 * tight, bottom row first.
 */
function unpadRows(read: Uint8Array, width: number, height: number, bottomUp: boolean): Uint8Array {
  const row = width * 4
  const stride = bottomUp ? row : Math.ceil(row / 256) * 256
  const out = new Uint8Array(row * height)
  for (let y = 0; y < height; y++) {
    const from = (bottomUp ? height - 1 - y : y) * stride
    out.set(read.subarray(from, from + row), y * row)
  }
  return out
}
