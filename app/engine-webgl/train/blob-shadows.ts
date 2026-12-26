import { BufferAttribute, BufferGeometry, InstancedMesh, Matrix4, type MeshBasicMaterial } from 'three'
import { createBlobShadowMaterial } from '../materials'

function unitQuad(): BufferGeometry {
  const geometry = new BufferGeometry()
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5]), 3),
  )
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3))
  // Wound counter-clockwise seen from above, so the front face is the top.
  geometry.setIndex([0, 2, 1, 0, 3, 2])
  return geometry
}

export class BlobShadows {
  readonly mesh: InstancedMesh
  private readonly scaled = new Matrix4()
  private readonly scale = new Matrix4()

  /** `strength`: share of pixels drawn at the darkest middle, 0 to 1. */
  constructor(capacity: number, name: string, strength?: number) {
    this.mesh = new InstancedMesh(unitQuad(), createBlobShadowMaterial({ name, strength }), capacity)
    this.mesh.name = name
    // Callers write only the shadows of what they draw, so the whole set is
    // either wanted or empty.
    this.mesh.frustumCulled = false
    this.mesh.count = 0
  }

  begin(): void {
    this.mesh.count = 0
  }

  /** `frame`: +x across, +y up, +z along the object, origin at the shadow's middle. */
  add(frame: Matrix4, width: number, length: number): void {
    const mesh = this.mesh
    if (mesh.count >= mesh.instanceMatrix.count) return
    this.scale.makeScale(width, 1, length)
    this.scaled.multiplyMatrices(frame, this.scale)
    mesh.setMatrixAt(mesh.count++, this.scaled)
  }

  end(): void {
    this.mesh.instanceMatrix.needsUpdate = true
  }

  dispose(): void {
    this.mesh.geometry.dispose()
    ;(this.mesh.material as MeshBasicMaterial).dispose()
    this.mesh.removeFromParent()
  }
}
