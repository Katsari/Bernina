/**
 * The interior of the cable car cabin a rider is in, drawn in the world's
 * scene in front of everything (`materials/nodes/lib/near-layer.ts`) and lit
 * by the sun and sky like the world, as the train interiors are. It follows
 * the cabin's hanging body, so it swings with it.
 */
import { Group, Mesh, type Matrix4, type MeshPhysicalNodeMaterial, type Scene } from 'three/webgpu'
import type { CableSpec } from '../../cablecars/layout'
import type { CableModelSet } from '../../cablecars/models'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from '../../materials/nodes/handle'
import { createInteriorMaterial, type InteriorUniforms } from '../../materials/nodes/interior'

/** A little more reflection than the train glass: the cabin's big panes show the frames over the sky. */
const PANE_FACE_ON = 0.3

export class CabinInterior {
  readonly group = new Group()
  private readonly solid: MaterialHandle<MeshPhysicalNodeMaterial>
  private readonly glass: MaterialHandle<MeshPhysicalNodeMaterial>
  private readonly shell: Mesh
  private readonly panes: Mesh

  constructor(frame: FrameUniforms, uniforms: InteriorUniforms, private readonly models: CableModelSet) {
    this.group.name = 'cabin-interior'
    this.group.matrixAutoUpdate = false
    this.group.visible = false
    this.solid = createInteriorMaterial(frame, uniforms, 'ride')
    this.glass = createInteriorMaterial(frame, uniforms, 'rideGlass', { faceOn: PANE_FACE_ON })
    this.shell = new Mesh(undefined, this.solid.material)
    this.panes = new Mesh(undefined, this.glass.material)
    this.shell.name = 'cabin-interior'
    this.panes.name = 'cabin-glass'
    this.panes.renderOrder = 1
    for (const mesh of [this.shell, this.panes]) {
      // The meshes surround the camera; their bounds always meet the frustum.
      mesh.frustumCulled = false
      mesh.receiveShadow = true
      this.group.add(mesh)
    }
  }

  addTo(scene: Scene): void {
    scene.add(this.group)
  }

  /** Puts the interior of a cabin of `spec` with its door on `side` in place; the models keep what they build. */
  use(spec: CableSpec, side: -1 | 1): void {
    const built = this.models.interior(spec, side, 'ride')
    this.shell.geometry = built.solid
    this.panes.geometry = built.glass
  }

  place(matrix: Matrix4): void {
    this.group.matrix.copy(matrix)
    this.group.matrixWorldNeedsUpdate = true
  }

  set visible(on: boolean) {
    this.group.visible = on
  }

  get visible(): boolean {
    return this.group.visible
  }

  triangles(): number {
    if (!this.group.visible) return 0
    let n = 0
    for (const mesh of [this.shell, this.panes]) n += mesh.geometry.getAttribute('position').count / 3
    return n
  }

  dispose(): void {
    this.solid.dispose()
    this.glass.dispose()
    this.models.dispose()
    this.group.removeFromParent()
  }
}
