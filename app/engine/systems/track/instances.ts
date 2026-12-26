/**
 * One instanced mesh for many copies of a small model along the line, drawing
 * only the copies within a distance of the camera. The kept copies are
 * gathered on the 5 Hz tick and uploaded only when the set changes.
 */
import { InstancedMesh, type BufferGeometry, type Material } from 'three/webgpu'

export class NearInstances {
  readonly mesh: InstancedMesh
  private readonly matrices: Float32Array
  private readonly positions: Float32Array
  private readonly kept: Int32Array
  private keptCount = -1

  /**
   * @param geometry Owned from here on: disposed with the set.
   * @param matrices 16 per copy, column-major, world space.
   * @param positions World x and z of each copy.
   * @param distance Metres from the camera within which a copy is drawn, measured on the ground.
   * @param inner Metres within which a copy is left to a nearer, fuller set; 0 for none.
   */
  constructor(geometry: BufferGeometry, material: Material, matrices: Float32Array, positions: Float32Array, private readonly distance: number, name: string, private readonly inner = 0) {
    const total = positions.length / 2
    this.matrices = matrices
    this.positions = positions
    this.kept = new Int32Array(total)
    this.mesh = new InstancedMesh(geometry, material, Math.max(total, 1))
    this.mesh.name = name
    this.mesh.count = 0
    // The copies span the whole line; a sphere round them all would never cull anything.
    this.mesh.frustumCulled = false
  }

  get total(): number {
    return this.positions.length / 2
  }

  get drawn(): number {
    return this.mesh.count
  }

  update(x: number, z: number): void {
    const p = this.positions
    const limit = this.distance * this.distance
    const within = this.inner * this.inner
    let n = 0
    let same = true
    for (let i = 0; i < p.length / 2; i++) {
      const dx = p[i * 2]! - x
      const dz = p[i * 2 + 1]! - z
      const d = dx * dx + dz * dz
      if (d > limit || d < within) continue
      if (this.kept[n] !== i) same = false
      this.kept[n++] = i
    }
    if (same && n === this.keptCount && n === this.mesh.count) return
    this.keptCount = n
    const out = this.mesh.instanceMatrix.array as Float32Array
    for (let k = 0; k < n; k++) out.set(this.matrices.subarray(this.kept[k]! * 16, this.kept[k]! * 16 + 16), k * 16)
    this.mesh.count = n
    this.mesh.instanceMatrix.needsUpdate = true
  }

  /** Replaces copy `index` in place; the next `update` uploads the kept set again. */
  setCopy(index: number, matrix: ArrayLike<number>, x: number, z: number): void {
    this.matrices.set(matrix, index * 16)
    this.positions[index * 2] = x
    this.positions[index * 2 + 1] = z
    this.keptCount = -1
  }

  /** Triangles of the copies now drawn. */
  triangles(): number {
    const geometry = this.mesh.geometry
    return ((geometry.getIndex()?.count ?? geometry.getAttribute('position').count) / 3) * this.mesh.count
  }

  dispose(): void {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.dispose()
  }
}
