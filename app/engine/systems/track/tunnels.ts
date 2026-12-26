/**
 * The tube of every tunnel near the camera, a dark mouth in the portals of
 * the ones further away, and the tube cut the terrain leaves out at the
 * nearest tube's mouths.
 */
import { BufferAttribute, BufferGeometry, InstancedMesh, Matrix4, Mesh, Object3D, Vector3, type Material, type Vector4 } from 'three/webgpu'
import { MASONRY_ATTRIBUTE, TUNNEL_ATTRIBUTE } from '../../materials/nodes/track-surfaces'
import type { Heightfield } from '../../terrain/heightfield'
import type { TrackLine } from '../../track/line'
import { layTubeCut } from '../../track/tube-cut'
import { planTunnels, type TunnelPlan } from '../../track/tunnel-plan'
import { BALLAST_SLOPE_RUN, BED_HALF } from '../../track/ballast'
import type { TrackChunks } from './meshes'
import { galleryExterior } from './galleries'
import { portalOpening } from './portal'
import { buildTube, PROFILE_POINTS } from './tube'
import { staticGroup } from '../static-group'

/** Metres from the camera to a tube's bounding sphere within which it is built. Past it the portal's dark mouth stands in. */
export const BUILD_DISTANCE = 700
/** Extra metres before a built tube is dropped, so one on the edge does not flicker. */
const KEEP_MARGIN = 300
/** Metres from the camera to a tube within which the terrain is cut out of it. */
const CUT_REACH = 400

export class TunnelTubes {
  readonly group = staticGroup()
  plans: TunnelPlan[]
  private meshes: (Mesh | null)[]
  private readonly mouths: InstancedMesh
  private exteriors: Mesh[] = []
  private revision: number
  private builtCount = 0
  private cutTube = -1
  private mouthsPlaced = false

  constructor(
    private readonly line: TrackLine,
    private readonly track: TrackChunks,
    private readonly field: Heightfield,
    private readonly material: Material,
    mouthMaterial: Material,
    private readonly stoneMaterial: Material,
  ) {
    this.group.name = 'tunnels'
    this.plans = this.plan()
    this.revision = track.revision
    this.meshes = this.plans.map(() => null)
    this.mouths = new InstancedMesh(mouthGeometry(), mouthMaterial, Math.max(1, this.plans.length * 2))
    this.mouths.name = 'tunnel-mouths'
    this.mouths.frustumCulled = false
    this.mouths.count = 0
    this.group.add(this.mouths)
    this.buildGalleries()
  }

  /** The stone outside of every gallery on the line, one mesh, so all of them cost one draw. */
  private buildGalleries(): void {
    this.dropGalleries()
    const builders = this.plans.map((plan) => galleryExterior(this.line, plan)).filter((b) => b !== null)
    if (builders.length === 0) return
    const all = builders.reduce((a, b) => {
      a.append(b)
      return a
    })
    const mesh = new Mesh(all.build(), this.stoneMaterial)
    mesh.name = 'galleries'
    // Inside, the tube is lit by its own light, not the sun, so a shadow from the gallery roof would not show.
    mesh.castShadow = false
    mesh.receiveShadow = true
    this.group.add(mesh)
    this.exteriors = [mesh]
  }

  private dropGalleries(): void {
    for (const mesh of this.exteriors) {
      mesh.geometry.dispose()
      mesh.removeFromParent()
    }
    this.exteriors = []
  }

  private plan(): TunnelPlan[] {
    return planTunnels(this.line, this.track.faceList, (x, z) => this.field.sampleHeight(x, z))
  }

  /** On the 5 Hz tick: builds the nearest missing tube, drops far ones, and places the far mouths. */
  update(camera: Vector3): void {
    if (this.track.revision !== this.revision) {
      // The faces or the drawn track moved with new heights: every tube is planned and built again.
      this.revision = this.track.revision
      for (let k = 0; k < this.meshes.length; k++) this.drop(k)
      this.plans = this.plan()
      this.meshes = this.plans.map(() => null)
      this.buildGalleries()
      this.cutTube = -2
      this.mouthsPlaced = false
    }
    let changed = false
    let nearest = -1
    let nearestGap = BUILD_DISTANCE
    for (let k = 0; k < this.plans.length; k++) {
      const plan = this.plans[k]!
      const gap = camera.distanceTo(plan.centre) - plan.radius
      const mesh = this.meshes[k]
      if (!mesh && gap < nearestGap) {
        nearest = k
        nearestGap = gap
      } else if (mesh && gap > BUILD_DISTANCE + KEEP_MARGIN) {
        this.drop(k)
        changed = true
      }
    }
    if (nearest >= 0) {
      this.build(nearest)
      changed = true
    }
    if (changed || !this.mouthsPlaced) this.placeMouths()
  }

  /** True while a tube within `BUILD_DISTANCE` of `camera` is not built yet. */
  pending(camera: Vector3): boolean {
    return this.plans.some((plan, k) => !this.meshes[k] && camera.distanceTo(plan.centre) - plan.radius < BUILD_DISTANCE)
  }

