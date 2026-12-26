/** Spray and mist over white water near the camera: one instanced draw, laid out again when the camera has moved. */
import { InstancedBufferAttribute, InstancedBufferGeometry, Mesh, PlaneGeometry, type MeshBasicNodeMaterial } from 'three/webgpu'
import { createRiverMistMaterial, MIST_ATTRIBUTES } from '../../materials/nodes/waterfalls'
import type { MaterialHandle } from '../../materials/nodes/handle'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { RiverRibbon } from '../../water/rivers'
import { layoutMist, MIST_MAX, MIST_RELAYOUT, type MistLayout } from '../../waterfalls/mist-layout'

export class RiverMist {
  readonly mesh: Mesh
  private readonly geometry: InstancedBufferGeometry
  private readonly material: MaterialHandle<MeshBasicNodeMaterial>
  private readonly layout: MistLayout
  private readonly attributes: InstancedBufferAttribute[]
  private lastX = Infinity
  private lastZ = Infinity

  constructor(
    private readonly ribbons: readonly RiverRibbon[],
    frame: FrameUniforms,
    private readonly share = 1,
  ) {
    const quad = new PlaneGeometry(2, 2)
    this.geometry = new InstancedBufferGeometry()
    this.geometry.index = quad.index
    this.geometry.setAttribute('position', quad.getAttribute('position'))
    this.layout = { puff: new Float32Array(MIST_MAX * 4), mist: new Float32Array(MIST_MAX * 4), flow: new Float32Array(MIST_MAX * 2), count: 0 }
    this.attributes = [
      new InstancedBufferAttribute(this.layout.puff, 4),
      new InstancedBufferAttribute(this.layout.mist, 4),
      new InstancedBufferAttribute(this.layout.flow, 2),
    ]
    this.geometry.setAttribute(MIST_ATTRIBUTES.puff, this.attributes[0]!)
    this.geometry.setAttribute(MIST_ATTRIBUTES.mist, this.attributes[1]!)
    this.geometry.setAttribute(MIST_ATTRIBUTES.flow, this.attributes[2]!)
    this.geometry.instanceCount = 0
    this.material = createRiverMistMaterial(frame)
    this.mesh = new Mesh(this.geometry, this.material.material)
    this.mesh.name = 'river-mist'
    this.mesh.frustumCulled = false
    this.mesh.matrixAutoUpdate = false
    // After the water and the falls, so it blends over both.
    this.mesh.renderOrder = 2
    this.mesh.visible = false
  }

  /** The river surfaces moved: the next update lays the mist out again. */
  invalidate(): void {
    this.lastX = Infinity
  }

  /** On the 5 Hz tick. */
  update(x: number, z: number): void {
    if (Math.hypot(x - this.lastX, z - this.lastZ) < MIST_RELAYOUT) return
    this.lastX = x
    this.lastZ = z
    const count = this.share > 0 ? layoutMist(this.ribbons, x, z, this.share, this.layout) : 0
    this.geometry.instanceCount = count
    this.mesh.visible = count > 0
    for (const attribute of this.attributes) {
      attribute.clearUpdateRanges()
      attribute.addUpdateRange(0, count * attribute.itemSize)
      attribute.needsUpdate = true
    }
  }

  get puffs(): number {
    return this.mesh.visible ? this.geometry.instanceCount : 0
  }

  dispose(): void {
    this.geometry.dispose()
    this.material.dispose()
  }
}
