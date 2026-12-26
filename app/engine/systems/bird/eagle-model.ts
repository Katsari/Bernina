/**
 * The golden eagle as three skinned meshes, one per level of detail, bound
 * to one skeleton built from `bird/skeleton.ts`. A pose is the local joint
 * rotations from `solvePose`; the level is picked from the bird's wingspan
 * on screen.
 */
import { Bone, BufferAttribute, BufferGeometry, Group, Matrix4, Skeleton, SkinnedMesh, Uint16BufferAttribute } from 'three/webgpu'
import { foldInfluence } from '../../bird/fold-morph'
import { BIRD_LODS, buildEagleMesh, pickLod } from '../../bird/model'
import type { BirdMeshData } from '../../bird/mesh-writer'
import { SKELETON, restOffset } from '../../bird/skeleton'
import { FEATHER_UV_ATTRIBUTE, SURFACE_ATTRIBUTE } from '../../bird/surfaces'
import type { MeshStandardNodeMaterial } from 'three/webgpu'

/** Wingspan in metres used to size the bird on screen for the level switch. */
const SPAN_METRES = 2.1

export function toGeometry(data: BirdMeshData): BufferGeometry {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(data.positions, 3))
  geometry.setAttribute('normal', new BufferAttribute(data.normals, 3))
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(data.skinIndices, 4))
  geometry.setAttribute('skinWeight', new BufferAttribute(data.skinWeights, 4))
  geometry.setAttribute(SURFACE_ATTRIBUTE, new BufferAttribute(data.surfaces, 4))
  geometry.setAttribute(FEATHER_UV_ATTRIBUTE, new BufferAttribute(data.featherUvs, 3))
  geometry.setIndex(new BufferAttribute(data.indices, 1))
  // One morph per wing, the covert shell's folded shape, then the full neck, as offsets added before skinning.
  geometry.morphAttributes.position = data.foldMorphs.map((m) => new BufferAttribute(m, 3))
  geometry.morphAttributes.normal = data.foldNormalMorphs.map((m) => new BufferAttribute(m, 3))
  geometry.morphTargetsRelative = true
  geometry.computeBoundingSphere()
  return geometry
}

/** The eagle's bones in `SKELETON` order, parented, and the skeleton that binds them; the first bone is the root. */
export function eagleSkeleton(): { bones: Bone[]; skeleton: Skeleton } {
  const bones = SKELETON.map((joint, i) => {
    const bone = new Bone()
    bone.name = joint.name
    bone.position.fromArray(restOffset(i))
    return bone
  })
  SKELETON.forEach((joint, i) => {
    if (joint.parent >= 0) bones[joint.parent]!.add(bones[i]!)
  })
  // Every joint's bind frame is the bird's own frame, so its inverse bind matrix is a plain translation.
  const inverses = SKELETON.map((joint) => new Matrix4().makeTranslation(-joint.head[0], -joint.head[1], -joint.head[2]))
  return { bones, skeleton: new Skeleton(bones, inverses) }
}

export class EagleModel {
  /** Place and turn the whole bird through this group; its frame is the bird's own (`bird/anatomy.ts`). */
  readonly root = new Group()
  readonly triangles: readonly number[]
  private readonly bones: Bone[]
  private readonly meshes: SkinnedMesh[]
  private readonly skeleton: Skeleton
  private lod = 1
  /** The near model's arrays, for points on the bird read on the CPU, such as the wingtips. */
  readonly nearData: BirdMeshData

  constructor(material: MeshStandardNodeMaterial) {
    this.root.name = 'golden-eagle'
    const { bones, skeleton } = eagleSkeleton()
    this.bones = bones
    this.skeleton = skeleton
    this.root.add(this.bones[0]!)
    const triangles: number[] = []
    let near: BirdMeshData | null = null
    this.meshes = BIRD_LODS.map((detail, i) => {
      const data = buildEagleMesh(detail)
      if (detail === 2) near = data
      triangles.push(data.indices.length / 3)
      const mesh = new SkinnedMesh(toGeometry(data), material)
      mesh.name = `golden-eagle-lod${i}`
      mesh.bind(this.skeleton, new Matrix4())
      mesh.castShadow = true
      mesh.receiveShadow = true
      // The skinned bounds move with every pose; the bird is shown only where the camera looks at it.
      mesh.frustumCulled = false
      mesh.visible = i === this.lod
      this.root.add(mesh)
      return mesh
    })
    this.triangles = triangles
    this.nearData = near!
  }

  /** Whether the bird casts a shadow. */
  setShadow(on: boolean): void {
    for (const mesh of this.meshes) mesh.castShadow = on
  }

  /** Index into `BIRD_LODS` drawn now. */
  get level(): number {
    return this.lod
  }

  /** Sets every joint from local rotations, four numbers a joint in `SKELETON` order, each wing's fold (0 open, 1 folded) for the covert shell's folded shape, and the full-neck weight (`neckFullness`). */
  setPose(local: Float32Array, foldLeft: number, foldRight: number, neckFull = 0): void {
    for (let i = 0; i < this.bones.length; i++) this.bones[i]!.quaternion.fromArray(local, i * 4)
    const left = foldInfluence(foldLeft)
    const right = foldInfluence(foldRight)
    for (const mesh of this.meshes) {
      const influences = mesh.morphTargetInfluences!
      influences[0] = left
      influences[1] = right
      influences[2] = neckFull
    }
  }

  /**
   * Picks the level for the bird `distance` metres from the eye, with
   * `pixelsPerRadian` the drawing buffer's height over the vertical field of
   * view. `forced` holds one level, for review.
   */
  updateLevel(distance: number, pixelsPerRadian: number, forced: number | null): void {
    const spanPixels = (SPAN_METRES / Math.max(distance, 0.01)) * pixelsPerRadian
    const next = forced ?? pickLod(spanPixels, this.lod)
    if (next === this.lod) return
    this.meshes[this.lod]!.visible = false
    this.meshes[next]!.visible = true
    this.lod = next
  }

  dispose(): void {
    for (const mesh of this.meshes) mesh.geometry.dispose()
    this.skeleton.dispose()
    this.root.removeFromParent()
  }
}
