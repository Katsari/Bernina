/**
 * A race's ghost: the eagle's low-detail level alone on its own skeleton,
 * drawn with the ghost material and casting no shadow, plus a soft distant
 * glint so the player can spot where the ghost is far ahead.
 */
import { Group, Matrix4, Mesh, PlaneGeometry, SkinnedMesh, type Bone, type MeshBasicNodeMaterial, type MeshStandardNodeMaterial, type PerspectiveCamera, type Skeleton } from 'three/webgpu'
import { foldInfluence } from '../../bird/fold-morph'
import { BIRD_LODS, buildEagleMesh } from '../../bird/model'
import { eagleSkeleton, toGeometry } from './eagle-model'

const GLINT_BASE = 1.4
const GLINT_PER_METRE = 0.024
const GLINT_MAX = 22

export class GhostEagle {
  readonly root = new Group()
  private readonly bones: Bone[]
  private readonly skeleton: Skeleton
  private readonly mesh: SkinnedMesh
  private readonly glint: Mesh | null

  constructor(material: MeshStandardNodeMaterial, glintMaterial?: MeshBasicNodeMaterial) {
    this.root.name = 'golden-eagle-ghost'
    const { bones, skeleton } = eagleSkeleton()
    this.bones = bones
    this.skeleton = skeleton
    this.root.add(bones[0]!)
    this.mesh = new SkinnedMesh(toGeometry(buildEagleMesh(BIRD_LODS[BIRD_LODS.length - 1]!)), material)
    this.mesh.name = 'golden-eagle-ghost-lod0'
    this.mesh.bind(skeleton, new Matrix4())
    this.mesh.castShadow = false
    this.mesh.receiveShadow = true
    this.mesh.frustumCulled = false
    this.root.add(this.mesh)
    if (glintMaterial) {
      const glint = new Mesh(new PlaneGeometry(1, 1), glintMaterial)
      glint.name = 'golden-eagle-ghost-glint'
      glint.renderOrder = 10
      glint.frustumCulled = false
      glint.visible = false
      this.root.add(glint)
      this.glint = glint
    } else this.glint = null
  }

  /** As `EagleModel.setPose`: local rotations in `SKELETON` order and each wing's fold. */
  setPose(local: Float32Array, foldLeft: number, foldRight: number, neckFull = 0): void {
    for (let i = 0; i < this.bones.length; i++) this.bones[i]!.quaternion.fromArray(local, i * 4)
    const influences = this.mesh.morphTargetInfluences!
    influences[0] = foldInfluence(foldLeft)
    influences[1] = foldInfluence(foldRight)
    influences[2] = neckFull
  }

  /** Faces the distant glint to the camera and scales it gently with distance; hides when close. */
  updateGlint(camera: PerspectiveCamera, distance: number, show: boolean): void {
    const glint = this.glint
    if (!glint) return
    glint.visible = show
    if (!show) return
    // Undo the ghost root's rotation so the glint faces the camera directly.
    glint.quaternion.copy(this.root.quaternion).invert().multiply(camera.quaternion)
    const size = Math.min(GLINT_MAX, GLINT_BASE + distance * GLINT_PER_METRE)
    glint.scale.setScalar(size)
  }

  dispose(): void {
    this.mesh.geometry.dispose()
    this.glint?.geometry.dispose()
    this.skeleton.dispose()
    this.root.removeFromParent()
  }
}