  /** The built tube nearest the camera, or -1 when none is within `CUT_REACH`. */
  nearestBuilt(camera: Vector3): number {
    let best = -1
    let bestGap = CUT_REACH
    for (let k = 0; k < this.plans.length; k++) {
      if (!this.meshes[k]) continue
      const gap = camera.distanceTo(this.plans[k]!.centre) - this.plans[k]!.radius
      if (gap < bestGap) {
        best = k
        bestGap = gap
      }
    }
    return best
  }

  /** Lays the terrain's tube cut into the nearest built tube; returns the tunnel index, or -1. */
  layCut(camera: Vector3, points: readonly Vector3[], spheres: readonly Vector4[]): number {
    const k = this.nearestBuilt(camera)
    if (k !== this.cutTube) {
      this.cutTube = k
      layTubeCut(this.line, k < 0 ? null : this.plans[k]!, points, spheres)
    }
    return k
  }

  get built(): number {
    return this.builtCount
  }

  triangles(): number {
    let sum = 0
    for (const mesh of [...this.meshes, ...this.exteriors]) if (mesh) sum += (mesh.geometry.getIndex()?.count ?? 0) / 3
    return sum + this.mouths.count * PROFILE_POINTS
  }

  /** The shortest tube, built for compiling its material before the first frame; the caller disposes it. */
  warmMesh(): Mesh | null {
    if (this.plans.length === 0) return null
    const k = this.plans.reduce((best, plan, i) => (plan.end - plan.start < this.plans[best]!.end - this.plans[best]!.start ? i : best), 0)
    return this.tubeMesh(k)
  }

  /** Makes the mouths draw at least one copy, so a compile sees them; `update` places them again. */
  showOneMouth(): void {
    this.mouths.count = Math.max(this.mouths.count, 1)
  }

  private build(k: number): void {
    const mesh = this.tubeMesh(k)
    this.meshes[k] = mesh
    this.builtCount++
    this.group.add(mesh)
  }

  private tubeMesh(k: number): Mesh {
    const plan = this.plans[k]!
    const track = this.track
    const arrays = buildTube(this.line, plan, (s) => track.drawsTrackAt(s), undefined, { half: BED_HALF, foot: BED_HALF + BALLAST_SLOPE_RUN })
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(arrays.positions, 3))
    geometry.setAttribute('normal', new BufferAttribute(arrays.normals, 3))
    geometry.setAttribute('color', new BufferAttribute(arrays.colors, 3))
    geometry.setAttribute(MASONRY_ATTRIBUTE, new BufferAttribute(arrays.masonry, 4))
    geometry.setAttribute(TUNNEL_ATTRIBUTE, new BufferAttribute(arrays.tunnel, 4))
    geometry.setIndex(new BufferAttribute(arrays.indices, 1))
    geometry.computeBoundingSphere()
    const mesh = new Mesh(geometry, this.material)
    mesh.name = `tunnel-${plan.index}`
    mesh.receiveShadow = true
    mesh.position.copy(arrays.origin)
    mesh.matrixAutoUpdate = false
    mesh.updateMatrix()
    return mesh
  }

  private drop(k: number): void {
    const mesh = this.meshes[k]
    if (!mesh) return
    mesh.geometry.dispose()
    mesh.removeFromParent()
    this.meshes[k] = null
    this.builtCount--
  }

  /** A dark mouth in every portal whose tube is not built, so a far opening never shows the hill from inside. */
  private placeMouths(): void {
    const dummy = new Object3D()
    const matrix = new Matrix4()
    const p = new Vector3()
    const t = new Vector3()
    const faces = this.track.faceList
    let count = 0
    for (let k = 0; k < this.plans.length; k++) {
      if (this.meshes[k]) continue
      for (const e of [0, 1]) {
        const face = faces[2 * k + e]
        if (!face) continue
        this.line.pointAtChainage(face.chainage, p)
        this.line.tangentAtChainage(face.chainage, t)
        dummy.position.copy(p)
        dummy.rotation.set(0, Math.atan2(-t.x * face.inward, -t.z * face.inward), 0)
        dummy.updateMatrix()
        matrix.copy(dummy.matrix)
        this.mouths.setMatrixAt(count++, matrix)
      }
    }
    this.mouths.count = count
    this.mouths.instanceMatrix.needsUpdate = true
    this.mouthsPlaced = true
  }

  dispose(): void {
    for (let k = 0; k < this.meshes.length; k++) this.drop(k)
    this.dropGalleries()
    this.mouths.geometry.dispose()
    this.mouths.dispose()
    this.group.removeFromParent()
  }
}

/** The portal opening filled in, set back inside the reveal. */
function mouthGeometry(): BufferGeometry {
  const hole = portalOpening()
  const positions: number[] = [0, 1.8, -0.4]
  for (let i = 0; i < PROFILE_POINTS; i++) positions.push(hole[i * 2]!, hole[i * 2 + 1]!, -0.4)
  const indices: number[] = []
  // The outline runs clockwise seen from outside, so each fan triangle takes the next point first.
  for (let i = 1; i < PROFILE_POINTS; i++) indices.push(0, i + 1, i)
  indices.push(0, 1, PROFILE_POINTS)
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  const normals = new Float32Array(positions.length)
  for (let i = 2; i < normals.length; i += 3) normals[i] = 1
  geometry.setAttribute('normal', new BufferAttribute(normals, 3))
  geometry.setIndex(indices)
  return geometry
}
