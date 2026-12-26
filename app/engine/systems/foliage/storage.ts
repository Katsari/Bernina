/**
 * Frees the GPU copy of a storage buffer. three.js r186 frees vertex buffers
 * when their geometry is disposed, but a buffer read only through a
 * `storage()` node lives until the renderer does; this reaches its private
 * attribute store, the one place that knows the buffer.
 */
import type { BufferAttribute, WebGPURenderer } from 'three/webgpu'

interface AttributeStore {
  delete(attribute: BufferAttribute): unknown
}

export function releaseStorage(renderer: WebGPURenderer, attribute: BufferAttribute): void {
  const store = (renderer as unknown as { _attributes: AttributeStore | null })._attributes
  store?.delete(attribute)
}
