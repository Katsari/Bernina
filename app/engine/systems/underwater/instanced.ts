import { DynamicDrawUsage, InstancedBufferGeometry, InstancedInterleavedBuffer, InterleavedBufferAttribute, Mesh, type BufferGeometry, type Material } from 'three/webgpu'

/** One mesh drawing `body` once per instance, its per-instance attributes interleaved in one buffer. */
export class InstancedDraw {
  readonly mesh: Mesh
  readonly buffer: InstancedInterleavedBuffer
  readonly attributes: Record<string, InterleavedBufferAttribute> = {}
  private readonly geometry: InstancedBufferGeometry

  /** `layout` lists each per-instance attribute's name and size in floats. */
  constructor(body: BufferGeometry, material: Material, layout: readonly (readonly [string, number])[], readonly capacity: number, name: string) {
    const geometry = (this.geometry = new InstancedBufferGeometry())
    for (const [key, attribute] of Object.entries(body.attributes)) geometry.setAttribute(key, attribute)
    geometry.setIndex(body.index)
    const stride = layout.reduce((n, [, size]) => n + size, 0)
    this.buffer = new InstancedInterleavedBuffer(new Float32Array(capacity * stride), stride)
    this.buffer.setUsage(DynamicDrawUsage)
    let offset = 0
    for (const [key, size] of layout) {
      const attribute = new InterleavedBufferAttribute(this.buffer, size, offset)
      geometry.setAttribute(key, attribute)
      this.attributes[key] = attribute
      offset += size
    }
    geometry.instanceCount = 0
    this.mesh = new Mesh(geometry, material)
    this.mesh.name = name
    this.mesh.frustumCulled = false
    this.mesh.matrixAutoUpdate = false
    this.mesh.visible = false
  }

  get count(): number {
    return this.geometry.instanceCount
  }

  /** Draws the first `count` instances written since the last call. */
  finish(count: number): void {
    this.geometry.instanceCount = count
    this.mesh.visible = count > 0
    if (count > 0) this.buffer.needsUpdate = true
  }

  get triangles(): number {
    const index = this.geometry.index
    return ((index ? index.count : this.geometry.getAttribute('position').count) / 3) * this.count
  }

  /** Frees the instance buffer and the body's buffers, which this draw owns. */
  dispose(): void {
    this.geometry.dispose()
  }
}
