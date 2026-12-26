/**
 * The eagle's skinning on the CPU: where a mesh vertex lands for a pose.
 * Used by tests and by anything that needs a point on the bird, such as a
 * wingtip, without reading the GPU.
 */
import { foldInfluence } from './fold-morph'
import type { BirdMeshData } from './mesh-writer'
import type { JointWorld } from './pose'
import { SKELETON } from './skeleton'
import { quatRotate, type Quat, type Vec3 } from './vec'

/**
 * Vertex `v` of `mesh` for the joint transforms `world`, in the bird's
 * frame, metres. `folds` is each wing's fold (left, right), which moves the
 * covert shell onto its folded shape (`fold-morph.ts`), and optionally the
 * full-neck weight (`neckFullness`); omitted, the wings are taken as open
 * and the neck as stretched.
 */
export function skinVertex(mesh: BirdMeshData, world: JointWorld, v: number, folds: readonly number[] = [0, 0]): Vec3 {
  const out: Vec3 = [0, 0, 0]
  const bind: Vec3 = [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!]
  for (let w = 0; w < mesh.foldMorphs.length; w++) {
    const k = w < 2 ? foldInfluence(folds[w] ?? 0) : folds[w] ?? 0
    if (k === 0) continue
    const d = mesh.foldMorphs[w]!
    bind[0] += d[v * 3]! * k
    bind[1] += d[v * 3 + 1]! * k
    bind[2] += d[v * 3 + 2]! * k
  }
  for (let k = 0; k < 4; k++) {
    const weight = mesh.skinWeights[v * 4 + k]!
    if (weight === 0) continue
    const j = mesh.skinIndices[v * 4 + k]!
    const head = SKELETON[j]!.head
    const q: Quat = [world.rotations[j * 4]!, world.rotations[j * 4 + 1]!, world.rotations[j * 4 + 2]!, world.rotations[j * 4 + 3]!]
    const r = quatRotate(q, [bind[0] - head[0], bind[1] - head[1], bind[2] - head[2]])
    out[0] += weight * (r[0] + world.positions[j * 3]!)
    out[1] += weight * (r[1] + world.positions[j * 3 + 1]!)
    out[2] += weight * (r[2] + world.positions[j * 3 + 2]!)
  }
  return out
}

/** Every vertex of `mesh` for `world` and the wings' `folds` (and neck weight, as for `skinVertex`), three numbers a vertex. */
export function skinMesh(mesh: BirdMeshData, world: JointWorld, out = new Float32Array(mesh.positions.length), folds: readonly number[] = [0, 0]): Float32Array {
  for (let v = 0; v < mesh.positions.length / 3; v++) out.set(skinVertex(mesh, world, v, folds), v * 3)
  return out
}
